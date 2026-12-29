import { mkdirInside } from "../platform/safe-dir.js";
import { decodeRpcEnvelope, type RpcId } from "./json-rpc-shape.js";
/**
 * Local MCP stdio client and room-scoped server registry.
 *
 * This first version implements the legacy MCP 2025-11-25 stdio lifecycle:
 * initialize -> notifications/initialized -> tools/list / tools/call.
 * It deliberately starts only local child processes; remote Streamable HTTP
 * and the 2026-07-28 stateless discovery era are separate future work.
 *
 * Registered commands are started without a shell. The room owner chooses the
 * executable, arguments, working directory, and explicitly inherited env keys.
 * This is not an OS sandbox: a server runs with the platform process identity.
 */

import { randomUUID } from "node:crypto";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, realpath } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  PlatformError,
  RoomRole,
  ValidationError,
} from "../platform/models.js";
import { InMemoryPlatformStore, requiredText } from "../platform/store.js";

const CLIENT_INFO = { name: "universal-ai-platform", version: "0.3.0" };
const SUPPORTED_PROTOCOLS = new Set([
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
]);
const MAX_LINE_BYTES = 1_000_000;
const MAX_TOOLS = 200;
const MAX_TOOL_SCHEMA_BYTES = 32_000;
const MAX_TOOL_CATALOG_BYTES = 512_000;
const MAX_TOOL_ARGUMENT_BYTES = 64_000;
const MAX_TOOL_RESULT_BYTES = 128_000;
const MAX_PENDING_REQUESTS = 64;
const MAX_SERVERS_PER_ROOM = 12;
const MAX_SERVERS_TOTAL = 64;
const MAX_TOOL_PAGES = 20;
const REQUEST_TIMEOUT_MS = 15_000;
const STARTUP_TIMEOUT_MS = 15_000;
const COMMON_ENV_KEYS = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "SYSTEMROOT",
  "WINDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
];
const BLOCKED_ENV_KEYS = new Set([
  "NODE_OPTIONS",
  "NODE_PATH",
  "LD_PRELOAD",
  "DYLD_INSERT_LIBRARIES",
]);

type JsonRecord = Record<string, unknown>;


interface RpcMessage {
  readonly jsonrpc?: string;
  readonly id?: RpcId;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: { readonly code?: number; readonly message?: string; readonly data?: unknown };
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: JsonRecord;
}

export interface McpServerInput {
  readonly name: string;
  readonly command: string;
  readonly args?: string[];
  /** Relative to UAP_WORKSPACE_ROOT. Absolute paths and parent traversal are rejected. */
  readonly workingDirectory?: string;
  /** Names of variables to inherit from the platform process. Values are never stored or returned. */
  readonly envKeys?: string[];
}

/** Safe catalog selection data shared with authorized room members. */
export interface McpServerPublicSummary {
  readonly serverId: string;
  readonly roomId: string;
  readonly name: string;
  readonly state: "connecting" | "connected" | "failed" | "stopped";
  readonly protocolVersion?: string;
  /** Last successfully observed tool count; see catalogStale. */
  readonly toolCount: number;
  readonly catalogStale?: true;
  readonly createdAt: string;
}

/** Local launch configuration; only the room owner may receive these fields. */
export interface McpServerSummary extends McpServerPublicSummary {
  readonly command: string;
  readonly args: string[];
  readonly workingDirectory: string;
  readonly envKeys: string[];
  readonly serverInfo?: { readonly name: string; readonly version: string };
}

export class McpToolExecutionError extends PlatformError {
  readonly outcomeUnknown = true;

