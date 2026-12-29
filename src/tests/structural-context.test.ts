import assert from "node:assert/strict";
import test from "node:test";
import { compareStructuralObservations, diagnoseStructuralElement } from "../environment/context.js";
import { AxisDirection, CoordinateFrame, CoordinateOrigin, CoordinateSpace, CoordinateUnit } from "../environment/coordinates.js";
import type { EnvironmentObservation, ElementSnapshot } from "../environment/models.js";
import { ValidationError } from "../platform/models.js";

const baseFrame = new CoordinateFrame({ frameId: "v", space: CoordinateSpace.VIEWPORT, width: 800, height: 600,
  unit: CoordinateUnit.DIP, scaleFactor: 2, screenOffsetX: null, screenOffsetY: null });
const node = (id: string, overrides: Partial<ElementSnapshot> = {}): ElementSnapshot => ({
  elementId: id, role: "button", frameId: "v", bounds: { x: 20, y: 30, width: 100, height: 40 },
  ...overrides,
});
function observation(overrides: Partial<EnvironmentObservation> = {}): EnvironmentObservation {
  return {
    observationId: "o1", adapterId: "adapter", environmentId: "tab", capturedAt: "2026-01-01T00:00:00.000Z",
    frames: [baseFrame], elements: [node("button")], evidence: [], events: [], metadata: { elementsTruncated: false },
    ...overrides,
  };
}
test("structural delta reports changed fields without exporting labels, raw attributes, metadata or event payloads", () => {
  const previous = observation({
    elements: [node("a", { label: "privateA", visible: true, attributes: { arbitrary: "secret1" } }), node("gone")],
    metadata: { elementsTruncated: false, windowVisible: true, password: "privateMetadata" },
  });
  const current = observation({
    observationId: "o2", capturedAt: "2026-01-01T00:00:01.000Z",
    frames: [new CoordinateFrame({ ...baseFrame, width: 640 })],
    elements: [node("new"), node("a", { visible: false, bounds: { x: 40, y: 30, width: 100, height: 40 },
      label: "privateB", attributes: { arbitrary: "secret2" } })],
    metadata: { elementsTruncated: true, windowVisible: false, secret: "privateMetadata" },
    events: [{ eventId: "e", eventType: "arbitrary", occurredAt: "2026-01-01T00:00:01Z",
      schemaVersion: 1, payload: { private: "privateEvent" } }],
  });
  const delta = compareStructuralObservations(previous, current);
  assert.deepEqual(delta.changes, [
    { subject: "frame", id: "v", kind: "changed", fields: ["width"] },
    { subject: "element", id: "a", kind: "changed", fields: ["bounds", "visible"] },
    { subject: "element", id: "gone", kind: "no_longer_observed", fields: [] },
    { subject: "element", id: "new", kind: "first_observed", fields: [] },
  ]);
  assert.deepEqual(delta.windowStateChanged, ["windowVisible"]);
  assert.equal(delta.coverage, "bounded_or_unknown");
  assert.equal(delta.outputTruncated, false);
  assert.doesNotMatch(JSON.stringify(delta), /private|secret|password/i);
});
test("known page-origin changes avoid element identity continuity claims", () => {
  const first = observation({ metadata: { pageOrigin: "https://private-one.test", elementsTruncated: false } });
  const second = observation({ metadata: { pageOrigin: "https://private-two.test", elementsTruncated: false },
    elements: [node("changed")] });
  const delta = compareStructuralObservations(first, second);
  assert.equal(delta.pageOriginChanged, true);
  assert.deepEqual(delta.changes, []);
  assert.doesNotMatch(JSON.stringify(delta), /private-one|private-two/);
});
test("label and attribute-only differences do not appear in output", () => {
  const result = compareStructuralObservations(
    observation({ elements: [node("a", { label: "secret", attributes: { secret: "secret" } })] }),
    observation({ elements: [node("a", { label: "new secret", attributes: { secret: "more" } })] }));
  assert.equal(result.coverage, "adapter_reports_not_truncated");
  assert.deepEqual(result.changes, []);
});
test("rejects mixed scope, stale snapshots and duplicate identities", () => {
  assert.throws(() => compareStructuralObservations(observation(), observation({ adapterId: "other" })), ValidationError);
  assert.throws(() => compareStructuralObservations(observation(), observation({ environmentId: "other" })), ValidationError);
  assert.throws(() => compareStructuralObservations(observation(), observation({ capturedAt: "2025-01-01T00:00:00Z" })), ValidationError);
  assert.throws(() => compareStructuralObservations(observation(), observation({ frames: [baseFrame, baseFrame] })), ValidationError);
  assert.throws(() => diagnoseStructuralElement(observation({ elements: [node("a"), node("a")] }), "a"), ValidationError);
});
test("bounded delta output explicitly reports truncation", () => {
  const delta = compareStructuralObservations(observation({ elements: [] }),
    observation({ elements: Array.from({ length: 1_100 }, (_, i) => node(String(i))) }));
  assert.equal(delta.changes.length, 1_000);
  assert.equal(delta.outputTruncated, true);
  assert.throws(() => compareStructuralObservations(observation(),
    observation({ elements: Array.from({ length: 5_001 }, (_, i) => node(String(i))) })), ValidationError);
});
test("absence means not observed with unknown coverage rather than deleted or hidden", () => {
  const result = diagnoseStructuralElement(observation({
    elements: [], metadata: { elementsTruncated: true, windowActive: false },
  }), "missing");
  assert.deepEqual(result.findings.map(f => [f.code, f.basis]), [
    ["window_reported_inactive", "reported"],
    ["not_observed", "reported"],
    ["observation_bounded_or_unknown", "unknown"],
  ]);
  assert.equal(result.findings[0].observation.observationId, "o1");
});
test("local geometry distinguishes inside, outside, partly clipped, and empty rectangles without physical offset", () => {
  const examples: Array<[number, number, number, number, string]> = [
    [10, 20, 20, 20, "inside_frame"],
    [800, 0, 20, 20, "outside_frame"],
    [790, 590, 20, 20, "partly_outside_frame"],
    [10, 20, 0, 50, "zero_area"],
    [-10, -10, 20, 20, "partly_outside_frame"],
  ];
  for (const [x, y, width, height, expected] of examples) {
    const result = diagnoseStructuralElement(observation({
      elements: [node("button", { bounds: { x, y, width, height } })],
    }), "button");
    assert.deepEqual(result.findings.map(f => f.code), ["visibility_unreported", expected]);
  }
});
test("center-origin reversed axes use declared local frame rather than screen pixels", () => {
  const frame = new CoordinateFrame({ frameId: "v", space: CoordinateSpace.WINDOW, width: 400, height: 200,
    origin: CoordinateOrigin.CENTER, xAxis: AxisDirection.POSITIVE_LEFT, yAxis: AxisDirection.POSITIVE_UP,
    scaleFactor: 3, screenOffsetX: 333, screenOffsetY: -42 });
  const result = diagnoseStructuralElement(observation({
    frames: [frame], elements: [node("button", { visible: true, bounds: { x: 190, y: 0, width: 20, height: 10 } })],
  }), "button");
  assert.deepEqual(result.findings.map(f => f.code), ["partly_outside_frame"]);
  const reversed = new CoordinateFrame({ ...frame, origin: CoordinateOrigin.TOP_LEFT });
  assert.equal(diagnoseStructuralElement(observation({
    frames: [reversed], elements: [node("button", { visible: true, bounds: { x: -50, y: -40, width: 20, height: 10 } })],
  }), "button").findings[0].code, "inside_frame");
});
test("hidden and disabled indications stay distinct from geometry, and unsupported geometry remains unknown", () => {
  const result = diagnoseStructuralElement(observation({
    elements: [node("button", { visible: false, enabled: false, label: "secret" })],
    metadata: { windowVisible: false },
  }), "button");
  assert.deepEqual(result.findings.map(f => f.code), [
    "window_reported_hidden", "visibility_reported_hidden", "enabled_reported_false", "inside_frame",
  ]);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  const game = new CoordinateFrame({ frameId: "v", space: CoordinateSpace.GAME_WORLD, width: 800, height: 600 });
  for (const [frames, element] of [
    [[game], node("button")],
    [[], node("button")],
    [[baseFrame], node("button", { bounds: { x: NaN, y: 1, width: 10, height: 10 } })],
    [[baseFrame], node("button", { bounds: { x: 1, y: 1, width: -1, height: 10 } })],
  ] as [CoordinateFrame[], ElementSnapshot][]) {
    assert.equal(diagnoseStructuralElement(observation({ frames, elements: [element] }), "button").findings[1].code, "geometry_unavailable");
  }
});

