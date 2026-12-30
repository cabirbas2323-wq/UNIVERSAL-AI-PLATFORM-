/** Explicit Linux namespace probe fixture. No real provider/account or external
 * network. Synthetic trusted executables, temporary markers and own loopback. */
import assert from "node:assert/strict";
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {once} from "node:events";
assert.equal(process.env.UAP_ACP_INIT_PROBE_FIXTURE,"1");
assert.equal(process.platform,"linux");
const root=mkdtempSync(join(tmpdir(),"uap-init-probe-fixture-"));
const cli=fileURLToPath(new URL("./acp-initialize-probe.mjs",import.meta.url));
const privateToken="PRIVATE-FIXTURE-AUTH-NEVER-INHERIT";
const originalHome=join(root,"original-home"); // not passed through to provider
const {readlinkSync}=await import("node:fs");
const outerNetwork=readlinkSync("/proc/self/ns/net"),outerPid=readlinkSync("/proc/self/ns/pid");
let connections=0;
const server=createServer(socket=>{connections++;socket.destroy();});
await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
const port=server.address().port;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function run(command,timeout=1000,interrupt=false){
  const args=[cli,"--trusted-local-executable","--offline-namespace","--provider","codex","--executable",command,"--codex-path","/bin/true","--timeout-ms",String(timeout)];
  const child=spawn(process.execPath,args,{cwd:root,env:{...process.env,HOME:originalHome,CODEX_HOME:originalHome,
    OPENAI_API_KEY:privateToken,CODEX_API_KEY:privateToken,ANTHROPIC_API_KEY:privateToken,HTTPS_PROXY:privateToken},stdio:["ignore","pipe","pipe"]});
  let out="",err="";child.stdout.on("data",data=>out+=data);child.stderr.on("data",data=>err+=data);
  const closed=once(child,"close");
  if(interrupt){
    for(let attempt=0;attempt<60&&!existsSync(heartbeat);attempt++)await wait(50);
    assert.ok(existsSync(heartbeat),"synthetic descendant must start before interrupt");
    child.kill("SIGTERM");
  }
  const [code]=await closed;
  assert.doesNotMatch(out+err,new RegExp("PRIVATE-FIXTURE|"+root.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"|"+originalHome.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")));
  const result=JSON.parse(out);assert.equal(result.authenticationChecked,false);assert.equal(result.sessionRequestSent,false);assert.equal(result.promptRequestSent,false);
  assert.equal(result.accountReadinessChecked,false);assert.equal(result.offlineNamespacePreflightPassed,true);
  assert.equal(code,result.status==="protocol_v1"?0:1);
  if(existsSync(profileMarker))assert.equal(existsSync(readFileSync(profileMarker,"utf8")),false,"disposable profile must be removed");
  return result;
}
function script(name,code){
  const file=join(root,name);
  writeFileSync(file,"#!/usr/bin/env node\n"+code,{mode:0o700});return file;
}
const methods=join(root,"methods.txt"),heartbeat=join(root,"heartbeat.txt"),profileMarker=join(root,"profile.txt");
const common=`
const fs=require("node:fs"),net=require("node:net"),rl=require("node:readline").createInterface({input:process.stdin});
const assert=require("node:assert/strict");
assert.equal(process.pid,1);
assert.notEqual(fs.readlinkSync("/proc/self/ns/net"),${JSON.stringify(outerNetwork)});
assert.notEqual(fs.readlinkSync("/proc/self/ns/pid"),${JSON.stringify(outerPid)});
assert.notEqual(process.env.HOME,${JSON.stringify(originalHome)});
assert.ok(process.env.HOME.includes("uap-acp-initialize-probe-"));
assert.deepEqual(fs.readdirSync(process.env.HOME),[]);
assert.deepEqual(fs.readdirSync(process.env.CODEX_HOME),[]);
assert.deepEqual(fs.readdirSync(process.cwd()),[]);
assert.notEqual(process.env.CODEX_HOME,${JSON.stringify(originalHome)});
fs.writeFileSync(${JSON.stringify(profileMarker)},process.env.HOME);
const interfaces=fs.readFileSync("/proc/net/dev","utf8").split("\\n").slice(2).map(line=>line.split(":")[0].trim()).filter(Boolean);
assert.ok(interfaces.every(name=>name==="lo"));
for(const key of ["OPENAI_API_KEY","CODEX_API_KEY","ANTHROPIC_API_KEY","HTTPS_PROXY"])assert.equal(process.env[key],undefined);
assert.ok(!fs.readFileSync("/proc/net/route","utf8").split("\\n").slice(1).some(line=>/^\\S+\\s+00000000\\s+/.test(line)));
rl.on("line",async line=>{
 const req=JSON.parse(line);
 fs.appendFileSync(${JSON.stringify(methods)},req.method+"\\n");
 assert.equal(req.method,"initialize");assert.equal(req.params.protocolVersion,1);
`;
const ok=script("fixture-success",common+`
 const accessible=await new Promise(resolve=>{const s=net.connect(${port},"127.0.0.1");
   s.once("connect",()=>{s.destroy();resolve(true)});s.once("error",()=>resolve(false));s.setTimeout(200,()=>{s.destroy();resolve(false)});});
 assert.equal(accessible,false);
 process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:req.id,result:{protocolVersion:1,agentInfo:{name:"PRIVATE-FIXTURE-RESPONSE"}}})+"\\n");
});
`);
const unexpected=script("fixture-unexpected",common+`
 process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:99,method:"fs/read_text_file",params:{path:"PRIVATE-FIXTURE"}})+"\\n");
});
`);
const timeout=script("fixture-timeout",common+`
 // Detached descendant deliberately ignores stdin and continues writing a
 // test-owned marker outside the disposable HOME. PID namespace must kill it.
 const {spawn}=require("node:child_process");
 const desc=spawn(process.execPath,["-e",${JSON.stringify("const fs=require('fs');setInterval(()=>fs.writeFileSync("+JSON.stringify(heartbeat)+",String(Date.now())),40)") }],{detached:true,stdio:"ignore"});
 desc.unref();setInterval(()=>{},1000);
});
`);
try{
  const success=await run(ok);assert.equal(success.status,"protocol_v1");
  assert.equal(connections,0);assert.deepEqual(readFileSync(methods,"utf8").trim().split("\n"),["initialize"]);
  const failure=await run(unexpected);assert.equal(failure.status,"protocol_invalid");
  const timed=await run(timeout,700);assert.equal(timed.status,"timeout");
  assert.ok(existsSync(heartbeat));const before=readFileSync(heartbeat,"utf8");await wait(450);
  assert.equal(readFileSync(heartbeat,"utf8"),before,"detached descendant must not continue running");
  rmSync(heartbeat);
  const interrupted=await run(timeout,5000,true);assert.equal(interrupted.status,"launch_failed");
  const interruptedBefore=readFileSync(heartbeat,"utf8");await wait(450);
  assert.equal(readFileSync(heartbeat,"utf8"),interruptedBefore,"interrupted probe descendant must stop");
  assert.deepEqual(readFileSync(methods,"utf8").trim().split("\n"),["initialize","initialize","initialize","initialize"]);
  console.log(JSON.stringify({passed:true,realLinuxNetworkPidNamespace:true,hostLoopbackUnavailable:true,noDefaultRoute:true,onlyLoopbackInterfaces:true,
    actualSyntheticInitializeOnly:true,environmentCredentialExcluded:true,emptyHome:true,disposableProfileRemoved:true,
    unsolicitedRpcRejected:true,timeout:true,detachedDescendantStopped:true,interruptCleanup:true,exactInitializeRequests:4,noSessionOrPrompt:true}));
}finally{
  server.close();rmSync(root,{recursive:true,force:true});
}
