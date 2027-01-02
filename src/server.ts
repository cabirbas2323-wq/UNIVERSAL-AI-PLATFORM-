import { isLocalProcessResources, type LocalProcessResources } from "./platform/local-process-resources.js";
import { isAcpPlanCounts } from "./adapters/acp-plan-counts.js";
import { LOCAL_MEMBER_ID, type LocalMembershipScope } from "./platform/membership-contract.js";
import { randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { realpathSync } from "node:fs";
import { LocalWorkRecordPreferences } from "./platform/work-record-preference.js";
import { inspectDefaultRoomFolder } from "./platform/default-room-folder.js";
import express, { NextFunction, Request, Response } from "express";
import { ACPPlatformSessionManager, listProviderCommands, publicExistingAcpStartupDiagnostic } from "./adapters/acp.js";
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
import { registerStructuralContextRoutes } from "./environment/context-api.js";
import { STRUCTURAL_ACTION_RESOURCE_TYPE } from "./environment/verified-action-runner.js";
import {
  AccessDeniedError,
  ConflictError,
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
import { InMemoryPlatformStore, requiredText } from "./platform/store.js";
import { loadLocalIdentity, localBearerFingerprint, type LocalIdentityProvider } from "./platform/local-identity.js";
import { SQLiteActionPolicy, SQLitePlatformStore } from "./platform/sqlite.js";
import { getRoomTemplate, listRoomTemplates } from "./platform/room-templates.js";
import { recommendRoomTemplates } from "./platform/room-recommendations.js";
import { createPluginDescriptorRegistry, MAX_PLUGIN_MANIFEST_BYTES, parsePluginDescriptorManifest } from "./platform/plugin-descriptors.js";
import { TaskHandoffQueue } from "./platform/task-handoff.js";
import { registerMcpPermissionApi } from "./platform/mcp-permission-api.js";
import { registerMcpRoomRecommendationApi } from "./platform/mcp-room-api.js";
import { parseStrictJson } from "./mcp-host/strict-json.js";

// Validate runtime settings before creating persistent stores, seeds, or managers.
const localIdentity = runtimeIdentityFromConfiguration(process.env);
export const app = express();
let runtimeDraining = false;
app.use((_req: Request, res: Response, next: NextFunction) => {
  if (runtimeDraining) {
    res.status(503).json({ error: "The local runtime is shutting down." });
    return;
  }
  next();
});
// This HTTP listener is a private local development surface, not a public API.
// In particular, reject a hostile DNS name resolving to loopback (DNS rebinding)
// and browser requests originating on another site before parsing any body.
app.use((req: Request, res: Response, next: NextFunction) => {
  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");
  const host = req.headers.host?.toLowerCase() ?? "";
  const match = /^(127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}))?$/.exec(host);
  const localPort = req.socket.localPort;
  if (!match || Number(match[2] ?? "80") !== localPort) {
    res.status(403).json({ error: "Only the local runtime Host is permitted." });
    return;
  }
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== "http://" + host) {
    res.status(403).json({ error: "Cross-origin requests are not permitted." });
    return;
  }
  next();
});
// For the narrow label mutation only, parse the bounded raw body before the
// global parser loses duplicate decoded key names. Legacy routes are unchanged.
app.patch("/api/rooms/:roomId/sessions/:sessionId/label", express.raw({ type: "application/json", limit: "2kb", inflate: false }),
  (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (!Buffer.isBuffer(req.body)) throw new ValidationError("Session label requires JSON.");
      req.body = parseStrictJson(new TextDecoder("utf-8", { fatal: true }).decode(req.body));
    } catch { throw new ValidationError("Invalid session label JSON."); }
    next();
  });
// Private note text must never reach parser diagnostics or generic error logs.
// Keep a separate strict, bounded parser for this exact mutation only.
const privateRoomNoteParser=express.raw({type:"application/json",limit:"32kb",inflate:false});
app.patch("/api/rooms/:roomId/note",(req:Request,res:Response,next:NextFunction)=>{
  privateRoomNoteParser(req,res,(error?:unknown)=>{
    if(error){
      const large=typeof error==="object"&&error!==null&&"type" in error&&error.type==="entity.too.large";
      return next(new PlatformError("Invalid or oversized private room note request.",large?413:400));
    }
    try{
      if(!Buffer.isBuffer(req.body))throw new ValidationError("Private room note requires JSON.");
      req.body=parseStrictJson(new TextDecoder("utf-8",{fatal:true}).decode(req.body));
    }catch{return next(new ValidationError("Invalid private room note JSON."));}
    next();
  });
});
// New reference catalog uses strict bounded JSON; duplicate member names,
// malformed UTF-8, compressed or oversized bodies never reach the store/logs.
const referenceBodyParser=express.raw({type:"application/json",limit:"4kb",inflate:false});
function parseReferenceBody(req:Request,res:Response,next:NextFunction):void{
  const hasBody=req.headers["transfer-encoding"]!==undefined||
    (req.headers["content-length"]!==undefined&&req.headers["content-length"]!=="0");
  if(req.method==="DELETE"&&!hasBody)return next();
  referenceBodyParser(req,res,(error?:unknown)=>{
    if(error){
      const large=typeof error==="object"&&error!==null&&"type" in error&&error.type==="entity.too.large";
      return next(new PlatformError("Invalid or oversized room reference request.",large?413:400));
    }
    try{
      if(!Buffer.isBuffer(req.body))throw new Error();
      req.body=parseStrictJson(new TextDecoder("utf-8",{fatal:true}).decode(req.body));
    }catch{return next(new ValidationError("Invalid room reference JSON."));}
    next();
  });
}
app.get("/api/rooms/:roomId/references",(req:Request,_res:Response,next:NextFunction)=>{
  if(req.headers["transfer-encoding"]!==undefined||
      (req.headers["content-length"]!==undefined&&req.headers["content-length"]!=="0"))
    return next(new ValidationError("Room reference list accepts no body."));
  next();
});
app.post("/api/rooms/:roomId/references",parseReferenceBody);
app.delete("/api/rooms/:roomId/references/:linkId",parseReferenceBody);
// ACP permission choices require explicit intent; malformed bodies must
// never be converted into a cancellation or last-wins duplicate selection.
const acpPermissionBodyParser=express.raw({type:"application/json",limit:"2kb",inflate:false});
app.post("/api/acp/sessions/:sessionId/permissions/:permissionId",(req:Request,res:Response,next:NextFunction)=>{
  acpPermissionBodyParser(req,res,(error?:unknown)=>{
    if(error){
      const large=typeof error==="object"&&error!==null&&"type" in error&&error.type==="entity.too.large";
      return next(new PlatformError("Invalid or oversized ACP permission decision.",large?413:400));
    }
    try{
      if(!Buffer.isBuffer(req.body))throw new Error();
      const value=parseStrictJson(new TextDecoder("utf-8",{fatal:true}).decode(req.body));
      if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==1||
          !Object.hasOwn(value,"optionId"))throw new Error();
      const {optionId}=value as Record<string,unknown>;
      if(optionId!==null&&(typeof optionId!=="string"||!optionId.trim()||optionId.length>128||
          /[\u0000-\u001f\u007f]/.test(optionId)))throw new Error();
      req.body={optionId};
    }catch{return next(new ValidationError("Invalid ACP permission decision."));}
    next();
  });
});
// Private read accepts neither an implicit HEAD nor any body, including
// malformed JSON. Reject before the generic JSON parser.
app.get("/api/rooms/:roomId/local-work-folder",(req:Request,_res:Response,next:NextFunction)=>{
  if(req.method!=="GET"||req.headers["transfer-encoding"]!==undefined||
      (req.headers["content-length"]!==undefined&&req.headers["content-length"]!=="0"))
    return next(new ValidationError("Local work folder accepts an exact GET with no body."));
  next();
});
// A preference changes instructions sent to the user's AI. Accept exactly
// one explicit Boolean, not duplicate keys or caller-provided actor metadata.
const workRecordParser = express.raw({type:"application/json",limit:"1kb",inflate:false});
app.put("/api/settings/work-record-instruction",(req:Request,res:Response,next:NextFunction)=>{
  workRecordParser(req,res,(error?:unknown)=>{
    if(error) return next(new ValidationError("Invalid work-record preference request."));
    try{
      if(!Buffer.isBuffer(req.body))throw new Error();
      req.body=parseStrictJson(new TextDecoder("utf-8",{fatal:true}).decode(req.body));
    }catch{return next(new ValidationError("Invalid work-record preference JSON."));}
    next();
  });
});
app.use(express.json({ limit: "256kb" }));

// Tests use an isolated in-memory store. Normal local development persists to SQLite.
const useMemoryStore =
  process.env.NODE_ENV === "test" || process.env.UAP_STORAGE === "memory";
const databasePath = process.env.UAP_DB_PATH ?? "./data/universal-ai-platform.sqlite";
export const store = useMemoryStore
  ? new InMemoryPlatformStore()
  : new SQLitePlatformStore(databasePath);
// Preference metadata only, adjacent to the already opened local profile DB.
// Never store the user's AI note file or read its path/content.
const workRecordPreferences = new LocalWorkRecordPreferences(
  useMemoryStore || databasePath === ":memory:" ? undefined : realpathSync(databasePath) + ".work-record-preference.json"
);
export const policy =
  store instanceof SQLitePlatformStore
    ? new SQLiteActionPolicy(store, store.database)
    : new ActionPolicy(store);
export const registry = new AdapterRegistry();
const configuredAcpWorkspaceRoot=process.env.UAP_WORKSPACE_ROOT ?? "./workspaces";
const defaultAcpWorkspaceRoot=resolve(configuredAcpWorkspaceRoot);
// A UNC/device-like configuration must never become a printable local hint
// via platform path normalization. ACP launch semantics stay unchanged.
const defaultAcpHintRoot=/^(?:\/\/|\\\\)/.test(configuredAcpWorkspaceRoot)? "" : defaultAcpWorkspaceRoot;
export const acpManager = new ACPPlatformSessionManager(store,{workspaceRoot:defaultAcpWorkspaceRoot,
  workRecordEnabled: actor => workRecordPreferences.enabledForPrompt(actor)});
export const mcpManager = new McpPlatformManager(store);
const handoffs = new TaskHandoffQueue(store, id => acpManager.assertNotStopping(id), Date.now, task => {
  const owner = store.getSessionInternal(task.recipientSessionId)?.ownerUserId;
  const requestId = task.execution?.clientRequestId;
  if (!owner || !requestId) return;
  const active = acpManager.activePrompt(task.recipientSessionId, owner);
  if (active?.clientRequestId !== requestId) return;
  try { acpManager.cancelPrompt(task.recipientSessionId, owner, active.promptRunId); } catch {}
}, store instanceof SQLitePlatformStore ? store : undefined);
// Process-local cleanup receipts contain only the exact pre-removal session
// IDs. Keep a bounded failure receipt until the owner explicitly retries.
const pendingRoomRemovals = new Map<string,{ sessionIds: string[]; running?: Promise<boolean> }>();
const MAX_PENDING_ROOM_REMOVALS=256;
const roomRemovalKey=(roomId:string,memberId:string)=>JSON.stringify([roomId.trim(),memberId.trim()]);


