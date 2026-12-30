import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ActionPolicy, ActionStatus, PermissionEffect, PrincipalType } from "../platform/security.js";
import { InMemoryPlatformStore } from "../platform/store.js";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import { CoordinateFrame, CoordinateSpace } from "../environment/coordinates.js";
import { EvidenceSource, type EnvironmentObservation, type ObservationRequest } from "../environment/models.js";
import { runVerifiedStructuralAction, structuralActionResourceId, STRUCTURAL_ACTION_RESOURCE_TYPE,
  type HostStructuralActionInput, type HostStructuralAdapter } from "../environment/verified-action-runner.js";

function setup(actor = "alice") {
  const store = new InMemoryPlatformStore();
  const workspace = store.createWorkspace("Project", "alice");
  const room = store.createRoom(workspace.workspaceId, "alice", "Local host");
  if(actor!=="alice"){
    store.addWorkspaceMember(workspace.workspaceId,"alice",actor,WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId,"alice",actor,RoomRole.EDITOR);
  }
  const policy = new ActionPolicy(store);
  const input: HostStructuralActionInput = {
    roomId: room.roomId, actorUserId: actor, principalType: PrincipalType.USER, principalId: actor,
    operation: "activate", adapterId: "fake-adapter", environmentId: "fake-env", idempotencyKey: "same",
    expectation: { kind: "visibility", elementId: "target", expected: true },
  };
  const grant = (effect = PermissionEffect.ALLOW) => policy.grantActionPermission({ ...input, actorUserId:"alice",
    resourceType: STRUCTURAL_ACTION_RESOURCE_TYPE, resourceId: structuralActionResourceId(input), effect });
  let captures = 0, dispatches = 0;
  let visible = false;
  function snapshot(): EnvironmentObservation {
    const capturedAt = new Date().toISOString();
    return { observationId: "capture-" + captures, environmentId: input.environmentId, adapterId: input.adapterId,
      capturedAt, frames: [], elements: [{ elementId: "target", role: "button", visible, label: "private" }],
      evidence: [{ source: EvidenceSource.STRUCTURAL, description: "private evidence", capturedAt }], events: [],
      metadata: { pageTitle: "secret" },
    };
  }
  const adapter: HostStructuralAdapter = {
    adapterId: input.adapterId,
    async observe(req: ObservationRequest, _signal) {
      captures++;
      assert.equal(req.requestedBy, actor);
      assert.equal(req.includeLabels, false);
      assert.equal(req.includePageTitle, false);
      assert.equal(req.includeVisualEvidence, false);
      // Before captured strictly before dispatch start; after strictly after completion.
      await sleep(4);
      const captured = snapshot();
      await sleep(4);
      return captured;
    },
    async dispatch(target, signal) {
      dispatches++;
      assert.equal(target.operation, "activate");
      assert.equal(signal.aborted, false);
      await sleep(3);
      visible = true;
    },
  };
  return { store, policy, input, adapter, grant, counts: () => [captures, dispatches], setVisible: (v: boolean) => {visible = v;} };
}

