import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { LocalRoomClient } from "../sdk/local-room-client.js";
import { RoomRole, WorkspaceRole, ValidationError } from "../platform/models.js";
import { TaskHandoffQueue } from "../platform/task-handoff.js";
import type { ProviderCommand } from "../adapters/acp.js";

async function close(server:Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
}

test("handoff route observes pending rejection and cancels only matching run when durable attach/fail write errors occur", {timeout:20_000}, async t => {
  const dir=mkdtempSync(join(tmpdir(),"uap-handoff-route-failure-"));
  process.env.NODE_ENV="test"; process.env.UAP_STORAGE="memory";
  process.env.UAP_WORKSPACE_ROOT=join(dir,"workspaces"); mkdirSync(process.env.UAP_WORKSPACE_ROOT);
  const { app, store, acpManager, mcpManager }=await import("../server.js");
  const fixture=fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs",import.meta.url));
  const resolver=acpManager as unknown as {profileForProvider(provider:string):ProviderCommand};
  t.mock.method(resolver,"profileForProvider",(provider:string):ProviderCommand=>{
    if(provider!=="gemini")throw new ValidationError("Fixture only");
    return {providerId:"gemini",executable:process.execPath,args:[fixture],installHint:"fixture"};
  });
  const http=createServer(app);http.listen(0,"127.0.0.1");await once(http,"listening");
  const address=http.address();assert.ok(address&&typeof address!=="string");const baseUrl=`http://127.0.0.1:${address.port}`;
  const alice=new LocalRoomClient({baseUrl,auth:{mode:"development",actorId:"route-failure-alice"}}), bob=new LocalRoomClient({baseUrl,auth:{mode:"development",actorId:"route-failure-bob"}});
  try {
    const ws=store.createWorkspace("Local route failure fixture","route-failure-alice");
    const room=store.createRoom(ws.workspaceId,"route-failure-alice","Approved local task");
    store.addWorkspaceMember(ws.workspaceId,"route-failure-alice","route-failure-bob",WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId,"route-failure-alice","route-failure-bob",RoomRole.EDITOR);
    const sender=await alice.startAcpSession(room.roomId,"gemini","Sender fixture");
    const receiver=await bob.startAcpSession(room.roomId,"gemini","Receiver fixture");
    await alice.setMessaging(sender.sessionId,true);await bob.setMessaging(receiver.sessionId,true);
    const body="hold-cancel", offered=await alice.offerHandoff(sender.sessionId,{recipientSessionId:receiver.sessionId,body,idempotencyKey:"route-attach-failure"});
    await bob.decideHandoff(receiver.sessionId,offered.taskId,{decision:"accept"});
    const nonce=randomUUID();
    const promptOriginal=acpManager.prompt.bind(acpManager), cancelOriginal=acpManager.cancelPrompt.bind(acpManager);
    const failOriginal=TaskHandoffQueue.prototype.failExecution;
    let started=0, settled=false, matchingRun="";
    const cancellations: string[]=[];
    t.mock.method(acpManager,"prompt",(...args:Parameters<typeof acpManager.prompt>)=>{
      started++;
      // Real disposable ACP process, with an injected rejected transport result
      // after cancellation; attach failure must not orphan an unhandled promise.
      return promptOriginal(...args).then(()=>{settled=true;throw new Error("synthetic raw provider failure -- do not expose");}, error=>{settled=true;throw error;});
    });
    t.mock.method(acpManager,"cancelPrompt",(...args:Parameters<typeof acpManager.cancelPrompt>)=>{
      cancellations.push(args[2]);return cancelOriginal(...args);
    });
    t.mock.method(TaskHandoffQueue.prototype,"attachPromptRun",function(this:TaskHandoffQueue,...args:Parameters<TaskHandoffQueue["attachPromptRun"]>){
      matchingRun=args[4];throw new Error("synthetic raw attach storage failure -- do not expose");
    });
    t.mock.method(TaskHandoffQueue.prototype,"failExecution",function(this:TaskHandoffQueue,...args:Parameters<TaskHandoffQueue["failExecution"]>){
      failOriginal.apply(this,args);throw new Error("synthetic raw receipt storage failure -- do not expose");
    });
    const route=`${baseUrl}/api/sessions/${receiver.sessionId}/handoffs/${offered.taskId}/execute`, headers={"x-actor-user-id":"route-failure-bob","content-type":"application/json"};
    const response=await fetch(route,{method:"POST",headers,body:JSON.stringify({expectedBody:body,clientRequestId:nonce})});
    assert.equal(response.status,502);
    const payload=await response.text();
    assert.match(payload,/outcome is unverified/i);assert.doesNotMatch(payload,/synthetic raw/);
    assert.ok(matchingRun && cancellations.includes(matchingRun),"active correlated execution must receive best-effort cancellation");
    for(let i=0;i<150 && (!settled||acpManager.activePrompt(receiver.sessionId,"route-failure-bob"));i++)await delay(20);
    assert.equal(settled,true);assert.equal(acpManager.activePrompt(receiver.sessionId,"route-failure-bob"),null);
    const retry=await fetch(route,{method:"POST",headers,body:JSON.stringify({expectedBody:body,clientRequestId:randomUUID()})});
    assert.equal(retry.status,409,"uncertain execution must not replay");assert.equal(started,1);
  } finally {
    await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);await close(http);
    rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
});