const chromiumBrowserAdapter = new ChromiumCdpBrowserAdapter();
registry.register(chromiumBrowserAdapter);
const touchpointDesktopAdapter = new TouchpointDesktopAdapter();
const touchpointDesktopEnabled = process.env.UAP_TOUCHPOINT_ENABLED === "true";
if (touchpointDesktopEnabled) registry.register(touchpointDesktopAdapter);

// Seed default workspace and room for immediate inspection
const DEFAULT_USER = "user_owner";
const defaultWorkspace =
  store.listWorkspacesForUser(DEFAULT_USER).find((item) => item.workspaceId === "ws_default") ??
  store.createWorkspace("Varsayılan Çalışma Alanı", DEFAULT_USER, { workspaceId: "ws_default" });
const defaultRoom =
  store.listRooms(defaultWorkspace.workspaceId, DEFAULT_USER).find((item) => item.roomId === "room_default") ??
  store.createRoom(
    defaultWorkspace.workspaceId,
    DEFAULT_USER,
    "Genel İş Birliği Odası",
    { roomId: "room_default" }
  );

function actorFrom(req: Request): string {
  if (process.env.NODE_ENV === "production") {
    throw new PlatformError(
      "Production authentication is not configured; caller-supplied identity is rejected.",
      401
    );
  }
  if (localIdentity) return localIdentity.resolve(req);
  // Runtime settings are captured on startup; a later environment change cannot
  // enable a fallback while a secure-mode configuration is present.
  if (process.env.UAP_LOCAL_AUTH_JSON !== undefined) {
    throw new PlatformError("Local bearer configuration requires a runtime restart.", 401);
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
  throw new PlatformError(
    "Development identity must be supplied explicitly in x-actor-user-id.",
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

function localProcessOperatorFrom(req: Request): string {
  // A room role cannot authorize access to the host's OS account or its provider credentials.
  return localIdentity ? platformOwnerFrom(req) : actorFrom(req);
}

function acpAuthorizationError(error: unknown): unknown {
  if (!(error instanceof PlatformError) || (error.statusCode !== 401 && error.statusCode !== 403)) return error;
  return new PlatformError(
    error.statusCode === 401
      ? "ACP sağlayıcı işlemi için doğrulanmış yerel kullanıcı kimliği gerekli."
      : "ACP sağlayıcısını başlatmak için yerel operatör veya odada sahip/düzenleyici yetkisi gerekli.",
    error.statusCode,
  );
}

function param(req: Request, name: string): string {
  const value = req.params[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

// Explicit static assets, shared by source and compiled server entry points.
const uiFile = (name: string) => fileURLToPath(new URL("../public/" + name, import.meta.url));
app.get("/ui/dashboard.css", (_req, res) => res.sendFile(uiFile("dashboard.css"), { cacheControl: false }));
app.get("/ui/dashboard.js", (_req, res) => res.sendFile(uiFile("dashboard.js"), { cacheControl: false }));
app.get("/ui/appearance.js", (_req, res) => res.sendFile(uiFile("appearance.js"), { cacheControl: false }));
app.get("/ui/mcp-room-admin.js", (_req, res) => res.sendFile(uiFile("mcp-room-admin.js"), { cacheControl: false }));
app.get("/ui/mcp-room-register.js", (_req, res) => res.sendFile(uiFile("mcp-room-register.js"), { cacheControl: false }));
app.get("/ui/room-repositories.js", (_req, res) => res.sendFile(uiFile("room-repositories.js"), { cacheControl: false }));
app.get("/ui/room-references.js", (_req, res) => res.sendFile(uiFile("room-references.js"), { cacheControl: false }));

// Standalone message-only peer prototype. The runtime serves only this exact
// browser-safe module closure, never a directory or arbitrary dist path.
// Source and compiled entry points both resolve the project-level dist folder.
const peerCsp = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const peerAssets: Readonly<Record<string, Readonly<{ file: string; mime: string; page?: boolean }>>> = {
  "/messages-trio": { file: uiFile("trio.html"), mime: "text/html", page: true },
  "/trio.js": { file: uiFile("trio.js"), mime: "text/javascript" },
  "/trio.css": { file: uiFile("trio.css"), mime: "text/css" },
  "/messages-group": { file: uiFile("messages.html"), mime: "text/html", page: true },
  "/messages-group.js": { file: uiFile("messages-group.js"), mime: "text/javascript" },
  "/messages": { file: uiFile("messages.html"), mime: "text/html", page: true },
  "/messages.css": { file: uiFile("messages.css"), mime: "text/css" },
  "/messages.js": { file: uiFile("messages.js"), mime: "text/javascript" },
  "/internal-navigation-guard.js": { file: uiFile("internal-navigation-guard.js"), mime: "text/javascript" },
  "/peer-room": { file: uiFile("peer-room.html"), mime: "text/html", page: true },
  "/peer-room.css": { file: uiFile("peer-room.css"), mime: "text/css" },
  "/peer-room-ui.js": { file: uiFile("peer-room-ui.js"), mime: "text/javascript" },
  "/peer-group": { file: uiFile("peer-group.html"), mime: "text/html", page: true },
  "/peer-group-ui.js": { file: uiFile("peer-group-ui.js"), mime: "text/javascript" },
  "/file-pair": { file: uiFile("file-pair.html"), mime: "text/html", page: true },
  "/file-pair.css": { file: uiFile("file-pair.css"), mime: "text/css" },
  "/file-pair-ui.js": { file: uiFile("file-pair-ui.js"), mime: "text/javascript" },
  "/device-setup": { file: uiFile("device-setup.html"), mime: "text/html", page: true },
  "/device-setup.js": { file: uiFile("device-setup.js"), mime: "text/javascript" },
  "/device-setup.css": { file: uiFile("device-setup.css"), mime: "text/css" },
};
const peerModules = [
  "peer-room-controller.js", "peer-browser-room.js", "peer-browser-session.js", "peer-webcrypto.js",
  "peer-negotiation.js", "peer-sdp.js", "http-signaling.js", "http-signaling-protocol.js",
  "peer-owner-group.js", "peer-group-controller.js", "peer-sdk.js", "peer-ice-config.js", "peer-ice-path.js",
  "peer-file-share-contract.js", "peer-file-wire-contract.js", "peer-file-sender.js", "experimental-file-receiver-v4.js",
  "device-proof-vault.js", "device-provisioning-proof.js", "device-grant-client.js",
] as const;
function servePeerAsset(route: string, file: string, mime: string, page = false): void {
  app.get(route, (req, res, next) => {
    // Reject non-canonical spellings, query components and browser requests
    // explicitly marked as cross-origin even when Origin was omitted on GET.
    if (req.originalUrl !== route) { res.status(404).json({ error: "Peer asset not found." }); return; }
    const fetchSite = req.header("sec-fetch-site");
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      res.status(403).json({ error: "Cross-origin peer assets are not permitted." }); return;
    }
    res.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Type": mime + "; charset=utf-8",
    });
    if (page) {
      // Only the messaging document may mount the same-origin dashboard; all
      // peer pages themselves remain non-embeddable, including messaging.
      const messaging = route === "/messages" || route === "/messages-group";
      res.set("Content-Security-Policy", peerCsp + (messaging ? "; frame-src 'self'" : ""));
      res.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    }
    res.sendFile(file, { cacheControl: false, acceptRanges: false, lastModified: false }, err => {
      if (!err) return;
      if (res.headersSent) { next(err); return; }
      // A source checkout may not have compiled SDK modules yet. Do not
      // expose filesystem paths or fall back to serving TypeScript sources.
      res.status(503).type("application/json").json({ error: "Peer asset unavailable. Run npm run build first." });
    });
  });
}
for (const [route, asset] of Object.entries(peerAssets)) {
  servePeerAsset(route, asset.file, asset.mime, asset.page);
}
for (const name of peerModules) {
  const file = fileURLToPath(new URL("../dist/collaboration/" + name, import.meta.url));
  servePeerAsset("/peer-sdk/" + name, file, "text/javascript");
}

// An exact same-origin frame endpoint preserves the existing messaging page
// across local dashboard views. Standalone dashboard and peer pages retain
// frame-ancestors 'none'. The frame does not receive any peer secret or text.
app.get("/ui/dashboard-frame", (req: Request, res: Response) => {
  if (req.originalUrl !== "/ui/dashboard-frame") { res.sendStatus(404); return; }
  if (req.header("sec-fetch-site") !== "same-origin" || req.header("sec-fetch-dest") !== "iframe") {
    res.sendStatus(403); return;
  }
  res.set({
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; frame-src 'none'; form-action 'none'",
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
  res.sendFile(uiFile("index.html"), { cacheControl: false });
});

app.get("/", (req: Request, res: Response) => {
  if (req.accepts("html") && !req.is("application/json")) {
    res.set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    res.set("X-Content-Type-Options", "nosniff");
    res.sendFile(uiFile("index.html"), { cacheControl: false });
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
      "GET /api/local-process/resources",
      "GET /api/identity",
      "GET /api/workspaces",
      "POST /api/workspaces",
      "GET /api/room-templates",
      "POST /api/workspaces/:workspaceId/room-templates/:templateId/instantiate",
      "POST /api/workspaces/:workspaceId/room-template-recommendations",
      "GET /api/workspaces/:workspaceId/rooms",
      "GET /api/workspaces/:workspaceId/room-overview",
      "POST /api/workspaces/:workspaceId/rooms",
      "POST /api/rooms/:roomId/clone-empty",
      "GET /api/workspaces/:workspaceId/members",
      "GET /api/rooms/:roomId/profile",
      "GET /api/rooms/:roomId/tasks",
      "POST /api/rooms/:roomId/tasks",
      "PATCH /api/rooms/:roomId/tasks/:taskId",
      "GET /api/rooms/:roomId/note",
      "PATCH /api/rooms/:roomId/note",
      "PATCH /api/rooms/:roomId/profile",
      "GET /api/rooms/:roomId/references",
      "POST /api/rooms/:roomId/references",
      "DELETE /api/rooms/:roomId/references/:linkId",
      "GET /api/rooms/:roomId/repositories",
      "GET /api/rooms/:roomId/local-work-folder",
      "POST /api/rooms/:roomId/repositories",
      "DELETE /api/rooms/:roomId/repositories/:linkId",
      "GET /api/rooms/:roomId/members",
      "POST /api/rooms/:roomId/members",
      "DELETE /api/rooms/:roomId/members/:memberUserId",
      "GET /api/rooms/:roomId/sessions",
      "GET /api/rooms/:roomId/session-summaries",
      "POST /api/rooms/:roomId/sessions",
      "POST /api/sessions/:sessionId/move",
      "GET /api/sessions/:sessionId/configuration",
      "GET /api/rooms/:roomId/sessions/:sessionId/label",
      "PATCH /api/rooms/:roomId/sessions/:sessionId/label",
      "PATCH /api/sessions/:sessionId/status",
      "PATCH /api/sessions/:sessionId/messaging",
      "POST /api/messages",
      "GET /api/sessions/:sessionId/messages",
      "GET /api/sessions/:sessionId/handoffs",
      "POST /api/sessions/:sessionId/handoffs",
      "POST /api/sessions/:sessionId/handoffs/:taskId/decision",
      "POST /api/sessions/:sessionId/handoffs/:taskId/execute",
      "POST /api/sessions/:sessionId/handoffs/:taskId/cancel-execution",
      "GET /api/sessions/:sessionId/handoffs/:taskId/execution",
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
      "GET /api/settings/work-record-instruction",
      "PUT /api/settings/work-record-instruction",
      "GET /api/rooms/:roomId/mcp/catalog",
      "GET /api/rooms/:roomId/mcp/servers/:serverId/catalog",
      "GET /api/rooms/:roomId/mcp/servers",
      "POST /api/rooms/:roomId/mcp/servers",
      "DELETE /api/rooms/:roomId/mcp/servers/:serverId",
      "GET /api/rooms/:roomId/mcp/servers/:serverId/tools",
      "POST /api/rooms/:roomId/mcp/servers/:serverId/room-template-recommendations",
      "POST /api/rooms/:roomId/mcp/servers/:serverId/tools/:toolName/call",
      "POST /api/acp/sessions",
      "POST /api/acp/sessions/:sessionId/start",
      "POST /api/acp/sessions/:sessionId/prompt",
      "POST /api/acp/sessions/:sessionId/stop",
      "GET /api/acp/sessions/:sessionId/active-prompt",
      "GET /api/acp/sessions/:sessionId/model",
      "GET /api/acp/sessions/:sessionId/plan-counts",
      "POST /api/acp/sessions/:sessionId/cancel-prompt",
      "GET /api/acp/sessions/:sessionId/events",
      "GET /api/acp/sessions/:sessionId/permissions",
      "POST /api/acp/sessions/:sessionId/permissions/:permissionId",
      "GET /api/browser/targets",
      "POST /api/browser/observe",
      "POST /api/environment/context/observe",
      "POST /api/environment/context/reset",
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

// Recommendation is read-only; it accepts only caller-declared metadata and
// never queries a plugin, instantiates a room, binds resources or grants tools.
app.post(
  "/api/workspaces/:workspaceId/room-template-recommendations",
  (req: Request, res: Response) => {
    const actor = actorFrom(req);
    store.requireWorkspaceRole(
      param(req, "workspaceId"),
      actor,
      new Set([WorkspaceRole.OWNER, WorkspaceRole.EDITOR, WorkspaceRole.VIEWER])
    );
    res.json(recommendRoomTemplates(req.body));
  }
);

// Explicit byte-only manifest preview. A disposable registry supplies only
// the existing declared-metadata recommender; this route never persists it.
const MAX_PLUGIN_MANIFEST_PREVIEW_BYTES = MAX_PLUGIN_MANIFEST_BYTES - 128;
const PLUGIN_DESCRIPTOR_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
app.post("/api/rooms/:roomId/plugin-manifest-preview", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const roomId = requiredText("room_id", param(req, "roomId"), 128);
  const room = store.getRoom(roomId, actor);
  store.requireRoomRole(roomId, actor, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
  store.requireWorkspaceRole(room.workspaceId, actor, new Set([WorkspaceRole.OWNER, WorkspaceRole.EDITOR]));
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.getPrototypeOf(body) !== Object.prototype ||
      Object.keys(body).sort().join(",") !== "manifestBase64url,pluginId" ||
      typeof body.pluginId !== "string" || !PLUGIN_DESCRIPTOR_ID.test(body.pluginId) ||
      typeof body.manifestBase64url !== "string" || body.manifestBase64url.length < 1 ||
      body.manifestBase64url.length > Math.ceil(MAX_PLUGIN_MANIFEST_PREVIEW_BYTES * 4 / 3) ||
      !/^[A-Za-z0-9_-]+$/.test(body.manifestBase64url)) {
    throw new ValidationError("Invalid selected plugin manifest preview input.");
  }
  const bytes = Buffer.from(body.manifestBase64url, "base64url");
  if (bytes.length < 1 || bytes.length > MAX_PLUGIN_MANIFEST_PREVIEW_BYTES ||
      bytes.toString("base64url") !== body.manifestBase64url) {
    throw new ValidationError("Invalid selected plugin manifest preview input.");
  }
  const manifest = parsePluginDescriptorManifest(bytes);
  if (manifest.descriptor.pluginId !== body.pluginId) {
    throw new ValidationError("Selected plugin ID does not match the supplied manifest.");
  }
  const previewRegistry = createPluginDescriptorRegistry();
  previewRegistry.register(manifest.descriptor, 0);
  const recommendations = previewRegistry.reader.recommend({
    pluginIds: [body.pluginId], expectedCatalogRevision: 1,
  });
  res.set("Cache-Control", "no-store").json({ roomId, pluginId: body.pluginId, manifest, recommendations });
});

app.post(
  "/api/workspaces/:workspaceId/room-templates/:templateId/instantiate",
  (req: Request, res: Response) => {
    const actor = actorFrom(req);
    const workspaceId = param(req, "workspaceId").trim();
    const selection = /^([a-z][a-z0-9-]*)(?:@([1-9][0-9]*))?$/.exec(param(req, "templateId"));
    const template = selection
      ? getRoomTemplate(selection[1], selection[2] === undefined ? undefined : Number(selection[2]))
      : undefined;
    if (!template) {
      throw new NotFoundError("room template was not found");
    }

    store.requireWorkspaceRole(
      workspaceId,
      actor,
      new Set([WorkspaceRole.OWNER, WorkspaceRole.EDITOR])
    );

    const templateVersionId = `${template.templateId}@${template.version}`;
    const roomKeys: unknown = req.body?.roomKeys;
    let selectedRooms = template.rooms;
    if (roomKeys !== undefined) {
      if (!Array.isArray(roomKeys) || roomKeys.length === 0 || roomKeys.length > template.rooms.length) {
        throw new ValidationError("roomKeys must be a nonempty array of room keys from the selected template.");
      }
      const requested = new Set(roomKeys);
      selectedRooms = template.rooms.filter((room) => requested.has(room.key));
      if (selectedRooms.length !== roomKeys.length) {
        throw new ValidationError("roomKeys must contain unique, known room keys from the selected template.");
      }
    }
    const idempotencyKey: unknown = req.body?.idempotencyKey;
    if (idempotencyKey !== undefined) {
      if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(idempotencyKey)) {
        throw new ValidationError("Invalid room template idempotencyKey.");
      }
      if (Object.keys(req.body).some((key) => key !== "idempotencyKey" && key !== "roomKeys")) {
        throw new ValidationError("Keyed room template requests accept only idempotencyKey and roomKeys.");
      }
    }
    const { rooms, replayed } = store.instantiateTemplate({
      workspaceId, actorUserId: actor, templateVersionId, selectedRooms,
      idempotencyKey: idempotencyKey as string | undefined,
    });

    res.status(replayed ? 200 : 201).json({
      templateId: templateVersionId,
      requiredResources: [...template.requiredResources],
      rooms,
      capabilityHints: selectedRooms.map((room) => ({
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

app.get("/api/identity", (req: Request, res: Response) => {
  const actorId = actorFrom(req);
  res.json({ actorId, mode: localIdentity ? "local-bearer" : "development-header" });
});

app.get("/api/workspaces", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  res.set("Cache-Control", "no-store");
  res.json({ workspaces: store.listWorkspacesForUser(actor).map(workspace => ({
    ...workspace, selfRole: store.requireWorkspaceRole(workspace.workspaceId, actor, new Set(Object.values(WorkspaceRole))),
  })) });
});

app.post("/api/workspaces", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { name, workspaceId } = req.body ?? {};
  const workspace = store.createWorkspace(name, actor, { workspaceId });
  res.status(201).json({ workspace });
});

function readMemberships(req: Request, res: Response, scope: LocalMembershipScope): void {
  const actor = actorFrom(req);
  const { actorId, limit, offset } = req.query;
  if (Object.keys(req.query).some(key => key !== "actorId" && key !== "limit" && key !== "offset") ||
      (actorId !== undefined && typeof actorId !== "string") ||
      [limit, offset].some(value => value !== undefined &&
        (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,15})$/.test(value)))) {
    throw new ValidationError("Invalid local membership query");
  }
  res.set("Cache-Control", "no-store").json(store.listLocalMemberships(scope, actor, {
    actorId, limit: limit === undefined ? undefined : Number(limit),
    offset: offset === undefined ? undefined : Number(offset),
  }));
}

app.get("/api/workspaces/:workspaceId/members", (req: Request, res: Response) => {
  readMemberships(req, res, { kind: "workspace", id: param(req, "workspaceId") });
});

app.get("/api/rooms/:roomId/members", (req: Request, res: Response) => {
  readMemberships(req, res, { kind: "room", id: param(req, "roomId") });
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
  res.set("Cache-Control", "no-store");
  res.json({ rooms: store.listRooms(param(req, "workspaceId"), actor).map(room => ({
    ...room, selfRole: store.requireRoomRole(room.roomId, actor, new Set(Object.values(RoomRole))),
  })) });
});

app.get("/api/workspaces/:workspaceId/room-overview", (req: Request, res: Response) => {
  const workspaceId = param(req, "workspaceId").trim();
  const actor = actorFrom(req);
  const rawOffset = req.query.offset;
  if (rawOffset !== undefined && (typeof rawOffset !== "string" ||
      !/^(?:0|[1-9][0-9]{0,15})$/.test(rawOffset) || !Number.isSafeInteger(Number(rawOffset)))) {
    throw new ValidationError("Room overview offset must be a nonnegative safe integer.");
  }
  const offset = Number(rawOffset ?? 0);
  const page = store.readRoomOverviewPage(workspaceId,actor,offset,20);
  const catalog = new Set(listRoomTemplates().map((template) => `${template.templateId}@${template.version}`));
  res.json({
    workspaceId,
    source: "local-platform-registry",
    rooms: page.rooms.map(({ room, selfRole, sessions, taskCount, completedTaskCount }) => {
      const {roomId,name,templateId}=room;
      // Only aggregate the explicit room checklist, never task titles, notes,
      // agent handoffs, provider output or an invented project percentage.
      return {
        roomId,
        name,
        selfRole,
        taskCount,
        completedTaskCount,
        templateId,
        templateInCatalog: templateId === null ? null : catalog.has(templateId),
        sessionCount: sessions.length,
        sessions: sessions.slice(0, 10).map(({ sessionId, provider, status }) => ({ sessionId, provider, status })),
        sessionsTruncated: sessions.length > 10,
      };
    }),
    nextOffset: page.nextOffset,
  });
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

// Create one independently owned blank room from a selected source room.
// The operation ID is also the new room ID: the rooms table's unique key
// makes a lost POST non-replayable, while an exact room-list readback can
// resolve uncertainty without storing any source-room contents.
app.post("/api/rooms/:roomId/clone-empty", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const sourceRoomId = requiredText("room_id", param(req, "roomId"), 128);
  const body = req.body;
  if (Object.keys(req.query).length || !body || typeof body !== "object" || Array.isArray(body) || Object.getPrototypeOf(body) !== Object.prototype ||
      Object.keys(body).sort().join(",") !== "name,operationId" ||
      typeof body.operationId !== "string" || !/^room_[a-f0-9]{32}$/.test(body.operationId) ||
      typeof body.name !== "string") {
    throw new ValidationError("Invalid blank room clone request.");
  }
  const name = requiredText("name", body.name, 120);
  if (/[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(name)) {
    throw new ValidationError("Invalid room name.");
  }
  const source = store.getRoom(sourceRoomId, actor);
  store.requireRoomRole(sourceRoomId, actor, new Set([RoomRole.OWNER]));
  if (source.ownerUserId !== actor) throw new AccessDeniedError("Room owner required.");
  store.requireWorkspaceRole(source.workspaceId, actor, new Set([WorkspaceRole.OWNER, WorkspaceRole.EDITOR]));
  let templateId: string | null = null;
  const selection = typeof source.templateId === "string"
    ? /^([a-z][a-z0-9-]*)@([1-9][0-9]*)$/.exec(source.templateId) : null;
  if (selection) {
    const version = Number(selection[2]);
    const template = Number.isSafeInteger(version) ? getRoomTemplate(selection[1], version) : undefined;
    if (template) templateId = `${template.templateId}@${template.version}`;
  }
  const room = store.createRoom(source.workspaceId, actor, name, { roomId: body.operationId, templateId });
  res.status(201).json({ operationId: body.operationId, room });
});

app.get("/api/rooms/:roomId/profile", (req: Request, res: Response) => {
  res.set("Cache-Control", "no-store").json(store.getRoomProfile(param(req, "roomId"), actorFrom(req)));
});

app.patch("/api/rooms/:roomId/profile", (req: Request, res: Response) => {
  res.set("Cache-Control", "no-store").json(store.updateRoomProfile(param(req, "roomId"), actorFrom(req), req.body));
});

// Explicit human-managed checklist; no ACP, agent handoff or peer messages.
// Only the authenticated actor's private local note is projected. An actor
// selector, shared-list route, automatic save or provider operation is absent.
// Optional compare-only precondition: the authenticated actor remains the sole
// owner selector. Check raw headers before touching any note record.
function assertRoomNoteActor(req:Request,actor:string):void {
  const values:string[]=[];
  for(let i=0;i<req.rawHeaders.length;i+=2){
    if(req.rawHeaders[i].toLowerCase()==="x-uap-expected-actor")values.push(req.rawHeaders[i+1]);
  }
  if(values.length===0)return;
  if(values.length!==1||!LOCAL_MEMBER_ID.test(values[0])||values[0]!==actor)
    throw new AccessDeniedError("Private room note identity precondition failed.");
}
function assertRoomNoteCredentialFree(req:Request,value:unknown):void {
  if(!localIdentity)return;
  const token=/^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.get("authorization")??"")?.[1];
  if(!token)throw new AccessDeniedError("Private room note credential unavailable.");
  const text=JSON.stringify(value).toLowerCase();
  if(text.includes(token.toLowerCase())||text.includes(localBearerFingerprint(token)))
    throw new ValidationError("Private room note must not contain the local credential.");
}
app.get("/api/rooms/:roomId/note",(req:Request,res:Response)=>{
  if(Object.keys(req.query).length!==0)throw new ValidationError("Private room note accepts no query parameters.");
  const actor=actorFrom(req),roomId=param(req,"roomId");
  assertRoomNoteActor(req,actor);
  assertRoomNoteCredentialFree(req,{roomId});
  const note=store.getRoomNote(roomId,actor);
  assertRoomNoteCredentialFree(req,note);
  res.set("Cache-Control","no-store").json(note);
});
app.patch("/api/rooms/:roomId/note",(req:Request,res:Response)=>{
  if(Object.keys(req.query).length!==0)throw new ValidationError("Private room note accepts no query parameters.");
  const actor=actorFrom(req),roomId=param(req,"roomId");
  assertRoomNoteActor(req,actor);
  assertRoomNoteCredentialFree(req,{roomId,input:req.body});
  const note=store.updateRoomNote(roomId,actor,req.body);
  assertRoomNoteCredentialFree(req,note);
  res.set("Cache-Control","no-store").json(note);
});

app.get("/api/rooms/:roomId/tasks", (req: Request, res: Response) => {
  if(Object.keys(req.query).length)throw new ValidationError("Room tasks accept no query parameters.");
  res.set("Cache-Control","no-store").json(store.listRoomTasks(param(req,"roomId"),actorFrom(req)));
});
app.post("/api/rooms/:roomId/tasks", (req: Request, res: Response) => {
  if(Object.keys(req.query).length)throw new ValidationError("Room tasks accept no query parameters.");
  const task=store.createRoomTask(param(req,"roomId"),actorFrom(req),req.body);
  res.set("Cache-Control","no-store").status(201).json({task});
});
app.patch("/api/rooms/:roomId/tasks/:taskId", (req: Request, res: Response) => {
  if(Object.keys(req.query).length)throw new ValidationError("Room tasks accept no query parameters.");
  const task=store.updateRoomTask(param(req,"roomId"),actorFrom(req),param(req,"taskId"),req.body);
  res.set("Cache-Control","no-store").json({task});
});

// Explicit room-shared repository metadata only. No GitHub access or grants.
app.get("/api/rooms/:roomId/repositories", (req: Request, res: Response) => {
  res.set("Cache-Control", "no-store");
  if (Object.keys(req.query).length) throw new ValidationError("Repository catalog accepts no query parameters.");
  res.json({links:store.listRoomRepositories(param(req,"roomId"),actorFrom(req))});
});
app.post("/api/rooms/:roomId/repositories", (req: Request, res: Response) => {
  res.set("Cache-Control", "no-store");
  if (Object.keys(req.query).length) throw new ValidationError("Repository catalog accepts no query parameters.");
  const result=store.addRoomRepository(param(req,"roomId"),actorFrom(req),req.body);
  res.status(result.created?201:200).json(result);
});
app.delete("/api/rooms/:roomId/repositories/:linkId", (req: Request, res: Response) => {
  res.set("Cache-Control", "no-store");
  if (Object.keys(req.query).length || (req.body!==undefined &&
      (!req.body || typeof req.body!=="object" || Array.isArray(req.body) || Object.keys(req.body).length)))
    throw new ValidationError("Repository removal accepts only the exact link id.");
  res.json(store.removeRoomRepository(param(req,"roomId"),actorFrom(req),param(req,"linkId")));
});

// Private local default ACP folder hint, never a shared resource or active cwd.
app.get("/api/rooms/:roomId/local-work-folder",(req:Request,res:Response)=>{
  if(Object.keys(req.query).length!==0)throw new ValidationError("Local work folder accepts no query parameters.");
  if(!localIdentity)throw new AccessDeniedError("Local work folder requires a secure local Bearer identity.");
  const roomId=param(req,"roomId");
  const expected:string[]=[];
  for(let i=0;i<req.rawHeaders.length;i+=2)
    if(req.rawHeaders[i].toLowerCase()==="x-uap-expected-actor")expected.push(req.rawHeaders[i+1]);
  const actor=platformOwnerFrom(req);
  if(expected.length!==1||!LOCAL_MEMBER_ID.test(expected[0])||expected[0]!==actor)
    throw new AccessDeniedError("Local work folder identity precondition failed.");
  const token=/^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.get("authorization")??"")?.[1];
  if(!token)throw new AccessDeniedError("Local work folder identity unavailable.");
  const credentialFree=(value:unknown)=>{
    const text=JSON.stringify(value).toLowerCase();
    return !text.includes(token.toLowerCase())&&!text.includes(localBearerFingerprint(token));
  };
  if(!LOCAL_MEMBER_ID.test(roomId)||!credentialFree({roomId}))throw new ValidationError("Invalid local work folder scope.");
  const authorize=()=>{
    if(platformOwnerFrom(req)!==actor)throw new AccessDeniedError("Local work folder authority changed.");
    const room=store.getRoom(roomId,actor);
    store.requireRoomRole(room.roomId,actor,new Set([RoomRole.OWNER]));
    if(room.ownerUserId!==actor)throw new AccessDeniedError("Local work folder requires the room owner.");
    store.requireWorkspaceRole(room.workspaceId,actor,new Set([WorkspaceRole.OWNER,WorkspaceRole.EDITOR]));
  };
  authorize();
  let hint=inspectDefaultRoomFolder(defaultAcpHintRoot,roomId);
  authorize();
  if(!credentialFree(hint))hint={...hint,status:"unverified",absolutePath:null};
  if(!credentialFree(hint))throw new ValidationError("Invalid local work folder scope.");
  res.set("Cache-Control","no-store").json(hint);
});

// Public-intended URL metadata only. Never visit, resolve, fetch or grant
// access. Current identity comparison is mandatory for all catalog operations.
function referenceActor(req:Request):string{
  const actor=actorFrom(req),values:string[]=[];
  for(let i=0;i<req.rawHeaders.length;i+=2)
    if(req.rawHeaders[i].toLowerCase()==="x-uap-expected-actor")values.push(req.rawHeaders[i+1]);
  if(values.length!==1||!LOCAL_MEMBER_ID.test(values[0])||values[0]!==actor)
    throw new AccessDeniedError("Room reference identity precondition failed.");
  return actor;
}
function assertReferenceCredentialFree(req:Request,value:unknown):void{
  if(!localIdentity)return;
  const token=/^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.get("authorization")??"")?.[1];
  if(!token)throw new AccessDeniedError("Room reference credential unavailable.");
  const text=JSON.stringify(value).toLowerCase();
  if(text.includes(token.toLowerCase())||text.includes(localBearerFingerprint(token)))
    throw new ValidationError("Room reference must not contain the local credential.");
}
app.get("/api/rooms/:roomId/references",(req:Request,res:Response)=>{
  res.set("Cache-Control","no-store");
  const actor=referenceActor(req),roomId=param(req,"roomId");
  if(Object.keys(req.query).length)throw new ValidationError("Room references accept no query parameters.");
  assertReferenceCredentialFree(req,{roomId});
  const result={links:store.listRoomReferences(roomId,actor)};
  assertReferenceCredentialFree(req,result);
  res.json(result);
});
app.post("/api/rooms/:roomId/references",(req:Request,res:Response)=>{
  res.set("Cache-Control","no-store");
  const actor=referenceActor(req),roomId=param(req,"roomId");
  if(Object.keys(req.query).length)throw new ValidationError("Room references accept no query parameters.");
  assertReferenceCredentialFree(req,{roomId,input:req.body});
  const result=store.addRoomReference(roomId,actor,req.body);
  assertReferenceCredentialFree(req,result);
  res.status(result.created?201:200).json(result);
});
app.delete("/api/rooms/:roomId/references/:linkId",(req:Request,res:Response)=>{
  res.set("Cache-Control","no-store");
  const actor=referenceActor(req),roomId=param(req,"roomId"),linkId=param(req,"linkId");
  if(Object.keys(req.query).length||(req.body!==undefined&&
     (!req.body||typeof req.body!=="object"||Array.isArray(req.body)||Object.keys(req.body).length)))
    throw new ValidationError("Room reference removal accepts only the exact link id.");
  assertReferenceCredentialFree(req,{roomId,linkId});
  res.json(store.removeRoomReference(roomId,actor,linkId));
});

app.post("/api/rooms/:roomId/members", async (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { memberUserId, role } = req.body ?? {};
  const roomId = param(req, "roomId");
  store.requireRoomRole(roomId,actor,new Set([RoomRole.OWNER]));
  if (typeof memberUserId==="string" && pendingRoomRemovals.has(roomRemovalKey(roomId,memberUserId))) {
    throw new PlatformError("Room member cleanup is unresolved. Explicitly retry the removal before re-adding.",409);
  }
  store.addRoomMember(roomId, actor, memberUserId, role as RoomRole);
  if (role === RoomRole.VIEWER) {
    // First commit the role/consent barrier, then retire that user's room
    // sessions. Do not stop any other owner's session or any other room.
    const affected = store.listRoomSessions(roomId, actor).filter(s => s.ownerUserId === memberUserId.trim() && s.status !== SessionStatus.STOPPED);
    for (const session of affected) handoffs.revoke(session.sessionId);
    const result = await Promise.allSettled(affected.map(s => acpManager.stopSession(s.sessionId, actor)));
    if (result.some(r => r.status === "rejected")) {
      throw new PlatformError("Room role changed; at least one old session could not yet be stopped. Retry cleanup.", 503);
    }
  }
  res.status(204).send();
});

app.delete("/api/rooms/:roomId/members/:memberUserId", async (req:Request,res:Response)=>{
  const actor=actorFrom(req);
  const roomId=requiredText("room_id",param(req,"roomId"),128);
  const member=param(req,"memberUserId");
  if(!LOCAL_MEMBER_ID.test(member) || Object.keys(req.query).length!==0 ||
    (req.body!==undefined && (!req.body || typeof req.body!=="object" || Array.isArray(req.body) || Object.keys(req.body).length!==0))) {
    throw new ValidationError("Room membership removal accepts only the selected local member.");
  }
  store.requireRoomRole(roomId,actor,new Set([RoomRole.OWNER]));
  const key=roomRemovalKey(roomId,member);
  let receipt=pendingRoomRemovals.get(key);
  if(receipt && store.isRoomMember(roomId,member)) {
    // Defensive barrier if an internal caller bypassed the re-add route.
    throw new PlatformError("Membership changed during previous cleanup; no new sessions were stopped.",409);
  }
  if(!receipt){
    if(pendingRoomRemovals.size>=MAX_PENDING_ROOM_REMOVALS) throw new PlatformError("Room removal cleanup capacity reached.",429);
    // Authorization/consent/grants commit synchronously before any process
    // stop awaits. SQLite DELETE and grant revocation are one transaction.
    const removal=store.removeRoomMember(roomId,actor,member);
    receipt={sessionIds:removal.affectedSessionIds};
    pendingRoomRemovals.set(key,receipt);
  }
  if(!receipt.running) {
    for(const id of receipt.sessionIds) handoffs.revoke(id);
    // Explicit stop retry is scoped to captured IDs, and parallel duplicates
    // join the same receipt instead of starting another cleanup.
    const selected=receipt;
    selected.running=Promise.allSettled(selected.sessionIds.map(id=>acpManager.stopSession(id,actor))).then(outcomes=>{
      const complete=outcomes.every(outcome=>outcome.status==="fulfilled");
      if(complete)pendingRoomRemovals.delete(key);
      else selected.running=undefined;
      return complete;
    });
  }
  if(!await receipt.running) throw new PlatformError("Room membership removed; one or more old sessions could not yet be stopped. Explicitly retry cleanup.",503);
  res.status(204).send();
});

// --- Agent Sessions & Opt-In Messaging ---

app.get("/api/rooms/:roomId/sessions", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const sessions = store.listRoomSessions(param(req, "roomId"), actor);
  res.json({ sessions: sessions.map(session => ({
    ...session, canResume: acpManager.canResume(session, actor),
  })) });
});

// Explicit room-scoped bulk stop. The caller supplies the complete exact
// selection; this endpoint never discovers sessions or starts/resumes agents.
app.post("/api/rooms/:roomId/acp/stop-selected", async (req: Request, res: Response) => {
  const actor = actorFrom(req).trim();
  const roomId = requiredText("room_id", param(req, "roomId"), 128);
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).sort().join(",") !== "confirm,permission,sessionIds" ||
      body.permission !== "stop-selected-sessions" || body.confirm !== true ||
      !Array.isArray(body.sessionIds) || body.sessionIds.length < 1 || body.sessionIds.length > 50 ||
      !body.sessionIds.every((id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 128 && id.trim() === id) ||
      new Set(body.sessionIds).size !== body.sessionIds.length || Object.keys(req.query).length !== 0) {
    throw new ValidationError("Bulk stop requires explicit confirmation and 1–50 unique exact session IDs.");
  }
  const selectedIds = body.sessionIds as string[];
  const results: { sessionId: string; outcome: "stopped" | "already_stopped" | "unverified" | "denied" }[] = [];
  let dispatchAllowed = true;
  // Serial dispatch keeps authority checks fresh and bounds process pressure.
  for (const sessionId of selectedIds) {
    if (!dispatchAllowed) {
      results.push({ sessionId, outcome: "denied" });
      continue;
    }
    const current = store.getSessionInternal(sessionId.trim());
    if (!current || current.roomId !== roomId) {
      results.push({ sessionId, outcome: "denied" });
      continue;
    }
    try {
      // Match the individual stop contract: a session owner may stop their
      // own session; any room operation first requires current membership,
      // and another user's session requires current room-owner role.
      store.requireRoomRole(roomId, actor, new Set([RoomRole.OWNER, RoomRole.EDITOR, RoomRole.VIEWER]));
      if (current.ownerUserId !== actor) store.requireRoomRole(roomId, actor, new Set([RoomRole.OWNER]));
    } catch {
      results.push({ sessionId, outcome: "denied" });
      dispatchAllowed = false;
      continue;
    }
    const alreadyStopped = current.status === SessionStatus.STOPPED;
    try {
      // Even a terminal record goes through the manager: it must revoke any
      // prior resume grant and reconcile an outstanding stop fence.
      const stopped = await acpManager.stopSession(sessionId, actor, { permanent: true });
      if (stopped.status === SessionStatus.STOPPED && !stopped.messagingEnabled) {
        handoffs.revoke(sessionId);
        results.push({ sessionId, outcome: alreadyStopped ? "already_stopped" : "stopped" });
      } else {
        results.push({ sessionId, outcome: "unverified" });
      }
    } catch (error) {
      results.push({ sessionId, outcome: error instanceof PlatformError && error.statusCode === 403 ? "denied" : "unverified" });
      if (error instanceof PlatformError && error.statusCode === 403) dispatchAllowed = false;
    }
  }
  res.json({ roomId, results });
});

// Minimal, room-authorized SDK projection. Do not send other owners' labels,
// identity, timestamps, consent or private configuration through this route.
app.get("/api/rooms/:roomId/session-summaries", (req: Request, res: Response) => {
  const actor = actorFrom(req).trim();
  const sessions = store.listRoomSessions(param(req, "roomId"), actor);
  if (sessions.length > 1_000) throw new PlatformError("Room session summary capacity exceeded. Use room overview.", 413);
  res.set("Cache-Control", "no-store");
  res.json({ sessions: sessions.map(({ sessionId, roomId, provider, status, ownerUserId, label }) => ({
    sessionId, roomId, provider, status, ownedBySelf: ownerUserId === actor,
    ...(ownerUserId === actor ? { label } : {}),
  })) });
});

// Owner-only single-record projection for exact configuration verification.
// This avoids returning every room member's private session details.
app.get("/api/sessions/:sessionId/configuration", (req: Request, res: Response) => {
  if (Object.keys(req.query).length !== 0) throw new ValidationError("Session configuration readback accepts no query parameters.");
  const actor = actorFrom(req);
  const session = store.getAgentSession(param(req, "sessionId"), actor);
  const room = store.getRoom(session.roomId, actor);
  store.requireRoomRole(room.roomId, actor, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
  store.requireWorkspaceRole(room.workspaceId, actor, new Set([WorkspaceRole.OWNER, WorkspaceRole.EDITOR]));
  res.set("Cache-Control", "no-store").json({ session });
});

// Narrow metadata-only editor; only the owner of an unstarted session can use it.
// Prevent accidental storage or echo of this authenticated local bearer or its
// fingerprint. This is not a generic secret detector for arbitrary labels.
function assertSessionLabelCredentialFree(req: Request, value: unknown): void {
  if (!localIdentity) return;
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.get("authorization") ?? "")?.[1];
  if (!token) throw new AccessDeniedError("Session label credential unavailable.");
  const text = JSON.stringify(value).toLowerCase();
  if (text.includes(token.toLowerCase()) || text.includes(localBearerFingerprint(token)))
    throw new ValidationError("Session label metadata must not contain the local credential.");
}

app.get("/api/rooms/:roomId/sessions/:sessionId/label", (req: Request, res: Response) => {
  if (Object.keys(req.query).length !== 0) throw new ValidationError("Session label accepts no query parameters.");
  const actor = actorFrom(req), roomId = param(req,"roomId"), sessionId = param(req,"sessionId");
  assertSessionLabelCredentialFree(req,{roomId,sessionId});
  const label = store.getSessionLabel(roomId,actor,sessionId);
  assertSessionLabelCredentialFree(req,label);
  res.set("Cache-Control","no-store").json(label);
});
app.patch("/api/rooms/:roomId/sessions/:sessionId/label", (req: Request, res: Response) => {
  if (Object.keys(req.query).length !== 0) throw new ValidationError("Session label accepts no query parameters.");
  const actor = actorFrom(req), roomId = param(req,"roomId"), sessionId = param(req,"sessionId");
  assertSessionLabelCredentialFree(req,{roomId,sessionId,input:req.body});
  const label = store.updateSessionLabel(roomId,actor,sessionId,req.body);
  res.set("Cache-Control","no-store").json(label);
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

app.post("/api/sessions/:sessionId/move", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).length !== 1 || typeof body.destinationRoomId !== "string") {
    throw new ValidationError("The move requires only destinationRoomId.");
  }
  const result = store.moveCreatedAgentSession(param(req, "sessionId"), actor, body.destinationRoomId);
  handoffs.revoke(result.sourceSession.sessionId);
  res.status(201).json(result);
});

app.patch("/api/sessions/:sessionId/status", async (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { status } = req.body ?? {};
  const session = await acpManager.setSessionStatus(
    param(req, "sessionId"),
    actor,
    status as SessionStatus
  );
  if (session.status === SessionStatus.STOPPED) handoffs.revoke(session.sessionId);
  res.json({ session });
});

app.patch("/api/sessions/:sessionId/messaging", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { enabled } = req.body ?? {};
  if (enabled === true) {
    const owned = store.getAgentSession(param(req, "sessionId"), actor);
    acpManager.assertNotStopping(owned.sessionId);
  }
  const sessionId = param(req, "sessionId");
  if (enabled === false) {
    try {
      const session = store.withdrawAgentMessagingConsent(sessionId, actor);
      handoffs.suppressConsentWithdrawal(session.sessionId, true);
      res.json({ session });
    } catch (error) {
      // Only a validated explicit owner withdrawal can install this fence.
      // Hide/cancel local tasks without issuing another durable write if the
      // atomic transaction rolled back; return its sanitized non-success.
      if (error instanceof PlatformError && error.statusCode === 503 && store.hasPendingMessagingWithdrawal(sessionId.trim())) {
        handoffs.suppressConsentWithdrawal(sessionId.trim(), false);
      }
      throw error;
    }
    return;
  }
  res.json({ session: store.setAgentMessaging(sessionId, actor, enabled) });
});

function sendAgentMessage(req: Request, res: Response, expectedRoomId?: string) {
  const actor = actorFrom(req);
  if (expectedRoomId !== undefined && (!req.body || typeof req.body !== "object" || Array.isArray(req.body) ||
      Object.keys(req.body).length !== 3 || !["senderSessionId", "recipientSessionId", "body"].every(key => Object.hasOwn(req.body,key)))) {
    throw new ValidationError("The scoped send requires only senderSessionId, recipientSessionId and body.");
  }
  const { senderSessionId, recipientSessionId, body } = req.body ?? {};
  // Owner-authenticated store checks below remain authoritative; this barrier
  // also prevents new messages entering a managed process being retired.
  const allowed = store.validateAgentMessage(senderSessionId, recipientSessionId, actor, body);
  // The selected room must be verified BEFORE any message is stored. A
  // post-response mismatch cannot undo a write. The store checks stay
  // authoritative; this synchronous handler does not yield between checks.
  if (expectedRoomId !== undefined && allowed.roomId !== expectedRoomId) {
    throw new AccessDeniedError("Selected room does not match the agent sessions.");
  }
  acpManager.assertNotStopping(allowed.senderSessionId);
  acpManager.assertNotStopping(allowed.recipientSessionId);
  const message = store.sendAgentMessage(
    senderSessionId,
    recipientSessionId,
    actor,
    body
  );
  res.status(201).json({ message });
}
// Legacy endpoint remains for existing clients. The scoped SDK route fails
// closed on older servers (404 rather than silently ignoring a room fence).
app.post("/api/messages", (req, res) => sendAgentMessage(req, res));
app.post("/api/rooms/:roomId/messages", (req, res) =>
  sendAgentMessage(req, res, requiredText("room_id", param(req, "roomId"), 128)));

app.get("/api/sessions/:sessionId/handoffs", (req: Request, res: Response) => {
  const sessionId = param(req, "sessionId").trim();
  const tasks = handoffs.list(sessionId, actorFrom(req));
  const { state, direction, limit, offset } = req.query;
  if (state === undefined && direction === undefined && limit === undefined && offset === undefined) {
    res.json({ tasks });
    return;
  }
  if (state !== undefined && (typeof state !== "string" ||
    !["offered", "accepted", "completed", "declined", "withdrawn", "cancelled", "unverified"].includes(state))) {
    throw new ValidationError("Unknown handoff state.");
  }
  if (direction !== undefined && direction !== "sent" && direction !== "received") {
    throw new ValidationError("Handoff direction must be sent or received.");
  }
  if (limit !== undefined && (typeof limit !== "string" || !/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit))) {
    throw new ValidationError("Handoff limit must be an integer from 1 to 50.");
  }
  if (offset !== undefined && (typeof offset !== "string" || !/^(?:0|[1-9][0-9]{0,2})$/.test(offset) || Number(offset) > 256)) {
    throw new ValidationError("Handoff offset must be an integer from 0 to 256.");
  }

  const start = Number(offset ?? 0);
  const end = start + Number(limit ?? 50);
  const matching = tasks.filter((task) =>
    (state === undefined || task.state === state) &&
    (direction !== "sent" || task.senderSessionId === sessionId) &&
    (direction !== "received" || task.recipientSessionId === sessionId)
  );
  res.json({ tasks: matching.slice(start, end), nextOffset: end < matching.length ? end : null });
});

app.post("/api/sessions/:sessionId/handoffs", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { recipientSessionId, body, idempotencyKey } = req.body ?? {};
  const { task, created } = handoffs.offer(param(req, "sessionId"), recipientSessionId, actor, body, idempotencyKey);
  res.status(created ? 201 : 200).json({ task });
});

app.post("/api/sessions/:sessionId/handoffs/:taskId/decision", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { decision, result } = req.body ?? {};
  res.json({ task: handoffs.decide(param(req, "sessionId"), actor, param(req, "taskId"), decision, result) });
});