test("default deny and wrong actor prevent observation and dispatch", async () => {
  const s = setup();
  const result = await runVerifiedStructuralAction(s.policy, s.adapter, s.input);
  assert.equal(result.action.status, ActionStatus.DENIED);
  assert.deepEqual(s.counts(), [0, 0]);
  assert.equal(result.dispatchAttempted, false);
  await assert.rejects(runVerifiedStructuralAction(s.policy, s.adapter, { ...s.input, actorUserId: "bob" }));
  assert.deepEqual(s.counts(), [0, 0]);
});
test("actual authorized policy records successful observed transition and digest", async () => {
  const s = setup(); s.grant();
  const result = await runVerifiedStructuralAction(s.policy, s.adapter, s.input);
  assert.equal(result.action.status, ActionStatus.SUCCEEDED);
  assert.match(result.action.evidenceRef!, /^structural:v1:sha256:[0-9a-f]{64}$/);
  assert.equal(result.dispatchAttempted, true);
  assert.deepEqual(s.counts(), [2, 1]);
  assert.equal(s.policy.exportSnapshot().actions[0].status, ActionStatus.SUCCEEDED);
  assert.doesNotMatch(JSON.stringify(s.policy.exportSnapshot()), /private evidence|private|secret/);
  const replay = await runVerifiedStructuralAction(s.policy, s.adapter, s.input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.dispatchAttempted, false);
  assert.deepEqual(s.counts(), [2, 1]);
});
test("concurrent replay is never dispatched; changed expectation conflicts with reused key", async () => {
  const s = setup(); s.grant();
  const pending = runVerifiedStructuralAction(s.policy, s.adapter, s.input);
  const replay = await runVerifiedStructuralAction(s.policy, s.adapter, s.input);
  assert.equal(replay.action.status, ActionStatus.RUNNING);
  assert.equal(replay.replayed, true);
  await assert.rejects(runVerifiedStructuralAction(s.policy, s.adapter, {
    ...s.input, expectation: { kind: "visibility", elementId: "target", expected: false },
  }));
  assert.equal((await pending).action.status, ActionStatus.SUCCEEDED);
  assert.deepEqual(s.counts(), [2, 1]);
});
test("grant is bound to exact adapter, environment, target and expectation", async () => {
  const s = setup(); s.grant();
  for (const changed of [
    { ...s.input, environmentId: "other", idempotencyKey: "e" },
    { ...s.input, expectation: { kind: "visibility" as const, elementId: "other", expected: true }, idempotencyKey: "t" },
    { ...s.input, expectation: { kind: "visibility" as const, elementId: "target", expected: false }, idempotencyKey: "v" },
    { ...s.input, operation: "other", idempotencyKey: "o" },
  ]) {
    assert.equal((await runVerifiedStructuralAction(s.policy, s.adapter, changed)).action.status, ActionStatus.DENIED);
  }
  await assert.rejects(runVerifiedStructuralAction(s.policy, { ...s.adapter, adapterId: "wrong" }, s.input));
  assert.deepEqual(s.counts(), [0, 0]);
});
test("revocation during before collection cancels dispatch", async () => {
  const s = setup(); const grant = s.grant();
  const original = s.adapter.observe;
  s.adapter.observe = async (req, signal) => {
    const result = await original(req, signal);
    s.policy.revokeActionPermission(grant.grantId, "alice");
    return result;
  };
  const result = await runVerifiedStructuralAction(s.policy, s.adapter, s.input);
  assert.equal(result.action.status, ActionStatus.CANCELLED);
  assert.equal(result.action.errorCode, "structural_dispatch_denied");
  assert.deepEqual(s.counts(), [1, 0]);
});
test("revocation after dispatch forbids after capture and leaves unknown outcome", async () => {
  const s = setup(); const grant = s.grant();
  const original = s.adapter.dispatch;
  s.adapter.dispatch = async (target, signal) => {
    await original(target, signal);
    s.policy.revokeActionPermission(grant.grantId, "alice");
  };
  const result = await runVerifiedStructuralAction(s.policy, s.adapter, s.input);
  assert.equal(result.dispatchAttempted, true);
  assert.equal(result.action.status, ActionStatus.UNVERIFIED);
  assert.deepEqual(s.counts(), [1, 1]);
});
test("revocation during second capture suppresses recorded evidence", async () => {
  const s = setup(); const grant = s.grant();
  const original = s.adapter.observe;
  s.adapter.observe = async (req, signal) => {
    const result = await original(req, signal);
    if (s.counts()[0] === 2) s.policy.revokeActionPermission(grant.grantId, "alice");
    return result;
  };
  const result = await runVerifiedStructuralAction(s.policy, s.adapter, s.input);
  assert.equal(result.action.status, ActionStatus.UNVERIFIED);
  assert.equal(result.action.evidenceRef, null);
  assert.deepEqual(s.counts(), [2, 1]);
});
test("timeout or cancellation before dispatch does not dispatch", async () => {
  const s = setup(); s.grant();
  s.adapter.observe = async () => new Promise(() => {});
  const timeout = await runVerifiedStructuralAction(s.policy, s.adapter, { ...s.input, timeoutMs: 10 });
  assert.equal(timeout.action.status, ActionStatus.CANCELLED);
  assert.equal(timeout.dispatchAttempted, false);
  const controller = new AbortController(); controller.abort();
  const abort = await runVerifiedStructuralAction(s.policy, s.adapter, { ...s.input, idempotencyKey: "abort", signal: controller.signal });
  assert.equal(abort.action.status, ActionStatus.CANCELLED);
  assert.deepEqual(s.counts(), [0, 0]);
});
test("dispatch timeout or exception is unknown even if adapter later changes state", async () => {
  const s = setup(); s.grant();
  let called = 0;
  s.adapter.dispatch = async (_target, signal) => {
    called++;
    if (!signal.aborted) {
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    }
    s.setVisible(true);
  };
  // Leave substantial margin for pre-dispatch checks on loaded CI runners.
  const timeout = await runVerifiedStructuralAction(s.policy, s.adapter, { ...s.input, timeoutMs: 1000 });
  assert.equal(timeout.action.status, ActionStatus.UNVERIFIED);
  assert.equal(timeout.dispatchAttempted, true);
  const replay = await runVerifiedStructuralAction(s.policy, s.adapter, s.input);
  assert.equal(replay.replayed, true);
  assert.equal(called, 1);
  await sleep(60);
  assert.equal(s.policy.exportSnapshot().actions[0].status, ActionStatus.UNVERIFIED);
  const throwing = setup(); throwing.grant();
  throwing.adapter.dispatch = async () => { throw new Error("private error"); };
  const result = await runVerifiedStructuralAction(throwing.policy, throwing.adapter, throwing.input);
  assert.equal(result.action.status, ActionStatus.UNVERIFIED);
  assert.equal(result.action.evidenceRef, null);
  assert.doesNotMatch(JSON.stringify(result), /private error/);
});
test("already satisfied, stale or missing before evidence prevent dispatch", async () => {
  const s = setup(); s.grant(); s.setVisible(true);
  const done = await runVerifiedStructuralAction(s.policy, s.adapter, s.input);
  assert.equal(done.action.status, ActionStatus.CANCELLED);
  assert.equal(done.action.errorCode, "structural_already_satisfied");
  assert.deepEqual(s.counts(), [1, 0]);
  const original = s.adapter.observe;
  s.adapter.observe = async (req, signal) => ({ ...(await original(req, signal)), evidence: [] });
  const noEvidence = await runVerifiedStructuralAction(s.policy, s.adapter, { ...s.input, idempotencyKey: "missing" });
  assert.equal(noEvidence.action.status, ActionStatus.FAILED);
  assert.equal(noEvidence.dispatchAttempted, false);
  assert.deepEqual(s.counts(), [2, 0]);
});
test("explicit contrary after state is failed; missing after state is unverified", async () => {
  const s = setup(); s.grant();
  s.adapter.dispatch = async () => { await sleep(2); };
  const failure = await runVerifiedStructuralAction(s.policy, s.adapter, s.input);
  assert.equal(failure.action.status, ActionStatus.FAILED);
  assert.match(failure.action.evidenceRef!, /^structural:v1:sha256:/);
  const noAfter = setup(); noAfter.grant();
  const original = noAfter.adapter.observe;
  noAfter.adapter.observe = async (req, signal) => {
    const result = await original(req, signal);
    return noAfter.counts()[0] === 2 ? { ...result, elements: [] } : result;
  };
  const unknown = await runVerifiedStructuralAction(noAfter.policy, noAfter.adapter, noAfter.input);
  assert.equal(unknown.action.status, ActionStatus.UNVERIFIED);
  assert.equal(unknown.action.evidenceRef, null);
});
test("finish persistence failure propagates and reserved action prevents retry", async () => {
  const s = setup(); s.grant();
  s.policy.finishAction = () => { throw new Error("simulated persistence failure"); };
  await assert.rejects(runVerifiedStructuralAction(s.policy, s.adapter, s.input), /persistence/);
  const replay = await runVerifiedStructuralAction(s.policy, s.adapter, s.input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.action.status, ActionStatus.RUNNING);
  assert.deepEqual(s.counts(), [2, 1]);
});