  constructor(error: unknown) {
    const status = error instanceof PlatformError ? error.statusCode : 502;
    super(
      "MCP tool call ended without a confirmed result. The server may have processed the request; verify its external state before retrying.",
      status
    );
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonSize(value: unknown): number {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new Error("not serializable");
    return Buffer.byteLength(serialized, "utf8");
  } catch {
    throw new ValidationError("MCP payload must be JSON serializable.");
  }
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

function cleanTool(value: unknown): McpToolDefinition {
  if (!isRecord(value) || typeof value.name !== "string" || !value.name.trim()) {
    throw new PlatformError("MCP server returned an invalid tool definition.", 502);
  }
  if (!isRecord(value.inputSchema)) {
    throw new PlatformError("MCP server returned a tool without a valid inputSchema.", 502);
  }
  if (jsonSize(value.inputSchema) > MAX_TOOL_SCHEMA_BYTES) {
    throw new PlatformError("MCP tool input schema exceeded the size limit.", 502);
  }
  const name = value.name;
  if (name !== name.trim() || /[\u0000-\u001f\u007f]/u.test(name)) {
    throw new PlatformError("MCP tool name contains ambiguous whitespace or control characters.", 502);
  }
  if (name.length > 128) {
    throw new PlatformError("MCP tool name exceeded the length limit.", 502);
  }
  return {
    name,
    ...(typeof value.description === "string"
      ? { description: value.description.slice(0, 4_000) }
      : {}),
    inputSchema: value.inputSchema,
  };
}

function commonEnvironment(extraKeys: string[]): NodeJS.ProcessEnv {
  const keys = new Set([...COMMON_ENV_KEYS, ...extraKeys]);
  const result: NodeJS.ProcessEnv = {};
  for (const key of keys) {
    const value = process.env[key];
    if (typeof value === "string") result[key] = value;
  }
  return result;
}

class McpStdioClient {
  private readonly pending = new Map<RpcId, PendingRequest>();
  private readonly closePromise: Promise<void>;
  private nextId = 1;
  private stdoutBuffer = "";
  private closed = false;
  private processClosed = false;
  private stopping = false;
  private stopPromise: Promise<void> | null = null;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly onToolsChanged: () => void,
    private readonly onUnexpectedExit: () => void
  ) {
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.handleStdout(chunk));
    // MCP servers may write diagnostics to stderr. Drain it, but never return it
    // through the platform API because it can contain credentials or private data.
    child.stderr.on("data", () => undefined);
    child.stdin.on("error", (error) => this.failPending(error));
    child.on("error", (error) => this.failPending(error));

    this.closePromise = new Promise((resolveClose) => {
      child.once("close", () => {
        this.processClosed = true;
        this.closed = true;
        this.stdoutBuffer = "";
        this.failPending(new Error("MCP server process closed."));
        resolveClose();
      });
    });

    child.once("exit", () => {
      this.closed = true;
      if (!this.stopping) this.onUnexpectedExit();
    });
  }

  get isClosed(): boolean { return this.closed || this.processClosed; }

  async initialize(): Promise<{ protocolVersion: string; serverInfo?: { name: string; version: string } }> {
    const result = await this.request(
      "initialize",
      {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: CLIENT_INFO,
      },
      STARTUP_TIMEOUT_MS
    );
    if (!isRecord(result) || typeof result.protocolVersion !== "string") {
      throw new PlatformError("MCP server returned an invalid initialize response.", 502);
    }
    if (!SUPPORTED_PROTOCOLS.has(result.protocolVersion)) {
      throw new PlatformError(
        "MCP server selected an unsupported protocol version: " + result.protocolVersion,
        502
      );
    }
    const serverInfo = isRecord(result.serverInfo) &&
      typeof result.serverInfo.name === "string" &&
      typeof result.serverInfo.version === "string"
      ? { name: result.serverInfo.name.slice(0, 120), version: result.serverInfo.version.slice(0, 80) }
      : undefined;

    this.notify("notifications/initialized", {});
    return {
      protocolVersion: result.protocolVersion,
      ...(serverInfo ? { serverInfo } : {}),
    };
  }