app.post("/api/sessions/:sessionId/handoffs/:taskId/execute", async (req: Request, res: Response) => {
  const sessionId = param(req, "sessionId");
  const actor = actorFrom(req);
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) ||
      Object.keys(req.body).some(key => key !== "expectedBody" && key !== "clientRequestId")) {
    throw new ValidationError("Handoff execution accepts only selected content and its request ID.");
  }
  const { expectedBody, clientRequestId } = req.body ?? {};
  let reserved;
  try {
    reserved = handoffs.beginExecution(sessionId, actor, param(req, "taskId"), expectedBody, clientRequestId);
  } catch (error) {
    if (error instanceof NotFoundError) {
      try {
        const prior = handoffs.readExecutionRecord(sessionId, actor, param(req, "taskId"));
        if (prior) throw new ConflictError(`Prior handoff execution is ${prior.status}; automatic retry is blocked.`);
      } catch (recordError) {
        if (recordError instanceof ConflictError) throw recordError;
      }
    }
    throw error;
  }
  if (!reserved.created) {
    res.status(reserved.task.execution?.status === "running" ? 202 : 200).json({ task: reserved.task, started: false });
    return;
  }
  let correlatedRunId: string | undefined;
  try {
    const pending = acpManager.prompt(sessionId, actor, expectedBody, clientRequestId);
    // Attach immediately: durable correlation or membership can fail before
    // await below, and the provider can reject later. Never expose/leave an
    // unhandled provider rejection or wait indefinitely for an unbound run.
    void pending.catch(() => undefined);
    const active = acpManager.activePrompt(sessionId, actor);
    if (!active || active.clientRequestId !== clientRequestId) {
      throw new PlatformError("Handoff ACP execution could not be correlated.", 502);
    }
    correlatedRunId = active.promptRunId;
    handoffs.attachPromptRun(sessionId, actor, param(req, "taskId"), clientRequestId, correlatedRunId);
    const outcome = await pending;
    const task = handoffs.finishExecution(sessionId, actor, param(req, "taskId"), clientRequestId, outcome);
    res.json({ task, started: true });
  } catch {
    // Best effort only, and never cancel a newer or different user's run.
    // This neither proves cancellation nor reverses any provider effects.
    if (correlatedRunId) {
      try {
        const active = acpManager.activePrompt(sessionId, actor);
        if (active?.promptRunId === correlatedRunId && active.clientRequestId === clientRequestId) {
          acpManager.cancelPrompt(sessionId, actor, correlatedRunId);
        }
      } catch { /* revoked access or already ended */ }
    }
    // The queue handles local invalidation first. A subsequent durable write
    // may fail too; preserve the same sanitized, unknown-result contract.
    try { handoffs.failExecution(sessionId, actor, param(req, "taskId"), clientRequestId); } catch { /* unknown */ }
    throw new PlatformError("Handoff ACP execution outcome is unverified.", 502);
  }
});