test("monotonic deadline prevents a microtask-only pre-capture from dispatching after timeout", async () => {
  const s = setup(); s.grant();
  s.adapter.observe = async () => {
    // Simulate host blocking the event loop, so the timer itself cannot fire yet.
    const end = performance.now() + 15;
    while (performance.now() < end) { /* bounded test-only wait */ }
    const capturedAt = new Date().toISOString();
    return { observationId: "late", adapterId: s.input.adapterId, environmentId: s.input.environmentId,
      capturedAt, frames: [], elements: [{ elementId: "target", role: "button", visible: false }],
      events: [], evidence: [{ source: EvidenceSource.STRUCTURAL, capturedAt, description: "" }], metadata: {} };
  };
  const result = await runVerifiedStructuralAction(s.policy, s.adapter, { ...s.input, timeoutMs: 5 });
  assert.equal(result.action.status, ActionStatus.CANCELLED);
  assert.equal(result.dispatchAttempted, false);
});

test("adapter reusing a previously returned object cannot rewrite before-state evidence", async () => {
  const s = setup(); s.grant();
  const original = s.adapter.observe;
  let previous: EnvironmentObservation | undefined;
  s.adapter.observe = async (req, signal) => {
    const next = await original(req, signal);
    if (!previous) { previous = next; return next; }
    // Simulates the host recycling a snapshot object after dispatch.
    Object.assign(previous, next);
    return previous;
  };
  assert.equal((await runVerifiedStructuralAction(s.policy, s.adapter, s.input)).action.status, ActionStatus.SUCCEEDED);
});

