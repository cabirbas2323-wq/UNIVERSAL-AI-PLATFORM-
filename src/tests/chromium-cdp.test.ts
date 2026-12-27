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
      result = {
        cssVisualViewport: {
          clientWidth: 800,
          clientHeight: 600,
          pageX: 2,
          pageY: 5,
          scale: 1,
        },
      };
    } else if (message.method === "Accessibility.getFullAXTree") {
      result = { nodes: axNodes };
    } else if (message.method === "DOM.getBoxModel") {
      result = {
        model: {
          border: [10, 20, 110, 20, 110, 60, 10, 60],
        },
      };
    }

    queueMicrotask(() => {
      if (message.method === "Page.getLayoutMetrics") for (const notification of this.notifications) {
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