app.get("/api/sessions/:sessionId/handoffs/:taskId/execution", (req: Request, res: Response) => {
  res.json({ execution: handoffs.readExecutionRecord(param(req, "sessionId"), actorFrom(req), param(req, "taskId")) });
});

app.post("/api/sessions/:sessionId/handoffs/:taskId/cancel-execution", (req: Request, res: Response) => {
  const sessionId = param(req, "sessionId");
  const actor = actorFrom(req);
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) || Object.keys(req.body).length !== 0) {
    throw new ValidationError("Handoff cancellation accepts an empty request body.");
  }
  const cancellation = handoffs.executionCancellationTarget(sessionId, actor, param(req, "taskId"));
  const active = acpManager.activePrompt(sessionId, actor);
  if (!active) throw new ConflictError("No matching active handoff execution.");
  if (active.promptRunId !== cancellation.promptRunId || active.clientRequestId !== cancellation.clientRequestId) throw new ConflictError("No matching active handoff execution.");
  const result = acpManager.cancelPrompt(sessionId, actor, cancellation.promptRunId);
  handoffs.markExecutionCancellationRequested(sessionId, actor, param(req, "taskId"), cancellation.clientRequestId, cancellation.promptRunId);
  res.status(202).json({ taskId: param(req, "taskId"), ...result });
});

