/** Hosted-only child; two explicit read-only observations of the owned fixture. */
import {isAbsolute,join,sep} from "node:path";
import {realpath,stat,lstat,readFile,writeFile} from "node:fs/promises";
import {setTimeout as wait} from "node:timers/promises";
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
  let staticVerified=false;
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
    staticVerified=true;
    // This marker is a private fixture handshake, not a UAP action. It
    // also records first static proof if the second phase times out.
    await writeFile(join(dir,"dynamic-go"),env.UAP_TP_FIXTURE_NONCE,{flag:"wx",mode:0o600});
    const button=observed.elements.filter(e=>e.role==="button"&&e.visible===true);
    require(button.length===1);
    const id=button[0].elementId,before=button[0].bounds;
    const {StructuralContextSession}=await import("../dist/environment/context.js");
    const context=new StructuralContextSession({adapterId:observed.adapterId,environmentId:w.id});
    require(context.accept(observed,[],[],[id]).delta===null);
    const ready=join(dir,"dynamic-ready"),deadline=Date.now()+3000;
    let acknowledged=false;
    while(Date.now()<deadline){
      let info;
      try{info=await lstat(ready);}catch(error){if(error?.code!=="ENOENT")throw error;}
      if(info){
        require(info.isFile()&&!info.isSymbolicLink()&&info.size===32&&await readFile(ready,"utf8")===env.UAP_TP_FIXTURE_NONCE);
        acknowledged=true;break;
      }
      await wait(50);
    }
    if(!acknowledged)return 4;
    const after=await adapter.observe({environmentId:w.id,requestedBy:"synthetic-fixture-owner",includeLabels:false});
    require(after.environmentId===w.id&&after.adapterId===observed.adapterId&&after.frames.length===1&&
      JSON.stringify(after.frames[0])===JSON.stringify(frame)&&after.events.length===0&&
      after.elements.length<=120&&after.elements.length>0&&new Set(after.elements.map(e=>e.elementId)).size===after.elements.length);
    for(const e of after.elements){
      require(e.elementId.startsWith("touchpoint:"+w.id+":")&&e.frameId===frame.frameId&&e.label===undefined&&
        [e.bounds.x,e.bounds.y,e.bounds.width,e.bounds.height].every(Number.isFinite));
    }
    const moved=after.elements.find(e=>e.elementId===id);
    require(moved?.role==="button"&&moved.visible===true&&moved.bounds.x===before.x&&moved.bounds.y===before.y+12&&
      moved.bounds.width===before.width&&moved.bounds.height===before.height&&
      after.metadata.windowVisible===true&&after.metadata.screenshotsCollected===false&&
      after.metadata.valuesCollected===false&&after.metadata.descriptionsCollected===false&&after.metadata.actionsSupported===false&&
      !Object.hasOwn(after.metadata,"windowTitle")&&!Object.hasOwn(after.metadata,"application")&&
      !JSON.stringify(after).includes(env.UAP_TP_FIXTURE_NONCE)&&!JSON.stringify(after).includes("UAP-LINUX-FIXTURE-"));
    const delta=context.accept(after,[],[],[id]).delta;
    require(delta?.changes.length===1&&delta.changes[0].subject==="element"&&delta.changes[0].id===id&&
      delta.changes[0].kind==="changed"&&delta.changes[0].fields.length===1&&delta.changes[0].fields[0]==="bounds"&&
      !delta.outputTruncated);
    return 0;
  }catch{return staticVerified?3:reasons.failed;}
}
process.exitCode=await run();