test("host-only world movement verifies synthetic 3D snapshot and rejects missing world precondition",async()=>{
  const s=setup();
  const input:HostStructuralActionInput={...s.input,adapterId:"game-state-3d",operation:"fixture.move",expectation:{kind:"world_position_changed",elementId:"target",minDistance:5}};
  const grant=()=>s.policy.grantActionPermission({...input,resourceType:STRUCTURAL_ACTION_RESOURCE_TYPE,resourceId:structuralActionResourceId(input)});
  let captures=0,dispatches=0,x=0,worldIdentity:string|undefined="a".repeat(64);
  const adapter:HostStructuralAdapter={
    adapterId:input.adapterId,
    async observe(){
      await sleep(4);const capturedAt=new Date().toISOString();
      const sample:EnvironmentObservation={observationId:"world-"+(++captures),environmentId:input.environmentId,adapterId:input.adapterId,capturedAt,
        frames:[],elements:[{elementId:"target",role:"player",worldGeometry3D:{frameId:"world",basis:"right_handed_y_up",unit:"world",bounds:{x,y:0,z:0,width:1,height:1,depth:1}}}],
        evidence:[{source:EvidenceSource.API,capturedAt,description:""}],metadata:{worldIdentity,gameDimension:"3d",gameTick:captures},events:[]};
      await sleep(4);return sample;
    },
    async dispatch(){dispatches++;await sleep(3);x+=5;}
  };
  assert.equal((await runVerifiedStructuralAction(s.policy,adapter,{...input,idempotencyKey:"denied"})).action.status,ActionStatus.DENIED);
  assert.equal(captures,0);
  grant();
  const result=await runVerifiedStructuralAction(s.policy,adapter,input);
  assert.equal(result.action.status,ActionStatus.SUCCEEDED);assert.equal(dispatches,1);assert.equal(captures,2);
  const retry=await runVerifiedStructuralAction(s.policy,adapter,input);assert.equal(retry.replayed,true);assert.equal(dispatches,1);
  worldIdentity=undefined;
  const noWorld=await runVerifiedStructuralAction(s.policy,adapter,{...input,idempotencyKey:"unknown-world"});
  assert.equal(noWorld.action.status,ActionStatus.FAILED);assert.equal(noWorld.dispatchAttempted,false);assert.equal(dispatches,1);
  const other=await runVerifiedStructuralAction(s.policy,adapter,{...input,idempotencyKey:"different-threshold",expectation:{...input.expectation,kind:"world_position_changed",minDistance:6}});
  assert.equal(other.action.status,ActionStatus.DENIED);
});