app.get("/api/sessions/:sessionId/messages", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { limit, before } = req.query;
  if (Object.keys(req.query).some(key => key !== "limit" && key !== "before") ||
      (limit !== undefined && (typeof limit !== "string" || !/^[1-9][0-9]{0,2}$/.test(limit))) ||
      (before !== undefined && typeof before !== "string")) throw new ValidationError("Invalid message page query");
  res.json(store.listAgentMessagePage(param(req, "sessionId"), actor,
    limit === undefined ? 100 : Number(limit), before as string | undefined));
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
  if (typeof resourceType === "string" && resourceType.trim() === STRUCTURAL_ACTION_RESOURCE_TYPE) {
    throw new ValidationError("Structural actions can only be authorized by the local host runtime.");
  }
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
  if (typeof resourceType === "string" && resourceType.trim() === "mcp_tool") {
    throw new ValidationError("Use the MCP tool call endpoint for runtime-managed MCP actions.");
  }
  if (typeof resourceType === "string" && resourceType.trim() === STRUCTURAL_ACTION_RESOURCE_TYPE) {
    throw new ValidationError("Structural actions can only be started by the local host runtime.");
  }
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
    clientReported: true,
  });
  res.json({ action });
});

// --- Local MCP stdio servers ---
// Minimal browser catalog projections. Do not send launch commands, args,
// cwd, env keys, serverInfo, raw tool schemas/descriptions or arbitrary errors.
const MCP_CATALOG_ROLES = new Set([RoomRole.OWNER, RoomRole.EDITOR, RoomRole.VIEWER]);
function mcpCatalogProjectionError(error: unknown): never {
  const status = error instanceof PlatformError && [400,401,403,404,409,429,503].includes(error.statusCode)
    ? error.statusCode : 502;
  throw new PlatformError("Local MCP catalog unavailable or unauthorized.", status);
}
app.get("/api/rooms/:roomId/mcp/catalog", (req: Request, res: Response) => {
  try {
    const actor = actorFrom(req);
    const roomId = param(req, "roomId");
    const role = store.requireRoomRole(roomId, actor, MCP_CATALOG_ROLES);
    const servers = mcpManager.listServers(roomId, actor)
      .filter(server => server.state === "connected")
      .map(({ serverId, name }) => ({ serverId, name }));
    res.set("Cache-Control", "no-store").json({ roomId, role, servers });
  } catch (error) { mcpCatalogProjectionError(error); }
});
app.get("/api/rooms/:roomId/mcp/servers/:serverId/catalog", async (req: Request, res: Response) => {
  try {
    const actor = actorFrom(req);
    const roomId = param(req, "roomId"), serverId = param(req, "serverId");
    if (!/^mcp_[a-f0-9]{32}$/.test(serverId)) throw new ValidationError("Invalid MCP server identifier.");
    store.requireRoomRole(roomId, actor, MCP_CATALOG_ROLES);
    const catalog = await mcpManager.readCatalog(roomId, serverId, actor);
    // Membership can change while metadata is refreshed; return only the
    // current exact room role after the async operation.
    const role = store.requireRoomRole(roomId, actor, MCP_CATALOG_ROLES);
    res.set("Cache-Control", "no-store").json({
      roomId, serverId, role, catalogRevision: catalog.catalogRevision,
      toolNames: catalog.tools.map(({ name }) => name), executionRequiresGrant: true,
    });
  } catch (error) { mcpCatalogProjectionError(error); }
});
app.get("/api/rooms/:roomId/mcp/servers", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  res.json({ servers: mcpManager.listServers(param(req, "roomId"), actor) });
});

