import { StructuralContextSession } from "../environment/context.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { TouchpointDesktopAdapter } from "../adapters/touchpoint-desktop.js";

const windowFixture = {
  id: "uia:4242:1",
  title: "Private Settings Window",
  app: "Settings",
  pid: 4242,
  position: [100, 200],
  size: [900, 600],
  is_active: true,
  is_visible: true,
};

const elementFixture = {
  id: "uia:4242:1:0.2",
  role: "button",
  name: "Save private configuration",
  bounds: [120, 240, 100, 32],
  states: ["visible", "enabled", "focusable"],
  value: "must never be forwarded",
  description: "private description",
  raw: { secret: "must never be forwarded" },
  actions: ["click"],
};

function adapterWith(response: unknown) {
  const calls: Array<Record<string, unknown>> = [];
  const adapter = new TouchpointDesktopAdapter({
    runner: async (request) => {
      calls.push(request);
      return response;
    },
  });
  return { adapter, calls };
}

test("lists only visible desktop windows without leaking window labels", async () => {
  const { adapter } = adapterWith({
    ok: true,
    windows: [
      windowFixture,
      { ...windowFixture, id: "uia:hidden", is_visible: false },
    ],
  });
  assert.deepEqual(await adapter.listTargets(), [
    { environmentId: "uia:4242:1" },
  ]);
});

test("observes native accessibility roles and window-relative geometry without sensitive values", async () => {
  const { adapter, calls } = adapterWith({
    ok: true,
    windows: [windowFixture],
    elements: [elementFixture],
  });
  const observation = await adapter.observe({
    environmentId: windowFixture.id,
    requestedBy: "owner",
  });

  assert.equal(calls[0].operation, "observe");
  assert.equal(calls[0].includeLabels, false);
  assert.equal(observation.adapterId, "touchpoint-native-desktop");
  assert.equal(observation.elements.length, 1);
  assert.equal(observation.elements[0].role, "button");
  assert.equal(observation.elements[0].label, undefined);
  assert.deepEqual(observation.elements[0].bounds, {
    x: 20, y: 40, width: 100, height: 32,
  });
  assert.equal(observation.elements[0].frameId, "window:" + windowFixture.id);
  assert.deepEqual(observation.elements[0].attributes, {
    visible: "true", enabled: "true", focusable: "true",
  });
  assert.equal(observation.frames[0].space, "window");
  assert.equal(observation.frames[0].screenOffsetX, 100);
  assert.equal(observation.frames[0].screenOffsetY, 200);
  assert.equal(adapter.descriptor.metadata.values, "not_forwarded");
  assert.equal(adapter.descriptor.metadata.descriptions, "not_forwarded");
  assert.equal(observation.metadata.valuesCollected, false);
  assert.equal(observation.metadata.descriptionsCollected, false);
  assert.equal(observation.metadata.screenshotsCollected, false);
  assert.equal(observation.metadata.actionsSupported, false);
  const serialized = JSON.stringify(observation);
  assert.equal(serialized.includes("must never be forwarded"), false);
  assert.equal(serialized.includes("private description"), false);
  assert.equal(serialized.includes("Private Settings Window"), false);
  assert.equal(serialized.includes("Save private configuration"), false);
});

test("includes desktop and element labels only after explicit opt-in", async () => {
  const { adapter, calls } = adapterWith({
    ok: true,
    windows: [windowFixture],
    elements: [elementFixture],
  });
  const observation = await adapter.observe({
    environmentId: windowFixture.id,
    requestedBy: "owner",
    includeLabels: true,
  });
  assert.equal(calls[0].includeLabels, true);
  assert.equal(observation.elements[0].label, "Save private configuration");
  assert.equal(observation.metadata.application, "Settings");
  assert.equal(observation.metadata.windowTitle, "Private Settings Window");
});

