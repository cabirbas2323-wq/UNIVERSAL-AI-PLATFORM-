import { randomUUID } from "node:crypto";
import express, { NextFunction, Request, Response } from "express";
import { ACPPlatformSessionManager, listProviderCommands } from "./adapters/acp.js";
import { ChromiumCdpBrowserAdapter } from "./adapters/chromium-cdp.js";
import { TouchpointDesktopAdapter } from "./adapters/touchpoint-desktop.js";
import { McpPlatformManager, McpToolExecutionError, type McpServerInput } from "./adapters/mcp-stdio.js";
import {
  AxisDirection,
  CoordinateFrame,
  CoordinateOrigin,
  CoordinateSpace,
  CoordinateUnit,
} from "./environment/coordinates.js";
import { AdapterHealth, AdapterRegistry } from "./environment/registry.js";
import {
  NotFoundError,
  PlatformError,
  RoomRole,
  SessionStatus,
  ValidationError,
  WorkspaceRole,
} from "./platform/models.js";
import {
  ActionPolicy,
  ActionStatus,
  PermissionEffect,
  PrincipalType,
} from "./platform/security.js";
import { InMemoryPlatformStore } from "./platform/store.js";
import { SQLiteActionPolicy, SQLitePlatformStore } from "./platform/sqlite.js";
import { getRoomTemplate, listRoomTemplates } from "./platform/room-templates.js";

export const app = express();
app.use(express.json({ limit: "256kb" }));

// Tests use an isolated in-memory store. Normal local development persists to SQLite.
const useMemoryStore =
  process.env.NODE_ENV === "test" || process.env.UAP_STORAGE === "memory";
export const store = useMemoryStore
  ? new InMemoryPlatformStore()
  : new SQLitePlatformStore(process.env.UAP_DB_PATH ?? "./data/universal-ai-platform.sqlite");
export const policy =
  store instanceof SQLitePlatformStore
    ? new SQLiteActionPolicy(store, store.database)
    : new ActionPolicy(store);
export const registry = new AdapterRegistry();
export const acpManager = new ACPPlatformSessionManager(store);
export const mcpManager = new McpPlatformManager(store);

const chromiumBrowserAdapter = new ChromiumCdpBrowserAdapter();
registry.register(chromiumBrowserAdapter);
const touchpointDesktopAdapter = new TouchpointDesktopAdapter();
const touchpointDesktopEnabled = process.env.UAP_TOUCHPOINT_ENABLED === "true";
if (touchpointDesktopEnabled) registry.register(touchpointDesktopAdapter);

// Seed default workspace and room for immediate inspection
const DEFAULT_USER = "user_owner";
const defaultWorkspace =
  store.listWorkspacesForUser(DEFAULT_USER).find((item) => item.workspaceId === "ws_default") ??
  store.createWorkspace("Default Workspace", DEFAULT_USER, { workspaceId: "ws_default" });
const defaultRoom =
  store.listRooms(defaultWorkspace.workspaceId, DEFAULT_USER).find((item) => item.roomId === "room_default") ??
  store.createRoom(
    defaultWorkspace.workspaceId,
    DEFAULT_USER,
    "General Collaboration Room",
    { roomId: "room_default" }
  );

function actorFrom(req: Request): string {
  if (process.env.NODE_ENV === "production") {
    throw new PlatformError(
      "Production authentication is not configured; caller-supplied identity is rejected.",
      401
    );
  }
  if (
    process.env.NODE_ENV !== "test" &&
    process.env.UAP_ENABLE_INSECURE_DEV_AUTH !== "true"
  ) {
    throw new PlatformError(
      "Development identity mode is disabled. Enable it only for isolated localhost development.",
      401
    );
  }

  const headerUser = req.header("x-actor-user-id");
  if (headerUser && headerUser.trim()) {
    return headerUser.trim();
  }
  const bodyUser =
    req.body && typeof req.body === "object" && typeof req.body.actorUserId === "string"
      ? req.body.actorUserId
      : undefined;
  if (bodyUser && bodyUser.trim()) {
    return bodyUser.trim();
  }
  const queryUser =
    typeof req.query.requestedBy === "string" ? req.query.requestedBy : undefined;
  if (queryUser && queryUser.trim()) {
    return queryUser.trim();
  }
  if (process.env.NODE_ENV === "test") {
    return DEFAULT_USER;
  }
  throw new PlatformError(
    "Development identity must be supplied explicitly; the default test identity is not available at runtime.",
    401
  );
}