import { StructuralContextSession } from "../environment/context.js";
import { ChromiumCdpBrowserAdapter } from "../adapters/chromium-cdp.js";

test("context session keeps separate scope and previous sample and commits only successful updates", () => {
  const session = new StructuralContextSession({ adapterId: "adapter", environmentId: "tab" });
  const firstBounds = { x: 0, y: 0, width: 20, height: 30 };
  const first = observation({ elements: [node("button", { bounds: firstBounds, label: "secret" })] });
  assert.equal(session.accept(first, ["button"]).delta, null);
  firstBounds.x = 500; // caller mutation must not change the stored sample
  assert.throws(() => session.accept(observation({ environmentId: "other" })), ValidationError);
  assert.throws(() => session.accept(observation(), ["", "new"]), ValidationError);
  assert.throws(() => session.accept(observation(), Array.from({ length: 65 }, (_, i) => String(i))), ValidationError);
  const result = session.accept(observation({
    observationId: "o2", capturedAt: "2026-01-01T00:00:01Z",
    elements: [node("button", { bounds: { x: 500, y: 0, width: 20, height: 30 }, label: "secret2" })],
  }), ["button", "missing"]);
  assert.deepEqual(result.delta?.changes, [{ subject: "element", id: "button", kind: "changed", fields: ["bounds"] }]);
  assert.equal(result.delta?.previous.observationId, "o1");
  assert.equal(result.diagnoses[1].findings[0].code, "not_observed");
  assert.doesNotMatch(JSON.stringify(result), /secret/i);
  session.reset();
  assert.equal(session.accept(first).delta, null);
});