test("transient room downgrade during pre-capture cancels host action even if re-promoted",async()=>{
 const s=setup("bob");s.grant();const original=s.adapter.observe;
 s.adapter.observe=async(req,signal)=>{
   const result=await original(req,signal);
   s.store.addRoomMember(s.input.roomId,"alice","bob",RoomRole.VIEWER);
   s.store.addRoomMember(s.input.roomId,"alice","bob",RoomRole.EDITOR);
   return result;
 };
 const result=await runVerifiedStructuralAction(s.policy,s.adapter,s.input);
 assert.equal(result.action.status,ActionStatus.CANCELLED);assert.equal(result.action.errorCode,"structural_dispatch_denied");
 assert.deepEqual(s.counts(),[1,0]);
});
test("transient grant revoke/regrant after dispatch cannot publish a result",async()=>{
 const s=setup();const grant=s.grant();const original=s.adapter.dispatch;
 s.adapter.dispatch=async(target,signal)=>{
   await original(target,signal);
   s.policy.revokeActionPermission(grant.grantId,"alice");s.grant();
 };
 const result=await runVerifiedStructuralAction(s.policy,s.adapter,s.input);
 assert.equal(result.action.status,ActionStatus.UNVERIFIED);assert.equal(result.action.errorCode,"structural_verification_denied");
 assert.equal(result.action.evidenceRef,null);assert.deepEqual(s.counts(),[1,1]);
});
test("transient room downgrade during second capture suppresses evidence; unrelated permission is stable",async()=>{
 const s=setup("bob");s.grant();const original=s.adapter.observe;
 s.adapter.observe=async(req,signal)=>{
   const result=await original(req,signal);
   if(s.counts()[0]===2){
     s.store.addRoomMember(s.input.roomId,"alice","bob",RoomRole.VIEWER);
     s.store.addRoomMember(s.input.roomId,"alice","bob",RoomRole.EDITOR);
   }
   return result;
 };
 const result=await runVerifiedStructuralAction(s.policy,s.adapter,s.input);
 assert.equal(result.action.status,ActionStatus.UNVERIFIED);assert.equal(result.action.evidenceRef,null);
 assert.deepEqual(s.counts(),[2,1]);
 const stable=setup();stable.grant();const dispatch=stable.adapter.dispatch;
 stable.adapter.dispatch=async(target,signal)=>{
   await dispatch(target,signal);
   stable.policy.grantActionPermission({...stable.input,resourceType:"local_resource",resourceId:"different",operation:"review"});
 };
 assert.equal((await runVerifiedStructuralAction(stable.policy,stable.adapter,stable.input)).action.status,ActionStatus.SUCCEEDED);
});