test("requires an explicit desktop window and does not choose the active window automatically", async () => {
  const { adapter, calls } = adapterWith({ ok: true, windows: [windowFixture] });
  await assert.rejects(
    () => adapter.observe({ environmentId: "", requestedBy: "owner" }),
    /environmentId is required/
  );
  assert.equal(calls.length, 0);
});

test("does not provide screenshots or visual observation", async () => {
  const { adapter, calls } = adapterWith({ ok: true, windows: [windowFixture] });
  await assert.rejects(
    () => adapter.observe({
      environmentId: windowFixture.id,
      requestedBy: "owner",
      includeVisualEvidence: true,
    }),
    /structural-only/
  );
  assert.equal(calls.length, 0);
});

test("rejects missing desktop windows and malformed helper payloads", async () => {
  const { adapter: missing } = adapterWith({ ok: true, windows: [] });
  await assert.rejects(
    () => missing.observe({ environmentId: windowFixture.id, requestedBy: "owner" }),
    /not found/
  );
  const { adapter: malformed } = adapterWith({ ok: true, windows: [{ id: "bad" }] });
  await assert.rejects(
    () => malformed.listTargets(),
    /invalid window metadata/
  );
});

test("rejects visual and malformed element records instead of guessing", async () => {
  const { adapter } = adapterWith({
    ok: true,
    windows: [windowFixture],
    elements: [{ id: "broken", role: "button", bounds: ["x", 0, 10, 10], states: [] }],
  });
  await assert.rejects(
    () => adapter.observe({ environmentId: windowFixture.id, requestedBy: "owner" }),
    /invalid element metadata/
  );
});


test("does not infer false visibility or enabled state when Touchpoint has no state evidence", async () => {
  const { adapter } = adapterWith({
    ok: true,
    windows: [windowFixture],
    elements: [{ ...elementFixture, states: [] }],
  });
  const observation = await adapter.observe({
    environmentId: windowFixture.id,
    requestedBy: "owner",
  });
  assert.equal(observation.elements[0].visible, undefined);
  assert.equal(observation.elements[0].enabled, undefined);
});

test("desktop observation rejects invalid extents and ambiguous duplicate identities", async () => {
  for (const response of [
    {ok:true,windows:[windowFixture,windowFixture],elements:[]},
    {ok:true,windows:[{...windowFixture,position:[Number.MAX_VALUE,0],size:[Number.MAX_VALUE,100]}],elements:[]},
    {ok:true,windows:[windowFixture],elements:[elementFixture,elementFixture]},
    {ok:true,windows:[windowFixture],elements:[{...elementFixture,bounds:[0,0,-1,100]}]},
    {ok:true,windows:[windowFixture],elements:[{...elementFixture,bounds:[Number.MAX_VALUE,0,Number.MAX_VALUE,100]}]}
  ]) {
    const {adapter}=adapterWith(response);
    await assert.rejects(() => adapter.observe({environmentId:windowFixture.id,requestedBy:"owner"}), /invalid|duplicate/);
  }
});

test("desktop contradictory visibility remains unknown and local clipping is reported", async () => {
  const {adapter}=adapterWith({ok:true,windows:[windowFixture],elements:Array.from({length:121},(_,i)=>({
    ...elementFixture,id:"test:"+i,states:["visible","offscreen"]
  })),truncated:false});
  const observation=await adapter.observe({environmentId:windowFixture.id,requestedBy:"owner"});
  assert.equal(observation.elements[0].visible,undefined);
  assert.equal(observation.elements.length,120);
  assert.equal(observation.metadata.elementsTruncated,true);
});