class ContextFakeCdpSocket extends EventTarget {
  readyState = 1;
  readonly methods: string[] = [];
  constructor(private readonly width: number, private readonly x: number) { super(); }
  send(raw: string): void {
    const { id, method } = JSON.parse(raw);
    this.methods.push(method);
    let result: Record<string, unknown> = {};
    if (method === "Page.getFrameTree") result = {frameTree: {frame: {id: "root",loaderId: "loader",url: "https://example.test/?secret=foo"}}};
    else if (method === "Page.getLayoutMetrics") result = {
      cssVisualViewport: { clientWidth: this.width, clientHeight: 600, pageX: 0, pageY: 0, scale: 2 },
    };
    else if (method === "Accessibility.getFullAXTree") result = { nodes: [{
      nodeId: "button-node", backendDOMNodeId: 7, ignored: false,
      role: { value: "button" }, name: { value: "Private button label" }, properties: [],
    }] };
    else if (method === "DOM.getBoxModel") result = {
      model: { border: [this.x, 5, this.x + 100, 5, this.x + 100, 40, this.x, 40] },
    };
    queueMicrotask(() => {
      const event = new Event("message");
      Object.defineProperty(event, "data", { value: JSON.stringify({ id, result }) });
      this.dispatchEvent(event);
    });
  }
  close(): void { this.readyState = 3; this.dispatchEvent(new Event("close")); }
}
test("session consumes actual CDP adapter's read-only observations over fake transport", async () => {
  const sockets = [new ContextFakeCdpSocket(800, 100), new ContextFakeCdpSocket(400, 500)];
  let index = 0;
  const adapter = new ChromiumCdpBrowserAdapter({
    endpoint: "http://127.0.0.1:9222",
    fetcher: async () => new Response(JSON.stringify([{
      id: "tab", type: "page", title: "Private title", url: "https://example.test/?secret=foo",
      webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/tab",
    }])),
    socketFactory: () => sockets[index++],
  });
  const session = new StructuralContextSession({ adapterId: adapter.descriptor.adapterId, environmentId: "tab" });
  const first = await adapter.observe({ environmentId: "tab", requestedBy: "owner" });
  assert.equal(first.elements.length, 1);
  const id = first.elements[0].elementId;
  assert.ok(session.accept(first, [id]).diagnoses[0].findings.some(f => f.code === "inside_frame"));
  const second = await adapter.observe({ environmentId: "tab", requestedBy: "owner" });
  const update = session.accept(second, [id]);
  assert.ok(update.delta?.changes.some(c => c.subject === "frame" && c.fields.includes("width")));
  assert.ok(update.delta?.changes.some(c => c.id === id && c.fields.includes("bounds")));
  assert.ok(update.diagnoses[0].findings.some(f => f.code === "outside_frame"));
  assert.doesNotMatch(JSON.stringify(update), /Private title|Private button label|secret|example.test/);
  for (const socket of sockets) {
    assert.ok(socket.methods.includes("Accessibility.getFullAXTree"));
    assert.ok(socket.methods.every(m => m !== "Runtime.evaluate" && m !== "Page.captureScreenshot"));
  }
});

