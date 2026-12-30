import assert from "node:assert/strict";
import test from "node:test";
import {setTimeout as wait} from "node:timers/promises";
import express,{type Request,type Response,type NextFunction} from "express";
import {CoordinateFrame,CoordinateSpace,CoordinateUnit,CoordinateOrigin,AxisDirection} from "../environment/coordinates.js";
import {EvidenceSource,type EnvironmentObservation,type ObservationRequest,type ReadOnlyEnvironmentAdapter} from "../environment/models.js";
import {StructuralContextSession} from "../environment/context.js";
import {createStructuralContextClient} from "../environment/context-client.js";
import {contextResponse} from "../environment/context-client-validation.js";
import {registerStructuralContextRoutes} from "../environment/context-api.js";
import {PlatformError,NotFoundError} from "../platform/models.js";
const scope={adapterId:"chromium-cdp-browser",environmentId:"fixture-tab"};
const checkbox="cdp:"+"a".repeat(64),radio="cdp:"+"b".repeat(64),toggle="cdp:"+"c".repeat(64),button="cdp:"+"d".repeat(64),mixed="cdp:"+"e".repeat(64),missing="cdp:"+"f".repeat(64);
const ids=[toggle,missing,checkbox,radio,button,mixed];
function sample(serial:number,check:string|undefined="false"):EnvironmentObservation{
  const capturedAt=new Date(1_700_000_000_000+serial).toISOString(),frameId="viewport:"+scope.environmentId;
  const elements=[{elementId:checkbox,role:"checkbox",attributes:{...(check===undefined?{}:{checked:check}),value:"PRIVATE FORM VALUE"}},
    {elementId:radio,role:"radio",attributes:{checked:"true"}},
    {elementId:toggle,role:"switch",attributes:{checked:"false"}},
    {elementId:button,role:"button",attributes:{checked:"true"}},
    {elementId:mixed,role:"checkbox",attributes:{checked:"mixed"}}].map(e=>({...e,frameId,bounds:{x:10,y:10,width:30,height:20},label:"PRIVATE LABEL"}));
  return {...scope,observationId:"sample-"+serial,capturedAt,frames:[new CoordinateFrame({frameId,space:CoordinateSpace.VIEWPORT,unit:CoordinateUnit.PIXEL,
    origin:CoordinateOrigin.TOP_LEFT,xAxis:AxisDirection.POSITIVE_RIGHT,yAxis:AxisDirection.POSITIVE_DOWN,width:800,height:600,scaleFactor:1,screenOffsetX:null,screenOffsetY:null})],
    elements,evidence:[{source:EvidenceSource.STRUCTURAL,reference:scope.environmentId,capturedAt,description:"PRIVATE AX EVIDENCE"}],events:[],
    metadata:{source:"chrome-devtools-protocol",pageOrigin:"https://private.fixture.invalid",documentIdentity:"b".repeat(64),pageTitle:"PRIVATE PAGE"}};
}
const read=(s:StructuralContextSession,o:EnvironmentObservation,selection:readonly string[]=ids)=>s.accept(o,[],[],[],undefined,undefined,selection);

