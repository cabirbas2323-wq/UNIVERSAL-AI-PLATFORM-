/** Real local runtime readiness + inert command recorder. Never launches a browser. */
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { spawnSync, spawn } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { launchConfiguration, localBrowserHandoff, watchLocalBrowserReady } from "./launch-local.mjs";

const ready=channel("uap.local-runtime.listening.v1");
const config=launchConfiguration(["--dev","--memory","--port","0","--open-browser"],{});
assert.equal(config.openBrowser,true);assert.equal(config.port,"0");
assert.equal(launchConfiguration(["--dev"],{}).openBrowser,undefined);
assert.throws(()=>launchConfiguration(["--dev","--open-browser","--open-browser"],{}));
const secret="fixture-auth-token-never-transferred";
const env={DISPLAY:":99",HOME:"/fixture-home",WAYLAND_DISPLAY:"fixture-wayland",PATH:"/malicious-path",
  UAP_LOCAL_AUTH_JSON:secret,UAP_WORKSPACE_ROOT:secret,OPENAI_API_KEY:secret,ANTHROPIC_API_KEY:secret,BROWSER:secret,NODE_OPTIONS:secret,LD_PRELOAD:secret};
const sample="http://127.0.0.1:34567/";
for(const bad of ["https://127.0.0.1:34567/","http://localhost:34567/","http://[::1]:34567/",
 "http://127.0.0.1:0/","http://127.0.0.1:65536/","http://127.0.0.1:034567/","http://127.0.0.1:34567/?token="+secret,
 "http://127.0.0.1:34567/#fragment","http://evil.invalid:34567/","http://127.0.0.1:34567/path","http://127.0.0.1:34567/\n"])
 assert.equal(localBrowserHandoff("linux",env,true,bad),null);
assert.equal(localBrowserHandoff("linux",{},true,sample),null);
assert.equal(localBrowserHandoff("linux",env,false,sample),null);
assert.equal(localBrowserHandoff("unsupported",env,true,sample),null);
assert.equal(localBrowserHandoff("darwin",env,true,sample).executable,"/usr/bin/open");
assert.equal(localBrowserHandoff("win32",{SystemRoot:"C:\\Windows"},true,sample).executable,"C:\\Windows\\explorer.exe");
for(const root of ["relative","\\\\network\\Windows","C:\\Windows\\..\\other","C:\\Windows:alternate","C:\\Windows\u0000"])
 assert.equal(localBrowserHandoff("win32",{SystemRoot:root},true,sample),null);
const spec=localBrowserHandoff("linux",env,true,sample);
assert.equal(spec.executable,"/usr/bin/xdg-open");
assert.deepEqual(spec.args,[sample]);assert.equal(spec.env.PATH,"/usr/bin:/bin");
assert.equal(JSON.stringify(spec).includes(secret),false);

function recorder(overrides={}){
 const calls=[],reports=[],children=[];
 const cancel=watchLocalBrowserReady(overrides.config??config,{
  platform:"linux",env,tty:true,resolveExecutable:exe=>exe,report:line=>reports.push(line),
  spawnProcess:(exe,args,options)=>{
   const child=new EventEmitter();child.unref=()=>{child.unreferenced=true;};child.kill=()=>{throw Error("must never own or kill the browser");};
   calls.push({exe,args,options});children.push(child);return child;
  },...overrides
 });
 return {calls,reports,children,cancel};
}
async function testServer(){
 const server=createServer((_q,r)=>r.end("local-only"));server.listen(0,"127.0.0.1");await once(server,"listening");return server;
}
const server=await testServer();
try{
 const baseline=recorder({config:{...config,openBrowser:undefined}});
 const check=recorder({config:{...config,check:true}});
 const headless=recorder({env:{}});
 const redirected=recorder({tty:false});
 const ipv6=recorder({config:{...config,host:"::1"}});
 const chosen=recorder();const wrongPort=recorder({config:{...config,port:server.address().port===3000?"3001":"3000"}});
 const missing=recorder({resolveExecutable:()=>{throw Error(secret);}});
 assert.equal(chosen.calls.length,0);
 ready.publish({server:{listening:true,address:()=>({address:"127.0.0.1",port:1234})}});
 assert.equal(chosen.calls.length,0,"fake shape cannot publish a ready server");
 ready.publish({server});
 ready.publish({server});
 assert.equal(chosen.calls.length,1,"one launch for repeated readiness");
 assert.deepEqual(chosen.calls[0].args,["http://127.0.0.1:"+server.address().port+"/"]);
 assert.equal(chosen.calls[0].options.shell,false);assert.equal(chosen.calls[0].options.stdio,"ignore");
 assert.equal(JSON.stringify(chosen.calls).includes(secret),false);
 assert.equal(chosen.children[0].unreferenced,true);
 chosen.children[0].emit("spawn");
 chosen.children[0].emit("error",Error(secret));
 chosen.children[0].emit("exit",1,null);
 assert.equal(chosen.reports.length,2,"one request report and one failure fallback, no retry");
 assert.equal(chosen.reports.join().includes(secret),false);
 for(const r of [baseline,check,headless,redirected,ipv6,wrongPort,missing])assert.equal(r.calls.length,0);
 assert.equal(baseline.reports.length+check.reports.length,0);
 for(const r of [headless,redirected,ipv6,wrongPort,missing])assert.equal(r.reports.length,1);
}finally{await new Promise(r=>server.close(r));}
const closed=recorder();ready.publish({server});assert.equal(closed.calls.length,0);assert.equal(closed.reports.length,1);
const cancelled=recorder();cancelled.cancel();ready.publish({server});assert.equal(cancelled.calls.length,0);