test("same-origin replacement and missing document IDs do not compare elements", () => {
  const a = observation({metadata:{pageOrigin:"https://example.test",documentIdentity:"a".repeat(64)}});
  const b = observation({observationId:"o2",metadata:{pageOrigin:"https://example.test",documentIdentity:"b".repeat(64)},elements:[]});
  const session = new StructuralContextSession({adapterId:"adapter",environmentId:"tab"});
  session.accept(a);
  const update = session.accept(b);
  assert.equal(update.delta?.documentBoundaryChanged,true);
  assert.deepEqual(update.delta?.changes,[]);
  assert.doesNotMatch(JSON.stringify(update), /a{64}|b{64}/);
  assert.equal(compareStructuralObservations(a, observation()).documentBoundaryChanged,true);
});

test("context summarizes bounded fresh known events without payloads, and suppresses replay", () => {
  const session=new StructuralContextSession({adapterId:"adapter",environmentId:"tab"});
  const ev=(eventId:string,eventType:string,occurredAt:string)=>({eventId,eventType,occurredAt,schemaVersion:1 as const,payload:{secret:"private event"}});
  const t0="2026-01-01T00:00:00.000Z", t1="2026-01-01T00:00:01.000Z",t2="2026-01-01T00:00:02.000Z";
  const first=session.accept(observation({capturedAt:t0,metadata:{eventCoverage:"sample_only"},events:[ev("private-id","page_loaded",t0),ev("private-id","page_loaded",t0),ev("other","private-unknown",t0),ev("future","document_updated",t2)]}));
  assert.deepEqual(first.eventSummary,{coverage:"sample_only",counts:[{kind:"page_loaded",count:1}],truncated:false,
    sourceRevision:null,sourceContinuity:"unknown",eventOrder:"unknown",sequenceGap:"unknown",staleEvents:false,duplicateEvents:true});
  assert.equal(first.sampleSequence,1);
  const second=session.accept(observation({observationId:"o2",capturedAt:t1,events:[ev("private-id","page_loaded",t1),ev("stale","window_activated",t0),ev("new","viewport_resized",t1)]}));
  assert.deepEqual(second.eventSummary.counts,[{kind:"viewport_resized",count:1}]);
  assert.equal(second.eventSummary.coverage,"unknown");
  assert.equal(second.sampleSequence,2);
  assert.doesNotMatch(JSON.stringify([first,second]),/private|secret|"future"|"stale"/);
  assert.throws(()=>session.accept(observation({observationId:"o2",capturedAt:t2})),ValidationError);
  session.reset();
  const after=session.accept(observation({capturedAt:t1,events:[ev("private-id","page_loaded",t1)]}));
  assert.equal(after.sampleSequence,1);
  assert.deepEqual(after.eventSummary.counts,[{kind:"page_loaded",count:1}]);
});
test("context event projection always bounds per-sample input",()=>{
  const session=new StructuralContextSession({adapterId:"adapter",environmentId:"tab"});
  const sample=observation();
  const update=session.accept({...sample,events:Array.from({length:300},(_,i)=>({eventId:"event"+i,eventType:"document_updated",occurredAt:sample.capturedAt,schemaVersion:1,payload:{}}))});
  assert.deepEqual(update.eventSummary,{coverage:"unknown",counts:[{kind:"document_updated",count:256}],truncated:true,
    sourceRevision:null,sourceContinuity:"unknown",eventOrder:"unknown",sequenceGap:"unknown",staleEvents:false,duplicateEvents:false});
});