  async listTools(): Promise<McpToolDefinition[]> {
    const tools: McpToolDefinition[] = [];
    let cursor: string | undefined;
    const seenCursors = new Set<string>();
    const seenNames = new Set<string>();

    for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
      const params = cursor ? { cursor } : {};
      const result = await this.request("tools/list", params, REQUEST_TIMEOUT_MS);
      if (!isRecord(result) || !Array.isArray(result.tools)) {
        throw new PlatformError("MCP server returned an invalid tools/list response.", 502);
      }
      for (const item of result.tools) {
        if (tools.length >= MAX_TOOLS) {
          throw new PlatformError("MCP server advertised more than the 200-tool limit.", 502);
        }
        const tool = cleanTool(item);
        if (seenNames.has(tool.name)) throw new PlatformError("MCP server advertised a duplicate tool name.", 502);
        seenNames.add(tool.name);
        tools.push(tool);
        if (jsonSize(tools) > MAX_TOOL_CATALOG_BYTES) {
          throw new PlatformError("MCP tool catalog exceeded the 512KB limit.", 502);
        }
      }
      if (result.nextCursor === undefined || result.nextCursor === null) return tools;
      if (typeof result.nextCursor !== "string" || !result.nextCursor || seenCursors.has(result.nextCursor)) {
        throw new PlatformError("MCP server returned an invalid pagination cursor.", 502);
      }
      cursor = result.nextCursor;
      seenCursors.add(cursor);
    }
    throw new PlatformError("MCP tools/list exceeded the pagination limit.", 502);
  }

  async callTool(name: string, args: JsonRecord): Promise<JsonRecord> {
    if (jsonSize(args) > MAX_TOOL_ARGUMENT_BYTES) {
      throw new ValidationError("MCP tool arguments exceed the 64KB limit.");
    }
    const result = await this.request(
      "tools/call",
      { name, arguments: args },
      REQUEST_TIMEOUT_MS
    );
    if (!isRecord(result) || !Array.isArray(result.content)) {
      throw new PlatformError("MCP server returned an invalid tools/call result.", 502);
    }
    if (jsonSize(result) > MAX_TOOL_RESULT_BYTES) {
      throw new PlatformError("MCP tool result exceeded the 128KB limit.", 502);
    }
    return result;
  }

  async stop(): Promise<void> {
    if (this.processClosed) return;
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = this.stopInternal().catch(error => {
      // Failed cleanup must keep the registry reservation, but a later
      // explicit cleanup or shutdown can retry while the child is unresolved.
      this.stopPromise = null;
      throw error;
    });
    return this.stopPromise;
  }

  private async stopInternal(): Promise<void> {
    this.stopping = true;
    const endInput = () => {
      if (!this.child.stdin.destroyed && !this.child.stdin.writableEnded) this.child.stdin.end();
    };
    const windowsLiveTree = process.platform === "win32" && typeof this.child.pid === "number" && !this.closed &&
      this.child.exitCode === null && this.child.signalCode === null;
    if (!windowsLiveTree) endInput();

    if (windowsLiveTree) {
      // Do not send EOF first: a cooperative root could exit before taskkill
      // enumerates its still-running background helpers.
      const killed = await new Promise<boolean>((resolveResult) => {
        execFile(
          "taskkill.exe",
          ["/PID", String(this.child.pid), "/T", "/F"],
          { windowsHide: true, timeout: 3_000 },
          (error) => resolveResult(!error)
        );
      });
      endInput();
      if (!killed && !this.processClosed) {
        try { this.child.kill("SIGKILL"); } catch { /* process may have exited */ }
      }
    } else if (!this.processClosed) {
      const pid = this.child.pid;
      let signaled = false;
      if (process.platform !== "win32" && typeof pid === "number") {
        try {
          // POSIX servers are started in a dedicated process group so helper
          // processes they spawn are also stopped with the MCP server.
          process.kill(-pid, "SIGTERM");
          signaled = true;
        } catch {
          // The group may already be gone; fall back to the direct child.
        }
      }
      if (!signaled) {
        try { this.child.kill("SIGTERM"); } catch { /* process may have exited */ }
      }
    }

    if (!await this.waitForClose(1_500)) {
      const pid = this.child.pid;
      let signaled = false;
      if (process.platform !== "win32" && typeof pid === "number") {
        try {
          process.kill(-pid, "SIGKILL");
          signaled = true;
        } catch {
          // The group may already be gone; fall back to the direct child.
        }
      }
      if (!signaled) {
        try { this.child.kill("SIGKILL"); } catch { /* process may have exited */ }
      }
      if (!await this.waitForClose(5_000)) {
        throw new PlatformError("MCP server process did not close after termination.", 504);
      }
    }
  }

  private async waitForClose(timeoutMs: number): Promise<boolean> {
    if (this.processClosed) return true;
    return new Promise<boolean>((resolveClose) => {
      const timer = setTimeout(() => resolveClose(false), timeoutMs);
      this.closePromise.then(() => {
        clearTimeout(timer);
        resolveClose(true);
      });
    });
  }

  private request(method: string, params: JsonRecord, timeoutMs: number): Promise<unknown> {
    if (this.closed || this.stopping || this.child.stdin.destroyed || this.child.stdin.writableEnded || !this.child.stdin.writable) {
      return Promise.reject(new PlatformError("MCP server process is not running.", 503));
    }
    if (this.pending.size >= MAX_PENDING_REQUESTS) {
      return Promise.reject(new PlatformError("MCP request concurrency limit reached.", 429));
    }

    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
    return new Promise((resolveResult, rejectResult) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.notify("notifications/cancelled", {
          requestId: id,
          reason: "MCP request timed out.",
        });
        rejectResult(new PlatformError("MCP request timed out: " + method, 504));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolveResult, reject: rejectResult, timer });
      try {
        this.child.stdin.write(payload, "utf8", (error) => {
          if (!error) return;
          const pending = this.pending.get(id);
          if (!pending) return;
          clearTimeout(pending.timer);
          this.pending.delete(id);
          pending.reject(error);
        });
      } catch (error) {
        const pending = this.pending.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(id);
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private notify(method: string, params: JsonRecord): void {
    if (this.closed || this.stopping || this.child.stdin.destroyed || this.child.stdin.writableEnded || !this.child.stdin.writable) return;
    try {
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    } catch {
      // The peer may have exited while a notification was being sent.
    }
  }

  private handleStdout(chunk: string): void {
    if (this.stopping || this.closed) return;
    this.stdoutBuffer += chunk;
    if (Buffer.byteLength(this.stdoutBuffer, "utf8") > MAX_LINE_BYTES && !this.stdoutBuffer.includes("\n")) {
      this.failPending(new Error("MCP server exceeded the 1MB newline-free output limit."));
      void this.stop().catch(() => undefined);
      return;
    }

    let newline = this.stdoutBuffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.stdoutBuffer.slice(0, newline).replace(/\r$/, "");
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) {
        this.failPending(new Error("MCP server exceeded the 1MB message limit."));
        void this.stop().catch(() => undefined);
        return;
      }
      if (line.trim()) this.handleLine(line);
      if (this.stopping) { this.stdoutBuffer = ""; return; }
      newline = this.stdoutBuffer.indexOf("\n");
    }
    if (Buffer.byteLength(this.stdoutBuffer, "utf8") > MAX_LINE_BYTES) {
      this.failPending(new Error("MCP server exceeded the 1MB newline-free output limit."));
      void this.stop().catch(() => undefined);
    }
  }

  private handleLine(line: string): void {
    if (this.stopping) return;
    let message;
    try { message = decodeRpcEnvelope(line); }
    catch {
      this.failPending(new Error("MCP server emitted an invalid JSON-RPC message."));
      void this.stop().catch(() => undefined); return;
    }
    if (message.kind === "request") {
      this.writeResponseError(message.id,-32601,"Client-initiated feature is not supported.");return;
    }
    if (message.kind === "notification") {
      if (message.method === "notifications/tools/list_changed") this.onToolsChanged();return;
    }
    const pending=this.pending.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer);this.pending.delete(message.id);
    if (message.kind === "error") pending.reject(new PlatformError(`MCP protocol error ${message.code}.`,502));
    else pending.resolve(message.result);
  }

  private writeResponseError(id: RpcId, code: number, message: string): void {
    if (this.closed || this.child.stdin.destroyed || this.child.stdin.writableEnded) return;
    try {
      this.child.stdin.write(JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code, message },
      }) + "\n");
    } catch {
      // Ignore a write after the peer closes.
    }
  }

  private failPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