test("Touchpoint distinguishes unavailable element enumeration from an explicit empty list", async () => {
  const request = { environmentId: windowFixture.id, requestedBy: "owner" };
  const { adapter } = adapterWith({ ok: true, windows: [windowFixture] });
  const sample = await adapter.observe(request);
  const context = new StructuralContextSession({ adapterId: sample.adapterId, environmentId: sample.environmentId });
  assert.equal(sample.metadata.elementsTruncated, true);
  assert.deepEqual(context.accept(sample, ["unknown"]).diagnoses[0].findings.map(finding => finding.code),
    ["not_observed", "observation_bounded_or_unknown"]);
  const { adapter: empty } = adapterWith({ ok: true, windows: [windowFixture], elements: [] });
  assert.equal((await empty.observe(request)).metadata.elementsTruncated, false);
});

test("Touchpoint rejects unscoped elements when the sidecar returns multiple windows", async () => {
  const { adapter } = adapterWith({
    ok: true, windows: [windowFixture, { ...windowFixture, id: "other-window" }], elements: [elementFixture],
  });
  await assert.rejects(adapter.observe({ environmentId: windowFixture.id, requestedBy: "owner" }),
    { statusCode: 502 });
});

test("desktop child gets only local Unix accessibility session routing, not remote display/bus or credentials", async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = await mkdtemp(join(tmpdir(), "uap-desktop-env-"));
  const script = join(directory, "sidecar.mjs");
  const safe = {
    DISPLAY: ":77.0",
    WAYLAND_DISPLAY: "wayland-77",
    XDG_RUNTIME_DIR: "/tmp/uap-own-session",
    XAUTHORITY: "/tmp/uap-own-session/xauth",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/uap-own-session/bus,guid=0123",
    AT_SPI_BUS_ADDRESS: "unix:abstract=/tmp/uap-own-session/atspi"
  };
  const unsafe = {
    DISPLAY: "remote.example:0",
    WAYLAND_DISPLAY: "../other/socket",
    XDG_RUNTIME_DIR: "relative/runtime",
    XAUTHORITY: "relative/auth",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/bus;tcp:host=remote.example,port=4444",
    AT_SPI_BUS_ADDRESS: "tcp:host=remote.example,port=4444"
  };
  const secretKey = "UAP_SYNTHETIC_PRIVATE_ENV_TOKEN";
  const prior = new Map([...Object.keys(safe), secretKey].map(key => [key, process.env[key]]));
  try {
    // Use a real child process, but not a real desktop or account. The
    // fixed fixture checks only our synthetic values; nothing is printed.
    await writeFile(script, `
      const request = JSON.parse(await new Promise(resolve => {
        let data = ""; process.stdin.on("data", c => data += c);
        process.stdin.on("end", () => resolve(data));
      }));
      const keys = ${JSON.stringify(Object.keys(safe))};
      const expected = ${JSON.stringify(safe)};
      const pass = process.env.TOUCHPOINT_CDP_DISCOVER === "false" &&
        process.env.TOUCHPOINT_FALLBACK_INPUT === "false" &&
        process.env[${JSON.stringify(secretKey)}] === undefined &&
        keys.every(k => process.env[k] === (request.environmentId === "safe" ? expected[k] : undefined));
      if (!pass) process.exit(1);
      console.log(JSON.stringify({ ok: true, windows: [{id:request.environmentId,
        position:[-50,-20],size:[300,200],is_active:true,is_visible:true}],elements:[] }));
    `);
    const adapter = new TouchpointDesktopAdapter({ pythonExecutable: process.execPath, helperPath: script });
    Object.assign(process.env, safe, { [secretKey]: "synthetic-only-never-forward" });
    assert.equal((await adapter.observe({ environmentId: "safe", requestedBy: "owner" })).frames[0].screenOffsetX, -50);
    Object.assign(process.env, unsafe);
    assert.equal((await adapter.observe({ environmentId: "unsafe", requestedBy: "owner" })).frames[0].screenOffsetY, -20);
  } finally {
    for (const [key, value] of prior) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
});

