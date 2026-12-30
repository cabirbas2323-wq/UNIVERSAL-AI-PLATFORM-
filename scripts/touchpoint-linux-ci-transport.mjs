/** Hosted-only child; one observation through the actual default sidecar. */
import {isAbsolute} from "node:path";
import {resolve,sep} from "node:path";
import {realpath,stat} from "node:fs/promises";
const env=process.env;
const require=value=>{if(!value)throw Error("fixture contract");};
const exact=(x,keys)=>!!x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const pair=x=>Array.isArray(x)&&x.length===2&&x.every(Number.isFinite);
const reasons={blocked:2,failed:1};
async function run(){
  // No desktop access before the same explicit hosted-only private route gate.
  if(process.argv.length!==2||process.platform!=="linux"||env.GITHUB_ACTIONS!=="true"||
    env.RUNNER_ENVIRONMENT!=="github-hosted"||env.RUNNER_OS!=="Linux"||
    env.UAP_TOUCHPOINT_LINUX_CI_FIXTURE!=="1"||!/^[a-f0-9]{32}$/.test(env.UAP_TP_FIXTURE_NONCE??""))return reasons.blocked;
  try{
    const dir=env.UAP_TP_FIXTURE_DIR??"",auth=env.XAUTHORITY??"",py=env.UAP_TP_FIXTURE_PYTHON??"";
    if(!isAbsolute(dir)||dir!==await realpath(dir)||(await stat(dir)).mode&0o077||
      !isAbsolute(auth)||!((await realpath(auth)).startsWith(dir+sep))||!(await stat(auth)).isFile()||
      !isAbsolute(py)||!/^:[0-9]+(?:\.[0-9]+)?$/.test(env.DISPLAY??"")||
      !/^unix:(?:path=\/|abstract=)[^;\r\n\0]+$/.test(env.DBUS_SESSION_BUS_ADDRESS??"")||
      env.WAYLAND_DISPLAY||env.AT_SPI_BUS_ADDRESS)return reasons.blocked;
    for(const key of ["HOME","TMPDIR","XDG_RUNTIME_DIR","XDG_CONFIG_HOME","XDG_DATA_HOME","XDG_CACHE_HOME"]){
      if(!isAbsolute(env[key]??"")||!((await realpath(env[key])).startsWith(dir+sep)))return reasons.blocked;
    }
    let input="";
    for await(const part of process.stdin){input+=part;if(input.length>1_500_000)return reasons.failed;}
    const request=JSON.parse(input);
    require(exact(request,["pid","projection"])&&Number.isSafeInteger(request.pid)&&request.pid>0);
    const payload=request.projection;
    require(exact(payload,["ok","windows","elements","truncated"])&&payload.ok===true&&
      Array.isArray(payload.windows)&&payload.windows.length===1&&Array.isArray(payload.elements)&&payload.elements.length<=120);
    const w=payload.windows[0];
    require(exact(w,["id","position","size","is_active","is_visible"])&&
      typeof w.id==="string"&&w.id.length<=256&&w.id.startsWith("atspi:"+request.pid+":")&&
      pair(w.position)&&pair(w.size)&&w.size.every(n=>n>0)&&w.is_visible===true);
    require(!JSON.stringify(payload).includes(env.UAP_TP_FIXTURE_NONCE));
    const {TouchpointDesktopAdapter}=await import("../dist/adapters/touchpoint-desktop.js");
    // No injected runner/helper path, no target discovery, no retries/actions.
    const adapter=new TouchpointDesktopAdapter({pythonExecutable:py});
    const observed=await adapter.observe({environmentId:w.id,requestedBy:"synthetic-fixture-owner",includeLabels:false});
    require(observed.adapterId==="touchpoint-native-desktop"&&observed.environmentId===w.id&&
      observed.frames.length===1&&observed.elements.length>0&&observed.elements.length<=120&&observed.events.length===0);
    const frame=observed.frames[0];
    require(frame.space==="window"&&frame.unit==="pixel"&&frame.width===w.size[0]&&frame.height===w.size[1]&&
      frame.screenOffsetX===w.position[0]&&frame.screenOffsetY===w.position[1]);
    const ids=new Set(),roles=new Set();
    for(const e of observed.elements){
      const {x,y,width,height}=e.bounds;
      require(e.elementId.startsWith("touchpoint:"+w.id+":")&&!ids.has(e.elementId)&&e.frameId===frame.frameId&&
        e.label===undefined&&[x,y,width,height,x+width,y+height].every(Number.isFinite)&&width>=0&&height>=0);
      ids.add(e.elementId);
      if(e.visible===true&&width>0&&height>0&&x<frame.width&&y<frame.height&&x+width>0&&y+height>0){
        // Static synthetic controls: independent actual subprocess geometry
        // must match at least one direct native observation of that role.
        if(payload.elements.some(raw=>raw.role===e.role&&Array.isArray(raw.bounds)&&
          raw.bounds[0]-w.position[0]===x&&raw.bounds[1]-w.position[1]===y&&raw.bounds[2]===width&&raw.bounds[3]===height)){
          roles.add(e.role);
        }
      }
    }
    require(["button","text_field","check_box"].every(role=>roles.has(role))&&observed.metadata.windowVisible===true&&
      observed.metadata.screenshotsCollected===false&&observed.metadata.valuesCollected===false&&
      observed.metadata.descriptionsCollected===false&&observed.metadata.actionsSupported===false&&
      !Object.hasOwn(observed.metadata,"windowTitle")&&!Object.hasOwn(observed.metadata,"application")&&
      !JSON.stringify(observed).includes(env.UAP_TP_FIXTURE_NONCE)&&!JSON.stringify(observed).includes("UAP-LINUX-FIXTURE-"));
    return 0;
  }catch{return reasons.failed;}
}
process.exitCode=await run();