app.post("/api/rooms/:roomId/mcp/servers", async (req: Request, res: Response) => {
  const actor = localProcessOperatorFrom(req);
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
    const catalog = await mcpManager.readCatalog(
      param(req, "roomId"),
      param(req, "serverId"),
      actor
    );
    res.json({ ...catalog, executionRequiresGrant: true });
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

    const revision = body.expectedCatalogRevision;
    if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0)) {
      throw new ValidationError("expectedCatalogRevision must be a non-negative integer.");
    }

    const resourceId = serverId + ":" + toolName;
    const { action, created } = policy.beginActionOnce({
      roomId,
      actorUserId: actor,
      principalType: PrincipalType.SESSION,
      principalId: session.sessionId,
      resourceType: "mcp_tool",
      resourceId,
      operation: "call",
      idempotencyKey: body.idempotencyKey ?? randomUUID(),
    });
    if (!created) {
      // In-flight and terminal replays must never invoke the external tool again.
      // An omitted key still creates a new operation; retrying callers must retain their key.
      res.status(409).json({
        error: "This idempotency key has already been used; the tool was not invoked again.",
        action,
        replayed: true,
      });
      return;
    }
    if (action.status !== ActionStatus.RUNNING) {
      res.status(403).json({
        error: "MCP tool execution is denied. An owner must grant this session permission for this exact tool.",
        action,
        resource: { resourceType: "mcp_tool", resourceId, operation: "call" },
      });
      return;
    }

    const permissionScope = {
      roomId, actorUserId: actor, principalType: PrincipalType.SESSION,
      principalId: session.sessionId, resourceType: "mcp_tool", resourceId, operation: "call",
    };
    let dispatchFence: string | undefined;
    let result: Awaited<ReturnType<typeof mcpManager.callTool>>;
    try {
      const requestFence=policy.capturePermissionFence(permissionScope);
      result = await mcpManager.callTool(
        roomId,
        serverId,
        toolName,
        args as Record<string, unknown>,
        actor,
        () => {
          acpManager.assertNotStopping(session.sessionId);
          const decision = policy.authorizeAction({
            roomId,
            actorUserId: actor,
            principalType: PrincipalType.SESSION,
            principalId: session.sessionId,
            resourceType: "mcp_tool",
            resourceId,
            operation: "call",
          });
          if (!decision.allowed) {
            throw new PlatformError("MCP permission changed before dispatch; tool was not invoked.", 403);
          }
          dispatchFence = policy.capturePermissionFence(permissionScope);
          if(dispatchFence!==requestFence)throw new PlatformError("MCP permission changed before dispatch; tool was not invoked.",403);
          return undefined;
        },
        revision
      );
    } catch (error) {
      const outcomeUnknown = error instanceof McpToolExecutionError;
      const deniedBeforeDispatch = !outcomeUnknown && error instanceof PlatformError &&
        (error.statusCode === 403 || error.statusCode === 409);
      policy.finishAction({
        actionId: action.actionId,
        actorUserId: actor,
        status: outcomeUnknown ? ActionStatus.UNVERIFIED :
          deniedBeforeDispatch ? ActionStatus.CANCELLED : ActionStatus.FAILED,
        errorCode: outcomeUnknown ? "mcp_outcome_unknown" :
          deniedBeforeDispatch ? "mcp_dispatch_denied" : "mcp_tool_failed",
      });
      throw error;
    }
    // A remote tool can return after a local grant, membership, or session
    // has been revoked. Dispatch already happened; never expose result content
    // under a stale authorization, and never imply the tool was cancelled.
    try {
      if (runtimeDraining) throw new PlatformError("Runtime is shutting down.", 503);
      acpManager.assertNotStopping(session.sessionId);
      const decision = policy.authorizeAction({
        roomId,
        actorUserId: actor,
        principalType: PrincipalType.SESSION,
        principalId: session.sessionId,
        resourceType: "mcp_tool",
        resourceId,
        operation: "call",
      });
      if (!decision.allowed || dispatchFence === undefined ||
          policy.capturePermissionFence(permissionScope) !== dispatchFence) {
        throw new PlatformError("MCP result access denied.", 403);
      }
    } catch (error) {
      policy.finishAction({
        actionId: action.actionId,
        actorUserId: actor,
        status: ActionStatus.UNVERIFIED,
        errorCode: "mcp_result_access_denied",
      });
      // Do not return provider output, even if it reported an error, and do
      // not return the action record to an actor who may have lost membership.
      if (error instanceof PlatformError) {
        throw new PlatformError("MCP result withheld because current access could not be verified.", 403);
      }
      throw error;
    }
    // If persisting after a successful dispatch fails, do not mislabel the
    // operation as failed. Its reserved RUNNING record blocks re-dispatch and
    // will be recovered as unknown on restart.
    const finalAction = policy.finishAction({
      actionId: action.actionId,
      actorUserId: actor,
      status: result.isError === true ? ActionStatus.FAILED : ActionStatus.UNVERIFIED,
      errorCode: result.isError === true ? "mcp_tool_error" : null,
    });
    res.json({ action: finalAction, result, verified: false });
  }
);

