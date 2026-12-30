import assert from "node:assert/strict";
import {spawn,type ChildProcess} from "node:child_process";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {mkdtempSync,rmSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {test} from "node:test";
import {LocalRoomClient} from "../sdk/index.js";
import {localBearerFingerprint} from "../platform/local-identity.js";

test("verified configuration recovery observes exact persisted record after real local SQLite restart",async()=>{
  const directory=mkdtempSync(join(tmpdir(),"uap-verified-config-"));
  mkdirSync(join(directory,"workspaces"));
  const token=randomBytes(32).toString("base64url"),actorId="fixture-recovery-owner";
  const entry=fileURLToPath(new URL("./fixtures/verified-create-runtime.mjs",import.meta.url));
  const env={PATH:process.env.PATH,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,
    TMPDIR:process.env.TMPDIR,TEMP:process.env.TEMP,TMP:process.env.TMP,SystemRoot:process.env.SystemRoot,
    NODE_ENV:"development",HOST:"127.0.0.1",PORT:"0",UAP_DB_PATH:join(directory,"fixture.sqlite"),
    UAP_WORKSPACE_ROOT:join(directory,"workspaces"),UAP_LOCAL_AUTH_JSON:JSON.stringify([{actorId,sha256:localBearerFingerprint(token)}])};
  let child:ChildProcess|undefined,done:Promise<unknown>|undefined;
  async function start(){
    child=spawn(process.execPath,["--import","tsx",entry],{env,stdio:["ignore","pipe","pipe","ipc"]});
    done=once(child,"exit");
    let output="";child.stdout!.on("data",chunk=>output+=String(chunk));child.stderr!.resume();
    const deadline=Date.now()+15000;
    while(Date.now()<deadline){
      const port=/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output)?.[1];
      if(port)return new LocalRoomClient({baseUrl:"http://127.0.0.1:"+port,auth:{mode:"bearer",token}});
      if(child.exitCode!==null||child.signalCode!==null)break;
      await delay(25);
    }
    throw Error("SQLite fixture startup failed");
  }
  async function stop(){
    if(!child||!done)return;
    if(child.exitCode===null&&child.signalCode===null){
      if(child.connected)child.send({kind:"shutdown"});
      let timer:NodeJS.Timeout|undefined;
      try{const ended=await Promise.race([done.then(()=>true),new Promise<boolean>(r=>{timer=setTimeout(()=>r(false),10000)})]);
        if(!ended){child.kill("SIGKILL");await done;throw Error("SQLite fixture shutdown timed out");}
      }finally{if(timer)clearTimeout(timer);}
    }
    assert.equal(child.exitCode,0);child=undefined;done=undefined;
  }
  try{
    let client=await start();
    const ws=await client.createWorkspace("Fixture workspace"),room=await client.createRoom(ws.workspaceId,"Fixture room");
    const input={workspaceId:ws.workspaceId,roomId:room.roomId,sessionId:"exact-persisted-fixture",provider:"gemini",label:"Local configuration"};
    assert.equal((await client.createSessionConfigurationVerified(input)).status,"verified");
    await stop();client=await start();
    const observed=await client.recoverSessionConfiguration(input);
    assert.deepEqual(observed,{status:"observed",sessionId:input.sessionId,roomId:input.roomId,
      configuration:{sessionId:input.sessionId,roomId:input.roomId,provider:"gemini",label:"Local configuration",status:"created"}});
    assert.equal((await client.recoverSessionConfiguration({...input,sessionId:"missing-fixture"})).status,"unknown");
    await assert.rejects(client.createSessionConfigurationVerified(input),{code:"http",status:409});
    assert.equal((await client.listRoomSessions(room.roomId)).length,1);
    await stop();
  }finally{if(child&&done){try{await stop()}catch{child.kill("SIGKILL");await done;}}rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});