test("explicit geometry targets opt in to bounded numeric facts without labels or screen guesses", () => {
  const session = new StructuralContextSession({adapterId:"adapter",environmentId:"tab"});
  const source = observation({
    elements: [node("selected", {label:"private label",attributes:{secret:"raw"},bounds:{x:-10,y:20,width:50,height:25}}),
      node("not-selected",{bounds:{x:777,y:0,width:10,height:10}}),
      node("unknown-frame",{frameId:"missing"}), node("invalid",{bounds:{x:NaN,y:0,width:10,height:10}})],
  });
  assert.equal(session.accept(source).geometry, undefined);
  const update = session.accept({...source,observationId:"o2"}, [], ["selected","unknown-frame","invalid","absent"]);
  assert.deepEqual(update.geometry, [
    {elementId:"selected",presence:"observed",local2D:{frame:{frameId:"v",space:"viewport",width:800,height:600,unit:"dip",origin:"top_left",xAxis:"positive_right",yAxis:"positive_down",scaleFactor:2,screenOffsetX:null,screenOffsetY:null},bounds:{x:-10,y:20,width:50,height:25}},world3D:null},
    {elementId:"unknown-frame",presence:"observed",local2D:null,world3D:null},
    {elementId:"invalid",presence:"observed",local2D:null,world3D:null},
    {elementId:"absent",presence:"not_observed",local2D:null,world3D:null},
  ]);
  assert.doesNotMatch(JSON.stringify(update.geometry),/private|secret|raw|777|not-selected/);
});
test("3D world geometry stays separate from 2D, invalid selections do not advance sample", () => {
  const session = new StructuralContextSession({adapterId:"adapter",environmentId:"tab"});
  const world = {frameId:"world",basis:"right_handed_y_up" as const,unit:"world" as const,bounds:{x:2,y:3,z:-5,width:1,height:2,depth:3}};
  const sample = observation({elements:[node("entity",{frameId:null,bounds:null,worldGeometry3D:world})]});
  for (const ids of [["entity","entity"],[""],Array.from({length:65},(_,i)=>String(i))]) {
    assert.throws(()=>session.accept(sample,[],ids),ValidationError);
  }
  const result = session.accept(sample,[],["entity"]);
  assert.equal(result.sampleSequence,1);assert.equal(result.delta,null);
  assert.deepEqual(result.geometry,[{elementId:"entity",presence:"observed",local2D:null,world3D:world}]);
  world.bounds.x=999;
  assert.equal(result.geometry?.[0].world3D?.bounds.x,2);
});

test("geometry diagnosis names missing, invalid, unsupported and world-only evidence separately", () => {
  const world = new CoordinateFrame({ frameId: "v", space: CoordinateSpace.GAME_WORLD, width: 800, height: 600 });
  const cases = [
    { frames: [baseFrame], elements: [node("button", { bounds: null })], reason: "bounds_unreported" },
    { frames: [baseFrame], elements: [node("button", { bounds: { x: 0, y: 0, width: -1, height: 2 } })], reason: "bounds_invalid" },
    { frames: [], elements: [node("button")], reason: "frame_unavailable" },
    { frames: [new CoordinateFrame({ ...baseFrame, space: CoordinateSpace.CUSTOM })], elements: [node("button")], reason: "frame_unsupported" },
    { frames: [world], elements: [node("button")], reason: "world_geometry_only" },
  ];
  for (const { reason, ...snapshot } of cases) {
    const finding = diagnoseStructuralElement(observation(snapshot), "button").findings.find(f => f.code === "geometry_unavailable");
    assert.equal(finding?.geometryIssue, reason);
    assert.equal(finding?.basis, "unknown");
  }
});

test("session distinguishes observed disappearance, document replacement and world replacement", () => {
  const cases = [
    { previous: { documentIdentity: "a".repeat(64) }, current: { documentIdentity: "b".repeat(64) }, expected: "document_boundary" },
    { previous: { worldIdentity: "a".repeat(64) }, current: { worldIdentity: "b".repeat(64) }, expected: "world_boundary" },
    { previous: {}, current: {}, expected: "no_longer_observed" },
  ];
  for (const { previous, current, expected } of cases) {
    const session = new StructuralContextSession({ adapterId: "adapter", environmentId: "tab" });
    session.accept(observation({ metadata: previous }));
    const update = session.accept(observation({
      observationId: "o2", elements: [], metadata: { ...current, elementsTruncated: true, windowVisible: false },
    }), ["button"]);
    assert.equal(update.diagnoses[0].continuity, expected);
    assert.deepEqual(update.diagnoses[0].findings.map(f => f.code),
      ["window_reported_hidden", "not_observed", "observation_bounded_or_unknown"]);
    assert.doesNotMatch(JSON.stringify(update.diagnoses), /a{64}|b{64}/);
  }
});