interface ManagedMcpServer {
  readonly serverId: string;
  readonly roomId: string;
  readonly registeredBy: string;
  readonly name: string;
  readonly command: string;
  readonly args: string[];
  readonly workingDirectory: string;
  readonly envKeys: string[];
  readonly createdAt: string;
  client: McpStdioClient;
  state: "connecting" | "connected" | "failed" | "stopped";
  protocolVersion?: string;
  serverInfo?: { name: string; version: string };
  tools: McpToolDefinition[];
  catalogRevision: number;
  loadedRevision: number;
  refreshPromise?: Promise<McpToolDefinition[]>;
}

export interface McpPlatformManagerOptions {
  readonly workspaceRoot?: string;
}

export class McpPlatformManager {
  private readonly servers = new Map<string, ManagedMcpServer>();
  private readonly workspaceRoot: string;
  private shuttingDown = false;

  constructor(
    private readonly store: InMemoryPlatformStore,
    options: McpPlatformManagerOptions = {}
  ) {
    this.workspaceRoot = resolve(options.workspaceRoot ?? process.env.UAP_WORKSPACE_ROOT ?? "./workspaces");
  }

  async registerServer(
    roomId: string,
    actorUserId: string,
    input: McpServerInput
  ): Promise<McpServerSummary> {
    roomId = requiredText("room_id", roomId, 128);
    actorUserId = requiredText("actor_user_id", actorUserId, 128);
    this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER]));
    this.requireRegistrationCapacity(roomId);
    const validated = this.validateInput(input);
    const serverId = "mcp_" + randomUUID().replaceAll("-", "");
    const workingDirectory = await this.resolveWorkingDirectory(
      roomId,
      serverId,
      validated.workingDirectory
    );
    // The directory resolution awaits I/O. Shutdown or another registration
    // can run in the meantime; recheck immediately before spawning.
    this.requireRegistrationCapacity(roomId);
    this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER]));
    const child = spawn(validated.command, validated.args, {
      cwd: workingDirectory,
      env: commonEnvironment(validated.envKeys),
      shell: false,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const managed: ManagedMcpServer = {
      serverId,
      roomId,
      registeredBy: actorUserId,
      name: validated.name,
      command: validated.command,
      args: validated.args,
      workingDirectory,
      envKeys: validated.envKeys,
      createdAt: new Date().toISOString(),
      client: null as unknown as McpStdioClient,
      state: "connecting",
      tools: [],
      catalogRevision: 0,
      loadedRevision: -1,
    };
    managed.client = new McpStdioClient(
      child,
      () => {
        managed.catalogRevision++;
        // A notification invalidates the cached revision immediately. It must
        // not cause unsolicited tools/list traffic: untrusted servers could
        // otherwise trigger repeated discovery while the room/agents are idle.
        // Initial registration still loads the catalog; later authorized
        // discovery or dispatch shares one bounded refresh on demand.
      },
      () => {
        if (managed.state !== "stopped") managed.state = "failed";
      }
    );
    this.servers.set(serverId, managed);

    try {
      const initialized = await managed.client.initialize();
      managed.protocolVersion = initialized.protocolVersion;
      managed.serverInfo = initialized.serverInfo;
      await this.refreshTools(managed);
      if (this.shuttingDown || managed.state !== "connecting" || managed.client.isClosed ||
          this.servers.get(serverId) !== managed || managed.loadedRevision !== managed.catalogRevision) {
        throw new PlatformError("MCP manager is shutting down.", 503);
      }
      this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER]));
      managed.state = "connected";
      return this.summary(managed);
    } catch {
      managed.state = "failed";
      // A failed startup still owns a process and capacity until close.
      // Preserve the record if cleanup cannot be confirmed so the owner can
      // explicitly remove it and shutdown can retry; no replacement slot early.
      try {
        await managed.client.stop();
        if (this.servers.get(serverId) === managed) this.servers.delete(serverId);
      } catch {
        throw new PlatformError("MCP startup failed and process cleanup is unconfirmed. Remove the failed server before retrying.", 503);
      }
      throw new PlatformError(
        "Could not connect to the local MCP server. Verify its command, arguments, working directory, and that it speaks MCP over stdio.",
        503
      );
    }
  }

  private requireRegistrationCapacity(roomId: string): void {
    if (this.shuttingDown) throw new PlatformError("MCP manager is shutting down.", 503);
    if (this.servers.size >= MAX_SERVERS_TOTAL) {
      throw new PlatformError("The platform-wide local MCP server limit has been reached.", 429);
    }
    const roomServerCount = Array.from(this.servers.values()).filter((item) => item.roomId === roomId).length;
    if (roomServerCount >= MAX_SERVERS_PER_ROOM) {
      throw new PlatformError("This room has reached its 12 local MCP server limit.", 429);
    }
  }

  listServers(roomId: string, actorUserId: string): (McpServerPublicSummary | McpServerSummary)[] {
    roomId = requiredText("room_id", roomId, 128);
    actorUserId = requiredText("actor_user_id", actorUserId, 128);
    const role = this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER, RoomRole.EDITOR, RoomRole.VIEWER]));
    return Array.from(this.servers.values())
      .filter((item) => item.roomId === roomId)
      .map((item) => role === RoomRole.OWNER ? this.summary(item) : this.publicSummary(item));
  }

  async listTools(roomId: string, serverId: string, actorUserId: string): Promise<McpToolDefinition[]> {
    return (await this.readCatalog(roomId, serverId, actorUserId)).tools;
  }

  async readCatalog(roomId: string, serverId: string, actorUserId: string): Promise<{
    tools: McpToolDefinition[];
    catalogRevision: number;
  }> {
    const managed = this.requireServer(roomId, serverId, actorUserId);
    serverId = managed.serverId;
    roomId = managed.roomId;
    actorUserId = requiredText("actor_user_id", actorUserId, 128);
    if (managed.state !== "connected") {
      throw new PlatformError("MCP server is not connected.", 503);
    }
    const tools = await this.refreshTools(managed);
    this.assertCurrentCatalog(managed);
    this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER, RoomRole.EDITOR, RoomRole.VIEWER]));
    return { tools: structuredClone(tools), catalogRevision: managed.loadedRevision };
  }

  /** Synchronous fence for an exact permission write following a catalog refresh. */
  assertCatalogToolRevision(roomId: string, serverId: string, toolName: string, actor: string, revision: number): void {
    const managed = this.requireServer(roomId, serverId, actor);
    if (managed.loadedRevision !== revision || managed.catalogRevision !== revision) {
      throw new ConflictError("MCP catalog revision changed. Review the current tools.");
    }
    this.assertCurrentCatalog(managed);
    if (!managed.tools.some((tool) => tool.name === toolName)) {
      throw new NotFoundError("MCP tool was not found on this server.");
    }
  }

  async callTool(
    roomId: string,
    serverId: string,
    toolName: string,
    args: JsonRecord,
    actorUserId: string,
    beforeDispatch: () => undefined,
    expectedCatalogRevision?: number
  ): Promise<JsonRecord> {
    const managed = this.requireServer(roomId, serverId, actorUserId);
    serverId = managed.serverId;
    roomId = managed.roomId;
    actorUserId = requiredText("actor_user_id", actorUserId, 128);
    if (managed.state !== "connected") {
      throw new PlatformError("MCP server is not connected.", 503);
    }
    const tools = await this.refreshTools(managed);
    this.assertCurrentCatalog(managed);
    if (expectedCatalogRevision !== undefined && expectedCatalogRevision !== managed.loadedRevision) {
      throw new ConflictError("MCP catalog revision changed. Review the current tools before retrying.");
    }
    if (!tools.some((tool) => tool.name === toolName)) {
      throw new NotFoundError("MCP tool was not found on this server.");
    }
    if (jsonSize(args) > MAX_TOOL_ARGUMENT_BYTES) {
      throw new ValidationError("MCP tool arguments exceed the 64KB limit.");
    }
    // Catalog refresh may await a remote process. Recheck local state and
    // authorization synchronously at dispatch, not only at HTTP admission.
    if (this.shuttingDown || this.servers.get(serverId) !== managed ||
      managed.state !== "connected" || managed.client.isClosed) {
      throw new PlatformError("MCP server is no longer available.", 503);
    }
    this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
    if (beforeDispatch() !== undefined) {
      throw new ValidationError("MCP dispatch authorization must be synchronous.");
    }
    try {
      return await managed.client.callTool(toolName, args);
    } catch (error) {
      if (managed.client.isClosed && this.servers.get(serverId) === managed) {
        managed.state = "failed";
      }
      throw new McpToolExecutionError(error);
    }
  }

  async removeServer(roomId: string, serverId: string, actorUserId: string): Promise<void> {
    roomId = requiredText("room_id", roomId, 128);
    serverId = requiredText("server_id", serverId, 128);
    actorUserId = requiredText("actor_user_id", actorUserId, 128);
    this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER]));
    const managed = this.servers.get(serverId);
    if (!managed || managed.roomId !== roomId) throw new NotFoundError("MCP server was not found.");
    managed.state = "stopped";
    await managed.client.stop();
    this.servers.delete(serverId);
  }

  async stopAll(): Promise<void> {
    this.shuttingDown = true;
    const outcomes = await Promise.allSettled(Array.from(this.servers.values()).map(async (managed) => {
      managed.state = "stopped";
      await managed.client.stop();
      this.servers.delete(managed.serverId);
    }));
    if (outcomes.some((outcome) => outcome.status === "rejected")) {
      throw new Error("One or more MCP child processes did not close.");
    }
  }

  private assertCurrentCatalog(managed: ManagedMcpServer): void {
    if (this.shuttingDown || this.servers.get(managed.serverId) !== managed ||
        managed.state !== "connected" || managed.client.isClosed ||
        managed.loadedRevision !== managed.catalogRevision) {
      throw new PlatformError("MCP catalog changed or is no longer available. Retry discovery.", 503);
    }
  }

  private async refreshTools(managed: ManagedMcpServer): Promise<McpToolDefinition[]> {
    if (managed.loadedRevision === managed.catalogRevision && !managed.refreshPromise) {
      return managed.tools;
    }
    if (!managed.refreshPromise) {
      managed.refreshPromise = (async () => {
        // A notification during pagination invalidates every page, not only
        // the next page. Retry the entire listing with a bounded budget.
        for (let attempt = 0; attempt < 3; attempt++) {
          if (this.shuttingDown || managed.client.isClosed ||
              !["connecting", "connected"].includes(managed.state)) {
            throw new PlatformError("MCP server is no longer available.", 503);
          }
          const revision = managed.catalogRevision;
          const tools = await managed.client.listTools();
          if (managed.catalogRevision !== revision) continue;
          managed.tools = tools;
          managed.loadedRevision = revision;
          return tools;
        }
        throw new PlatformError("MCP catalog is changing too quickly. Retry discovery.", 503);
      })().finally(() => {
        managed.refreshPromise = undefined;
      });
    }
    return managed.refreshPromise;
  }

  private requireServer(roomId: string, serverId: string, actorUserId: string): ManagedMcpServer {
    roomId = requiredText("room_id", roomId, 128);
    serverId = requiredText("server_id", serverId, 128);
    actorUserId = requiredText("actor_user_id", actorUserId, 128);
    this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER, RoomRole.EDITOR, RoomRole.VIEWER]));
    const managed = this.servers.get(serverId);
    if (!managed || managed.roomId !== roomId) throw new NotFoundError("MCP server was not found.");
    return managed;
  }

  private validateInput(input: McpServerInput): {
    name: string;
    command: string;
    args: string[];
    workingDirectory?: string;
    envKeys: string[];
  } {
    if (!isRecord(input)) throw new ValidationError("MCP server configuration must be an object.");
    if (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 80) {
      throw new ValidationError("MCP server name must contain 1 to 80 characters.");
    }
    if (typeof input.command !== "string" || !input.command.trim() || input.command.length > 400 || input.command.includes("\0")) {
      throw new ValidationError("MCP command must contain 1 to 400 characters.");
    }
    if (process.platform === "win32" && [".cmd", ".bat"].includes(extname(input.command).toLowerCase())) {
      throw new ValidationError(
        "Windows .cmd/.bat wrappers are not launched by this no-shell transport. Use node.exe, python.exe, bun.exe, uv.exe, or another native executable with explicit arguments."
      );
    }
    const args = input.args ?? [];
    if (!Array.isArray(args) || args.length > 64 || args.some((arg) => typeof arg !== "string" || arg.length > 4_096 || arg.includes("\0"))) {
      throw new ValidationError("MCP args must be up to 64 strings, each at most 4096 characters.");
    }
    if (jsonSize(args) > 16_000) {
      throw new ValidationError("Combined MCP args exceed the 16KB limit.");
    }
    const envKeys = input.envKeys ?? [];
    if (!Array.isArray(envKeys) || envKeys.length > 32) {
      throw new ValidationError("envKeys must contain at most 32 variable names.");
    }
    const uniqueEnv = new Set<string>();
    for (const key of envKeys) {
      if (typeof key !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || BLOCKED_ENV_KEYS.has(key.toUpperCase())) {
        throw new ValidationError("envKeys contains an invalid or blocked variable name.");
      }
      uniqueEnv.add(key);
    }
    if (input.workingDirectory !== undefined &&
      (typeof input.workingDirectory !== "string" || !input.workingDirectory.trim() || input.workingDirectory.length > 512)) {
      throw new ValidationError("workingDirectory must be a relative path of at most 512 characters.");
    }
    return {
      name: input.name.trim(),
      command: input.command.trim(),
      args: [...args],
      ...(input.workingDirectory ? { workingDirectory: input.workingDirectory.trim() } : {}),
      envKeys: Array.from(uniqueEnv),
    };
  }

  private async resolveWorkingDirectory(
    roomId: string,
    serverId: string,
    requested?: string
  ): Promise<string> {
    await mkdir(this.workspaceRoot, { recursive: true });
    const root = await realpath(this.workspaceRoot);
    const relativePath = requested ?? `mcp/${roomId}/${serverId}`;
    if (isAbsolute(relativePath)) {
      throw new ValidationError("MCP workingDirectory must be relative to UAP_WORKSPACE_ROOT.");
    }
    const candidate = resolve(root, relativePath);
    if (!isInside(root, candidate)) {
      throw new ValidationError("MCP workingDirectory must stay inside UAP_WORKSPACE_ROOT.");
    }
    return mkdirInside(root, candidate);
  }

  private publicSummary(item: ManagedMcpServer): McpServerPublicSummary {
    // Explicit allowlist: avoid accidental exposure of process args, paths,
    // environment variable names or server-provided opaque metadata.
    return {
      serverId: item.serverId,
      roomId: item.roomId,
      name: item.name,
      state: item.state,
      ...(item.protocolVersion ? { protocolVersion: item.protocolVersion } : {}),
      toolCount: item.tools.length,
      ...(item.loadedRevision !== item.catalogRevision ? { catalogStale: true as const } : {}),
      createdAt: item.createdAt,
    };
  }

  private summary(item: ManagedMcpServer): McpServerSummary {
    return {
      ...this.publicSummary(item),
      command: item.command,
      args: [...item.args],
      workingDirectory: item.workingDirectory,
      envKeys: [...item.envKeys],
      ...(item.serverInfo ? { serverInfo: { ...item.serverInfo } } : {}),
    };
  }
}