// Real compiled UAP server publishes diagnostics readiness. At the point of
// handoff, the address is already listening and responds through localhost.
process.env.NODE_ENV="test";process.env.HOST="127.0.0.1";process.env.PORT="0";process.env.UAP_STORAGE="memory";
delete process.env.UAP_LOCAL_AUTH_JSON;process.env.UAP_ENABLE_INSECURE_DEV_AUTH="true";
const {startServer}=await import("../dist/server.js");
const real=recorder();const actual=startServer();
try{
 await once(actual,"listening");
 assert.equal(real.calls.length,1);
 const url=real.calls[0].args[0];
 assert.equal(url,"http://127.0.0.1:"+actual.address().port+"/");
 const response=await fetch(url,{signal:AbortSignal.timeout(5000)});
 assert.equal(response.status,200);assert.match(await response.text(),/Universal AI Platform/i);
}finally{actual.closeAllConnections();await new Promise(r=>actual.close(r));real.cancel();}

const entry=fileURLToPath(new URL("./launch-local.mjs",import.meta.url));
const cliEnv={PATH:process.env.PATH,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,
 SystemRoot:process.env.SystemRoot,TMPDIR:process.env.TMPDIR,TEMP:process.env.TEMP,TMP:process.env.TMP,
 NODE_ENV:"development",HOST:"127.0.0.1",PORT:"0",DISPLAY:":99"};
const check=spawnSync(process.execPath,[entry,"--dev","--memory","--open-browser","--check"],{env:cliEnv,encoding:"utf8",timeout:10_000});
assert.equal(check.status,0);assert.ok(!check.stdout.includes("Sistem tarayıcısına")&&!check.stdout.includes("listening on"));
const child=spawn(process.execPath,[entry,"--dev","--memory","--open-browser"],{env:cliEnv,stdio:["ignore","pipe","pipe"],shell:false});
let output="";child.stdout.on("data",d=>output+=String(d));child.stderr.on("data",d=>output+=String(d));
const done=once(child,"exit");
try {
 const until=Date.now()+10_000;
 while(Date.now()<until&&!/listening on http:\/\/127\.0\.0\.1:[1-9][0-9]*/.test(output)){
  if(child.exitCode!==null)break;await new Promise(r=>setTimeout(r,40));
 }
 assert.match(output,/listening on http:\/\/127\.0\.0\.1:[1-9][0-9]*/);
 assert.match(output,/Tarayıcı otomatik açılamadı veya doğrulanamadı/);
 assert.ok(!output.includes("Sistem tarayıcısına"));
}finally{child.kill("SIGTERM");const fallback=setTimeout(()=>child.kill("SIGKILL"),5000);try{assert.deepEqual(await done,[0,null]);}finally{clearTimeout(fallback);}}
console.log("PASS strict literal bound loopback URL, OS command and env projection, no default/check/headless spawn, one-shot real UAP readiness, inert recorder, no browser ownership, fixed errors and actual redirected CLI fallback/shutdown");