app.get("/api/rooms/:roomId/audit", (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const limit = req.query.limit ? Number(req.query.limit) : 100;
  res.json({ events: policy.listAuditEvents(param(req, "roomId"), actor, limit) });
});

// --- Environment Registry & Coordinates ---

app.get("/api/adapters", (req: Request, res: Response) => {
  platformOwnerFrom(req);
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
  if (!rawFrame || typeof rawFrame !== "object" || Array.isArray(rawFrame)) {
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

  if (point === undefined && rect === undefined) throw new ValidationError("point or rect is required");
  const result: Record<string, unknown> = { frameId: frame.frameId };
  if (point !== undefined) {
    result.screenPoint = frame.toScreenPoint(point);
  }
  if (rect !== undefined) {
    result.screenRect = frame.toScreenRect(rect);
  }
  res.json(result);
});

// One explicit owner-only observation of this Node process. No host totals,
// child processes, provider accounts, rates, or room attribution.
app.get("/api/local-process/resources",(req:Request,res:Response)=>{
  res.set("Cache-Control","no-store");
  if(req.method!=="GET")throw new PlatformError("Resource snapshot supports GET only.",405);
  if(Object.keys(req.query).length!==0||req.headers["transfer-encoding"]!==undefined||
    (req.headers["content-length"]!==undefined&&req.headers["content-length"]!=="0")||
    (req.body!==undefined&&(!req.body||typeof req.body!=="object"||Array.isArray(req.body)||Object.keys(req.body).length!==0)))
    throw new ValidationError("Resource snapshot accepts no query or body.");
  if(!localIdentity)throw new AccessDeniedError("Resource snapshot requires a secure local Bearer identity.");
  const actor=platformOwnerFrom(req),expected:string[]=[];
  for(let i=0;i<req.rawHeaders.length;i+=2)
    if(req.rawHeaders[i].toLowerCase()==="x-uap-expected-actor")expected.push(req.rawHeaders[i+1]);
  if(expected.length!==1||!LOCAL_MEMBER_ID.test(expected[0])||expected[0]!==actor)
    throw new AccessDeniedError("Resource snapshot identity precondition failed.");
  const cpu=process.cpuUsage();
  const observation:LocalProcessResources={
    source:"uap-local-node-process",rssBytes:process.memoryUsage.rss(),
    uptimeSeconds:process.uptime(),cpuTotalSeconds:(cpu.user+cpu.system)/1_000_000,
  };
  if(!isLocalProcessResources(observation))throw new PlatformError("Local process resource snapshot unavailable.",503);
  res.json(observation);
});

// --- ACP Adapter Routes ---

app.get("/api/acp/providers", (_req: Request, res: Response) => {
  res.json({ providers: listProviderCommands() });
});

// Runtime occupancy is host-wide metadata. Never expose it to a mere
// room owner, editor, or viewer on another local identity.
app.get("/api/rooms/:roomId/acp-capacity", (req: Request, res: Response) => {
  if(Object.keys(req.query).length!==0)throw new ValidationError("Capacity read accepts no query parameters.");
  const actor=platformOwnerFrom(req);
  res.set("Cache-Control","no-store").json(acpManager.localCapacityForRoom(param(req,"roomId"),actor));
});

app.post("/api/acp/sessions", async (req: Request, res: Response) => {
  try {
    const actor = localProcessOperatorFrom(req);
    const { roomId, provider, label, workingDirectory, resumeFromSessionId } = req.body ?? {};
    const outcome = await acpManager.startSession({
      roomId: roomId ?? defaultRoom.roomId,
      actorUserId: actor,
      provider: provider ?? "gemini",
      label: label ?? "ACP Agent Session",
      workingDirectory,
      resumeFromSessionId,
    });
    res.status(201).json(outcome);
  } catch (error) { throw acpAuthorizationError(error); }
});

app.post("/api/acp/sessions/:sessionId/start", async (req: Request, res: Response) => {
  try {
    const actor = localProcessOperatorFrom(req);
    const body = req.body;
    if (body !== undefined && (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).length !== 0)) {
      throw new ValidationError("Starting an existing ACP configuration does not accept overrides.");
    }
    const session = await acpManager.startExistingSession(param(req, "sessionId"), actor);
    res.status(201).json({ session });
  } catch (error) {
    const localized = acpAuthorizationError(error);
    if (localized !== error) throw localized;
    // Only the fixed provider install/login categories may be shown here.
    // Never reveal private command, path, upstream ID or raw spawn diagnostics.
    if (error instanceof PlatformError && error.statusCode === 503) {
      throw new PlatformError(publicExistingAcpStartupDiagnostic(error) ?? "Mevcut ACP yapılandırması başlatılamadı. Oturum durumunu ve yerel sağlayıcı kurulumunu kontrol edin; özel tanılar gösterilmedi.", 503);
    }
    throw error;
  }
});