test("2D world verification requires its own permission and valid pre-dispatch world frame",async()=>{
  const s=setup();
  const input:HostStructuralActionInput={...s.input,adapterId:"game-state-2d",operation:"fixture.move",expectation:{kind:"world_position_changed_2d",elementId:"target",minDistance:5}};
  let captures=0, dispatches=0, x=0, malformed=false;
  const adapter:HostStructuralAdapter={
    adapterId:input.adapterId,
    async observe(){
      await sleep(4);const capturedAt=new Date().toISOString();
      const snapshot:EnvironmentObservation={observationId:"game2d-"+(++captures),environmentId:input.environmentId,adapterId:input.adapterId,capturedAt,
        frames:[new CoordinateFrame({frameId:"world",space:malformed?CoordinateSpace.VIEWPORT:CoordinateSpace.GAME_WORLD,width:100,height:100})],
        elements:[{elementId:"target",role:"player",frameId:"world",bounds:{x,y:0,width:1,height:1}}],
        evidence:[{source:EvidenceSource.API,capturedAt,description:""}],metadata:{worldIdentity:"a".repeat(64),gameDimension:"2d",gameTick:captures},events:[]};
      await sleep(4);return snapshot;
    },
    async dispatch(){dispatches++;await sleep(3);x+=5;}
  };
  const resourceId=structuralActionResourceId(input);
  assert.notEqual(resourceId,structuralActionResourceId({...input,expectation:{kind:"world_position_changed",elementId:"target",minDistance:5}}));
  assert.equal((await runVerifiedStructuralAction(s.policy,adapter,{...input,idempotencyKey:"denied"})).action.status,ActionStatus.DENIED);
  assert.equal(captures,0);
  s.policy.grantActionPermission({...input,resourceType:STRUCTURAL_ACTION_RESOURCE_TYPE,resourceId});
  const result=await runVerifiedStructuralAction(s.policy,adapter,input);
  assert.equal(result.action.status,ActionStatus.SUCCEEDED);assert.equal(dispatches,1);
  assert.equal((await runVerifiedStructuralAction(s.policy,adapter,input)).replayed,true);
  assert.equal(dispatches,1);
  malformed=true;
  const bad=await runVerifiedStructuralAction(s.policy,adapter,{...input,idempotencyKey:"bad-frame"});
  assert.equal(bad.action.status,ActionStatus.FAILED);assert.equal(bad.dispatchAttempted,false);assert.equal(dispatches,1);
});

test("local movement host refuses mixed geometry before dispatch, even if invalid world part would be projected away",async()=>{
  const s=setup();
  const input:HostStructuralActionInput={...s.input,expectation:{kind:"position_changed",elementId:"target",minDistance:5}};
  const grant=s.policy.grantActionPermission({...input,resourceType:STRUCTURAL_ACTION_RESOURCE_TYPE,resourceId:structuralActionResourceId(input)});
  assert.ok(grant);
  let dispatches=0;
  const adapter:HostStructuralAdapter={
    adapterId:input.adapterId,
    async observe(){
      const capturedAt=new Date().toISOString();
      return {observationId:"mixed",environmentId:input.environmentId,adapterId:input.adapterId,capturedAt,
        frames:[new CoordinateFrame({frameId:"viewport",space:CoordinateSpace.VIEWPORT,width:100,height:100})],
        elements:[{elementId:"target",role:"button",frameId:"viewport",bounds:{x:0,y:0,width:1,height:1},
          worldGeometry3D:{frameId:"other",basis:"right_handed_y_up",unit:"world",bounds:{x:NaN,y:0,z:0,width:1,height:1,depth:1}}}],
        evidence:[{source:EvidenceSource.STRUCTURAL,capturedAt,description:""}],metadata:{},events:[]};
    },
    async dispatch(){dispatches++;}
  };
  const result=await runVerifiedStructuralAction(s.policy,adapter,input);
  assert.equal(result.action.status,ActionStatus.FAILED);
  assert.equal(result.dispatchAttempted,false);
  assert.equal(dispatches,0);
});

