/** Explicit Linux-only offline ACP initialize probe. Never loaded into runtime HTTP.
 * Trusted executable ONLY; namespace is not a filesystem sandbox. */
import {spawn,spawnSync} from "node:child_process";
import {accessSync,constants,lstatSync,realpathSync,mkdtempSync,mkdirSync,rmSync,chmodSync} from "node:fs";
import {dirname,isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";

const NAMESPACE="/usr/bin/unshare";
const NS_ARGS=Object.freeze(["--user","--map-current-user","--net","--pid","--fork","--kill-child=SIGKILL"]);
const providers=new Set(["codex","claude","gemini"]);
const usage="Kullanım: npm run build\nnode scripts/acp-initialize-probe.mjs --trusted-local-executable --offline-namespace --provider codex --executable /abs/codex-acp --codex-path /abs/codex [--timeout-ms 5000]\nYalnız Linux; güvendiğiniz mevcut yerel komut, boş profil, ağ/PID namespace. Hesap, session veya prompt kontrolü değildir.";
const unsafe=/[\u0000-\u001f\u007f]/u;
function executable(raw){
  if(typeof raw!=="string"||raw.length>4096||unsafe.test(raw)||!isAbsolute(raw)||raw.startsWith("//")||
     raw.split("/").some(part=>part==="."||part===".."))throw Error();
  const file=realpathSync(raw);
  if(!isAbsolute(file)||!lstatSync(file).isFile())throw Error();
  accessSync(file,constants.X_OK);
  return file;
}
function options(args){
  const flags=new Set(),fields=new Map();
  for(let i=0;i<args.length;i++){
    const arg=args[i];
    if(arg==="--trusted-local-executable"||arg==="--offline-namespace"){
      if(flags.has(arg))return null;flags.add(arg);continue;
    }
    if(!["--provider","--executable","--codex-path","--timeout-ms"].includes(arg)||fields.has(arg)||i+1>=args.length)return null;
    fields.set(arg,args[++i]);
  }
  const providerId=fields.get("--provider"),command=fields.get("--executable"),codexPath=fields.get("--codex-path");
  const rawTimeout=fields.get("--timeout-ms")??"5000";
  if(flags.size!==2||!providers.has(providerId)||typeof command!=="string"||
     (providerId==="codex"?typeof codexPath!=="string":codexPath!==undefined)||
     !/^\d{3,5}$/.test(rawTimeout))return null;
  const timeoutMs=Number(rawTimeout);
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>15000)return null;
  return {providerId,command,codexPath,timeoutMs};
}
function report(providerId,status,namespacePreflightPassed=false){
  return {schemaVersion:1,providerId,source:"offline_initialize_only",status,
    protocolVersion:status==="protocol_v1"?1:null,offlineNamespacePreflightPassed:namespacePreflightPassed,
    authenticationChecked:false,accountReadinessChecked:false,sessionRequestSent:false,promptRequestSent:false};
}
function profile(root,command,codexPath){
  const home=join(root,"home"),work=join(root,"work"),temp=join(root,"tmp"),
    codex=join(root,"codex"),claude=join(root,"claude"),gemini=join(root,"gemini"),
    config=join(root,"config"),cache=join(root,"cache"),data=join(root,"data"),state=join(root,"state");
  for(const dir of [home,work,temp,codex,claude,gemini,config,cache,data,state])mkdirSync(dir,{mode:0o700});
  // Do not inherit HOME/PATH/auth/proxies/token, config or environment overrides.
  // Node and verified explicit executable directories are trusted local inputs.
  const path=[dirname(realpathSync(process.execPath)),dirname(command),"/usr/bin","/bin"];
  if(path.some(entry=>entry.includes(":")||unsafe.test(entry)))throw Error();
  const env={PATH:[...new Set(path)].join(":"),HOME:home,USERPROFILE:home,
    XDG_CONFIG_HOME:config,XDG_CACHE_HOME:cache,XDG_DATA_HOME:data,XDG_STATE_HOME:state,
    CODEX_HOME:codex,CLAUDE_CONFIG_DIR:claude,GEMINI_CLI_HOME:gemini,CLOUDSDK_CONFIG:config,
    APPDATA:config,LOCALAPPDATA:data,TMPDIR:temp,TMP:temp,TEMP:temp,
    LANG:"C.UTF-8",LC_ALL:"C.UTF-8",TERM:"dumb",NO_COLOR:"1",NO_BROWSER:"1",
    GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",
    ...(codexPath?{CODEX_PATH:codexPath}:{})};
  return {cwd:work,env};
}
async function runProbe(input){
  if(process.platform!=="linux")return report(input.providerId,"isolation_unavailable");
  let root,status="launch_failed",namespacePreflightPassed=false,wrapper,wrapperClosed=false,interrupted=false;
  const interrupt=()=>{
    interrupted=true;
    try{wrapper?.kill("SIGKILL");}catch{/* cleanup confirmation below */}
  };
  try{
    // Explicit trust is a prerequisite. This resolves metadata, no PATH scan
    // or package install; user must trust symlink target and dependencies.
    const command=executable(input.command),codexPath=input.codexPath===undefined?undefined:executable(input.codexPath);
    let namespace;
    try{namespace=executable(NAMESPACE);}catch{return report(input.providerId,"isolation_unavailable");}
    root=mkdtempSync("/tmp/uap-acp-initialize-probe-");chmodSync(root,0o700);
    const clean=profile(root,command,codexPath);
    // Fail before launching the provider if the exact required network/PID
    // namespace cannot be created. Never fall back to an ordinary process.
    const preflight=spawnSync(namespace,[...NS_ARGS,"/bin/true"],{...clean,stdio:"ignore",timeout:3000,shell:false});
    if(preflight.status!==0||preflight.error||preflight.signal!==null)status="isolation_unavailable";
    else{
      // Import only after successful explicit local preflight; no runtime
      // server, provider manager, room records or account API is created.
      const {getProviderCommand,probeAcpInitializeChild}=await import("../dist/adapters/acp.js");
      const fixed=getProviderCommand(input.providerId);
      namespacePreflightPassed=true;
      process.once("SIGINT",interrupt);process.once("SIGTERM",interrupt);
      wrapper=spawn(namespace,[...NS_ARGS,command,...fixed.args],{...clean,stdio:["pipe","pipe","pipe"],shell:false,windowsHide:true});
      wrapper.once("close",()=>{wrapperClosed=true;});
      status=await probeAcpInitializeChild(wrapper,input.timeoutMs);
    }
  }catch{status="launch_failed";}
  finally{
    process.removeListener("SIGINT",interrupt);process.removeListener("SIGTERM",interrupt);
    // Even an unexpected helper exception must retire the namespace wrapper.
    // PID 1 of the inner namespace dies with it; the kernel stops descendants.
    if(wrapper&&!wrapperClosed){
      try{wrapper.kill("SIGKILL");}catch{}
      await new Promise(resolve=>{
        const finish=()=>{clearTimeout(timer);wrapper.removeListener("close",finish);resolve();};
        const timer=setTimeout(finish,2000);wrapper.once("close",finish);
        if(wrapperClosed)finish();
      });
      if(!wrapperClosed)status="cleanup_unconfirmed";
    }
    if(interrupted&&status==="protocol_v1")status="launch_failed";
    if(root!==undefined){
      try{rmSync(root,{recursive:true,force:true,maxRetries:2,retryDelay:50});}
      catch{status="cleanup_unconfirmed";}
    }
  }
  return report(input.providerId,status,namespacePreflightPassed);
}
export async function main(args){
  if(args.length===1&&args[0]==="--help"){console.log(usage);return 0;}
  const input=options(args);
  if(!input){console.error(usage);return 2;}
  const result=await runProbe(input);
  console.log(JSON.stringify(result));
  return result.status==="protocol_v1"?0:1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)process.exitCode=await main(process.argv.slice(2));
