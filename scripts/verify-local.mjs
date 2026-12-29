/** Explicit local fixture suite; never invokes real AI accounts, deployment,
 * public websites, or browser profiles. Optional fixtures require separately
 * installed trusted tools; the runner does not download anything. */
import {spawnSync} from "node:child_process";
import {isAbsolute} from "node:path";
import {fileURLToPath} from "node:url";
import {existsSync} from "node:fs";
const args=process.argv.slice(2);
if (process.platform!=="linux" || (args.length && (args.length!==1 || args[0]!=="--extended"))) {
  console.error("Usage on Linux/WSL: node scripts/verify-local.mjs [--extended]"); process.exit(2);
}
const root=fileURLToPath(new URL("../",import.meta.url));
const extended=args[0]==="--extended";
const env={...process.env};
// Do not inherit optional remote deployments or existing user credentials
// into the exercise. Fixture scripts use ephemeral stores and fake providers.
delete env.UAP_LOCAL_AUTH_JSON;
delete env.UAP_RTC_LOOPBACK;
delete env.UAP_LOCAL_WORKER;
delete env.UAP_LOCAL_TURN;
if(extended){
  for(const key of ["PLAYWRIGHT_MODULE","CHROMIUM_EXECUTABLE_PATH","PNGJS_MODULE","MINIFLARE_MODULE"]){
    if(!env[key] || !isAbsolute(env[key]) || !existsSync(env[key])){
      console.error("Extended verification requires an existing absolute "+key);process.exit(2);
    }
  }
}
function run(label,cmd,params,extra={}){
  console.log("\n=== "+label+" ===");
  const result=spawnSync(cmd,params,{cwd:root,env:{...env,...extra},stdio:"inherit",timeout:180_000});
  if(result.error || result.status!==0){console.error("FAILED "+label);process.exit(1);}
}
console.log("Local fixture verification on "+process.version+" "+process.platform+"/"+process.arch);
// Node executable for all JavaScript checks; npm uses that Node on PATH.
run("Typecheck","npm",["run","check"]);
run("Node tests","npm",["test"]);
run("Compile","npm",["run","build"]);
const script=(label,name,params=[],extra={})=>run(label,process.execPath,["scripts/"+name,...params],extra);
script("Offline compiled MVP","local-smoke.mjs");
script("50 mock ACP processes","acp-load-smoke.mjs",["--sessions=50"]);
if(extended){
  script("Game state grid fixture","game-state-smoke.mjs");
  script("Headless Godot real engine fixture","godot-state-smoke.mjs");
  script("Headless Godot 3D real engine fixture","godot-state-3d-smoke.mjs");
  script("Local workerd SQLite DO","cloudflare-local-runtime-smoke.mjs");
  script("Local RTC pair","peer-browser-live-smoke.mjs",[],{UAP_RTC_LOOPBACK:"1"});
  script("Local workerd + real RTC pair","peer-browser-live-smoke.mjs",[],{UAP_RTC_LOOPBACK:"1",UAP_LOCAL_WORKER:"1"});
  script("Local owner + 3 guest RTC pairs","peer-owner-group-live-smoke.mjs",[],{UAP_RTC_LOOPBACK:"1"});
  script("Local workerd + owner + 3 guest RTC pairs","peer-owner-group-live-smoke.mjs",[],{UAP_RTC_LOOPBACK:"1",UAP_LOCAL_WORKER:"1"});
  if(env.UAP_TURN_SERVER){
    script("Local workerd + owner + 3 guest RTC pairs over TLS TURN","peer-owner-group-live-smoke.mjs",[],{UAP_RTC_LOOPBACK:"1",UAP_LOCAL_WORKER:"1",UAP_LOCAL_TURN:"1"});
    script("Local workerd + two independent owner rooms over TLS TURN","peer-multiroom-turn-live-smoke.mjs",[],{UAP_RTC_LOOPBACK:"1"});
  }
  script("Local owner group UI + 2 guest + workerd","peer-group-ui-live-smoke.mjs",[],{UAP_RTC_LOOPBACK:"1"});
  script("Synthetic visual fallback","visual-fallback-browser-smoke.mjs");
  script("CDP structural + visual fallback","chromium-cdp-visual-smoke.mjs");
  script("Real local dashboard","dashboard-browser-smoke.mjs");
  script("Real dashboard ACP prompt cancellation","dashboard-acp-cancel-smoke.mjs");
}
console.log("\nPASS complete "+(extended?"extended":"core")+" local fixture suite. No real accounts or cloud deployment.");