test("host application verification runs only with its distinct grant and trusted local fixture",async()=>{
  const {HostApplicationAdapter}=await import("../adapters/host-application.js");
  const {CoordinateUnit}=await import("../environment/coordinates.js");
  const s=setup();
  let visible=false,revision=1,reads=0,dispatches=0;
  const real=new HostApplicationAdapter({
    adapterId:"fixture-inventory",environmentId:"fixture-app",authorize:actor=>actor==="alice",
    readState:()=>{reads++;return {schemaVersion:1,environmentId:"fixture-app",instanceId:"view-one",revision,capturedAt:new Date().toISOString(),
      frame:{width:100,height:100,unit:CoordinateUnit.DIP},
      elements:[{id:"control",role:"button",visible,bounds:{x:1,y:2,width:4,height:4}}]};},
  });
  const elementId=(await real.observe({environmentId:"fixture-app",requestedBy:"alice"})).elements[0].elementId;
  const input:HostStructuralActionInput={...s.input,adapterId:"fixture-inventory",environmentId:"fixture-app",operation:"fixture.show",
    expectation:{kind:"application_visibility",elementId,expected:true}};
  const adapter:HostStructuralAdapter={
    adapterId:input.adapterId,
    async observe(req){await sleep(4);const o=await real.observe(req);await sleep(4);return o;},
    async dispatch(){dispatches++;await sleep(3);visible=true;revision++;},
  };
  assert.equal((await runVerifiedStructuralAction(s.policy,adapter,{...input,idempotencyKey:"denied"})).action.status,ActionStatus.DENIED);
  assert.equal(reads,1);assert.equal(dispatches,0);
  const surface=structuralActionResourceId(input);
  assert.notEqual(surface,structuralActionResourceId({...input,expectation:{kind:"visibility",elementId,expected:true}}));
  s.policy.grantActionPermission({...input,resourceType:STRUCTURAL_ACTION_RESOURCE_TYPE,resourceId:surface});
  const result=await runVerifiedStructuralAction(s.policy,adapter,input);
  assert.equal(result.action.status,ActionStatus.SUCCEEDED);
  assert.equal(result.dispatchAttempted,true);assert.equal(dispatches,1);assert.equal(reads,3);
  assert.equal((await runVerifiedStructuralAction(s.policy,adapter,input)).replayed,true);
  assert.equal(dispatches,1);
});


test("host verification copies only selected target geometry and current evidence, preserving ambiguity", async () => {
  const s=setup();s.grant();
  let unrelatedReads=0;
  const adapter:HostStructuralAdapter={...s.adapter,async observe(request,signal){
    const snapshot=await s.adapter.observe(request,signal);
    const unrelated=Array.from({length:1000},(_,i)=>({
      elementId:"unrelated-"+i,
      get role(){unrelatedReads++;throw new Error("unrelated role read");},
      get bounds(){unrelatedReads++;throw new Error("unrelated geometry read");},
    }));
    const unrelatedFrame={frameId:"unrelated-frame",get width(){unrelatedReads++;throw new Error("unrelated frame read");}};
    return {...snapshot,elements:[...snapshot.elements,...unrelated] as EnvironmentObservation["elements"],
      frames:[unrelatedFrame] as unknown as EnvironmentObservation["frames"]};
  }};
  const result=await runVerifiedStructuralAction(s.policy,adapter,s.input);
  assert.equal(result.action.status,ActionStatus.SUCCEEDED);
  assert.equal(unrelatedReads,0);
  const ambiguous=setup();ambiguous.grant();
  const duplicate:HostStructuralAdapter={...ambiguous.adapter,async observe(request,signal){
    const snapshot=await ambiguous.adapter.observe(request,signal);
    return {...snapshot,elements:[...snapshot.elements,...snapshot.elements]};
  }};
  const rejected=await runVerifiedStructuralAction(ambiguous.policy,duplicate,ambiguous.input);
  assert.equal(rejected.action.status,ActionStatus.FAILED);
  assert.equal(rejected.dispatchAttempted,false);
});

