/** Local-only TLS TURN test fixture. Starts a private, loopback-bound coturn
 * process with a self-signed short-lived certificate trusted ONLY by a
 * disposable browser NSS database. No trust bypass, real credential, public
 * listener, deployment, or persistent profile. Requires trusted installed
 * openssl, certutil, coturn (absolute path) and Linux. */
import assert from "node:assert/strict";
import {spawn,execFileSync} from "node:child_process";
import {mkdtemp,mkdir,rm,writeFile} from "node:fs/promises";
import {isAbsolute,join} from "node:path";
import {tmpdir} from "node:os";
import {randomBytes,randomInt} from "node:crypto";
import {createServer} from "node:net";
import {relayOnlyRtcConfig} from "../dist/collaboration/peer-ice-config.js";

async function freePort(){
 const server=createServer();
 await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
 const port=server.address().port;
 await new Promise(resolve=>server.close(resolve));
 return port;
}
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export async function createLocalTurnFixture(){
 const binary=process.env.UAP_TURN_SERVER;
 const libs=process.env.UAP_TURN_LIBRARY_PATH;
 if(process.platform!=="linux"||process.env.UAP_RTC_LOOPBACK!=="1"||!binary||!isAbsolute(binary)||(libs&&!isAbsolute(libs))){
  throw Error("Local TURN test requires Linux, explicit loopback opt-in and trusted absolute coturn path.");
 }
 const dir=await mkdtemp(join(tmpdir(),"uap-local-turn-"));
 const home=join(dir,"browser"),nss=join(home,".pki/nssdb");
 const cert=join(dir,"cert.pem"),key=join(dir,"key.pem");
 let processHandle,exited=false;
 const dispose=async()=>{
  if(processHandle&&!exited){
   processHandle.kill("SIGTERM");
   for(let i=0;i<20&&!exited;i++)await wait(50);
   if(!exited){processHandle.kill("SIGKILL");for(let i=0;i<20&&!exited;i++)await wait(50);}
   assert.equal(exited,true,"Local TURN process cleanup could not be verified");
  }
  await rm(dir,{recursive:true,force:true});
 };
 try {
  await mkdir(nss,{recursive:true,mode:0o700});
  execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-noenc","-days","1",
   "-keyout",key,"-out",cert,"-subj","/CN=localhost","-addext","subjectAltName=DNS:localhost,IP:127.0.0.1"],{stdio:"ignore"});
  execFileSync("certutil",["-N","-d","sql:"+nss,"--empty-password"],{stdio:"ignore"});
  execFileSync("certutil",["-A","-d","sql:"+nss,"-n","local-turn-fixture","-t","C,,","-i",cert],{stdio:"ignore"});
  const tlsPort=await freePort(),plainPort=await freePort();
  if(tlsPort===plainPort)throw Error("TURN fixture port collision; retry.");
  const minPort=randomInt(40000,59000),maxPort=minPort+31;
  if([tlsPort,plainPort].some(port=>port>=minPort&&port<=maxPort))throw Error("TURN fixture port collision; retry.");
  const username="local-fixture",credential=randomBytes(24).toString("hex");
  const config=join(dir,"turn.conf");
  // Keep ephemeral credentials out of command-line and published logs.
  await writeFile(config,[
   "listening-ip=127.0.0.1","relay-ip=127.0.0.1",`listening-port=${plainPort}`,`tls-listening-port=${tlsPort}`,
   `min-port=${minPort}`,`max-port=${maxPort}`,`cert=${cert}`,`pkey=${key}`,
   "allow-loopback-peers","allowed-peer-ip=127.0.0.1","denied-peer-ip=0.0.0.0-255.255.255.255",
   "no-multicast-peers","no-cli","no-dtls","no-udp","no-tcp","no-tcp-relay","relay-threads=1",
   "no-tlsv1","no-tlsv1_1","realm=local.test","lt-cred-mech",`user=${username}:${credential}`,
   `userdb=${join(dir,"turn.sqlite")}`,`pidfile=${join(dir,"turn.pid")}`,"log-file=stdout","",
  ].join("\n"),{mode:0o600});
  processHandle=spawn(binary,["-c",config],{
   env:{PATH:process.env.PATH,HOME:home,...(libs?{LD_LIBRARY_PATH:libs}:{})},stdio:"ignore",
  });
  processHandle.once("exit",()=>{exited=true;});
  processHandle.once("error",()=>{exited=true;});
  let verified=false;
  for(let i=0;i<30&&!exited;i++){
   try {
    const log=execFileSync("openssl",["s_client","-connect","127.0.0.1:"+tlsPort,"-CAfile",cert,"-verify_return_error","-verify_ip","127.0.0.1"],
     {input:"",encoding:"utf8",timeout:1000,stdio:["pipe","pipe","pipe"]});
    if(log.includes("Verification: OK")||log.includes("Verify return code: 0 (ok)")){verified=true;break;}
   }catch{}
   await wait(100);
  }
  assert.equal(verified,true,"Local TURN TLS certificate/IP validation failed");
  console.log("PASS local TURN TLS certificate validated against ephemeral certificate and loopback IP; no trust bypass");
  const url="turns:127.0.0.1:"+tlsPort+"?transport=tcp";
  const relay={url,username,credential,expiresAt:Date.now()+5*60_000};
  return {home,relay,rtcConfig:relayOnlyRtcConfig([relay]),privateValues:[username,credential,url],dispose};
 } catch(error){await dispose();throw error;}
}