// Only the local operator may opt in to an instruction for their own AI.
app.get("/api/settings/work-record-instruction", (req: Request, res: Response) => {
  const actor = platformOwnerFrom(req);
  if (req.method !== "GET" || Object.keys(req.query).length || req.headers["transfer-encoding"] !== undefined ||
      (req.headers["content-length"] !== undefined && req.headers["content-length"] !== "0"))
    throw new ValidationError("Work-record preference accepts no query or body.");
  res.json({ enabled: workRecordPreferences.read(actor) });
});
app.put("/api/settings/work-record-instruction", (req: Request, res: Response) => {
  const actor = platformOwnerFrom(req);
  const body = req.body;
  if (Object.keys(req.query).length || !body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).length !== 1 || !Object.hasOwn(body, "enabled") ||
      typeof body.enabled !== "boolean") throw new ValidationError("enabled must be a boolean.");
  res.json({ enabled: workRecordPreferences.set(actor, body.enabled) });
});

app.post("/api/acp/sessions/:sessionId/prompt", async (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const { text, clientRequestId } = req.body ?? {};
  const outcome = await acpManager.prompt(param(req, "sessionId"), actor, text, clientRequestId);
  res.json(outcome);
});

// Private, read-only provider model-selector observation. It is not a
// provider invocation, account check, or proof of the backend model.
app.get("/api/acp/sessions/:sessionId/model",(req:Request,res:Response)=>{
  if(Object.keys(req.query).length!==0||req.headers["transfer-encoding"]!==undefined||
    (req.headers["content-length"]!==undefined&&req.headers["content-length"]!=="0")||
    (req.body!==undefined&&(!req.body||typeof req.body!=="object"||Array.isArray(req.body)||Object.keys(req.body).length!==0)))
    throw new ValidationError("Model selector accepts no query or body.");
  if(!localIdentity)throw new AccessDeniedError("Model selector requires a secure local Bearer identity.");
  const actor=platformOwnerFrom(req),expected:string[]=[];
  for(let i=0;i<req.rawHeaders.length;i+=2)
    if(req.rawHeaders[i].toLowerCase()==="x-uap-expected-actor")expected.push(req.rawHeaders[i+1]);
  if(expected.length!==1||!LOCAL_MEMBER_ID.test(expected[0])||expected[0]!==actor)
    throw new AccessDeniedError("Model selector identity precondition failed.");
  const bearer=/^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.get("authorization")??"")?.[1];
  if(!bearer)throw new AccessDeniedError("Model selector identity unavailable.");
  const credentialFree=(value:string)=>!value.toLowerCase().includes(bearer.toLowerCase())&&!value.toLowerCase().includes(localBearerFingerprint(bearer));
  const sessionId=param(req,"sessionId");
  if(!LOCAL_MEMBER_ID.test(sessionId)||!credentialFree(sessionId))throw new ValidationError("Invalid model selector scope.");
  const session=store.getAgentSession(sessionId,actor);
  const room=store.getRoom(session.roomId,actor);
  store.requireWorkspaceRole(room.workspaceId,actor,new Set([WorkspaceRole.OWNER]));
  store.requireRoomRole(room.roomId,actor,new Set([RoomRole.OWNER,RoomRole.EDITOR]));
  if(!credentialFree(room.roomId))throw new ValidationError("Invalid model selector scope.");
  const model=acpManager.modelSelector(sessionId,actor);
  res.set("Cache-Control","no-store").json({source:"provider-reported-session-selector",sessionId,roomId:room.roomId,
    modelId:model!==null&&credentialFree(model)?model:null});
});

app.get("/api/acp/sessions/:sessionId/plan-counts",(req:Request,res:Response)=>{
  if(Object.keys(req.query).length!==0||req.headers["transfer-encoding"]!==undefined||
    (req.headers["content-length"]!==undefined&&req.headers["content-length"]!=="0")||
    (req.body!==undefined&&(!req.body||typeof req.body!=="object"||Array.isArray(req.body)||Object.keys(req.body).length!==0)))
    throw new ValidationError("Plan counts accepts no query or body.");
  if(!localIdentity)throw new AccessDeniedError("Plan counts requires a secure local Bearer identity.");
  const actor=platformOwnerFrom(req),expected:string[]=[];
  for(let i=0;i<req.rawHeaders.length;i+=2)
    if(req.rawHeaders[i].toLowerCase()==="x-uap-expected-actor")expected.push(req.rawHeaders[i+1]);
  if(expected.length!==1||!LOCAL_MEMBER_ID.test(expected[0])||expected[0]!==actor)
    throw new AccessDeniedError("Plan counts identity precondition failed.");
  const bearer=/^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.get("authorization")??"")?.[1];
  if(!bearer)throw new AccessDeniedError("Plan counts identity unavailable.");
  const credentialFree=(value:string)=>!value.toLowerCase().includes(bearer.toLowerCase())&&!value.toLowerCase().includes(localBearerFingerprint(bearer));
  const sessionId=param(req,"sessionId");
  if(!LOCAL_MEMBER_ID.test(sessionId)||!credentialFree(sessionId))throw new ValidationError("Invalid plan counts scope.");
  const session=store.getAgentSession(sessionId,actor);
  if(session.ownerUserId!==actor)throw new AccessDeniedError("Plan counts are private to the session owner.");
  const room=store.getRoom(session.roomId,actor);
  store.requireWorkspaceRole(room.workspaceId,actor,new Set([WorkspaceRole.OWNER]));
  store.requireRoomRole(room.roomId,actor,new Set([RoomRole.OWNER,RoomRole.EDITOR]));
  if(!credentialFree(room.roomId))throw new ValidationError("Invalid plan counts scope.");
  const counts=acpManager.planCounts(sessionId,actor);
  res.set("Cache-Control","no-store").json({source:"provider-reported-session-checklist",sessionId,roomId:room.roomId,
    counts:isAcpPlanCounts(counts)?counts:null});
});

app.get("/api/acp/sessions/:sessionId/active-prompt", (req: Request, res: Response) => {
  res.json({ activePrompt: acpManager.activePrompt(param(req, "sessionId"), actorFrom(req)) });
});

app.post("/api/acp/sessions/:sessionId/cancel-prompt", (req: Request, res: Response) => {
  const result = acpManager.cancelPrompt(param(req, "sessionId"), actorFrom(req), req.body?.promptRunId);
  res.status(202).json(result);
});

app.post("/api/acp/sessions/:sessionId/stop", async (req: Request, res: Response) => {
  const actor = actorFrom(req);
  const session = await acpManager.stopSession(param(req, "sessionId"), actor);
  handoffs.revoke(session.sessionId);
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
    const {optionId} = req.body as {optionId:string|null};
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
  platformOwnerFrom(req);
  const targets = await chromiumBrowserAdapter.listTargets();
  res.json({ targets });
});

async function observeChromiumBrowser(req: Request, res: Response): Promise<void> {
  const actor = platformOwnerFrom(req);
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
  platformOwnerFrom(req);
  requireTouchpointDesktop();
  const targets = await touchpointDesktopAdapter.listTargets();
  res.json({ targets });
});

app.post("/api/desktop/observe", async (req: Request, res: Response) => {
  const actor = platformOwnerFrom(req);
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

// Manual structural context — never discover/activate arbitrary plugin adapters.
const structuralContextApi = registerStructuralContextRoutes(app, {
  authorizeOwner: platformOwnerFrom,
  resolveAdapter(adapterId) {
    if (adapterId === chromiumBrowserAdapter.descriptor.adapterId) return chromiumBrowserAdapter;
    if (adapterId === touchpointDesktopAdapter.descriptor.adapterId) {
      requireTouchpointDesktop();
      return touchpointDesktopAdapter;
    }
    throw new NotFoundError("Unsupported structural adapter");
  },
});

registerMcpPermissionApi(app, { actorFrom, store, policy, manager: mcpManager });

registerMcpRoomRecommendationApi(app, {
  actorFrom,
  requireRoomRole: (roomId, actor, allowed) => store.requireRoomRole(roomId, actor, allowed),
  readCatalog: (roomId, serverId, actor) => mcpManager.readCatalog(roomId, serverId, actor),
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

function runtimeIdentityFromConfiguration(env: NodeJS.ProcessEnv): LocalIdentityProvider | undefined {
  if (env.NODE_ENV === "production") {
    throw new Error(
      "Production startup is blocked until real authentication and secure identity handling are configured."
    );
  }

  const host = env.HOST || "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
    throw new Error("The development runtime may only bind to localhost/loopback.");
  }
  const port = Number(env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("PORT must be an integer between 0 and 65535.");
  }
  return loadLocalIdentity(env);
}

export function assertRuntimeConfiguration(env: NodeJS.ProcessEnv = process.env): void {
  void runtimeIdentityFromConfiguration(env);
}

export function startServer() {
  assertRuntimeConfiguration();
  const port = Number(process.env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("PORT must be an integer between 0 and 65535.");
  }
  // Resolve the localhost alias to a literal address, independent of DNS.
  const host = !process.env.HOST || process.env.HOST === "localhost"
    ? "127.0.0.1" : process.env.HOST;
  const server = app.listen(port, host, () => {
    const address = server.address();
    const actualPort = address && typeof address !== "string" ? address.port : port;
    console.log(`Universal AI Platform listening on http://${host === "::1" ? "[::1]" : host}:${actualPort}`);
    // Explicit app-owned in-process readiness signal: not a generic Node
    // listener event, not exposed via HTTP, no token or profile metadata.
    const ready = channel("uap.local-runtime.listening.v1");
    if (ready.hasSubscribers) ready.publish({ server });

  });
  let drain: Promise<PromiseSettledResult<void>[]> | undefined;
  const beginDrain = () => {
    runtimeDraining = true;
    if (!drain) structuralContextApi.close();
    // Stop providers at signal time, not after HTTP close: an in-flight
    // prompt/tool request may otherwise keep the HTTP server open.
    return drain ??= Promise.allSettled([mcpManager.stopAll(), acpManager.stopAll()]);
  };
  const shutdown = () => {
    void beginDrain();
    server.close();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  server.once("close", () => {
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);
    void beginDrain().then((outcomes) => {
      if (outcomes.some((outcome) => outcome.status === "rejected")) {
        console.error("One or more local provider/tool sessions did not close cleanly.");
        process.exitCode = 1;
      }
      if (store instanceof SQLitePlatformStore) store.close();
    }).catch(() => {
      console.error("Could not finish local runtime shutdown.");
      process.exitCode = 1;
    });
  });
  return server;
}

if (process.env.NODE_ENV !== "test") {
  startServer();
}