test("Chromium checked host action binds exact state grant, skips unknown state, and enforces revocation", async()=>{
  const s=setup();
  const input:HostStructuralActionInput={...s.input,adapterId:"chromium-cdp-browser",
    expectation:{kind:"browser_checked",elementId:"cdp:"+"a".repeat(64),expected:true}};
  let captures=0,dispatches=0,state:string|undefined="false",afterState:string|undefined="true",revoke=false;
  let grantId:string;
  const adapter:HostStructuralAdapter={
    adapterId:input.adapterId,
    async observe(req) {
      assert.equal(req.includeLabels,false);assert.equal(req.includeVisualEvidence,false);
      assert.deepEqual(req.geometryTargetIds,[]);
      await sleep(5);
      const capturedAt=new Date().toISOString();
      const sample:EnvironmentObservation={observationId:"check-"+(++captures),adapterId:input.adapterId,environmentId:input.environmentId,capturedAt,
        frames:[],elements:[{elementId:input.expectation.elementId,role:"checkbox",label:"PRIVATE_CHECK_LABEL",
          attributes:{notChecked:"PRIVATE_CHECK_VALUE",...(state===undefined?{}:{checked:state})}}],
        evidence:[{source:EvidenceSource.STRUCTURAL,capturedAt,reference:input.environmentId,description:"PRIVATE_CHECK_DESCRIPTION"}],
        metadata:{source:"chrome-devtools-protocol",pageOrigin:"https://example.invalid",documentIdentity:"b".repeat(64)},events:[]};
      await sleep(5);return sample;
    },
    async dispatch(target) {
      assert.equal(structuralActionResourceId(target),structuralActionResourceId(input));
      dispatches++;await sleep(4);state=afterState;
      if(revoke)s.policy.revokeActionPermission(grantId,input.actorUserId);
    }
  };
  let result=await runVerifiedStructuralAction(s.policy,adapter,{...input,idempotencyKey:"denied"});
  assert.equal(result.action.status,ActionStatus.DENIED);assert.equal(captures,0);assert.equal(dispatches,0);
  grantId=s.policy.grantActionPermission({...input,resourceType:STRUCTURAL_ACTION_RESOURCE_TYPE,resourceId:structuralActionResourceId(input)}).grantId;
  result=await runVerifiedStructuralAction(s.policy,adapter,{...input,idempotencyKey:"other",expectation:{...input.expectation,kind:"browser_checked",expected:false}});
  assert.equal(result.action.status,ActionStatus.DENIED);assert.equal(captures,0);assert.equal(dispatches,0);
  result=await runVerifiedStructuralAction(s.policy,adapter,input);
  assert.equal(result.action.status,ActionStatus.SUCCEEDED);assert.equal(captures,2);assert.equal(dispatches,1);
  assert.match(result.action.evidenceRef!,/^structural:v1:sha256:[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(s.policy.exportSnapshot()),/PRIVATE_CHECK_|pageOrigin|documentIdentity|https:/);
  const replay=await runVerifiedStructuralAction(s.policy,adapter,input);assert.equal(replay.replayed,true);assert.equal(dispatches,1);
  result=await runVerifiedStructuralAction(s.policy,adapter,{...input,idempotencyKey:"already"});
  assert.equal(result.action.status,ActionStatus.CANCELLED);assert.equal(dispatches,1);
  state=undefined;
  result=await runVerifiedStructuralAction(s.policy,adapter,{...input,idempotencyKey:"unknown"});
  assert.equal(result.action.status,ActionStatus.FAILED);assert.equal(result.dispatchAttempted,false);assert.equal(dispatches,1);
  state="false";afterState=undefined;
  result=await runVerifiedStructuralAction(s.policy,adapter,{...input,idempotencyKey:"after-unknown"});
  assert.equal(result.action.status,ActionStatus.UNVERIFIED);assert.equal(dispatches,2);
  state="false";afterState="true";revoke=true;
  result=await runVerifiedStructuralAction(s.policy,adapter,{...input,idempotencyKey:"revoked"});
  assert.equal(result.action.status,ActionStatus.UNVERIFIED);assert.equal(result.action.evidenceRef,null);assert.equal(dispatches,3);
});
