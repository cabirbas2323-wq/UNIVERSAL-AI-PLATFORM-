import { verifyStructuralAction } from "../environment/action-verification.js";
import { projectBrowserViewportSize } from "../environment/browser-viewport-verification.js";
import { StructuralContextSession } from "../environment/context.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ChromiumCdpBrowserAdapter,
  type ChromiumCdpBrowserAdapterOptions,
} from "../adapters/chromium-cdp.js";

const targetList = [
  {
    id: "tab-one",
    type: "page",
    title: "Private dashboard title",
    url: "https://example.test/account?token=must-not-leak",
    webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/tab-one",
  },
];

const axNodes = [
  {
    nodeId: "root",
    backendDOMNodeId: 1,
    ignored: false,
    role: { value: "RootWebArea" },
    name: { value: "Example" },
    properties: [],
  },
  {
    nodeId: "button",
    backendDOMNodeId: 2,
    ignored: false,
    role: { value: "button" },
    name: { value: "Save report" },
    properties: [
      { name: "disabled", value: { value: false } },
      { name: "focusable", value: { value: true } },
      { name: "focused", value: { value: false } },
    ],
  },
  {
    nodeId: "input",
    backendDOMNodeId: 3,
    ignored: false,
    role: { value: "textField" },
    name: { value: "Email address" },
    properties: [
      { name: "value", value: { value: "secret@example.test" } },
      { name: "required", value: { value: true } },
    ],
  },
  {
    nodeId: "generic",
    backendDOMNodeId: 4,
    ignored: false,
    role: { value: "generic" },
    name: { value: "Unneeded page text" },
    properties: [],
  },
  {
    nodeId: "ignored",
    backendDOMNodeId: 5,
    ignored: true,
    role: { value: "button" },
    name: { value: "Hidden action" },
    properties: [],
  },
];

class FakeCdpSocket extends EventTarget {
  public readyState = 0;
  public frameReads = 0;
  public notifications: Record<string, unknown>[] = [];
  public loaders = ["loader-a", "loader-a"];
  public screenshotData: string | undefined;
  public viewportPageY=5;
  public viewportSampleKind="cssVisualViewport";
  public viewportScale:number|undefined=1;
  public layoutReads = 0;
  public nodes: unknown = axNodes;
  public border = [10, 20, 110, 20, 110, 60, 10, 60];
  public onBoxRead?: () => void;
  public onScreenshot?:()=>void;
  public readonly calls: Array<{ method: string; params: Record<string, unknown> }> = [];

  constructor() {
    super();
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    });
  }

  send(raw: string): void {
    const message = JSON.parse(raw) as {
      id: number;
      method: string;
      params: Record<string, unknown>;
    };
    this.calls.push({ method: message.method, params: message.params });

    let result: Record<string, unknown> = {};
    if (message.method === "Page.getFrameTree") {
      result = { frameTree: { frame: { id: "root-frame", loaderId: this.loaders[this.frameReads++], url: "https://example.test/account?token=must-not-leak" } } };
    } else if (message.method === "Page.getLayoutMetrics") {
      this.layoutReads++;
      result = {
        [this.viewportSampleKind]: {
          clientWidth: 800,
          clientHeight: 600,
          pageX: 2,
          pageY: this.viewportPageY,
          scale: this.viewportScale,
        },
      };
    } else if (message.method === "Page.captureScreenshot") {
      this.onScreenshot?.(); result={data:this.screenshotData};
    } else if (message.method === "Accessibility.getFullAXTree") {
      result = { nodes: this.nodes };
    } else if (message.method === "DOM.getBoxModel") {
      this.onBoxRead?.();
      result = {
        model: {
          border: this.border,
        },
      };
    }

    queueMicrotask(() => {
      if (message.method === "Page.getLayoutMetrics" && this.layoutReads === 1) for (const notification of this.notifications) {
        const ev = new Event("message");
        Object.defineProperty(ev,"data",{value:JSON.stringify(notification)});
        this.dispatchEvent(ev);
      }
      const event = new Event("message");
      Object.defineProperty(event, "data", {
        value: JSON.stringify({ id: message.id, result }),
      });
      this.dispatchEvent(event);
    });
  }

  close(): void {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}