function platformOwnerFrom(req: Request): string {
  const actor = actorFrom(req);
  store.requireWorkspaceRole(
    defaultWorkspace.workspaceId,
    actor,
    new Set([WorkspaceRole.OWNER])
  );
  return actor;
}

function param(req: Request, name: string): string {
  const value = req.params[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

const OVERVIEW_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Universal AI Platform</title>
  <style>
    body { font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; margin: 2rem auto; max-width: 960px; padding: 0 1rem; color: #111827; line-height: 1.5; }
    h1, h2 { margin-bottom: 0.5rem; }
    .muted { color: #4b5563; font-size: 0.95rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 1rem; margin: 1.5rem 0; }
    .card { border: 1px solid #e5e7eb; border-radius: 8px; padding: 1rem; background: #f9fafb; }
    code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.85rem; }
    pre { background: #111827; color: #f3f4f6; padding: 0.85rem; border-radius: 6px; overflow-x: auto; max-height: 320px; }
    button { cursor: pointer; padding: 0.45rem 0.85rem; border: 1px solid #d1d5db; border-radius: 6px; background: #ffffff; font-weight: 500; margin: 0.25rem 0.25rem 0.25rem 0; }
    button:hover { background: #f3f4f6; }
    ul { padding-left: 1.2rem; margin: 0.5rem 0; }
  </style>
</head>
<body>
  <h1>Universal AI Platform</h1>
  <p class="muted">An open-source, modular platform for AI-agent collaboration, workspace and room management, and universal digital-environment awareness.</p>

  <div class="grid">
    <div class="card">
      <h2>Platform Core</h2>
      <ul>
        <li>In-memory workspaces, rooms &amp; RBAC</li>
        <li>Independent agent session lifecycle</li>
        <li>Opt-in inter-agent messaging</li>
        <li>Deny-by-default ActionPolicy &amp; audit log</li>
      </ul>
    </div>
    <div class="card">
      <h2>Environment &amp; Adapters</h2>
      <ul>
        <li>CoordinateFrame screen conversion</li>
        <li>AdapterRegistry capability discovery</li>
        <li>ACP provider profiles (gemini, codex, claude)</li>
        <li>Chromium accessibility observer (read-only; labels opt-in)</li>
        <li>Optional Touchpoint native desktop observer (read-only; explicit opt-in)</li>
      </ul>
    </div>
  </div>

  <h2>Quick API Inspector</h2>
  <p class="muted">Inspect live platform state from the migrated Node.js endpoints (default actor: <code>user_owner</code>, room: <code>room_default</code>).</p>
  <div>
    <button onclick="callApi('GET', '/api/health')">GET /api/health</button>
    <button onclick="callApi('GET', '/api/workspaces')">GET /api/workspaces</button>
    <button onclick="callApi('GET', '/api/workspaces/ws_default/rooms')">GET /api/workspaces/ws_default/rooms</button>
    <button onclick="callApi('GET', '/api/adapters')">GET /api/adapters</button>
    <button onclick="callApi('GET', '/api/acp/providers')">GET /api/acp/providers</button>
    <button onclick="callApi('GET', '/api/rooms/room_default/audit')">GET /api/rooms/room_default/audit</button>
    <button onclick="callApi('POST', '/api/acp/sessions', { roomId: 'room_default', provider: 'gemini', label: 'Gemini Session' })">POST /api/acp/sessions</button>
    <button onclick="callApi('POST', '/api/coordinates/convert', { frame: { frameId: 'win1', space: 'window', width: 800, height: 600, scaleFactor: 2, screenOffsetX: 100, screenOffsetY: 50 }, point: { x: 10, y: 20 } })">POST /api/coordinates/convert</button>
  </div>
  <pre id="output">Click an endpoint above to inspect the response...</pre>

  <script>
    async function callApi(method, path, body) {
      const out = document.getElementById('output');
      out.textContent = method + ' ' + path + ' ...';
      try {
        const res = await fetch(path, {
          method,
          headers: { 'Content-Type': 'application/json', 'x-actor-user-id': 'user_owner' },
          body: body ? JSON.stringify(body) : undefined
        });
        const data = await res.json();
        out.textContent = res.status + ' ' + res.statusText + '\\n' + JSON.stringify(data, null, 2);
      } catch (err) {
        out.textContent = 'Request failed: ' + err.message;
      }
    }
  </script>
</body>
</html>`;

app.get("/", (req: Request, res: Response) => {
  if (req.accepts("html") && !req.is("application/json")) {
    res.type("html").send(OVERVIEW_HTML);
    return;
  }
  res.json({
    name: "Universal AI Platform",
    version: "0.2.0",
    runtime: "node",
    defaultWorkspaceId: defaultWorkspace.workspaceId,
    defaultRoomId: defaultRoom.roomId,
    endpoints: [
      "GET /api/health",
      "GET /api/workspaces",
      "POST /api/workspaces",
      "GET /api/workspaces/:workspaceId/rooms",
      "POST /api/workspaces/:workspaceId/rooms",
      "POST /api/rooms/:roomId/members",
      "GET /api/rooms/:roomId/sessions",
      "POST /api/rooms/:roomId/sessions",
      "PATCH /api/sessions/:sessionId/status",
      "PATCH /api/sessions/:sessionId/messaging",
      "POST /api/messages",
      "GET /api/sessions/:sessionId/messages",
      "POST /api/rooms/:roomId/grants",
      "GET /api/rooms/:roomId/grants",
      "DELETE /api/grants/:grantId",
      "POST /api/rooms/:roomId/actions/authorize",
      "POST /api/rooms/:roomId/actions/begin",
      "POST /api/actions/:actionId/finish",
      "GET /api/rooms/:roomId/audit",
      "GET /api/adapters",
      "POST /api/adapters/:adapterId/health",
      "POST /api/coordinates/convert",
      "GET /api/acp/providers",
      "GET /api/rooms/:roomId/mcp/servers",
      "POST /api/rooms/:roomId/mcp/servers",
      "DELETE /api/rooms/:roomId/mcp/servers/:serverId",
      "GET /api/rooms/:roomId/mcp/servers/:serverId/tools",
      "POST /api/rooms/:roomId/mcp/servers/:serverId/tools/:toolName/call",
      "POST /api/acp/sessions",
      "POST /api/acp/sessions/:sessionId/prompt",
      "POST /api/acp/sessions/:sessionId/stop",
      "GET /api/acp/sessions/:sessionId/events",
      "GET /api/acp/sessions/:sessionId/permissions",
      "POST /api/acp/sessions/:sessionId/permissions/:permissionId",
      "GET /api/browser/targets",
      "POST /api/browser/observe",
      "POST /api/playwright/observe (legacy alias)",
      "GET /api/desktop/targets (requires UAP_TOUCHPOINT_ENABLED=true)",
      "POST /api/desktop/observe (requires UAP_TOUCHPOINT_ENABLED=true)",
    ],
  });
});

app.get("/api/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    platform: "universal-ai-platform",
    version: "0.2.0",
    storage: store instanceof SQLitePlatformStore ? "sqlite" : "in_memory",
  });
});

// --- Workspaces & Rooms ---

app.get("/api/room-templates", (_req: Request, res: Response) => {
  res.json({ templates: listRoomTemplates() });
});

app.post(
  "/api/workspaces/:workspaceId/room-templates/:templateId/instantiate",
  (req: Request, res: Response) => {
    const actor = actorFrom(req);
    const workspaceId = param(req, "workspaceId");
    const template = getRoomTemplate(param(req, "templateId"));
    if (!template) {
      throw new NotFoundError("room template was not found");
    }

    store.requireWorkspaceRole(
      workspaceId,
      actor,
      new Set([WorkspaceRole.OWNER, WorkspaceRole.EDITOR])
    );

    const templateVersionId = `${template.templateId}@${template.version}`;
    const rooms = store.createRooms(
      template.rooms.map((room) => ({
        workspaceId,
        actorUserId: actor,
        name: room.name,
        options: { templateId: templateVersionId },
      }))
    );

    res.status(201).json({
      templateId: templateVersionId,
      requiredResources: [...template.requiredResources],
      rooms,
      capabilityHints: template.rooms.map((room) => ({
        roomKey: room.key,
        recommendedAgentRole: room.recommendedAgentRole,
        capabilities: [...room.capabilityHints],
      })),
      resourcesBound: false,
      agentSessionsCreated: false,
      permissionsGranted: false,
    });
  }
);

app.get("/api/workspaces", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  res.json({ workspaces: store.listWorkspacesForUser(actor) });
});

app.post("/api/workspaces", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { name, workspaceId } = req.body ?? {};
  const workspace = store.createWorkspace(name, actor, { workspaceId });
  res.status(201).json({ workspace });
});

app.post("/api/workspaces/:workspaceId/members", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { memberUserId, role } = req.body ?? {};
  store.addWorkspaceMember(
    param(req, "workspaceId"),
    actor,
    memberUserId,
    role as WorkspaceRole
  );
  res.status(204).send();
});

app.get("/api/workspaces/:workspaceId/rooms", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  res.json({ rooms: store.listRooms(param(req, "workspaceId"), actor) });
});

app.post("/api/workspaces/:workspaceId/rooms", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { name, templateId, roomId } = req.body ?? {};
  const room = store.createRoom(param(req, "workspaceId"), actor, name, {
    templateId,
    roomId,
  });
  res.status(201).json({ room });
});

app.post("/api/rooms/:roomId/members", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { memberUserId, role } = req.body ?? {};
  store.addRoomMember(param(req, "roomId"), actor, memberUserId, role as RoomRole);
  res.status(204).send();
});

// --- Agent Sessions & Opt-In Messaging ---

app.get("/api/rooms/:roomId/sessions", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  res.json({ sessions: store.listRoomSessions(param(req, "roomId"), actor) });
});

app.post("/api/rooms/:roomId/sessions", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { provider, label, sessionId } = req.body ?? {};
  const session = store.createAgentSession(
    param(req, "roomId"),
    actor,
    provider,
    label,
    { sessionId }
  );
  res.status(201).json({ session });
});

app.patch("/api/sessions/:sessionId/status", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { status } = req.body ?? {};
  const session = store.updateAgentSessionStatus(
    param(req, "sessionId"),
    actor,
    status as SessionStatus
  );
  res.json({ session });
});

app.patch("/api/sessions/:sessionId/messaging", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { enabled } = req.body ?? {};
  const session = store.setAgentMessaging(param(req, "sessionId"), actor, enabled);
  res.json({ session });
});

app.post("/api/messages", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { senderSessionId, recipientSessionId, body } = req.body ?? {};
  const message = store.sendAgentMessage(
    senderSessionId,
    recipientSessionId,
    actor,
    body
  );
  res.status(201).json({ message });
});

app.get("/api/sessions/:sessionId/messages", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  res.json({ messages: store.listAgentMessages(param(req, "sessionId"), actor) });
});

// --- Action Policy, Grants & Audit ---

app.get("/api/rooms/:roomId/grants", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  res.json({ grants: policy.listActionPermissionGrants(param(req, "roomId"), actor) });
});

app.post("/api/rooms/:roomId/grants", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const {
    principalType,
    principalId,
    resourceType,
    resourceId,
    operation,
    effect,
    expiresAt,
  } = req.body ?? {};
  const grant = policy.grantActionPermission({
    roomId: param(req, "roomId"),
    actorUserId: actor,
    principalType: principalType as PrincipalType,
    principalId,
    resourceType,
    resourceId,
    operation,
    effect: (effect as PermissionEffect) ?? PermissionEffect.ALLOW,
    expiresAt,
  });
  res.status(201).json({ grant });
});

app.delete("/api/grants/:grantId", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const revoked = policy.revokeActionPermission(param(req, "grantId"), actor);
  res.json({ revoked });
});

app.post("/api/rooms/:roomId/actions/authorize", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { principalType, principalId, resourceType, resourceId, operation } =
    req.body ?? {};
  const decision = policy.authorizeAction({
    roomId: param(req, "roomId"),
    actorUserId: actor,
    principalType: principalType as PrincipalType,
    principalId,
    resourceType,
    resourceId,
    operation,
  });
  res.json({ decision });
});

app.post("/api/rooms/:roomId/actions/begin", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const {
    principalType,
    principalId,
    resourceType,
    resourceId,
    operation,
    idempotencyKey,
  } = req.body ?? {};
  const action = policy.beginAction({
    roomId: param(req, "roomId"),
    actorUserId: actor,
    principalType: principalType as PrincipalType,
    principalId,
    resourceType,
    resourceId,
    operation,
    idempotencyKey,
  });
  res.status(201).json({ action });
});

app.post("/api/actions/:actionId/finish", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { status, evidenceRef, errorCode } = req.body ?? {};
  const action = policy.finishAction({
    actionId: param(req, "actionId"),
    actorUserId: actor,
    status: status as ActionStatus,
    evidenceRef,
    errorCode,
  });
  res.json({ action });
});

// --- Local MCP stdio servers ---
app.get("/api/rooms/:roomId/mcp/servers", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  res.json({ servers: mcpManager.listServers(param(req, "roomId"), actor) });
});

app.post("/api/rooms/:roomId/mcp/servers", async (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const server = await mcpManager.registerServer(
    param(req, "roomId"),
    actor,
    req.body as McpServerInput
  );
  res.status(201).json({ server });
});

app.delete(
  "/api/rooms/:roomId/mcp/servers/:serverId",
  async (req: Request, res: Response) => {
    const actor = actorFrom(req);
    await mcpManager.removeServer(
      param(req, "roomId"),
      param(req, "serverId"),
      actor
    );
    res.json({ removed: true });
  }
);

app.get(
  "/api/rooms/:roomId/mcp/servers/:serverId/tools",
  async (req: Request, res: Response) => {
    const actor = actorFrom(req);
    const tools = await mcpManager.listTools(
      param(req, "roomId"),
      param(req, "serverId"),
      actor
    );
    res.json({ tools, executionRequiresGrant: true });
  }
);

app.post(
  "/api/rooms/:roomId/mcp/servers/:serverId/tools/:toolName/call",
  async (req: Request, res: Response) => {
    const actor = actorFrom(req);
    const roomId = param(req, "roomId");
    const serverId = param(req, "serverId");
    const toolName = param(req, "toolName");
    const body = req.body ?? {};
    if (typeof body.sessionId !== "string" || !body.sessionId.trim()) {
      throw new ValidationError("sessionId must identify the agent session requesting this tool.");
    }
    const args = body.arguments ?? {};
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
      throw new ValidationError("arguments must be a JSON object.");
    }
    const session = store.getAgentSession(body.sessionId.trim(), actor);
    if (session.roomId !== roomId) {
      throw new PlatformError("Agent session does not belong to this room.", 403);
    }
    if (body.idempotencyKey !== undefined &&
      (typeof body.idempotencyKey !== "string" || !body.idempotencyKey.trim())) {
      throw new ValidationError("idempotencyKey must be a non-empty string when provided.");
    }

    const resourceId = serverId + ":" + toolName;
    const action = policy.beginAction({
      roomId,
      actorUserId: actor,
      principalType: PrincipalType.SESSION,
      principalId: session.sessionId,
      resourceType: "mcp_tool",
      resourceId,
      operation: "call",
      idempotencyKey: body.idempotencyKey ?? randomUUID(),
    });
    if (action.status !== ActionStatus.RUNNING) {
      res.status(403).json({
        error: "MCP tool execution is denied. An owner must grant this session permission for this exact tool.",
        action,
        resource: { resourceType: "mcp_tool", resourceId, operation: "call" },
      });
      return;
    }

    try {
      const result = await mcpManager.callTool(
        roomId,
        serverId,
        toolName,
        args as Record<string, unknown>,
        actor
      );
      const finalAction = policy.finishAction({
        actionId: action.actionId,
        actorUserId: actor,
        status: result.isError === true ? ActionStatus.FAILED : ActionStatus.UNVERIFIED,
        errorCode: result.isError === true ? "mcp_tool_error" : null,
      });
      res.json({ action: finalAction, result, verified: false });
    } catch (error) {
      const outcomeUnknown = error instanceof McpToolExecutionError;
      policy.finishAction({
        actionId: action.actionId,
        actorUserId: actor,
        status: outcomeUnknown ? ActionStatus.UNVERIFIED : ActionStatus.FAILED,
        errorCode: outcomeUnknown ? "mcp_outcome_unknown" : "mcp_tool_failed",
      });
      throw error;
    }
  }
);

app.get("/api/rooms/:roomId/audit", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const limit = req.query.limit ? Number(req.query.limit) : 100;
  res.json({ events: policy.listAuditEvents(param(req, "roomId"), actor, limit) });
});

// --- Environment Registry & Coordinates ---

app.get("/api/adapters", (req: Request, res: Response) => {
  const capability =
    typeof req.query.capability === "string" ? req.query.capability : undefined;
  const health =
    typeof req.query.health === "string"
      ? (req.query.health as AdapterHealth)
      : undefined;
  res.json({ adapters: registry.listRegistrations({ capability, health }) });
});

app.post("/api/adapters/:adapterId/health", (req: Request, res: Response) => {
  platformOwnerFrom(req);
  const { status, message, checkedAt } = req.body ?? {};
  const registration = registry.reportHealth(
    param(req, "adapterId"),
    status as AdapterHealth,
    { message, checkedAt }
  );
  res.json({ registration });
});

app.post("/api/coordinates/convert", (req: Request, res: Response) => {
  const { frame: rawFrame, point, rect } = req.body ?? {};
  if (!rawFrame || typeof rawFrame !== "object") {
    res.status(400).json({ error: "frame configuration object is required" });
    return;
  }
  const frame = new CoordinateFrame({
    frameId: rawFrame.frameId,
    space: rawFrame.space as CoordinateSpace,
    width: rawFrame.width,
    height: rawFrame.height,
    unit: rawFrame.unit as CoordinateUnit | undefined,
    origin: rawFrame.origin as CoordinateOrigin | undefined,
    xAxis: rawFrame.xAxis as AxisDirection | undefined,
    yAxis: rawFrame.yAxis as AxisDirection | undefined,
    scaleFactor: rawFrame.scaleFactor,
    screenOffsetX: rawFrame.screenOffsetX,
    screenOffsetY: rawFrame.screenOffsetY,
  });

  const result: Record<string, unknown> = { frameId: frame.frameId };
  if (point) {
    result.screenPoint = frame.toScreenPoint(point);
  }
  if (rect) {
    result.screenRect = frame.toScreenRect(rect);
  }
  res.json(result);
});

// --- ACP Adapter Routes ---

app.get("/api/acp/providers", (_req: Request, res: Response) => {
  res.json({ providers: listProviderCommands() });
});

app.post("/api/acp/sessions", async (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { roomId, provider, label, workingDirectory } = req.body ?? {};
  const outcome = await acpManager.startSession({
    roomId: roomId ?? defaultRoom.roomId,
    actorUserId: actor,
    provider: provider ?? "gemini",
    label: label ?? "ACP Agent Session",
    workingDirectory,
  });
  res.status(201).json(outcome);
});

app.post("/api/acp/sessions/:sessionId/prompt", async (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { text } = req.body ?? {};
  const outcome = await acpManager.prompt(param(req, "sessionId"), actor, text);
  res.json(outcome);
});

app.post("/api/acp/sessions/:sessionId/stop", async (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const session = await acpManager.stopSession(param(req, "sessionId"), actor);
  res.json({ session });
});

app.get("/api/acp/sessions/:sessionId/events", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const sinceSequence =
    typeof req.query.sinceSequence === "string" ? Number(req.query.sinceSequence) : 0;
  res.json({
    events: acpManager.listSessionEvents(
      param(req, "sessionId"),
      actor,
      sinceSequence
    ),
  });
});

app.get("/api/acp/sessions/:sessionId/permissions", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  res.json({
    requests: acpManager.listPendingPermissions(param(req, "sessionId"), actor),
  });
});

app.post(
  "/api/acp/sessions/:sessionId/permissions/:permissionId",
  (req: Request, res: Response) => {
    const actor = actorFrom(req);
    const optionId =
      typeof req.body?.optionId === "string" ? req.body.optionId : null;
    const result = acpManager.resolvePermissionRequest(
      param(req, "sessionId"),
      actor,
      param(req, "permissionId"),
      optionId
    );
    res.json(result);
  }
);

// --- Read-only Chromium Browser Observation ---

app.get("/api/browser/targets", async (req: Request, res: Response) => {
  actorFrom(req);
  const targets = await chromiumBrowserAdapter.listTargets();
  res.json({ targets });
});

async function observeChromiumBrowser(req: Request, res: Response): Promise<void> {
  const actor = actorFrom(req);
  const body = req.body ?? {};
  for (const key of ["includeVisualEvidence", "includeLabels", "includePageTitle"]) {
    if (body[key] !== undefined && typeof body[key] !== "boolean") {
      throw new ValidationError(key + " must be a boolean");
    }
  }
  if (body.environmentId !== undefined && typeof body.environmentId !== "string") {
    throw new ValidationError("environmentId must be a string");
  }

  const observation = await chromiumBrowserAdapter.observe({
    environmentId: typeof body.environmentId === "string" ? body.environmentId.trim() : "",
    requestedBy: actor,
    includeVisualEvidence: body.includeVisualEvidence === true,
    includeLabels: body.includeLabels === true,
    includePageTitle: body.includePageTitle === true,
  });
  res.json({ observation });
}

app.post("/api/browser/observe", observeChromiumBrowser);
// Keep the previous endpoint as a compatibility alias for early clients.
app.post("/api/playwright/observe", observeChromiumBrowser);


// --- Optional read-only native desktop observation via Touchpoint ---

function requireTouchpointDesktop(): void {
  if (!touchpointDesktopEnabled) {
    throw new PlatformError(
      "Native desktop observation is disabled. Set UAP_TOUCHPOINT_ENABLED=true after installing the Touchpoint sidecar.",
      503
    );
  }
}

app.get("/api/desktop/targets", async (req: Request, res: Response) => {
  actorFrom(req);
  requireTouchpointDesktop();
  const targets = await touchpointDesktopAdapter.listTargets();
  res.json({ targets });
});

app.post("/api/desktop/observe", async (req: Request, res: Response) => {
  const actor = actorFrom(req);
  requireTouchpointDesktop();
  const body = req.body ?? {};
  for (const key of ["includeVisualEvidence", "includeLabels"]) {
    if (body[key] !== undefined && typeof body[key] !== "boolean") {
      throw new ValidationError(key + " must be a boolean");
    }
  }
  if (typeof body.environmentId !== "string" || !body.environmentId.trim()) {
    throw new ValidationError("environmentId must be a non-empty string");
  }
  const observation = await touchpointDesktopAdapter.observe({
    environmentId: body.environmentId.trim(),
    requestedBy: actor,
    includeVisualEvidence: body.includeVisualEvidence === true,
    includeLabels: body.includeLabels === true,
  });
  res.json({ observation });
});

// Error handler
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof PlatformError) {
    res.status(err.statusCode).json({ error: err.message, type: err.name });
    return;
  }

  const errorType =
    typeof err === "object" && err !== null && "type" in err && typeof err.type === "string"
      ? err.type
      : undefined;
  if (errorType === "entity.parse.failed" || err instanceof SyntaxError) {
    res.status(400).json({ error: "Malformed JSON request body" });
    return;
  }
  if (errorType === "entity.too.large") {
    res.status(413).json({ error: "Request body exceeds the 256kb limit" });
    return;
  }

  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});

export function assertRuntimeConfiguration(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV === "production") {
    throw new Error(
      "Production startup is blocked until real authentication and secure identity handling are configured."
    );
  }

  if (env.UAP_ENABLE_INSECURE_DEV_AUTH === "true") {
    const host = env.HOST ?? "127.0.0.1";
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
      throw new Error(
        "Insecure development identity mode may only bind to localhost/loopback."
      );
    }
  }
}

export function startServer() {
  assertRuntimeConfiguration();
  const port = Number(process.env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("PORT must be an integer between 0 and 65535.");
  }
  const host = process.env.HOST || "127.0.0.1";
  const server = app.listen(port, host, () => {
    console.log(`Universal AI Platform listening on http://${host}:${port}`);
  });
  const shutdown = () => {
    server.close();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  server.once("close", () => {
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);
    void mcpManager.stopAll();
  });
  return server;
}

if (process.env.NODE_ENV !== "test") {
  startServer();
}
