/** Native Windows-only live-root process-tree cleanup fixture.
 * No real accounts/CLI, no external network, no arbitrary PID termination.
 * A synthetic worker has independent stop-file and self-timeout safeguards.
 */
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

if (process.platform !== "win32") {
  console.error("This standalone smoke requires native Windows.");
  process.exit(2);
}

const root=mkdtempSync(join(tmpdir(),"uap-windows-tree-"));
const result={platform:"win32",acp:null,mcp:null,cleanupVerified:false};
let failed=false;
const contexts=[];

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid<=0) return false;
  try { process.kill(pid,0); return true; }
  catch(error) {
    if (error?.code==="ESRCH") return false;
    throw error;
  }
}
function readPid(path) {
  try {
    const pid=Number(readFileSync(path,"utf8"));
    return Number.isSafeInteger(pid)&&pid>0 ? pid : null;
  } catch { return null; }
}
async function until(check,ms) {
  const deadline=Date.now()+ms;
  while(Date.now()<deadline) {
    if(check())return true;
    await delay(25);
  }
  return check();
}
function heartbeatSize(path) {
  try { return statSync(path).size; } catch { return 0; }
}
function makeFixture(kind) {
  const dir=join(root,kind);
  mkdirSync(dir);
  copyFileSync(fileURLToPath(new URL(`../src/tests/fixtures/fake-${kind==="acp"?"acp-agent":"mcp-server"}.mjs`,import.meta.url)),join(dir,"provider.mjs"));
  // Worker has a separate stdio lifecycle and is deliberately not waited by
  // the parent. No arbitrary PID signal is used by the fixture cleanup.
  writeFileSync(join(dir,"worker.mjs"),`
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
const pid=new URL("./worker.pid",import.meta.url);
const heartbeat=new URL("./heartbeat",import.meta.url);
const stop=new URL("./stop-worker",import.meta.url);
writeFileSync(pid,String(process.pid));
const deadline=Date.now()+20000;
const timer=setInterval(()=>{
  if(existsSync(stop)||Date.now()>=deadline){clearInterval(timer);process.exit(0);}
  appendFileSync(heartbeat,"x");
},40);
`);
  writeFileSync(join(dir,"parent.mjs"),`
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
writeFileSync(new URL("./parent.pid",import.meta.url),String(process.pid));
const worker=spawn(process.execPath,[fileURLToPath(new URL("./worker.mjs",import.meta.url))],{
  shell:false,windowsHide:true,stdio:"ignore",detached:false
});
worker.unref();
await import("./provider.mjs");
`);
  const context={
    kind,dir,entry:join(dir,"parent.mjs"),
    parentPid:join(dir,"parent.pid"),workerPid:join(dir,"worker.pid"),heartbeat:join(dir,"heartbeat"),
    stopMarker:join(dir,"stop-worker"),manager:undefined,
  };
  contexts.push(context);
  return context;
}