function makeAdapter(
  extra: Partial<ChromiumCdpBrowserAdapterOptions> = {}
): { adapter: ChromiumCdpBrowserAdapter; socket: FakeCdpSocket; fetchCount: () => number } {
  const socket = new FakeCdpSocket();
  let fetchCalls = 0;
  const adapter = new ChromiumCdpBrowserAdapter({
    endpoint: "http://127.0.0.1:9222",
    fetcher: async () => {
      fetchCalls += 1;
      return new Response(JSON.stringify(targetList), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    socketFactory: () => socket,
    ...extra,
  });
  return { adapter, socket, fetchCount: () => fetchCalls };
}

test("lists local Chromium page targets without exposing URL paths or titles", async () => {
  const { adapter } = makeAdapter();
  assert.deepEqual(await adapter.listTargets(), [
    { environmentId: "tab-one", pageOrigin: "https://example.test" },
  ]);
});

test("observes accessibility roles and viewport geometry without collecting page values", async () => {
  const { adapter, socket } = makeAdapter();
  const observation = await adapter.observe({
    environmentId: "tab-one",
    requestedBy: "owner",
  });

  assert.equal(observation.adapterId, "chromium-cdp-browser");
  assert.equal(observation.elements.length, 2);
  assert.deepEqual(
    observation.elements.map((element) => element.role),
    ["button", "textbox"]
  );
  assert.equal(observation.elements[0].bounds?.x, 8);
  assert.equal(observation.elements[0].bounds?.y, 15);
  assert.equal(observation.elements[0].bounds?.width, 100);
  assert.equal(observation.elements[0].bounds?.height, 40);
  assert.equal(observation.elements[0].label, undefined);
  assert.equal(observation.elements[1].label, undefined);
  assert.deepEqual(observation.elements[1].attributes, { required: "true" });
  assert.equal(observation.frames[0].space, "viewport");
  assert.equal(observation.frames[0].screenOffsetX, null);
  assert.equal(observation.frames[0].screenOffsetY, null);
  assert.equal(observation.metadata.pageOrigin, "https://example.test");
  assert.equal(observation.metadata.pageTitle, undefined);
  assert.equal(observation.metadata.formValuesCollected, false);
  assert.equal(observation.metadata.cookiesAndStorageCollected, false);
  assert.equal(observation.metadata.screenshotsCollected, false);
  assert.equal(JSON.stringify(observation).includes("secret@example.test"), false);
  assert.equal(JSON.stringify(observation).includes("token=must-not-leak"), false);
  assert.equal(JSON.stringify(observation).includes("Private dashboard title"), false);
  assert.ok(socket.calls.some((call) => call.method === "Accessibility.getFullAXTree"));
  assert.ok(socket.calls.some((call) => call.method === "Accessibility.disable"));
  assert.ok(socket.calls.every((call) => call.method !== "Runtime.evaluate"));
  assert.ok(socket.calls.every((call) => call.method !== "Page.captureScreenshot"));
});

test("labels and page title are included only when explicitly opted in", async () => {
  const { adapter } = makeAdapter();
  const observation = await adapter.observe({
    environmentId: "tab-one",
    requestedBy: "owner",
    includeLabels: true,
    includePageTitle: true,
  });

  assert.equal(observation.elements[0].label, "Save report");
  assert.equal(observation.elements[1].label, "Email address");
  assert.equal(observation.metadata.pageTitle, "Private dashboard title");
  assert.equal(JSON.stringify(observation).includes("secret@example.test"), false);
});

test("requires an explicit target when multiple browser tabs are available", async () => {
  const { adapter } = makeAdapter({
    fetcher: async () =>
      new Response(
        JSON.stringify([
          ...targetList,
          {
            ...targetList[0],
            id: "tab-two",
            webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/tab-two",
          },
        ]),
        { status: 200 }
      ),
  });
  await assert.rejects(
    () => adapter.observe({ environmentId: "", requestedBy: "owner" }),
    /More than one Chrome page/
  );
});

test("rejects non-loopback DevTools endpoints before making a network request", async () => {
  let networkCalls = 0;
  const adapter = new ChromiumCdpBrowserAdapter({
    endpoint: "http://192.168.1.20:9222",
    fetcher: async () => {
      networkCalls += 1;
      return new Response("[]", { status: 200 });
    },
    socketFactory: () => new FakeCdpSocket(),
  });
  await assert.rejects(() => adapter.listTargets(), /loopback/);
  assert.equal(networkCalls, 0);
});

test("rejects target WebSocket URLs that do not point to loopback", async () => {
  const adapter = new ChromiumCdpBrowserAdapter({
    endpoint: "http://127.0.0.1:9222",
    fetcher: async () =>
      new Response(
        JSON.stringify([
          {
            ...targetList[0],
            webSocketDebuggerUrl: "ws://192.168.1.20:9222/devtools/page/remote",
          },
        ]),
        { status: 200 }
      ),
    socketFactory: () => new FakeCdpSocket(),
  });
  assert.deepEqual(await adapter.listTargets(), []);
  await assert.rejects(
    () => adapter.observe({ environmentId: "tab-one", requestedBy: "owner" }),
    /not found/
  );
});

test("target discovery rejects misbound same-port local WebSocket targets before connecting", async () => {
  for (const url of [
    "ws://127.0.0.1:9222/devtools/page/another-tab",
    "ws://127.0.0.1:9222/devtools/browser/tab-one",
    "ws://localhost:9222/devtools/page/tab-one",
    "ws://[::1]:9222/devtools/page/tab-one",
    "ws://127.0.0.1:9222/devtools/page/tab-one?session=other",
    "ws://127.0.0.1:9222/devtools/page/tab-one#other",
    "ws://127.0.0.1:9222/devtools/page/tab-one?",
    "ws://127.0.0.1:9222/devtools/page/tab-one#",
    "ws://127.0.0.1:9222/devtools/page/tab-one%2Fother",
  ]) {
    let socketCalls = 0;
    const adapter = new ChromiumCdpBrowserAdapter({
      endpoint: "http://127.0.0.1:9222",
      fetcher: async () => new Response(JSON.stringify([{ ...targetList[0], webSocketDebuggerUrl: url }])),
      socketFactory: () => { socketCalls++; return new FakeCdpSocket(); },
    });
    assert.deepEqual(await adapter.listTargets(), [], url);
    await assert.rejects(adapter.observe({ environmentId: "tab-one", requestedBy: "owner" }), /not found/);
    assert.equal(socketCalls, 0, url);
  }
});

test("target discovery accepts only canonical bounded page identity paths and rejects ambiguous duplicates", async () => {
  for (const id of ["tab with spaces", "tab?option", "../tab", "t".repeat(129)]) {
    const { adapter } = makeAdapter({
      fetcher: async () => new Response(JSON.stringify([{ ...targetList[0], id,
        webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/" + id }])),
    });
    assert.deepEqual(await adapter.listTargets(), [], id);
  }
  let sockets = 0;
  const adapter = new ChromiumCdpBrowserAdapter({
    endpoint: "http://127.0.0.1:9222",
    fetcher: async () => new Response(JSON.stringify([targetList[0], { ...targetList[0], url: "https://another.test" }])),
    socketFactory: () => { sockets++; return new FakeCdpSocket(); },
  });
  await assert.rejects(adapter.listTargets(), /ambiguous/);
  await assert.rejects(adapter.observe({ environmentId: "tab-one", requestedBy: "owner" }), /ambiguous/);
  assert.equal(sockets, 0);
  const many = Array.from({ length: 100 }, (_, i) => ({ ...targetList[0], id: "tab-" + i,
    webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/tab-" + i }));
  const truncated = makeAdapter({ fetcher: async () => new Response(JSON.stringify([...many, many[0]])) });
  await assert.rejects(truncated.adapter.listTargets(), /ambiguous/);
});

test("explicit local IPv6 and localhost endpoint bindings remain supported", async () => {
  for (const host of ["localhost", "[::1]"]) {
    const { adapter } = makeAdapter({
      endpoint: "http://" + host + ":9222",
      fetcher: async () => new Response(JSON.stringify([{ ...targetList[0],
        webSocketDebuggerUrl: "ws://" + host + ":9222/devtools/page/tab-one" }])),
    });
    assert.deepEqual(await adapter.listTargets(), [{ environmentId: "tab-one", pageOrigin: "https://example.test" }]);
  }
});

test("target listing stops reading and cancels an oversized byte stream before EOF", async () => {
  let pulls = 0, cancelled = false, sockets = 0;
  const chunk = new Uint8Array(128 * 1024).fill(0x61);
  const adapter = new ChromiumCdpBrowserAdapter({
    endpoint: "http://127.0.0.1:9222",
    fetcher: async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        if (++pulls > 20) controller.close();
        else controller.enqueue(chunk);
      },
      cancel() { cancelled = true; },
    })),
    socketFactory: () => { sockets++; return new FakeCdpSocket(); },
  });
  await assert.rejects(adapter.listTargets(), /response-size limit/);
  assert.equal(cancelled, true);
  assert.ok(pulls < 20, "must stop before consuming the entire response");
  assert.equal(sockets, 0);
});

test("target listing timeout cancels a stalled body without exposing transport data", async () => {
  let cancelled = false;
  const adapter = new ChromiumCdpBrowserAdapter({
    endpoint: "http://127.0.0.1:9222", commandTimeoutMs: 20,
    fetcher: async () => new Response(new ReadableStream<Uint8Array>({
      pull() { return new Promise<void>(resolve => setTimeout(resolve, 80)); },
      cancel() { cancelled = true; },
    })),
  });
  await assert.rejects(adapter.listTargets(), /target listing timed out/);
  assert.equal(cancelled, true);
});

test("does not accept requests for visual evidence", async () => {
  const { adapter, fetchCount } = makeAdapter();
  await assert.rejects(
    () =>
      adapter.observe({
        environmentId: "tab-one",
        requestedBy: "owner",
        includeVisualEvidence: true,
      }),
    /structural-only/
  );
  assert.equal(fetchCount(), 0);
});


test("does not follow HTTP redirects from the local DevTools endpoint", async () => {
  let redirectMode: RequestRedirect | undefined;
  const adapter = new ChromiumCdpBrowserAdapter({
    endpoint: "http://127.0.0.1:9222",
    fetcher: async (_input, init) => {
      redirectMode = init?.redirect;
      return new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      });
    },
    socketFactory: () => new FakeCdpSocket(),
  });
  await assert.rejects(() => adapter.listTargets(), /HTTP 302/);
  assert.equal(redirectMode, "manual");
});

test("rejects same-origin document navigation during sampling", async () => {
  const { adapter, socket } = makeAdapter();
  socket.loaders = ["loader-a", "loader-b"];
  await assert.rejects(adapter.observe({ environmentId: "tab-one", requestedBy: "owner" }), /document changed during observation/);
  assert.equal(socket.readyState, 3);
});
test("observation has an opaque document fingerprint not raw loader or URL", async () => {
  const { adapter } = makeAdapter();
  const o = await adapter.observe({ environmentId: "tab-one", requestedBy: "owner" });
  assert.match(String(o.metadata.documentIdentity), /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(o), /loader-a|root-frame|token=must-not-leak/);
});
test("missing top-level loader fails closed", async () => {
  const { adapter, socket } = makeAdapter();
  socket.loaders = [""];
  await assert.rejects(adapter.observe({ environmentId: "tab-one", requestedBy: "owner" }), /valid document identity/);
});

test("document scoped element IDs cannot target a replacement document", async () => {
  const first = makeAdapter();
  const second = makeAdapter();
  second.socket.loaders = ["loader-b", "loader-b"];
  const a = await first.adapter.observe({environmentId:"tab-one",requestedBy:"owner"});
  const b = await second.adapter.observe({environmentId:"tab-one",requestedBy:"owner"});
  assert.match(a.elements[0].elementId, /^cdp:[a-f0-9]{64}$/);
  assert.notEqual(a.elements[0].elementId,b.elements[0].elementId);
  assert.equal(a.elements[0].visible,null);
  assert.equal(a.elements[0].enabled,true);
  assert.equal(a.elements[1].enabled,null);
  assert.ok(!a.elements[0].elementId.includes(String(a.metadata.documentIdentity)));
});

test("CDP captures only allowlisted notification kinds during a sample, never params", async () => {
  const { adapter,socket } = makeAdapter();
  socket.notifications = [
    {method:"Page.frameResized",params:{secret:"secret-content"}},
    {method:"Accessibility.nodesUpdated",params:{nodes:[{name:"secret-ax"}]}},
    {method:"Network.webSocketFrameReceived",params:{secret:"secret-ignored"}},
  ];
  const observation = await adapter.observe({environmentId:"tab-one",requestedBy:"owner"});
  assert.deepEqual(observation.events.map(e=>[e.eventType,e.sequence,e.payload]), [["viewport_resized",1,{}],["accessibility_updated",2,{}]]);
  assert.equal(observation.metadata.eventCoverage,"sample_only");
  assert.equal(observation.metadata.eventsTruncated,false);
  assert.doesNotMatch(JSON.stringify(observation.events),/secret|Network/);
});
test("CDP event flood caps recorded notifications and reports truncation", async () => {
  const {adapter,socket}=makeAdapter();
  socket.notifications=Array.from({length:300},()=>({method:"DOM.documentUpdated",params:{secret:"not-retained"}}));
  const observation=await adapter.observe({environmentId:"tab-one",requestedBy:"owner"});
  assert.equal(observation.events.length,256);
  assert.equal(observation.metadata.eventsTruncated,true);
  assert.ok(observation.events.every(e=>Object.keys(e.payload).length===0));
});

function dummyPngHeader(width=8,height=8):string{
  const b=Buffer.alloc(33);Buffer.from([137,80,78,71,13,10,26,10]).copy(b);b.writeUInt32BE(13,8);b.write("IHDR",12);b.writeUInt32BE(width,16);b.writeUInt32BE(height,20);return b.toString("base64");
}
function visualSetup(configure?:(socket:FakeCdpSocket)=>void){
  const structuralSocket=new FakeCdpSocket();let captureSocket:FakeCdpSocket|undefined,opened=0,decoded=0,authorized=true;
  const {adapter}=makeAdapter({socketFactory:()=>{
    if(opened++===0)return structuralSocket;
    captureSocket=new FakeCdpSocket();captureSocket.screenshotData=dummyPngHeader();configure?.(captureSocket);return captureSocket;
  }});
  const session=adapter.createVisualFallbackSession({environmentId:"tab-one",ownerId:"owner",authorize:()=>authorized,decodePng:()=>{
    decoded++;const rgba=new Uint8Array(8*8*4);rgba.fill(255);return {width:8,height:8,rgba};
  }});
  return {adapter,session,opened:()=>opened,decoded:()=>decoded,socket:()=>captureSocket,revoke:()=>{authorized=false;}};
}
test("explicit CDP fallback is separate from structural observe and does not expose pixels",async()=>{
  const f=visualSetup();const structural=await f.adapter.observe({environmentId:"tab-one",requestedBy:"owner"});
  const req={requestedBy:"owner",includeVisualEvidence:true,elementId:"missing",structural};
  await assert.rejects(()=>f.session.sample({...req,includeVisualEvidence:false}),/opt-in/);
  assert.equal(f.opened(),1);
  const visual=await f.session.sample(req);
  assert.equal(visual.status,"sampled");assert.equal(f.decoded(),1);assert.equal(f.socket()?.calls.filter(c=>c.method==="Page.captureScreenshot").length,1);
  assert.doesNotMatch(JSON.stringify(visual),/loader-a|rgba|data:image|token=|example.test/);
  assert.equal(structural.metadata.screenshotsCollected,false);
});
test("CDP fallback refuses navigation before capture, and rejects navigation after without decoding",async()=>{
  for(const loaders of [["changed","changed"],["loader-a","changed"]]){
    const f=visualSetup(s=>{s.loaders=loaders;});
    const structural=await f.adapter.observe({environmentId:"tab-one",requestedBy:"owner"});
    await assert.rejects(()=>f.session.sample({requestedBy:"owner",includeVisualEvidence:true,elementId:"missing",structural}),/document|viewport changed/);
    assert.equal(f.decoded(),0);
    assert.equal(f.socket()?.calls.filter(c=>c.method==="Page.captureScreenshot").length,loaders[0]==="changed"?0:1);
  }
});
test("CDP fallback rejects forged/oversized PNG header before decoder and honors revocation",async()=>{
  const f=visualSetup(s=>{s.screenshotData=dummyPngHeader(50000,50000);});
  const structural=await f.adapter.observe({environmentId:"tab-one",requestedBy:"owner"});
  await assert.rejects(()=>f.session.sample({requestedBy:"owner",includeVisualEvidence:true,elementId:"missing",structural}),/dimensions exceed/);
  assert.equal(f.decoded(),0);
  const g=visualSetup(s=>{s.onScreenshot=()=>g.revoke();});
  const sample=await g.adapter.observe({environmentId:"tab-one",requestedBy:"owner"});
  await assert.rejects(()=>g.session.sample({requestedBy:"owner",includeVisualEvidence:true,elementId:"missing",structural:sample}),/not authorized/);
  assert.equal(g.decoded(),0);
});

test("CDP fallback refuses stale scroll or missing viewport fingerprint without taking screenshot",async()=>{
  const f=visualSetup(s=>{s.viewportPageY=60;});
  const structural=await f.adapter.observe({environmentId:"tab-one",requestedBy:"owner"});
  await assert.rejects(()=>f.session.sample({requestedBy:"owner",includeVisualEvidence:true,elementId:"missing",structural}),/viewport changed/);
  assert.equal(f.socket()?.calls.some(c=>c.method==="Page.captureScreenshot"),false);
  const g=visualSetup();const sample=await g.adapter.observe({environmentId:"tab-one",requestedBy:"owner"});
  await assert.rejects(()=>g.session.sample({requestedBy:"owner",includeVisualEvidence:true,elementId:"missing",structural:{...sample,metadata:{...sample.metadata,visualViewportIdentity:null}}}),/known structural document and viewport/);
  assert.equal(g.opened(),1);
});

test("rejects mixed viewport geometry when scrolling during an accessibility sample", async () => {
  const { adapter, socket } = makeAdapter();
  socket.onBoxRead = () => { socket.viewportPageY = 35; };
  await assert.rejects(adapter.observe({ environmentId: "tab-one", requestedBy: "owner" }),
    /viewport changed during observation/);
});

test("missing AX children and ambiguous node identities lower coverage without fabricating element IDs", async () => {
  const { adapter } = makeAdapter();
  const next = makeAdapter();
  const request = { environmentId: "tab-one", requestedBy: "owner" };
  const initial = await adapter.observe(request);
  const id = initial.elements[0].elementId;
  const context = new StructuralContextSession({ adapterId: initial.adapterId, environmentId: initial.environmentId });
  context.accept(initial);
  next.socket.nodes = [
    { ...axNodes[0], childIds: ["missing-child"] },
    axNodes[1],
    { ...axNodes[1], nodeId: "different-ax-id" },
    { role: { value: "button" } },
    axNodes[2],
  ];
  const second = await next.adapter.observe(request);
  assert.equal(second.elements.length, 1);
  assert.equal(second.elements[0].elementId, initial.elements[1].elementId);
  assert.equal(second.metadata.accessibilityTreeTruncated, true);
  assert.equal(second.metadata.elementsTruncated, true);
  const update = context.accept(second, [id], [id]);
  assert.equal(update.delta?.coverage, "bounded_or_unknown");
  assert.equal(update.geometry?.[0].presence, "not_observed");
  assert.ok(update.diagnoses[0].findings.some(finding => finding.code === "observation_bounded_or_unknown"));
});

test("an invalid CDP quad keeps the element and withholds its geometry", async () => {
  const { adapter, socket } = makeAdapter();
  socket.border.push(1);
  const sample = await adapter.observe({ environmentId: "tab-one", requestedBy: "owner" });
  assert.equal(sample.elements.length, 2);
  const context = new StructuralContextSession({ adapterId: sample.adapterId, environmentId: sample.environmentId });
  const id = sample.elements[0].elementId;
  const update = context.accept(sample, [id], [id]);
  assert.equal(update.geometry?.[0].presence, "observed");
  assert.equal(update.geometry?.[0].local2D, null);
  assert.ok(update.diagnoses[0].findings.some(finding => finding.code === "geometry_unavailable"));
});

test("rejects detectable accessibility semantic change between AX tree and box collection in same document", async () => {
  const { adapter, socket } = makeAdapter();
  socket.onBoxRead = () => {
    const changed = structuredClone(axNodes);
    changed[1].properties![0].value.value = true;
    socket.nodes = changed;
  };
  await assert.rejects(adapter.observe({ environmentId: "tab-one", requestedBy: "owner" }),
    /accessibility state changed during observation/);
  assert.equal(socket.readyState, 3);
});

test("rejects replacement/disappearance of a selected accessibility identity during box collection", async () => {
  const { adapter, socket } = makeAdapter();
  socket.onBoxRead = () => { socket.nodes = axNodes.filter(node => node.nodeId !== "button"); };
  await assert.rejects(adapter.observe({ environmentId: "tab-one", requestedBy: "owner" }),
    /accessibility state changed during observation/);
});

test("AX reconciliation ignores omitted labels and raw values, but checks explicitly requested labels", async () => {
  for (const includeLabels of [false, true]) {
    const { adapter, socket } = makeAdapter();
    socket.onBoxRead = () => {
      const changed = structuredClone(axNodes);
      changed[1].name.value = "Private changed label";
      changed[2].properties![0].value.value = "Private changed input";
      socket.nodes = changed;
    };
    if (includeLabels) await assert.rejects(adapter.observe({ environmentId: "tab-one", requestedBy: "owner", includeLabels }),
      /accessibility state changed during observation/);
    else {
      const observation = await adapter.observe({ environmentId: "tab-one", requestedBy: "owner" });
      assert.equal(observation.elements.length, 2);
      assert.doesNotMatch(JSON.stringify(observation), /Private changed|secret@example/);
    }
  }
});

test("layout-only movement with stable AX/viewport withholds just the unstable rectangle and cannot verify movement", async () => {
  const request = {environmentId:"tab-one",requestedBy:"owner"};
  const before = await makeAdapter().adapter.observe(request);
  const {adapter,socket} = makeAdapter();
  const targetId = before.elements[0].elementId;
  const unchangedId = before.elements[1].elementId;
  let targetReads = 0;
  socket.onBoxRead = () => {
    const backendId = socket.calls.at(-1)?.params.backendNodeId;
    const moved = backendId === 2 && ++targetReads === 1;
    socket.border = moved ? [100,20,200,20,200,60,100,60] : [10,20,110,20,110,60,10,60];
  };
  const after = await adapter.observe(request);
  assert.equal(after.elements[0].elementId,targetId);
  assert.equal(after.elements[1].elementId,unchangedId);
  assert.equal(after.elements[0].bounds,null);
  assert.deepEqual(after.elements[1].bounds,before.elements[1].bounds);
  assert.equal(after.elements[0].visible,before.elements[0].visible);
  assert.equal(after.metadata.geometryCoverage,"bounded_or_unknown");
  assert.equal(after.metadata.geometryUnstableCount,1);
  assert.equal(after.metadata.geometryReconciledCount,1);
  assert.equal(after.metadata.geometryWithheldCount,1);
  assert.equal(socket.calls.filter(c=>c.method==="DOM.getBoxModel").length,4);
  const context = new StructuralContextSession({adapterId:before.adapterId,environmentId:before.environmentId});
  context.accept(before);
  const update = context.accept(after,[targetId],[targetId]);
  assert.equal(update.geometry?.[0].presence,"observed");
  assert.equal(update.geometry?.[0].local2D,null);
  assert.equal(update.diagnoses[0].findings.find(f=>f.code==="geometry_unavailable")?.geometryIssue,"bounds_unreported");
  assert.equal(update.diagnoses[0].findings.some(f=>f.code==="outside_frame"),false);

  const stamp = (sample:typeof before,time:number) => {
    const capturedAt = new Date(time).toISOString();
    return {...sample,capturedAt,evidence:sample.evidence.map(e=>({...e,capturedAt}))};
  };
  const t = Date.parse("2026-01-01T00:00:00Z");
  // This deterministic verification window isolates geometry from wall-clock
  // timing: movement could have looked successful from the first box alone.
  const verified = verifyStructuralAction(stamp(before,t),stamp(after,t+3),
    {kind:"position_changed",elementId:targetId,minDistance:5},
    {actionId:"synthetic",startedAtMs:t+1,completedAtMs:t+2,verifiedAtMs:t+3});
  assert.equal(verified.status,"unverified");
  assert.equal(verified.reason,"geometry_unavailable");
  assert.equal(verified.evidenceRef,null);
});

test("broad geometry preserves its 120-node ceiling; selected hints bound reads and leave unrelated semantics intact", async () => {
  const request = {environmentId:"tab-one",requestedBy:"owner"};
  const manyNodes = Array.from({length:120},(_,i)=>({
    ...axNodes[1],nodeId:"node-"+i,backendDOMNodeId:100+i,
  }));
  const broad = makeAdapter(); broad.socket.nodes=manyNodes;
  const full = await broad.adapter.observe(request);
  assert.equal(full.elements.length,120);
  assert.equal(full.elements.filter(e=>e.bounds!==null).length,120);
  assert.equal(full.metadata.geometryReconciledCount,120);
  assert.equal(full.metadata.geometryWithheldCount,0);
  assert.equal(full.metadata.geometryCoverage,"all_selected_reported");
  assert.equal(broad.socket.calls.filter(c=>c.method==="DOM.getBoxModel").length,240);

  const last = full.elements.at(-1)!;
  const selected = makeAdapter(); selected.socket.nodes=manyNodes;
  const one = await selected.adapter.observe({...request,geometryTargetIds:[last.elementId,"unknown-id"]});
  assert.equal(one.elements.length,120);
  assert.equal(one.elements.filter(e=>e.bounds!==null).length,1);
  assert.deepEqual(one.elements.at(-1),last);
  assert.equal(one.metadata.geometryCoverage,"bounded_or_unknown");
  assert.equal(one.metadata.geometryWithheldCount,119);
  assert.deepEqual(selected.socket.calls.filter(c=>c.method==="DOM.getBoxModel").map(c=>c.params.backendNodeId),[219,219]);

  const bounded = makeAdapter(); bounded.socket.nodes=manyNodes;
  await bounded.adapter.observe({...request,geometryTargetIds:full.elements.slice(0,64).map(e=>e.elementId)});
  assert.equal(bounded.socket.calls.filter(c=>c.method==="DOM.getBoxModel").length,128);

  const empty=makeAdapter(); empty.socket.nodes=manyNodes;
  const semantic=await empty.adapter.observe({...request,geometryTargetIds:[]});
  assert.equal(semantic.elements.length,120);
  assert.ok(semantic.elements.every(e=>e.bounds===null));
  assert.equal(empty.socket.calls.filter(c=>c.method==="DOM.getBoxModel").length,0);
  const bad=makeAdapter();
  await assert.rejects(bad.adapter.observe({...request,geometryTargetIds:full.elements.slice(0,65).map(e=>e.elementId)}),/Invalid bounded geometry/);
  assert.equal(bad.fetchCount(),0);
});

test("a first invalid box is not probed again; a box that disappears on reconciliation remains unknown", async () => {
  const {adapter,socket}=makeAdapter();
  let buttonReads=0;
  socket.onBoxRead=()=>{
    const id=socket.calls.at(-1)?.params.backendNodeId;
    socket.border=id===2 && ++buttonReads===1 ? [10,20,110,20,110,60,10,60] : [];
  };
  const observation=await adapter.observe({environmentId:"tab-one",requestedBy:"owner"});
  assert.equal(observation.elements.length,2);
  assert.ok(observation.elements.every(e=>e.bounds===null));
  assert.equal(observation.metadata.geometryUnstableCount,1);
  assert.equal(observation.metadata.geometryWithheldCount,2);
  assert.deepEqual(socket.calls.filter(c=>c.method==="DOM.getBoxModel").map(c=>c.params.backendNodeId),[2,3,2]);
});

test("Chromium AX checked properties reject contradictory duplicates and arbitrary strings", async()=>{
  for(const values of [["false","true"],["true","true"],["false","true","false"],["private fixture value"],[0],[false],["mixed"],["true"]]) {
    const {adapter,socket}=makeAdapter();
    socket.nodes=[{nodeId:"checkbox",backendDOMNodeId:40,ignored:false,role:{value:"checkbox"},
      properties:values.map(value=>({name:"checked",value:{value}}))}];
    const sample=await adapter.observe({environmentId:"tab-one",requestedBy:"owner",geometryTargetIds:[]});
    assert.equal(sample.elements.length,1);
    const value=values[0];
    const expected=values.length===1 && (typeof value==="boolean"||value==="mixed"||value==="true")?String(value):undefined;
    assert.equal(sample.elements[0].attributes?.checked,expected);
    assert.doesNotMatch(JSON.stringify(sample),/private fixture value/);
  }
});

test("Chromium emits explicit viewport sample kind/scale and never promotes fallback layout viewport",async()=>{
  const request={environmentId:"tab-one",requestedBy:"owner",geometryTargetIds:[]};
  const visual=makeAdapter();visual.socket.viewportScale=1.5;
  const reported=await visual.adapter.observe(request),size=projectBrowserViewportSize(reported);
  assert.equal(reported.metadata.viewportSampleKind,"cssVisualViewport");assert.equal(reported.metadata.viewportScale,1.5);
  assert.equal(size?.visualScale,1.5);assert.equal(size?.width,800);assert.equal(size?.height,600);
  assert.equal(visual.socket.calls.filter(c=>c.method==="DOM.getBoxModel").length,0);
  const fallback=makeAdapter();fallback.socket.viewportSampleKind="cssLayoutViewport";
  const layout=await fallback.adapter.observe(request);
  assert.equal(layout.metadata.viewportSampleKind,"cssLayoutViewport");assert.equal(layout.metadata.viewportScale,null);
  assert.equal(projectBrowserViewportSize(layout),null);
  const unknown=makeAdapter();unknown.socket.viewportScale=undefined;
  const noScale=await unknown.adapter.observe(request);
  assert.equal(noScale.metadata.viewportScale,null);assert.equal(projectBrowserViewportSize(noScale),null);
});
