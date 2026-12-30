/** PROPOSED standalone opt-in hosted Linux fixture; no workflow or runtime integration. */
import {spawn} from "node:child_process";
import {access,mkdir,mkdtemp,realpath,rm} from "node:fs/promises";
import {constants} from "node:fs";
import {tmpdir} from "node:os";
import {isAbsolute,join} from "node:path";
import {fileURLToPath} from "node:url";
import {randomBytes} from "node:crypto";
function report(status,reason,transport,dynamic){
  console.log(JSON.stringify({status,reason,nativeVerified:status==="passed",...(transport?{defaultTransportVerified:transport==="default_transport_verified",defaultTransportReason:transport}:{}),...(dynamic?{dynamicFixtureVerified:dynamic==="dynamic_fixture_verified",dynamicFixtureReason:dynamic}:{})}));
  process.exitCode=status==="passed"?0:status==="blocked"?2:1;
}
function require(value){if(!value)throw Error("fixture contract");}
const record=(x)=>!!x&&typeof x==="object"&&!Array.isArray(x);
const exact=(x,keys)=>record(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const pair=x=>Array.isArray(x)&&x.length===2&&x.every(Number.isFinite);
const blockedReasons=new Set(["hosted_runner_opt_in_required","private_launcher_required","private_x_authority_required",
  "private_display_required","private_session_bus_required","unexpected_inherited_desktop_route","isolated_python_required",
  "touchpoint_version_mismatch","native_atspi_dependencies_missing","private_atspi_registry_unavailable",
  "gtk_fixture_exited_before_registration","gtk_fixture_not_registered","explicit_fixture_mode_required"]);
const failedReasons=new Set(["private_registry_not_single_app","private_app_pid_mismatch","private_app_not_single_window",
  "fixture_window_challenge_mismatch","native_projection_size","sidecar_projection_failed","private_registry_not_empty",
  "not_pinned_native_backend","native_window_count","native_window_scope","native_target_scope","native_projection_shape",
  "native_window_projection","native_window_geometry","native_element_count","native_element_scope","native_element_geometry",
  "native_fixture_controls_missing","native_private_fields_leaked","native_fixture_contract_failed"]);
async function run(){
  if(process.argv.length!==2||process.platform!=="linux"||process.env.GITHUB_ACTIONS!=="true"||
     process.env.RUNNER_ENVIRONMENT!=="github-hosted"||process.env.RUNNER_OS!=="Linux"||
     process.env.UAP_TOUCHPOINT_LINUX_CI_FIXTURE!=="1"){
    report("blocked","hosted_runner_opt_in_required");return;
  }
  const py=process.env.UAP_TOUCHPOINT_TEST_PYTHON;
  if(!py||!isAbsolute(py)){report("blocked","isolated_python_required");return;}
  const dbus="/usr/bin/dbus-run-session",xvfb="/usr/bin/xvfb-run";
  try{await Promise.all([py,dbus,xvfb,"/usr/bin/Xvfb","/usr/bin/xauth"].map(p=>access(p,constants.X_OK)));}
  catch{report("blocked","private_display_or_bus_dependency_missing");return;}
  let TouchpointDesktopAdapter;
  try{({TouchpointDesktopAdapter}=await import("../dist/adapters/touchpoint-desktop.js"));}
  catch{report("blocked","adapter_build_required");return;}
  const scratch=await realpath(await mkdtemp(join(tmpdir(),"uap-tp-linux-ci-")));
  let child,verified=false,transportReason,dynamicReason;
  try{
    const folders=["home","tmp","runtime","config","data","cache"];
    for(const folder of folders)await mkdir(join(scratch,folder),{mode:0o700});
    const nonce=randomBytes(16).toString("hex");
    // Do not inherit the runner's real session/address, account, proxy, token,
    // provider configuration or any existing user-controlled desktop route.
    const env={PATH:"/usr/bin:/bin",HOME:join(scratch,"home"),TMPDIR:join(scratch,"tmp"),
      XDG_RUNTIME_DIR:join(scratch,"runtime"),XDG_CONFIG_HOME:join(scratch,"config"),
      XDG_DATA_HOME:join(scratch,"data"),XDG_CACHE_HOME:join(scratch,"cache"),
      LANG:"C.UTF-8",LC_ALL:"C.UTF-8",GDK_BACKEND:"x11",GTK_A11Y:"1",GTK_MODULES:"atk-bridge",
      GDK_SCALE:"1",GDK_DPI_SCALE:"1",PYTHONNOUSERSITE:"1",PYTHONDONTWRITEBYTECODE:"1",
      TOUCHPOINT_CDP_DISCOVER:"false",TOUCHPOINT_FALLBACK_INPUT:"false",
      GITHUB_ACTIONS:"true",RUNNER_ENVIRONMENT:"github-hosted",RUNNER_OS:"Linux",UAP_TOUCHPOINT_LINUX_CI_FIXTURE:"1",
      UAP_TP_FIXTURE_NONCE:nonce,UAP_TP_FIXTURE_DIR:scratch,UAP_TP_FIXTURE_NODE:process.execPath};
    const script=fileURLToPath(new URL("./touchpoint-linux-ci-fixture.py",import.meta.url));
    child=spawn(dbus,["--",xvfb,"--auto-servernum","--server-num=980",
      "--server-args=-screen 0 800x600x24 -nolisten tcp -noreset",py,script,"--observe"],
      {cwd:scratch,env,detached:true,shell:false,stdio:["ignore","pipe","ignore"]});
    let out="",overflow=false,timedOut=false;
    const kill=()=>{if(child?.pid)try{process.kill(-child.pid,"SIGKILL");}catch{}};
    const done=new Promise(resolve=>{
      child.once("close",resolve);child.once("error",()=>resolve(-1));
    });
    child.stdout.setEncoding("utf8").on("data",part=>{
      out+=part;if(out.length>1_500_000){overflow=true;kill();}
    });
    const timer=setTimeout(()=>{timedOut=true;kill();},75_000);
    let code;
    try{code=await done;}finally{clearTimeout(timer);}
    if(timedOut||overflow){report("blocked",timedOut?"private_fixture_timeout":"private_fixture_response_limit");return;}
    // D-Bus/AT-SPI activation and native libraries may write unrelated lines
    // to wrapper stdout. Never print them or interpret them as result JSON.
    const prefix="UAP_TP_RESULT_"+nonce+":";
    const frames=out.split(/\r?\n/).filter(line=>line.startsWith(prefix));
    if(frames.length===0){
      report("blocked",code===0?"private_fixture_result_missing":"private_wrapper_no_fixture_result");return;
    }
    if(frames.length!==1){report("failed","private_fixture_result_ambiguous");return;}
    let result;
    try{result=JSON.parse(frames[0].slice(prefix.length));}
    catch{report("failed","private_fixture_result_invalid");return;}
    require(record(result)&&/^[a-z_]{1,64}$/.test(result.reason)&&["passed","blocked","failed"].includes(result.status));
    if(result.status!=="passed"){
      require(exact(result,["status","reason","nativeVerified"])&&result.nativeVerified===false&&
        (result.status==="blocked"?blockedReasons:failedReasons).has(result.reason)&&code===(result.status==="blocked"?2:1));
      report(result.status,result.reason);return;
    }
    require(code===0&&result.reason==="native_fixture_observed"&&result.nativeVerified===true&&exact(result,["status","reason","nativeVerified","projection","defaultTransportReason","dynamicFixtureReason"]));
    require(["default_transport_verified","default_transport_launcher_missing","default_transport_private_gate_blocked","default_transport_observation_failed","default_transport_timeout"].includes(result.defaultTransportReason));
    transportReason=result.defaultTransportReason;
    require(["dynamic_fixture_verified","dynamic_fixture_observation_failed","dynamic_fixture_sync_timeout","dynamic_fixture_timeout","dynamic_fixture_not_attempted"].includes(result.dynamicFixtureReason)&&
      ((transportReason==="default_transport_verified")!==(result.dynamicFixtureReason==="dynamic_fixture_not_attempted")));
    dynamicReason=result.dynamicFixtureReason;
    const payload=result.projection;
    require(exact(payload,["ok","windows","elements","truncated"])&&payload.ok===true&&typeof payload.truncated==="boolean"&&
      Array.isArray(payload.windows)&&payload.windows.length===1&&Array.isArray(payload.elements)&&payload.elements.length>0&&payload.elements.length<=120);
    const w=payload.windows[0];
    require(exact(w,["id","position","size","is_active","is_visible"])&&/^atspi:[1-9]\d*:[^:]+$/.test(w.id)&&
      pair(w.position)&&pair(w.size)&&w.size.every(n=>n>0)&&typeof w.is_active==="boolean"&&w.is_visible===true);
    // Actual native sidecar payload, then existing pure Node transformation.
    // Separate inner child now independently exercises default Node spawning.
    let calls=0;
    const adapter=new TouchpointDesktopAdapter({runner:async request=>{
      calls++;require(exact(request,["operation","environmentId","includeLabels"])&&request.operation==="observe"&&request.environmentId===w.id&&request.includeLabels===false);
      return payload;
    }});
    const observed=await adapter.observe({environmentId:w.id,requestedBy:"synthetic-fixture-owner"});
    require(calls===1&&observed.environmentId===w.id&&observed.adapterId==="touchpoint-native-desktop"&&
      observed.frames.length===1&&observed.frames[0].space==="window"&&observed.frames[0].unit==="pixel"&&
      observed.frames[0].screenOffsetX===w.position[0]&&observed.frames[0].screenOffsetY===w.position[1]&&
      observed.frames[0].width===w.size[0]&&observed.frames[0].height===w.size[1]&&
      observed.elements.length===payload.elements.length&&observed.events.length===0);
    const roles=new Set();
    for(const [i,e] of observed.elements.entries()){
      const raw=payload.elements[i];
      require(exact(raw,["id","role","bounds","states"])&&raw.id.startsWith(w.id+":")&&
        e.elementId==="touchpoint:"+raw.id&&e.role===raw.role&&e.frameId===observed.frames[0].frameId&&e.label===undefined&&
        e.bounds.x===raw.bounds[0]-w.position[0]&&e.bounds.y===raw.bounds[1]-w.position[1]&&
        e.bounds.width===raw.bounds[2]&&e.bounds.height===raw.bounds[3]);
      if(e.visible===true&&e.bounds.width>0&&e.bounds.height>0&&e.bounds.x<observed.frames[0].width&&
        e.bounds.y<observed.frames[0].height&&e.bounds.x+e.bounds.width>0&&e.bounds.y+e.bounds.height>0)roles.add(e.role);
    }
    require(["button","text_field","check_box"].every(role=>roles.has(role))&&observed.metadata.windowVisible===true&&
      observed.metadata.screenshotsCollected===false&&observed.metadata.valuesCollected===false&&
      observed.metadata.descriptionsCollected===false&&observed.metadata.actionsSupported===false&&
      !Object.hasOwn(observed.metadata,"windowTitle")&&!Object.hasOwn(observed.metadata,"application")&&
      !JSON.stringify([payload,observed]).includes(nonce)&&!JSON.stringify([payload,observed]).includes("UAP-LINUX-FIXTURE-"));
    verified=true;
  }finally{
    if(child?.exitCode===null&&child?.signalCode===null&&child?.pid)try{process.kill(-child.pid,"SIGKILL");}catch{}
    await rm(scratch,{recursive:true,force:true});
  }
  // Do not print successful native verification before scratch cleanup.
  if(verified)report("passed","native_fixture_and_adapter_verified",transportReason,dynamicReason);
}
try{await run();}catch{report("failed","native_fixture_contract_failed");}