test("selected current Chromium control state is finite, ordered, sample-bound and private by default",()=>{
  const s=new StructuralContextSession(scope);
  assert.equal(s.accept(sample(1)).controlStates,undefined);
  const out=read(s,sample(2));
  assert.deepEqual(out.controlStates,{...scope,observation:out.observation,entries:[
    {elementId:toggle,presence:"observed",role:"switch",checked:false},
    {elementId:missing,presence:"not_observed",role:null,checked:null},
    {elementId:checkbox,presence:"observed",role:"checkbox",checked:false},
    {elementId:radio,presence:"observed",role:"radio",checked:true},
    {elementId:button,presence:"observed",role:null,checked:null},
    {elementId:mixed,presence:"observed",role:"checkbox",checked:"mixed"},
  ]});
  assert.doesNotMatch(JSON.stringify(out),/PRIVATE|private\.fixture|pageOrigin":|"attributes":|documentIdentity/);
  assert.deepEqual(read(s,sample(3),[]).controlStates?.entries,[]);
  assert.equal(read(s,sample(4,"true")).controlStates?.entries[2].checked,true);
  assert.deepEqual(read(s,sample(5,"PRIVATE MALFORMED VALUE")).controlStates?.entries[2],{elementId:checkbox,presence:"observed",role:"checkbox",checked:null});
  const roleSample=sample(6);roleSample.elements.splice(2,1,{...roleSample.elements[2],attributes:{checked:"mixed"}});
  assert.equal(read(s,roleSample).controlStates?.entries[0].checked,null);
  const bad=sample(7);
  assert.equal(read(s,{...bad,evidence:[]}).controlStates?.entries[2].checked,null);
  assert.equal(read(s,{...sample(8),metadata:{...bad.metadata,documentIdentity:undefined}}).controlStates?.entries[2].checked,null);
  const wrongSource=sample(9);
  assert.ok(read(s,{...wrongSource,metadata:{...wrongSource.metadata,source:"unknown"}}).controlStates?.entries.every(e=>e.role===null&&e.checked===null));
  const other={...sample(10),adapterId:"other"};
  const custom=new StructuralContextSession({adapterId:"other",environmentId:scope.environmentId});
  assert.ok(read(custom,other).controlStates?.entries.every(e=>e.role===null&&e.checked===null));
});

test("invalid control-state selection does not advance the owning context baseline",()=>{
  const s=new StructuralContextSession(scope);
  for(const bad of [[checkbox,checkbox],Array(65).fill(checkbox),["bad\u200dID"],[undefined],null,"x",Array(1)]) {
    assert.throws(()=>read(s,sample(1),bad as never),/Invalid structural control state selection/);
  }
  const update=read(s,sample(1));
  assert.equal(update.sampleSequence,1);assert.equal(update.delta,null);
});

test("context wire validation rejects missing/unrequested/forged or inconsistent control-state evidence",()=>{
  const s=new StructuralContextSession(scope);
  const selected=[checkbox,missing,radio];
  const b=s.accept(sample(1),[],[checkbox],[],8,undefined,selected);
  const request={...scope,geometryElementIds:[checkbox],deltaElementIds:[],elementCatalogLimit:8,controlStateElementIds:selected};
  assert.ok(contextResponse({context:b},request));
  assert.equal(contextResponse({context:b},{...request,controlStateElementIds:undefined}),undefined);
  const {controlStates:_,...omitted}=b;assert.equal(contextResponse({context:omitted},request),undefined);
  const envelope=b.controlStates!;
  for(const patch of [{adapterId:"other"},{environmentId:"other"},{observation:{...b.observation,observationId:"wrong"}},
    {entries:[...envelope.entries].reverse()},{entries:envelope.entries.slice(1)},{rawValue:"private"}]) {
    assert.equal(contextResponse({context:{...b,controlStates:{...envelope,...patch}}},request),undefined);
  }
  for(const patch of [{checked:"false"},{checked:0},{checked:"PRIVATE VALUE"},{role:"button"},{role:null},{presence:"not_observed"},{label:"private"}]) {
    const entries=[{...envelope.entries[0],...patch},...envelope.entries.slice(1)];
    assert.equal(contextResponse({context:{...b,controlStates:{...envelope,entries}}},request),undefined);
  }
  const failMixed=[...envelope.entries.slice(0,2),{...envelope.entries[2],checked:"mixed"}];
  assert.equal(contextResponse({context:{...b,controlStates:{...envelope,entries:failMixed}}},request),undefined);
  const roleWrong=[{...envelope.entries[0],role:"radio"},...envelope.entries.slice(1)];
  assert.equal(contextResponse({context:{...b,controlStates:{...envelope,entries:roleWrong}}},request),undefined);
  const observedMissing=[envelope.entries[0],{...envelope.entries[1],presence:"observed"},envelope.entries[2]];
  assert.equal(contextResponse({context:{...b,controlStates:{...envelope,entries:observedMissing}}},request),undefined);
  // Separate same-sample geometry conflict without catalog present.
  const noCatalog={...b,elementCatalog:undefined};delete (noCatalog as {elementCatalog?:unknown}).elementCatalog;
  const wrongPresence={...noCatalog,controlStates:{...envelope,entries:[{...envelope.entries[0],presence:"not_observed",role:null,checked:null},...envelope.entries.slice(1)]}};
  assert.equal(contextResponse({context:wrongPresence},{...request,elementCatalogLimit:undefined}),undefined);
});

async function fixture(){
  const app=express();app.use(express.json());let state="false",serial=0;
  const calls:ObservationRequest[]=[];
  const adapter:ReadOnlyEnvironmentAdapter={descriptor:{adapterId:scope.adapterId,displayName:"Fixture CDP",version:"1",supportedSpaces:[CoordinateSpace.VIEWPORT],capabilities:[],metadata:{}},
    async observe(req){calls.push(req);return sample(++serial,state);}};
  const control=registerStructuralContextRoutes(app,{authorizeOwner(req){if(req.header("x-actor-user-id")!=="owner")throw new PlatformError("Owner required",403);return "owner";},
    resolveAdapter(id){if(id!==scope.adapterId)throw new NotFoundError("Unknown fixture");return adapter;}});
  app.use((error:unknown,_req:Request,res:Response,_next:NextFunction)=>res.status(error instanceof PlatformError?error.statusCode:400).json({error:"Fixture failed"}));
  const server=app.listen(0,"127.0.0.1");await new Promise<void>((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
  const addr=server.address();if(!addr||typeof addr==="string")throw Error("No local listener");
  const origin="http://127.0.0.1:"+addr.port;
  return {calls,origin,setState(v:string){state=v;},client:createStructuralContextClient({origin,auth:{kind:"development",actorId:"owner"}}),
    guest:createStructuralContextClient({origin,auth:{kind:"development",actorId:"guest"}}),
    async close(){control.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}

test("same owner-only HTTP observation exposes only explicitly selected current control state; explicit watch sees attribute change",async()=>{
  const f=await fixture();
  try{
    const request={...scope,deltaElementIds:[],controlStateElementIds:[checkbox]};
    await assert.rejects(f.guest.observe(request),{code:"http_error",status:403});
    for(const bad of [[checkbox,checkbox],null,"x",["bad\u200dID"],Array(65).fill(checkbox)]){
      await assert.rejects(f.client.observe({...request,controlStateElementIds:bad} as never),{code:"invalid_input"});
      const raw=await fetch(f.origin+"/api/environment/context/observe",{method:"POST",headers:{"Content-Type":"application/json","x-actor-user-id":"owner"},body:JSON.stringify({...request,controlStateElementIds:bad})});
      assert.equal(raw.status,400);
    }
    assert.equal(f.calls.length,0);
    const prior=await f.client.observe({...scope,deltaElementIds:[]});assert.equal(prior.controlStates,undefined);
    const current=await f.client.observe(request);assert.equal(current.controlStates?.entries[0].checked,false);
    assert.equal(f.calls.length,2);assert.deepEqual(f.calls[1].geometryTargetIds,[]);
    assert.equal(f.calls[1].includeLabels,false);assert.equal(f.calls[1].includeVisualEvidence,false);
    assert.doesNotMatch(JSON.stringify(current),/PRIVATE/);
    await f.client.reset(scope);
    const watcher=f.client.watch(scope,{elementIds:[checkbox],includeControlStates:true,minIntervalMs:250,maxIntervalMs:250,maxDurationMs:5000,maxSamples:3});
    assert.throws(()=>f.client.watch(scope,{elementIds:[],includeTargetState:true,includeControlStates:true,maxDurationMs:1000,maxSamples:2}),/Invalid structural/);
    assert.equal(f.calls.length,2);
    const first=(await watcher.next()).value;if(first?.kind!=="initial")assert.fail();
    assert.equal(first.context.controlStates?.entries[0].checked,false);
    await wait(300);assert.equal(f.calls.length,3);
    f.setState("true");
    const next=(await watcher.next()).value;if(next?.kind!=="update")assert.fail();
    assert.ok(next.reasons.includes("control_state_changed"));assert.equal(next.context.controlStates?.entries[0].checked,true);
    assert.equal(next.context.delta?.changes.length,0); // no attribute delta or visual inference
    const quiet=(await watcher.next()).value;assert.equal(quiet?.kind,"checkpoint");
    assert.equal(f.calls.length,5);assert.equal((await watcher.next()).done,true);
  }finally{await f.close();}
});
