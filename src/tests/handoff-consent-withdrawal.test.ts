import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { LocalRoomClient } from "../sdk/local-room-client.js";

const endpoint=fileURLToPath(new URL("./fixtures/consent-withdrawal-runtime.mjs",import.meta.url));
async function exitsWithin(done:Promise<unknown>,ms:number):Promise<boolean>{
 let timer:NodeJS.Timeout|undefined;
 try{return await Promise.race([done.then(()=>true),new Promise<boolean>(resolve=>{timer=setTimeout(()=>resolve(false),ms);})]);}
 finally{if(timer)clearTimeout(timer);}
}
async function stop(child:ChildProcess,done:Promise<unknown>){
 if(child.exitCode===null&&child.signalCode===null){
  if(child.connected){child.send({id:randomUUID(),kind:"shutdown"});}
  assert.equal(await exitsWithin(done,10000),true,"fixture runtime did not finish bounded cooperative provider shutdown");
 }else await done;
 assert.equal(child.exitCode,0,"fixture provider drain did not exit cleanly");assert.equal(child.signalCode,null);
}
async function waitFor<T>(read:()=>T|undefined):Promise<T>{
 const deadline=Date.now()+10000;while(Date.now()<deadline){const val=read();if(val!==undefined)return val;await delay(20);}throw new Error("Consent fixture timed out.");
}

test("explicit HTTP withdrawal failure is atomic, scoped, hidden, cancellable and retryable",async()=>{
 const root=mkdtempSync(join(tmpdir(),"uap-explicit-withdrawal-"));mkdirSync(join(root,"workspaces"));
 const child=spawn(process.execPath,["--import","tsx",endpoint],{env:{PATH:process.env.PATH,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,TMPDIR:process.env.TMPDIR,TEMP:process.env.TEMP,TMP:process.env.TMP,SystemRoot:process.env.SystemRoot,NODE_ENV:"development",HOST:"127.0.0.1",PORT:"0",UAP_DB_PATH:join(root,"fixture.sqlite"),UAP_WORKSPACE_ROOT:join(root,"workspaces"),UAP_ENABLE_INSECURE_DEV_AUTH:"true"},stdio:["ignore","pipe","pipe","ipc"]});
 const done=once(child,"exit");let output="",stderr="";child.stdout!.on("data",x=>output+=String(x));child.stderr!.on("data",x=>stderr+=String(x));
 const received=new Map<string,Record<string,unknown>>();child.on("message",m=>{const v=m as Record<string,unknown>;received.set(String(v.id??v.kind),v);});
 const rpc=async(kind:string,extra:Record<string,unknown>={})=>{const id=randomUUID();child.send({id,kind,...extra});const response=await waitFor(()=>received.get(id));received.delete(id);return response;};
 try{
  const ready=await waitFor(()=>received.get("ready"));const port=await waitFor(()=>/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output)?.[1]);const baseUrl=`http://127.0.0.1:${port}`;
  const alice=new LocalRoomClient({baseUrl,auth:{mode:"development",actorId:"alice"}}),bob=new LocalRoomClient({baseUrl,auth:{mode:"development",actorId:"bob"}});
  const a=(await alice.startAcpSession(String(ready.room),"gemini","Sender")).sessionId,b=(await bob.startAcpSession(String(ready.room),"gemini","Recipient")).sessionId,c=(await alice.startAcpSession(String(ready.other),"gemini","Independent sender")).sessionId,d=(await bob.startAcpSession(String(ready.other),"gemini","Independent recipient")).sessionId;
  for(const [client,id] of [[alice,a],[bob,b],[alice,c],[bob,d]] as const)await client.setMessaging(id,true);
  const run=async(sender:LocalRoomClient,recipient:LocalRoomClient,source:string,target:string,body:string)=>{const task=await sender.offerHandoff(source,{recipientSessionId:target,body});await recipient.decideHandoff(target,task.taskId,{decision:"accept"});const request=randomUUID();return {task,request,pending:recipient.runAcceptedHandoff(target,task.taskId,{expectedBody:body,clientRequestId:request})};};
  const doneTask=await run(alice,bob,a,b,"synthetic-private-completed-task");await doneTask.pending;
  const other=await run(alice,bob,c,d,"Independent fixture");await other.pending;
  const live=await run(alice,bob,a,b,"hold-cancel");const liveOutcome=live.pending.then(value=>({value}),error=>({error}));
  const api=async(actor:string,path:string,method="GET",body?:object)=>fetch(baseUrl+path,{method,headers:{"x-actor-user-id":actor,"content-type":"application/json"},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
  const receiptPath=(id:string,task:string)=>`/api/sessions/${id}/handoffs/${task}/execution`;
  for(let i=0;i<100;i++){const q=await api("bob",receiptPath(b,live.task.taskId));const j=await q.json();if(q.ok&&j.execution.status==="running")break;if(i===99)throw new Error("Active fixture not correlated");await delay(20);}
  assert.equal((await rpc("fail")).ok,true);
  const unauthorized=await api("bob",`/api/sessions/${a}/messaging`,"PATCH",{enabled:false});assert.equal(unauthorized.status,403);await unauthorized.text();
  assert.equal((await rpc("inspect",{sessionId:a,taskId:doneTask.task.taskId})).enabled,1);
  const failed=await api("alice",`/api/sessions/${a}/messaging`,"PATCH",{enabled:false});assert.equal(failed.status,503);const errorBody=await failed.text();assert.doesNotMatch(errorBody,/synthetic-private|fixture.sqlite|hold-cancel/);
  const observation=await rpc("inspect",{sessionId:a,taskId:doneTask.task.taskId});assert.equal(observation.enabled,1,"failed transaction must not pretend consent was persistently disabled");assert.equal(observation.receipt,"completed");
  const deniedReenable=await api("alice",`/api/sessions/${a}/messaging`,"PATCH",{enabled:true});assert.equal(deniedReenable.status,503);await deniedReenable.text();
  const deniedMessage=await api("alice","/api/messages","POST",{senderSessionId:a,recipientSessionId:b,body:"private fixture"});assert.equal(deniedMessage.status,503);await deniedMessage.text();
  const hidden=await api("bob",receiptPath(b,doneTask.task.taskId));assert.equal(hidden.status,404);assert.doesNotMatch(await hidden.text(),/synthetic-private/);
  assert.deepEqual((await bob.listHandoffs(b)).tasks,[]);
  const outcome=await liveOutcome;assert.ok("error" in outcome,"cancelled provider outcome must not become a response/result after explicit withdrawal");
  assert.equal((await bob.readHandoffExecution(d,other.task.taskId)).status,"completed");
  assert.equal((await api("alice","/api/messages","POST",{senderSessionId:c,recipientSessionId:d,body:"Independent message"})).status,201);
  assert.equal((await rpc("heal")).ok,true);
  assert.equal((await alice.setMessaging(a,false)).messagingEnabled,false);
  assert.equal((await rpc("inspect",{sessionId:a,taskId:doneTask.task.taskId})).receipt,"revoked");
  assert.equal((await alice.setMessaging(a,true)).messagingEnabled,true);
  assert.equal((await api("bob",receiptPath(b,doneTask.task.taskId))).status,404);
  assert.deepEqual((await bob.listHandoffs(b)).tasks,[]);
  const fresh=await run(alice,bob,a,b,"Fresh explicit task");assert.equal((await fresh.pending).state,"completed");
  assert.doesNotMatch(stderr,/synthetic-private-storage-fault/);
 } finally {await stop(child,done);rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});