async function run(kind) {
  const facts={started:false,parentObserved:false,workerObserved:false,heartbeatObserved:false,
    stopReturned:false,parentExited:false,workerExited:false,heartbeatStopped:false,
    stopElapsedMs:null,fixtureCleanupVerified:false,failedStage:null,statusCode:null};
  result[kind]=facts;
  let stage="fixture-setup";
  const context=makeFixture(kind);
  const guardStart=Date.now();
  try {
    const { InMemoryPlatformStore }=await import("../dist/platform/store.js");
    const store=new InMemoryPlatformStore();
    const workspace=store.createWorkspace("Synthetic process tree","owner");
    const room=store.createRoom(workspace.workspaceId,"owner","Fixture");
    stage="start";
    let stop;
    if(kind==="acp"){
      const {ACPPlatformSessionManager}=await import("../dist/adapters/acp.js");
      context.manager=new ACPPlatformSessionManager(store,{
        workspaceRoot:join(context.dir,"workspaces"),startupTimeoutMs:5000,promptTimeoutMs:5000,
        providerCommands:{gemini:{providerId:"gemini",executable:process.execPath,args:[context.entry],installHint:"fixture"}},
      });
      const started=await context.manager.startSession({roomId:room.roomId,actorUserId:"owner",provider:"gemini",label:"Synthetic process tree"});
      assert.equal(started.session.status,"ready");
      stop=async()=>{
        const stopped=await context.manager.stopSession(started.session.sessionId,"owner");
        assert.equal(stopped.status,"stopped");
        assert.deepEqual(context.manager.managedSessionIds("owner"),[]);
      };
    }else{
      const {McpPlatformManager}=await import("../dist/adapters/mcp-stdio.js");
      context.manager=new McpPlatformManager(store,{workspaceRoot:join(context.dir,"workspaces")});
      const started=await context.manager.registerServer(room.roomId,"owner",{name:"Synthetic process tree",command:process.execPath,args:[context.entry]});
      assert.equal(started.state,"connected");
      stop=async()=>{
        await context.manager.removeServer(room.roomId,started.serverId,"owner");
        assert.deepEqual(context.manager.listServers(room.roomId,"owner"),[]);
      };
    }
    facts.started=true;
    stage="witness";
    assert.ok(await until(()=>readPid(context.parentPid)&&readPid(context.workerPid)&&heartbeatSize(context.heartbeat)>1,2500));
    const parent=readPid(context.parentPid),worker=readPid(context.workerPid);
    facts.parentObserved=alive(parent);
    facts.workerObserved=alive(worker);
    const before=heartbeatSize(context.heartbeat);
    facts.heartbeatObserved=await until(()=>heartbeatSize(context.heartbeat)>before,1000);
    assert.ok(facts.parentObserved&&facts.workerObserved&&facts.heartbeatObserved&&parent!==worker);
    stage="stop";
    const stopStarted=Date.now();
    await stop();
    facts.stopReturned=true;
    facts.stopElapsedMs=Date.now()-stopStarted;
    stage="exit-witness";
    facts.parentExited=await until(()=>!alive(parent),2000);
    facts.workerExited=await until(()=>!alive(worker),2000);
    const stoppedHeartbeat=heartbeatSize(context.heartbeat);
    await delay(200);
    facts.heartbeatStopped=heartbeatSize(context.heartbeat)===stoppedHeartbeat;
    // Independent safety timer may not count as observed tree termination.
    assert.ok(Date.now()-guardStart<15000&&facts.parentExited&&facts.workerExited&&facts.heartbeatStopped);
  }catch(error){
    failed=true;
    facts.failedStage=stage;
    if (Number.isSafeInteger(error?.statusCode)) facts.statusCode=error.statusCode;
  }finally{
    try{
      writeFileSync(context.stopMarker,"cleanup");
      if(context.manager)await context.manager.stopAll();
      // Let a worker that is still starting see its stop-file before reading
      // the witness files and removing the fixture directory.
      await delay(200);
      // Check only PIDs written by our own unique synthetic fixture.
      const parent=readPid(context.parentPid),worker=readPid(context.workerPid);
      facts.fixtureCleanupVerified=await until(()=>!alive(parent)&&!alive(worker),3000);
      if(!facts.fixtureCleanupVerified)failed=true;
    }catch{
      failed=true;
      facts.failedStage??="cleanup";
    }
  }
}
try {
  const allowed=new Set(["SYSTEMROOT","WINDIR","COMSPEC","SYSTEMDRIVE"]);
  for(const key of Object.keys(process.env))if(!allowed.has(key.toUpperCase()))delete process.env[key];
  const sys=process.env.SystemRoot??process.env.WINDIR;
  assert.ok(sys&&isAbsolute(sys));
  process.env.ComSpec=process.env.ComSpec||join(sys,"System32","cmd.exe");
  process.env.PATH=[dirname(process.execPath),join(sys,"System32")].join(delimiter);
  process.env.PATHEXT=".EXE;.CMD";
  const home=join(root,"home");mkdirSync(home);
  for(const key of ["USERPROFILE","HOME","APPDATA","LOCALAPPDATA","TEMP","TMP","TMPDIR"])process.env[key]=home;
  assert.ok(!/[%!\r\n"]/u.test(process.execPath)&&!/[%!\r\n"]/u.test(root));
  await run("acp");
  await run("mcp");
} catch {
  failed=true;
} finally {
  // Do not delete the stop-file while a failed fixture may still be alive.
  // Its independent deadline is a final safety net, not a test success.
  if(contexts.every(context=>!alive(readPid(context.parentPid))&&!alive(readPid(context.workerPid)))) {
    try {rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});result.cleanupVerified=true;}
    catch{failed=true;}
  } else failed=true;
}
console.log(JSON.stringify(result));
if(failed)process.exitCode=1;
else console.log("PASS native Windows synthetic ACP/MCP live-root process tree cleanup");
