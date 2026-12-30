import assert from "node:assert/strict";
import { after, test } from "node:test";
import { request } from "node:http";
import { LocalRoomClient } from "../sdk/local-room-client.js";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

process.env.NODE_ENV = "test";
delete process.env.UAP_TOUCHPOINT_ENABLED;

const { app, assertRuntimeConfiguration, acpManager, mcpManager, store, policy } = await import("../server.js");
const { SessionStatus, WorkspaceRole } = await import("../platform/models.js");
const { fileURLToPath } = await import("node:url");
const fakeMcpServerPath = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve, reject) => {
  server.once("listening", resolve);
  server.once("error", reject);
});
const address = server.address();
if (!address || typeof address === "string") {
  throw new Error("Test server did not bind to a TCP address");
}
const baseUrl = `http://127.0.0.1:${address.port}`;

after(async () => {
  await mcpManager.stopAll();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test("health endpoint reports runtime state", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  const payload = (await response.json()) as { status: string; storage: string };
  assert.equal(payload.status, "ok");
  assert.equal(payload.storage, "in_memory");
});

test("ACP start authorization errors are actionable and do not launch a provider", async () => {
  const response = await fetch(`${baseUrl}/api/acp/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-actor-user-id": "provider-outsider" },
    body: JSON.stringify({ roomId: "room_default", provider: "gemini", label: "Denied fixture" }),
  });
  assert.equal(response.status, 403);
  const payload = await response.json() as { error: string };
  assert.match(payload.error, /ACP sağlayıcısını başlatmak için/);
  assert.doesNotMatch(payload.error, /provider-outsider|PATH|credential|token/i);
});

test("development identity is rejected unless explicitly enabled", async () => {
  const previousMode = process.env.NODE_ENV;
  const previousFlag = process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.NODE_ENV = "development";
  delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  try {
    const response = await fetch(`${baseUrl}/api/workspaces`, {
      headers: { "x-actor-user-id": "user_owner" },
    });
    assert.equal(response.status, 401);
  } finally {
    process.env.NODE_ENV = previousMode;
    if (previousFlag === undefined) {
      delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
    } else {
      process.env.UAP_ENABLE_INSECURE_DEV_AUTH = previousFlag;
    }
  }
});

test("production rejects caller-supplied identity", async () => {
  const previousMode = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const response = await fetch(`${baseUrl}/api/workspaces`, {
      headers: { "x-actor-user-id": "user_owner" },
    });
    assert.equal(response.status, 401);
  } finally {
    process.env.NODE_ENV = previousMode;
  }
});

test("adapter health updates require the identity gate", async () => {
  const previousMode = process.env.NODE_ENV;
  const previousFlag = process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.NODE_ENV = "development";
  delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  try {
    const response = await fetch(`${baseUrl}/api/adapters/chromium-cdp-browser/health`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "healthy" }),
    });
    assert.equal(response.status, 401);
  } finally {
    process.env.NODE_ENV = previousMode;
    if (previousFlag === undefined) {
      delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
    } else {
      process.env.UAP_ENABLE_INSECURE_DEV_AUTH = previousFlag;
    }
  }
});

test("development identity mode rejects requests without an explicit actor", async () => {
  const previousMode = process.env.NODE_ENV;
  const previousFlag = process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.NODE_ENV = "development";
  process.env.UAP_ENABLE_INSECURE_DEV_AUTH = "true";
  try {
    const response = await fetch(`${baseUrl}/api/workspaces`);
    assert.equal(response.status, 401);
  } finally {
    process.env.NODE_ENV = previousMode;
    if (previousFlag === undefined) {
      delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
    } else {
      process.env.UAP_ENABLE_INSECURE_DEV_AUTH = previousFlag;
    }
  }
});

test("adapter health updates are restricted to the platform owner", async () => {
  const previousMode = process.env.NODE_ENV;
  const previousFlag = process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.NODE_ENV = "development";
  process.env.UAP_ENABLE_INSECURE_DEV_AUTH = "true";
  try {
    const response = await fetch(`${baseUrl}/api/adapters/chromium-cdp-browser/health`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-actor-user-id": "unprivileged_user",
      },
      body: JSON.stringify({ status: "healthy" }),
    });
    assert.equal(response.status, 403);
  } finally {
    process.env.NODE_ENV = previousMode;
    if (previousFlag === undefined) {
      delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
    } else {
      process.env.UAP_ENABLE_INSECURE_DEV_AUTH = previousFlag;
    }
  }
});

test("production startup and all network-exposed development modes are blocked", () => {
  assert.throws(() =>
    assertRuntimeConfiguration({ NODE_ENV: "production" } as NodeJS.ProcessEnv)
  );
  assert.throws(() =>
    assertRuntimeConfiguration({
      NODE_ENV: "development",
      HOST: "0.0.0.0",
      UAP_ENABLE_INSECURE_DEV_AUTH: "true",
    } as NodeJS.ProcessEnv)
  );
  assert.throws(() => assertRuntimeConfiguration({ NODE_ENV: "development", HOST: "0.0.0.0" }));
  assert.throws(() => assertRuntimeConfiguration({ NODE_ENV: "development", HOST: "example.test" }));
  assert.throws(() => assertRuntimeConfiguration({ NODE_ENV: "test", HOST: "::" }));
  assert.doesNotThrow(() =>
    assertRuntimeConfiguration({
      NODE_ENV: "development",
      HOST: "127.0.0.1",
      UAP_ENABLE_INSECURE_DEV_AUTH: "true",
    } as NodeJS.ProcessEnv)
  );
});

test("software development room template creates three rooms without granting tools", async () => {
  const catalogResponse = await fetch(`${baseUrl}/api/room-templates`);
  assert.equal(catalogResponse.status, 200);
  const catalog = (await catalogResponse.json()) as {
    templates: Array<{ templateId: string; rooms: unknown[] }>;
  };
  assert.ok(catalog.templates.some((item) => item.templateId === "software-development"));

  const response = await fetch(
    `${baseUrl}/api/workspaces/ws_default/room-templates/software-development/instantiate`,
    {
      method: "POST",
      headers: { "x-actor-user-id": "user_owner" },
    }
  );
  assert.equal(response.status, 201);
  const result = (await response.json()) as {
    templateId: string;
    rooms: Array<{ name: string; templateId: string | null }>;
    resourcesBound: boolean;
    agentSessionsCreated: boolean;
    permissionsGranted: boolean;
  };
  assert.equal(result.templateId, "software-development@1");
  assert.deepEqual(result.rooms.map((room) => room.name), [
    "Development",
    "Test and Review",
    "Bug Fix",
  ]);
  assert.ok(result.rooms.every((room) => room.templateId === "software-development@1"));
  assert.equal(result.resourcesBound, false);
  assert.equal(result.agentSessionsCreated, false);
  assert.equal(result.permissionsGranted, false);
});

test("room template instantiation requires workspace membership", async () => {
  const response = await fetch(
    `${baseUrl}/api/workspaces/ws_default/room-templates/software-development/instantiate`,
    {
      method: "POST",
      headers: { "x-actor-user-id": "uninvited_user" },
    }
  );
  assert.equal(response.status, 403);
});

test("malformed JSON returns 400 instead of an internal server error", async () => {
  const response = await fetch(`${baseUrl}/api/workspaces`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-actor-user-id": "user_owner",
    },
    body: "{",
  });
  assert.equal(response.status, 400);
});

test("oversized JSON returns 413", async () => {
  const response = await fetch(`${baseUrl}/api/workspaces`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-actor-user-id": "user_owner",
    },
    body: JSON.stringify({ payload: "x".repeat(300 * 1024) }),
  });
  assert.equal(response.status, 413);
});


test("native desktop observation stays disabled until explicitly enabled", async () => {
  const response = await fetch(`${baseUrl}/api/desktop/targets`, {
    headers: { "x-actor-user-id": "user_owner" },
  });
  assert.equal(response.status, 503);
  const payload = (await response.json()) as { error: string };
  assert.match(payload.error, /UAP_TOUCHPOINT_ENABLED=true/);
});

test("MCP tool execution is denied until the agent session has an exact room grant", async () => {
  const headers = { "x-actor-user-id": "user_owner", "content-type": "application/json" };
  let serverId = "";
  try {
    const registerResponse = await fetch(`${baseUrl}/api/rooms/room_default/mcp/servers`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Fake MCP server",
        command: process.execPath,
        args: [fakeMcpServerPath],
      }),
    });
    assert.equal(registerResponse.status, 201);
    const registered = (await registerResponse.json()) as {
      server: { serverId: string; state: string; toolCount: number };
    };
    serverId = registered.server.serverId;
    assert.equal(registered.server.state, "connected");
    assert.equal(registered.server.toolCount, 3);

    const session = store.createAgentSession(
      "room_default",
      "user_owner",
      "test",
      "MCP permission test"
    );
    store.updateAgentSessionStatus(session.sessionId, "user_owner", SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(session.sessionId, "user_owner", SessionStatus.READY);

    const callUrl = `${baseUrl}/api/rooms/room_default/mcp/servers/${serverId}/tools/echo/call`;
    const callBody = { sessionId: session.sessionId, arguments: { text: "permissioned" } };
    const denied = await fetch(callUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(callBody),
    });
    assert.equal(denied.status, 403);

    const grantResponse = await fetch(`${baseUrl}/api/rooms/room_default/grants`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        principalType: "session",
        principalId: session.sessionId,
        resourceType: "mcp_tool",
        resourceId: `${serverId}:echo`,
        operation: "call",
        effect: "allow",
      }),
    });
    assert.equal(grantResponse.status, 201);

    const genericBegin = await fetch(`${baseUrl}/api/rooms/room_default/actions/begin`, {
      method: "POST", headers, body: JSON.stringify({
        principalType: "session", principalId: session.sessionId,
        resourceType: " mcp_tool ", resourceId: `${serverId}:echo`, operation: "call",
        idempotencyKey: "generic-forgery",
      }),
    });
    assert.equal(genericBegin.status, 400);

    const allowed = await fetch(callUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ ...callBody, idempotencyKey: "successful-echo" }),
    });
    assert.equal(allowed.status, 200);
    const outcome = (await allowed.json()) as {
      action: { actionId: string; status: string };
      result: { content: Array<{ text: string }> };
      verified: boolean;
    };
    assert.equal(outcome.action.status, "unverified");
    assert.equal(outcome.result.content[0]?.text, "echo: permissioned");
    assert.equal(outcome.verified, false);
    const repeat = await fetch(callUrl, {
      method: "POST", headers,
      body: JSON.stringify({ ...callBody, arguments: { text: "different" }, idempotencyKey: "successful-echo" }),
    });
    assert.equal(repeat.status, 409);
    const replay = await repeat.json() as { action: { actionId: string; status: string }; replayed: boolean };
    assert.equal(replay.replayed, true);
    assert.equal(replay.action.actionId, outcome.action.actionId);
    assert.equal(replay.action.status, "unverified");
    const forge = await fetch(`${baseUrl}/api/actions/${outcome.action.actionId}/finish`, {
      method: "POST", headers,
      body: JSON.stringify({ status: "succeeded", evidenceRef: "claimed" }),
    });
    assert.equal(forge.status, 403);
  } finally {
    if (serverId) {
      await fetch(`${baseUrl}/api/rooms/room_default/mcp/servers/${serverId}`, {
        method: "DELETE",
        headers,
      });
    }
  }
});

test("MCP server registration is restricted to the room owner", async () => {
  const response = await fetch(`${baseUrl}/api/rooms/room_default/mcp/servers`, {
    method: "POST",
    headers: {
      "x-actor-user-id": "not_a_room_owner",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      name: "Should be denied",
      command: process.execPath,
      args: [fakeMcpServerPath],
    }),
  });
  assert.equal(response.status, 403);
});

test("only an explicit actor header is accepted, not query or body identities", async () => {
  for (const response of [
    await fetch(`${baseUrl}/api/workspaces?requestedBy=user_owner`),
    await fetch(`${baseUrl}/api/workspaces`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Should not be created", actorUserId: "user_owner" }),
    }),
    await fetch(`${baseUrl}/api/workspaces`),
  ]) {
    assert.equal(response.status, 401);
    await response.json();
  }
  const response = await fetch(`${baseUrl}/api/workspaces?requestedBy=someone_else`, {
    headers: { "x-actor-user-id": "user_owner" },
  });
  assert.equal(response.status, 200);
  const payload = await response.json() as { workspaces: Array<{ workspaceId: string }> };
  assert.ok(payload.workspaces.some(item => item.workspaceId === "ws_default"));
});

test("local HTTP rejects hostile or mismatched Host and cross-site Origin before routing", async () => {
  const get = (headers: Record<string, string>) => new Promise<{status: number; cache?: string}>((resolve, reject) => {
    const req = request(`${baseUrl}/api/health`, { headers }, res => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode!, cache: res.headers["cache-control"] }));
    });
    req.on("error", reject);
    req.end();
  });
  for (const host of ["attacker.invalid:" + address.port, "127.0.0.1:1",
    "127.0.0.1.attacker.invalid:" + address.port, "127.0.0.1@attacker.invalid:" + address.port]) {
    assert.equal((await get({ host })).status, 403, host);
  }
  for (const origin of ["https://attacker.invalid", "null", "http://localhost:" + address.port,
    "http://127.0.0.1:1"]) {
    assert.equal((await get({ origin })).status, 403, origin);
  }
  assert.equal((await get({ origin: baseUrl })).status, 200);
  assert.equal((await get({})).cache, "no-store");
  assert.equal((await get({ host: "localhost:" + address.port, origin: "http://localhost:" + address.port })).status, 200);
});

test("host-local observations and adapter inspection require default workspace owner", async () => {
  store.createWorkspace("Separate workspace", "other_owner");
  store.addWorkspaceMember("ws_default", "user_owner", "local_viewer", WorkspaceRole.VIEWER);
  const endpoints = [
    ["GET", "/api/adapters"], ["GET", "/api/browser/targets"],
    ["POST", "/api/browser/observe"], ["POST", "/api/playwright/observe"],
    ["GET", "/api/desktop/targets"], ["POST", "/api/desktop/observe"],
  ];
  for (const [method, path] of endpoints) {
    const anonymous = await fetch(baseUrl + path, { method });
    assert.equal(anonymous.status, 401, path);
    await anonymous.json();
    for (const actor of ["other_owner", "local_viewer"]) {
      const response = await fetch(baseUrl + path, {
        method, headers: { "x-actor-user-id": actor },
      });
      assert.equal(response.status, 403, path + " " + actor);
      await response.json();
    }
  }
  const permitted = await fetch(baseUrl + "/api/adapters", { headers: { "x-actor-user-id": "user_owner" } });
  assert.equal(permitted.status, 200);
  // Input validation occurs before contacting the host observer.
  const invalid = await fetch(baseUrl + "/api/browser/observe", {
    method: "POST", headers: { "x-actor-user-id": "user_owner", "content-type": "application/json" },
    body: JSON.stringify({ includeLabels: "invalid" }),
  });
  assert.equal(invalid.status, 400);
});

for (const regrant of [false,true]) {
test("revoking MCP permission during catalog refresh prevents dispatch; regrant="+regrant, { timeout: 12000 }, async () => {
  const headers = { "x-actor-user-id": "user_owner", "content-type": "application/json" };
  const roomUrl = baseUrl + "/api/rooms/room_default";
  const key="revoked-during-catalog-refresh-"+regrant;
  let serverId = "";
  let workingDirectory = "";
  async function post(url: string, body: unknown, expected: number) {
    const response = await fetch(url, {
      method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(6000),
    });
    assert.equal(response.status, expected, await response.clone().text());
    return response.json();
  }
  async function waitUntil(check: () => boolean) {
    const deadline = Date.now() + 3000;
    while (!check()) {
      if (Date.now() >= deadline) throw new Error("Timed out waiting for race test synchronization.");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  try {
    const registered = await post(roomUrl + "/mcp/servers", {
      name: "Refresh race fixture", command: process.execPath, args: [fakeMcpServerPath],
    }, 201);
    ({ serverId, workingDirectory } = registered.server);
    const session = store.createAgentSession("room_default", "user_owner", "mock", "Refresh race");
    store.updateAgentSessionStatus(session.sessionId, "user_owner", SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(session.sessionId, "user_owner", SessionStatus.READY);
    async function grant(tool: string) {
      return post(roomUrl + "/grants", {
        principalType: "session", principalId: session.sessionId, resourceType: "mcp_tool",
        resourceId: serverId + ":" + tool, operation: "call", effect: "allow",
      }, 201);
    }
    await grant("add-tool");
    const echoGrant = await grant("echo");
    const toolBase = roomUrl + "/mcp/servers/" + serverId + "/tools/";
    await post(toolBase + "add-tool/call", {
      sessionId: session.sessionId, arguments: { delayCatalog: true },
    }, 200);
    const pending = fetch(toolBase + "echo/call", {
      method: "POST", headers, signal: AbortSignal.timeout(6000),
      body: JSON.stringify({
        sessionId: session.sessionId, arguments: { text: "hold-open" },
        idempotencyKey: key,
      }),
    }).then(response => ({ response }), error => ({ error }));
    await waitUntil(() => existsSync(join(workingDirectory, "catalog-refresh.started")));
    await waitUntil(() => policy.exportSnapshot().actions.some(action =>
      action.idempotencyKey === key && action.status === "running"
    ));
    const revoked = await fetch(baseUrl + "/api/grants/" + echoGrant.grant.grantId, {
      method: "DELETE", headers,
    });
    assert.equal(revoked.status, 200);
    if(regrant)await grant("echo");
    writeFileSync(join(workingDirectory, "catalog-refresh.release"), "release");
    const outcome = await pending;
    assert.ok("response" in outcome, "Request must complete without dispatch");
    assert.equal(outcome.response.status, 403, await outcome.response.text());
    const action = policy.exportSnapshot().actions.find(item =>
      item.idempotencyKey === key
    );
    assert.equal(action?.status, "cancelled");
    assert.equal(action?.errorCode, "mcp_dispatch_denied");
    assert.equal(existsSync(join(workingDirectory, "hold-open.started")), false);
  } finally {
    if (workingDirectory) writeFileSync(join(workingDirectory, "catalog-refresh.release"), "release");
    if (serverId) await fetch(roomUrl + "/mcp/servers/" + serverId, { method: "DELETE", headers });
  }
});

}

for (const mode of ["revoked", "regranted", "transient-deny", "session-recovered", "unrelated-grant"] as const) {
 test("MCP result authorization fence: "+mode, {timeout: 12000}, async () => {
  const headers = {"x-actor-user-id":"user_owner","content-type":"application/json"};
  const roomUrl = baseUrl + "/api/rooms/room_default";
  let serverId = "", workingDirectory = "";
  const post = (url:string, body:unknown) => fetch(url,{method:"POST",headers,body:JSON.stringify(body),signal:AbortSignal.timeout(6000)});
  try {
    const registration = await post(roomUrl+"/mcp/servers",{name:"Result race",command:process.execPath,args:[fakeMcpServerPath]});
    assert.equal(registration.status,201);
    ({serverId,workingDirectory} = (await registration.json()).server);
    const session = store.createAgentSession("room_default","user_owner","mock","Result race");
    store.updateAgentSessionStatus(session.sessionId,"user_owner",SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(session.sessionId,"user_owner",SessionStatus.READY);
    const grantBody = {principalType:"session",principalId:session.sessionId,resourceType:"mcp_tool",
      resourceId:serverId+":echo",operation:"call",effect:"allow"};
    const grant = await post(roomUrl+"/grants",grantBody);
    assert.equal(grant.status,201);
    const grantId = (await grant.json()).grant.grantId;
    const callUrl = roomUrl+"/mcp/servers/"+serverId+"/tools/echo/call";
    const body = {sessionId:session.sessionId,arguments:{text:"delayed-private-result"},idempotencyKey:"result-race-"+session.sessionId};
    const pending = post(callUrl,body);
    const start = Date.now();
    while (!existsSync(join(workingDirectory,"delayed-result.started"))) {
      if (Date.now()-start>3000) throw new Error("Tool did not receive request");
      await new Promise(r=>setTimeout(r,10));
    }
    if (mode === "revoked" || mode === "regranted") {
      assert.equal((await fetch(baseUrl+"/api/grants/"+grantId,{method:"DELETE",headers})).status,200);
      if (mode === "regranted") assert.equal((await post(roomUrl+"/grants",grantBody)).status,201);
    } else if (mode === "transient-deny") {
      const denial = await post(roomUrl+"/grants",{...grantBody,effect:"deny"});
      assert.equal(denial.status,201);
      const denialId = (await denial.json()).grant.grantId;
      assert.equal((await fetch(baseUrl+"/api/grants/"+denialId,{method:"DELETE",headers})).status,200);
    } else if(mode==="session-recovered") {
      // Synthetic runtime lifecycle only, no real provider account/process.
      store.updateAgentSessionStatus(session.sessionId,"user_owner",SessionStatus.FAILED);
      store.updateAgentSessionStatus(session.sessionId,"user_owner",SessionStatus.CONNECTING);
      store.updateAgentSessionStatus(session.sessionId,"user_owner",SessionStatus.READY);
    } else {
      const unrelated = await post(roomUrl+"/grants",{...grantBody,resourceId:serverId+":fail"});
      assert.equal(unrelated.status,201);
    }
    writeFileSync(join(workingDirectory,"delayed-result.release"),"release");
    const blocked = await pending;
    if (mode === "unrelated-grant") {
      assert.equal(blocked.status,200);
      assert.equal((await blocked.json()).result.content[0].text,"private fixture result");
      return;
    }
    assert.equal(blocked.status,403);
    const output = await blocked.text();
    assert.ok(output.includes("withheld"));
    assert.ok(!output.includes("private fixture result"));
    const action = policy.exportSnapshot().actions.find(a=>a.idempotencyKey===body.idempotencyKey);
    assert.equal(action?.status,"unverified");
    assert.equal(action?.errorCode,"mcp_result_access_denied");
    if (mode === "revoked") assert.equal((await post(roomUrl+"/grants",grantBody)).status,201);
    const retry = await post(callUrl,body);
    assert.equal(retry.status,409);
    assert.ok(!(await retry.text()).includes("private fixture result"));
    const fresh = await post(callUrl,{sessionId:session.sessionId,arguments:{text:"fresh"},idempotencyKey:body.idempotencyKey+"-new"});
    assert.equal(fresh.status,200);
    assert.equal((await fresh.json()).result.content[0].text,"echo: fresh");
  } finally {
    if (workingDirectory) writeFileSync(join(workingDirectory,"delayed-result.release"),"release");
    if (serverId) await fetch(roomUrl+"/mcp/servers/"+serverId,{method:"DELETE",headers});
  }
});

}

test("local dashboard serves separated assets with CSP and accessible labels", async () => {
  const response = await fetch(baseUrl + "/", { headers: { accept: "text/html" } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.match(response.headers.get("content-security-policy") ?? "", /script-src 'self'/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const html = await response.text();
  assert.match(html, /<html lang="tr">/);
  assert.match(html, /<label for="actor">/);
  assert.match(html, /<label for="workspace">/);
  assert.match(html, /<label for="room">/);
  assert.match(html, /<label for="session">/);
  assert.match(html, /role="status" aria-live="polite"/);
  assert.doesNotMatch(html, /onclick=|<script>/);
  const script = await fetch(baseUrl + "/ui/dashboard.js");
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type") ?? "", /javascript/);
  assert.doesNotMatch(await script.text(), /innerHTML|localStorage|sessionStorage/);
  assert.match(html, /src="\/ui\/mcp-room-register\.js"/);
  const mcpRegister = await fetch(baseUrl + "/ui/mcp-room-register.js");
  assert.equal(mcpRegister.status, 200);
  assert.match(mcpRegister.headers.get("content-type") ?? "", /javascript/);
  assert.doesNotMatch(await mcpRegister.text(), /innerHTML|localStorage|sessionStorage/);
  const css = await fetch(baseUrl + "/ui/dashboard.css");
  assert.equal(css.status, 200);
  assert.match(await css.text(), /:focus-visible/);
});

test("dashboard controllers create and navigate actual local rooms, then isolate an actor switch", async () => {
  // Lightweight DOM contract harness (not a browser rendering test), executing
  // the served JS in a VM with fetch bound to the real test HTTP server.
  const { runInNewContext } = await import("node:vm");
  class Element {
    value = "";
    textContent = "";
    disabled = false;
    children: Element[] = [];
    listeners = new Map<string, () => unknown>();
    constructor(public readonly select = false) {}
    addEventListener(event: string, listener: () => unknown) { this.listeners.set(event, listener); }
    replaceChildren(...children: Element[]) { this.children = children; if (this.select) this.value = ""; }
    add(child: Element) { this.children.push(child); if (this.children.length === 1) this.value = child.value; }
    append(child: Element) { this.children.push(child); }
    querySelectorAll(_query: string) { return []; }
    async fire(event: string) { await this.listeners.get(event)?.(); }
  }
  class Option extends Element {
    constructor(label: string, value: string) { super(); this.textContent = label; this.value = value; }
  }
  const elements = new Map<string, Element>();
  const get = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element(["workspace", "room", "session", "recipient", "provider"].includes(id)));
    return elements.get(id)!;
  };
  get("actor").value = "dashboard_test_owner";
  const script = await (await fetch(baseUrl + "/ui/dashboard.js")).text();
  runInNewContext(script, {
    document: { getElementById: get, createElement: () => new Element() },
    Option, fetch: (url: string, options: RequestInit) => fetch(baseUrl + url, options),
  });
  await get("connect").fire("click");
  assert.equal(get("workspace").value, "");
  get("workspace-name").value = "Dashboard test";
  await get("create-workspace").fire("click");
  assert.ok(get("workspace").value.startsWith("ws_"));
  const workspace = get("workspace").value;
  await get("template").fire("click");
  assert.equal(get("room").children.length, 3);
  const rooms = await fetch(baseUrl + "/api/workspaces/" + workspace + "/rooms", { headers: { "x-actor-user-id": "dashboard_test_owner" } });
  assert.equal((await rooms.json() as {rooms: unknown[]}).rooms.length, 3);
  get("room-name").value = "Extra room";
  await get("create-room").fire("click");
  assert.equal(get("room").children.length, 4);
  get("actor").value = "dashboard_other_actor";
  await get("actor").fire("input");
  assert.equal(get("create-room").disabled, true);
  assert.match(get("status").textContent, /Kimlik değişti/);
  assert.match(get("output").textContent, /İşlem çıktısı/);
  await get("connect").fire("click");
  assert.equal(get("workspace").value, "");
  assert.equal(get("room").value, "");
  assert.equal(get("session-controls").disabled, true);
});

test("integrated structural-context routes enforce platform owner, allowlist and privacy fields", async () => {
  const payload = { adapterId: "chromium-cdp-browser", environmentId: "test-target" };
  const observe = "/api/environment/context/observe";
  const reset = "/api/environment/context/reset";
  async function post(path: string, body: unknown, actor?: string, expected = 200) {
    const response = await fetch(baseUrl + path, {
      method: "POST", headers: {
        "content-type": "application/json",
        ...(actor ? { "x-actor-user-id": actor } : {}),
      },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, expected);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(Object.hasOwn(data, "observation"), false);
    return data;
  }
  for (const path of [observe, reset]) {
    await post(path, payload, undefined, 401);
    await post(path, payload, "context_outsider", 403);
  }
  await post(observe, { ...payload, adapterId: "unregistered-adapter" }, "user_owner", 404);
  await post(observe, { ...payload, adapterId: "touchpoint-native-desktop" }, "user_owner", 503);
  for (const invalid of [
    { ...payload, includeLabels: true },
    { ...payload, includePageTitle: true },
    { ...payload, includeVisualEvidence: true },
    { ...payload, requestedBy: "context_outsider" },
    { ...payload, diagnoseElementIds: ["same", "same"] },
    { ...payload, environmentId: "" },
  ]) await post(observe, invalid, "user_owner", 400);
  await post(reset, { ...payload, diagnoseElementIds: ["unused"] }, "user_owner", 400);
  assert.deepEqual(await post(reset, payload, "user_owner"), { reset: true, pendingObservation: false });
  // Reset never contacts or activates even a disabled/unknown adapter.
  assert.deepEqual(await post(reset, { ...payload, adapterId: "unregistered-adapter" }, "user_owner"),
    { reset: true, pendingObservation: false });
});

test("HTTP viewer downgrade stops only that member's room sessions and pages private messages",async()=>{
 const ws=store.createWorkspace("role test","role-alice"),room=store.createRoom(ws.workspaceId,"role-alice","room");
 store.addWorkspaceMember(ws.workspaceId,"role-alice","role-bob",WorkspaceRole.EDITOR);
 const {RoomRole}=await import("../platform/models.js");store.addRoomMember(room.roomId,"role-alice","role-bob",RoomRole.EDITOR);
 const a=store.createAgentSession(room.roomId,"role-alice","codex","a"),b=store.createAgentSession(room.roomId,"role-bob","claude","b");
 for(const s of [a,b]){store.updateAgentSessionStatus(s.sessionId,s.ownerUserId,SessionStatus.CONNECTING);store.updateAgentSessionStatus(s.sessionId,s.ownerUserId,SessionStatus.READY);store.setAgentMessaging(s.sessionId,s.ownerUserId,true);}
 for(let i=0;i<3;i++)store.sendAgentMessage(a.sessionId,b.sessionId,"role-alice",`msg ${i}`);
 const req=(path:string,actor:string,method="GET",body?:unknown)=>fetch(baseUrl+path,{method,headers:{"x-actor-user-id":actor,"content-type":"application/json"},...(body?{body:JSON.stringify(body)}:{})});
 const url=`/api/sessions/${b.sessionId}/messages`;
 assert.equal((await req(url,"role-alice")).status,403);assert.equal((await req(url+"?limit=101","role-bob")).status,400);
 const page=await(await req(url+"?limit=2","role-bob")).json();assert.equal(page.messages.length,2);assert.ok(page.nextBefore);
 const older=await(await req(url+"?limit=2&before="+page.nextBefore,"role-bob")).json();assert.equal(older.messages.length,1);assert.equal(older.nextBefore,null);
 assert.equal((await req(`/api/rooms/${room.roomId}/members`,"role-alice","POST",{memberUserId:"role-bob",role:"viewer"})).status,204);
 assert.equal(store.getAgentSession(b.sessionId,"role-bob").status,SessionStatus.STOPPED);
 assert.equal(store.getAgentSession(a.sessionId,"role-alice").status,SessionStatus.READY);
 assert.equal((await req(`/api/sessions/${b.sessionId}/messaging`,"role-bob","PATCH",{enabled:true})).status,403);
 assert.equal((await req(url,"role-bob")).status,200);
});

test("coordinate endpoint rejects ungrounded and malformed geometry with 400", async () => {
  const frame = { frameId: "test", space: "window", width: 800, height: 600 };
  const convert = (body: unknown) => fetch(`${baseUrl}/api/coordinates/convert`, {
    method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify(body)
  });
  for (const body of [
    {frame, point:{x:1,y:2}},
    {frame:{...frame,space:"bad"},point:{x:1,y:2}},
    {frame:{...frame,space:"screen"},point:null},
    {frame:{...frame,space:"screen"},rect:[]},
    {frame:{...frame,space:"screen"}},
    {frame:{...frame,space:"screen",scaleFactor:1e308},point:{x:99,y:2}}
  ]) assert.equal((await convert(body)).status,400);
  const success = await convert({frame:{...frame,screenOffsetX:-100,screenOffsetY:50},point:{x:1,y:2}});
  assert.equal(success.status,200);
  assert.deepEqual(await success.json(),{frameId:"test",screenPoint:{x:-99,y:52}});
});

test("local task handoff requires same-room bilateral opt-in and an explicit recipient decision", async () => {
  const { RoomRole } = await import("../platform/models.js");
  const workspace = store.createWorkspace("Handoff", "task-sender");
  const room = store.createRoom(workspace.workspaceId, "task-sender", "Task room");
  store.addWorkspaceMember(workspace.workspaceId, "task-sender", "task-recipient", WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId, "task-sender", "task-recipient", RoomRole.EDITOR);
  const sender = store.createAgentSession(room.roomId, "task-sender", "local", "Sender");
  const recipient = store.createAgentSession(room.roomId, "task-recipient", "local", "Recipient");
  for (const session of [sender, recipient]) {
    store.updateAgentSessionStatus(session.sessionId, session.ownerUserId, SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(session.sessionId, session.ownerUserId, SessionStatus.READY);
  }
  const api = (session: typeof sender, actor: string, body?: object, suffix = "") =>
    fetch(`${baseUrl}/api/sessions/${session.sessionId}/handoffs${suffix}`, {
      method: body ? "POST" : "GET",
      headers: { "x-actor-user-id": actor, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
  const offer = { recipientSessionId: recipient.sessionId, body: "Review the approved local fixture.", idempotencyKey: "fixture-request-1" };
  assert.equal((await api(sender, sender.ownerUserId, offer)).status, 403);
  for (const session of [sender, recipient]) store.setAgentMessaging(session.sessionId, session.ownerUserId, true);
  const offered = await api(sender, sender.ownerUserId, offer);
  assert.equal(offered.status, 201);
  const id = (await offered.json()).task.taskId;
  const duplicate = await api(sender, sender.ownerUserId, offer);
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).task.taskId, id);
  assert.equal((await api(sender, sender.ownerUserId, {...offer, body: "Changed"})).status,409);
  const route = "/" + id + "/decision";
  assert.equal((await api(recipient, sender.ownerUserId)).status, 403);
  assert.equal((await api(sender, sender.ownerUserId, { decision: "accept" }, route)).status, 403);
  assert.equal((await api(recipient, recipient.ownerUserId, { decision: "complete", result: "Too early" }, route)).status, 409);
  assert.equal((await api(recipient, recipient.ownerUserId, { decision: "accept" }, route)).status, 200);
  const consent = await fetch(`${baseUrl}/api/sessions/${sender.sessionId}/messaging`, {
    method: "PATCH",
    headers: { "x-actor-user-id": sender.ownerUserId, "content-type": "application/json" },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(consent.status, 200);
  const revoked = await api(recipient, recipient.ownerUserId);
  assert.deepEqual((await revoked.json()).tasks, []);
  assert.equal((await api(recipient, recipient.ownerUserId, { decision: "complete", result: "Unavailable" }, route)).status, 404);
  store.setAgentMessaging(sender.sessionId, sender.ownerUserId, true);
  assert.equal((await api(recipient, recipient.ownerUserId, { decision: "complete", result: "Old task" }, route)).status, 404);
  assert.equal((await api(sender, sender.ownerUserId, offer)).status,409);
  const fresh = (await (await api(sender, sender.ownerUserId, {...offer, idempotencyKey: "fixture-request-2"})).json()).task;
  const freshRoute = "/" + fresh.taskId + "/decision";
  assert.equal((await api(recipient, recipient.ownerUserId, { decision: "accept" }, freshRoute)).status, 200);
  assert.equal((await api(recipient, recipient.ownerUserId, { decision: "complete", result: "Fixture reviewed" }, freshRoute)).status, 200);
  assert.equal((await api(recipient, recipient.ownerUserId, { decision: "complete", result: "Replay" }, freshRoute)).status, 409);
  const inbox = await api(sender, sender.ownerUserId);
  assert.equal((await inbox.json()).tasks[0].result, "Fixture reviewed");
  // Provider failure/reconnect can change the store independently of HTTP
  // revocation hooks. An old result must not reappear after fresh opt-in.
  store.updateAgentSessionStatus(recipient.sessionId, recipient.ownerUserId, SessionStatus.FAILED);
  store.updateAgentSessionStatus(recipient.sessionId, recipient.ownerUserId, SessionStatus.CONNECTING);
  store.updateAgentSessionStatus(recipient.sessionId, recipient.ownerUserId, SessionStatus.READY);
  store.setAgentMessaging(recipient.sessionId, recipient.ownerUserId, true);
  for (const session of [sender, recipient]) {
    assert.deepEqual(await (await api(session,session.ownerUserId)).json(), {tasks:[]});
  }
  assert.equal((await api(sender,sender.ownerUserId,{...offer,idempotencyKey:"fixture-request-2"})).status,409);
  assert.equal((await api(recipient,recipient.ownerUserId,{decision:"complete",result:"Old"},freshRoute)).status,404);
  assert.equal((await api(sender,sender.ownerUserId,{...offer,idempotencyKey:"fixture-request-3"})).status,201);
});

test("handoff HTTP pages authorized tasks by state and direction", async () => {
  const { RoomRole } = await import("../platform/models.js");
  const owner = "handoff-page-owner";
  const peer = "handoff-page-peer";
  const workspace = store.createWorkspace("Handoff paging", owner);
  const room = store.createRoom(workspace.workspaceId, owner, "Task room");
  store.addWorkspaceMember(workspace.workspaceId, owner, peer, WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId, owner, peer, RoomRole.EDITOR);
  const sender = store.createAgentSession(room.roomId, owner, "local", "Sender");
  const recipient = store.createAgentSession(room.roomId, peer, "local", "Recipient");
  for (const session of [sender, recipient]) {
    store.updateAgentSessionStatus(session.sessionId, session.ownerUserId, SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(session.sessionId, session.ownerUserId, SessionStatus.READY);
    store.setAgentMessaging(session.sessionId, session.ownerUserId, true);
  }

  const api = (session: typeof sender, suffix = "", body?: object, actor = session.ownerUserId) =>
    fetch(`${baseUrl}/api/sessions/${session.sessionId}/handoffs${suffix}`, {
      method: body ? "POST" : "GET",
      headers: { "x-actor-user-id": actor, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
  const offer = (target: typeof sender, key: string) => ({
    recipientSessionId: target.sessionId, body: key, idempotencyKey: key,
  });
  const firstOffer = offer(recipient, "paging-one");
  const completedOffer = offer(recipient, "paging-completed");
  const secondOffer = offer(recipient, "paging-two");
  const incomingOffer = offer(sender, "paging-incoming");
  const tasks = [];
  for (const [session, body] of [
    [sender, firstOffer], [sender, completedOffer], [sender, secondOffer], [recipient, incomingOffer],
  ] as const) {
    const response = await api(session, "", body);
    assert.equal(response.status, 201);
    tasks.push((await response.json()).task);
  }
  const [first, completed, second, incoming] = tasks;
  const decision = `/${completed.taskId}/decision`;
  assert.equal((await api(recipient, decision, { decision: "accept" })).status, 200);
  const finish = await api(recipient, decision, { decision: "complete", result: "Private result" });
  assert.equal(finish.status, 200);
  const finishedTask = (await finish.json()).task;

  assert.deepEqual(await (await api(sender)).json(), { tasks: [first, finishedTask, second, incoming] });
  const query = "?state=offered&direction=sent&limit=1";
  assert.deepEqual(await (await api(sender, query)).json(), { tasks: [first], nextOffset: 1 });
  assert.deepEqual(await (await api(sender, query + "&offset=1")).json(), { tasks: [second], nextOffset: null });
  assert.deepEqual(await (await api(sender, query + "&offset=256")).json(), { tasks: [], nextOffset: null });
  assert.deepEqual(await (await api(sender, "?direction=received")).json(), { tasks: [incoming], nextOffset: null });
  assert.deepEqual(await (await api(recipient, "?direction=received&state=completed")).json(), {
    tasks: [finishedTask], nextOffset: null,
  });
  assert.equal((await api(sender, query, undefined, peer)).status, 403);
  for (const invalid of [
    "?state=unknown", "?state=offered&state=accepted", "?direction=owner",
    "?limit=0", "?limit=51", "?limit=1e0", "?limit=1&limit=2", "?offset=-1", "?offset=257",
  ]) {
    assert.equal((await api(sender, invalid)).status, 400, invalid);
  }

  // Store-side revocation and re-consent bypass the HTTP revoke hook.
  store.setAgentMessaging(recipient.sessionId, peer, false);
  assert.deepEqual(await (await api(sender, query)).json(), { tasks: [], nextOffset: null });
  store.setAgentMessaging(recipient.sessionId, peer, true);
  assert.deepEqual(await (await api(sender, "?state=completed")).json(), { tasks: [], nextOffset: null });
  assert.deepEqual(await (await api(recipient, "?direction=received")).json(), { tasks: [], nextOffset: null });
  assert.equal((await api(sender, "", completedOffer)).status, 409);
});

test("HTTP moves only the owner's unstarted agent configuration into an authorized room", async () => {
  const { RoomRole } = await import("../platform/models.js");
  const { PrincipalType } = await import("../platform/security.js");
  const owner = "move-workspace-owner";
  const actor = "move-session-owner";
  const workspace = store.createWorkspace("Move workspace", owner);
  const source = store.createRoom(workspace.workspaceId, owner, "Source");
  const target = store.createRoom(workspace.workspaceId, owner, "Target");
  const otherWorkspace = store.createWorkspace("Other move workspace", actor);
  const foreign = store.createRoom(otherWorkspace.workspaceId, actor, "Foreign target");
  store.addWorkspaceMember(workspace.workspaceId, owner, actor, WorkspaceRole.EDITOR);
  store.addRoomMember(source.roomId, owner, actor, RoomRole.EDITOR);
  store.addRoomMember(target.roomId, owner, actor, RoomRole.VIEWER);
  const session = store.createAgentSession(source.roomId, actor, "local", "Move label");
  const move = (sessionId: string, destinationRoomId: string, user = actor, extra = {}) =>
    fetch(`${baseUrl}/api/sessions/${sessionId}/move`, {
      method: "POST",
      headers: { "x-actor-user-id": user, "content-type": "application/json" },
      body: JSON.stringify({ destinationRoomId, ...extra }),
    });

  assert.equal((await move(session.sessionId, target.roomId)).status, 403);
  store.addRoomMember(target.roomId, owner, actor, RoomRole.EDITOR);
  assert.equal((await move(session.sessionId, target.roomId, owner)).status, 403);
  store.addRoomMember(source.roomId, owner, actor, RoomRole.VIEWER);
  assert.equal((await move(session.sessionId, target.roomId)).status, 403);
  store.addRoomMember(source.roomId, owner, actor, RoomRole.EDITOR);
  assert.equal((await move(session.sessionId, foreign.roomId)).status, 400);
  assert.equal((await move(session.sessionId, source.roomId)).status, 400);
  assert.equal((await move(session.sessionId, target.roomId, actor, { sessionId: "caller-chosen" })).status, 400);

  const unavailable = store.createAgentSession(source.roomId, actor, "local", "Started");
  for (const status of [SessionStatus.CONNECTING, SessionStatus.READY, SessionStatus.BUSY, SessionStatus.FAILED, SessionStatus.STOPPED]) {
    store.updateAgentSessionStatus(unavailable.sessionId, actor, status);
    assert.equal((await move(unavailable.sessionId, target.roomId)).status, 409);
  }
  assert.equal(store.getAgentSession(session.sessionId, actor).status, SessionStatus.CREATED);
  assert.deepEqual(store.listRoomSessions(target.roomId, actor), []);

  const grant = policy.grantActionPermission({
    roomId: source.roomId, actorUserId: owner, principalType: PrincipalType.SESSION,
    principalId: session.sessionId, resourceType: "fixture", resourceId: "sample", operation: "read",
  });
  const policyBeforeMove = policy.exportSnapshot();
  assert.ok(policyBeforeMove.grants.some((entry) => entry.grantId === grant.grantId));
  const replies = await Promise.all([move(session.sessionId, target.roomId), move(session.sessionId, target.roomId)]);
  assert.deepEqual(replies.map((response) => response.status).sort(), [201, 409]);
  const result = await replies.find((response) => response.status === 201)!.json();
  assert.equal(result.sourceSession.sessionId, session.sessionId);
  assert.equal(result.sourceSession.roomId, source.roomId);
  assert.equal(result.sourceSession.status, SessionStatus.STOPPED);
  assert.equal(result.sourceSession.messagingEnabled, false);
  assert.notEqual(result.session.sessionId, session.sessionId);
  assert.deepEqual(result.session, {
    ...session,
    sessionId: result.session.sessionId, roomId: target.roomId,
    createdAt: result.session.createdAt, updatedAt: result.session.updatedAt,
  });
  assert.deepEqual(store.listRoomSessions(target.roomId, actor), [result.session]);
  assert.deepEqual(policy.exportSnapshot(), policyBeforeMove);
  assert.ok(store.exportSnapshot().messages.every((message) =>
    message.senderSessionId !== result.session.sessionId && message.recipientSessionId !== result.session.sessionId
  ));
});

test("local membership SDK pages owner-only scope and verifies explicit changes without creating room grants", async () => {
  const ownerId = "membership-owner", memberId = "membership-viewer", outsider = "membership-outsider";
  const ws = store.createWorkspace("Membership fixture", ownerId);
  const room = store.createRoom(ws.workspaceId, ownerId, "Membership room");
  const otherWs = store.createWorkspace("Separate fixture", outsider);
  store.addWorkspaceMember(ws.workspaceId, ownerId, "private@example.invalid", WorkspaceRole.VIEWER);
  const client = (actorId: string) => new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId } });
  const owner = client(ownerId);
  const wsScope = { kind: "workspace", id: ws.workspaceId } as const;
  const roomScope = { kind: "room", id: room.roomId } as const;
  assert.deepEqual(await owner.setMembershipRole(wsScope, memberId, "viewer"),
    { scope: wsScope, actorId: memberId, requestedRole: "viewer", observedRole: "viewer", status: "verified" });
  const first = await owner.listMemberships(wsScope, { limit: 1 });
  const next = await owner.listMemberships(wsScope, { limit: 1, offset: first.nextOffset! });
  assert.deepEqual(first, { scope: wsScope, members: [{ actorId: ownerId, role: "owner" }], nextOffset: 1 });
  assert.deepEqual(next, { scope: wsScope, members: [{ actorId: memberId, role: "viewer" }], nextOffset: null });
  assert.doesNotMatch(JSON.stringify([first, next]), /example.invalid|ownerUserId|session|credential/i);
  const wire=await fetch(baseUrl+"/api/workspaces/"+ws.workspaceId+"/members?limit=1",{
    headers:{"x-actor-user-id":ownerId},
  });
  assert.equal(wire.status,200);
  assert.equal(wire.headers.get("cache-control"),"no-store");
  assert.deepEqual(await wire.json(),first);
  await assert.rejects(owner.setMembershipRole(wsScope,memberId+"\n","editor"),{code:"input"});
  assert.equal((await owner.listMemberships(wsScope,{actorId:memberId})).members[0].role,"viewer");
  assert.deepEqual((await owner.listMemberships(roomScope, { actorId: memberId })).members, []);
  await assert.rejects(client(memberId).listMemberships(wsScope), { status: 403 });
  await assert.rejects(client(memberId).listMemberships(roomScope), { status: 403 });
  await assert.rejects(owner.listMemberships({ kind: "workspace", id: otherWs.workspaceId }), { status: 403 });
  await assert.rejects(owner.setMembershipRole(roomScope, outsider, "editor"), { status: 403 });
  await assert.rejects(owner.setMembershipRole(wsScope, ownerId, "viewer"), { status: 400 });
  assert.equal((await owner.setMembershipRole(roomScope, memberId, "viewer")).status, "verified");
  await assert.rejects(client(memberId).setMembershipRole(roomScope, memberId, "editor"), { status: 403 });
  await assert.rejects(owner.listMemberships(wsScope, { limit: 51 }), { code: "input" });
});

test("room viewer cleanup failure returns observed role but no verified completion or retry", async t => {
  const ownerId = "cleanup-owner", memberId = "cleanup-member";
  const ws = store.createWorkspace("Cleanup fixture", ownerId);
  const room = store.createRoom(ws.workspaceId, ownerId, "Target room");
  const otherRoom = store.createRoom(ws.workspaceId, ownerId, "Other room");
  const { RoomRole } = await import("../platform/models.js");
  store.addWorkspaceMember(ws.workspaceId, ownerId, memberId, WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId, ownerId, memberId, RoomRole.EDITOR);
  store.addRoomMember(otherRoom.roomId, ownerId, memberId, RoomRole.EDITOR);
  const target = store.createAgentSession(room.roomId, memberId, "local", "Private targeted label");
  const other = store.createAgentSession(otherRoom.roomId, memberId, "local", "Private other-room label");
  const ownerSession = store.createAgentSession(room.roomId, ownerId, "local", "Private owner label");
  for (const session of [target, other, ownerSession]) {
    store.updateAgentSessionStatus(session.sessionId, session.ownerUserId, SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(session.sessionId, session.ownerUserId, SessionStatus.READY);
    store.setAgentMessaging(session.sessionId, session.ownerUserId, true);
  }
  const attempted: string[] = [];
  const mock = t.mock.method(acpManager, "stopSession", async (id: string) => {
    attempted.push(id);
    throw new Error("private fixture cleanup detail");
  });
  const owner = new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId: ownerId } });
  const scope = { kind: "room", id: room.roomId } as const;
  try {
    const result = await owner.setMembershipRole(scope, memberId, "viewer");
    assert.deepEqual(result, { scope, actorId: memberId, requestedRole: "viewer", observedRole: "viewer", status: "cleanup_unverified" });
    assert.deepEqual(attempted, [target.sessionId]);
    assert.equal(store.getAgentSession(target.sessionId, memberId).messagingEnabled, false);
    for (const session of [other, ownerSession]) {
      assert.equal(store.getAgentSession(session.sessionId, session.ownerUserId).messagingEnabled, true);
      assert.equal(store.getAgentSession(session.sessionId, session.ownerUserId).status, SessionStatus.READY);
    }
    assert.doesNotMatch(JSON.stringify(result), /private|session/i);
  } finally { mock.mock.restore(); }
  assert.equal((await owner.setMembershipRole(scope, memberId, "editor")).status, "verified");
  assert.equal(store.getAgentSession(target.sessionId, memberId).messagingEnabled, false);
});