test("desktop window state flags require genuine own booleans; hidden reply never exposes an observation", async()=>{
  const request={environmentId:windowFixture.id,requestedBy:"owner",includeLabels:true};
  for(const field of ["is_active","is_visible"] as const) {
    for(const invalid of [undefined,null,0,1,"false","true",[],{}]) {
      const malformed={...windowFixture,[field]:invalid};
      const {adapter}=adapterWith({ok:true,windows:[malformed],elements:[elementFixture]});
      await assert.rejects(adapter.listTargets(),{statusCode:502});
      await assert.rejects(adapter.observe(request),{statusCode:502});
    }
    const inherited=Object.create({[field]:true}) as Record<string,unknown>;
    for(const [key,value] of Object.entries(windowFixture)) if(key!==field) inherited[key]=value;
    const {adapter}=adapterWith({ok:true,windows:[inherited],elements:[elementFixture]});
    await assert.rejects(adapter.observe(request),{statusCode:502});
  }
  const {adapter:hidden}=adapterWith({ok:true,windows:[{...windowFixture,is_visible:false}],elements:[elementFixture]});
  assert.deepEqual(await hidden.listTargets(),[]);
  await assert.rejects(hidden.observe(request),error=>{
    assert.equal((error as {statusCode:number}).statusCode,404);
    assert.doesNotMatch(String(error),/private|Settings|configuration/i);
    return true;
  });
  const {adapter:inactive}=adapterWith({ok:true,windows:[{...windowFixture,is_active:false}],elements:[elementFixture]});
  const sample=await inactive.observe({...request,includeLabels:false});
  assert.equal(sample.metadata.windowActive,false);assert.equal(sample.metadata.windowVisible,true);
  assert.doesNotMatch(JSON.stringify(sample),/private|settings|configuration/i);
});

test("real helper transport rejects duplicate or malformed window flags without exposing helper payload",async()=>{
  const {mkdtemp,writeFile,rm}=await import("node:fs/promises");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const directory=await mkdtemp(join(tmpdir(),"uap-desktop-state-"));
  const script=join(directory,"sidecar.mjs");
  try {
    const malformed=[
      '{"ok":true,"windows":[{"id":"fixture","position":[0,0],"size":[10,10],"is_active":false,"is_active":true,"is_visible":true,"title":"PRIVATE-FIXTURE-PAYLOAD"}]}',
      '{"ok":true,"windows":[{"id":"fixture","position":[0,0],"size":[10,10],"is_active":true,"is_visible":false,"is_\\u0076isible":true,"title":"PRIVATE-FIXTURE-PAYLOAD"}]}',
      '{"ok":true,"windows":[{"id":"fixture","position":[0,0],"size":[10,10],"is_active":"false","is_visible":true,"title":"PRIVATE-FIXTURE-PAYLOAD"}]}',
    ];
    for(const output of malformed) {
      await writeFile(script,`process.stdin.resume();process.stdin.on("end",()=>console.log(${JSON.stringify(output)}));`);
      const adapter=new TouchpointDesktopAdapter({pythonExecutable:process.execPath,helperPath:script});
      await assert.rejects(adapter.observe({environmentId:"fixture",requestedBy:"owner",includeLabels:true}),error=>{
        assert.equal((error as {statusCode:number}).statusCode,502);
        assert.doesNotMatch(String(error),/PRIVATE-FIXTURE-PAYLOAD/);
        return true;
      });
    }
    await writeFile(script,'process.stdin.resume();process.stdin.on("end",()=>{console.error("PRIVATE-FIXTURE-PAYLOAD");process.exitCode=1});');
    const failed=new TouchpointDesktopAdapter({pythonExecutable:process.execPath,helperPath:script});
    await assert.rejects(failed.observe({environmentId:"fixture",requestedBy:"owner"}),error=>{
      assert.equal((error as {statusCode:number}).statusCode,503);
      assert.doesNotMatch(String(error),/PRIVATE-FIXTURE-PAYLOAD/);return true;
    });
  } finally {await rm(directory,{recursive:true,force:true});}
});
