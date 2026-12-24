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
import { InMemoryPlatformStore } from "../platform/store.js";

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
type RpcId = number | string;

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

export interface McpServerSummary {
  readonly serverId: string;
  readonly roomId: string;
  readonly name: string;
  readonly command: string;
  readonly args: string[];
  readonly workingDirectory: string;
  readonly envKeys: string[];
  readonly state: "connecting" | "connected" | "failed" | "stopped";
  readonly protocolVersion?: string;
  readonly serverInfo?: { readonly name: string; readonly version: string };
  readonly toolCount: number;
  readonly createdAt: string;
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
  const name = value.name.trim();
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
        tools.push(cleanTool(item));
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
    this.stopPromise = this.stopInternal();
    return this.stopPromise;
  }

  private async stopInternal(): Promise<void> {
    this.stopping = true;
    if (!this.child.stdin.destroyed && !this.child.stdin.writableEnded) {
      this.child.stdin.end();
    }

    if (process.platform === "win32" && typeof this.child.pid === "number" && !this.processClosed) {
      const killed = await new Promise<boolean>((resolveResult) => {
        execFile(
          "taskkill.exe",
          ["/PID", String(this.child.pid), "/T", "/F"],
          { windowsHide: true, timeout: 3_000 },
          (error) => resolveResult(!error)
        );
      });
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
      newline = this.stdoutBuffer.indexOf("\n");
    }
    if (Buffer.byteLength(this.stdoutBuffer, "utf8") > MAX_LINE_BYTES) {
      this.failPending(new Error("MCP server exceeded the 1MB newline-free output limit."));
      void this.stop().catch(() => undefined);
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      this.failPending(new Error("MCP server emitted malformed JSON-RPC."));
      void this.stop().catch(() => undefined);
      return;
    }
    if (!isRecord(parsed) || parsed.jsonrpc !== "2.0") {
      this.failPending(new Error("MCP server emitted an invalid JSON-RPC message."));
      void this.stop().catch(() => undefined);
      return;
    }

    const hasId = typeof parsed.id === "number" || typeof parsed.id === "string";
    const id = hasId ? parsed.id as RpcId : undefined;
    const method = typeof parsed.method === "string" ? parsed.method : undefined;

    // Server-initiated requests are not implemented yet (sampling/elicitation/
    // roots). Reply with Method Not Found instead of leaving the request hanging.
    if (method && id !== undefined) {
      this.writeResponseError(id, -32601, "Client-initiated feature is not supported.");
      return;
    }
    if (method) {
      if (method === "notifications/tools/list_changed") this.onToolsChanged();
      return;
    }
    if (id === undefined) return;

    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    if (isRecord(parsed.error)) {
      pending.reject(new PlatformError(
        "MCP protocol error " + String(parsed.error.code ?? "unknown") + ": " +
        String(parsed.error.message ?? "request failed").slice(0, 500),
        502
      ));
    } else if (parsed.result !== undefined) {
      pending.resolve(parsed.result);
    } else {
      pending.reject(new PlatformError("MCP response contained neither result nor error.", 502));
    }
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
  toolsStale: boolean;
  refreshPromise?: Promise<McpToolDefinition[]>;
}

export interface PersistedMcpServerConfig {
  readonly serverId: string;
  readonly roomId: string;
  readonly registeredByUserId: string;
  readonly name: string;
  readonly command: string;
  readonly args: string[];
  readonly workingDirectory: string | null;
  readonly envKeys: string[];
  readonly createdAt: string;
}

export interface McpServerConfigStore {
  listMcpServerConfigs(roomId: string): PersistedMcpServerConfig[];
  getMcpServerConfig(roomId: string, serverId: string): PersistedMcpServerConfig | undefined;
  countMcpServerConfigs(): number;
  saveMcpServerConfig(config: PersistedMcpServerConfig): void;
  deleteMcpServerConfig(roomId: string, serverId: string): boolean;
}

export interface McpPlatformManagerOptions {
  readonly workspaceRoot?: string;
  readonly configStore?: McpServerConfigStore;
}

export class McpPlatformManager {
  private readonly servers = new Map<string, ManagedMcpServer>();
  private readonly workspaceRoot: string;
  private readonly configStore?: McpServerConfigStore;

  constructor(
    private readonly store: InMemoryPlatformStore,
    options: McpPlatformManagerOptions = {}
  ) {
    this.workspaceRoot = resolve(options.workspaceRoot ?? process.env.UAP_WORKSPACE_ROOT ?? "./workspaces");
    this.configStore = options.configStore;
  }

  async registerServer(
    roomId: string,
    actorUserId: string,
    input: McpServerInput
  ): Promise<McpServerSummary> {
    this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER]));
    if (Math.max(this.servers.size, this.configStore?.countMcpServerConfigs() ?? 0) >= MAX_SERVERS_TOTAL) {
      throw new PlatformError("The platform-wide local MCP server limit has been reached.", 429);
    }
    const configuredInRoom = this.configStore?.listMcpServerConfigs(roomId).length ?? 0;
    const activeInRoom = Array.from(this.servers.values()).filter((item) => item.roomId === roomId).length;
    if (Math.max(configuredInRoom, activeInRoom) >= MAX_SERVERS_PER_ROOM) {
      throw new PlatformError("This room has reached its 12 local MCP server limit.", 429);
    }
    const validated = this.validateInput(input);
    const serverId = "mcp_" + randomUUID().replaceAll("-", "");
    const summary = await this.launchServer(roomId, actorUserId, validated, serverId);
    if (this.configStore) {
      try {
        this.configStore.saveMcpServerConfig({
          serverId,
          roomId,
          registeredByUserId: actorUserId,
          name: validated.name,
          command: validated.command,
          args: [...validated.args],
          workingDirectory: validated.workingDirectory ?? null,
          envKeys: [...validated.envKeys],
          createdAt: summary.createdAt,
        });
      } catch {
        const managed = this.servers.get(serverId);
        this.servers.delete(serverId);
        if (managed) {
          managed.state = "stopped";
          await managed.client.stop().catch(() => undefined);
        }
        throw new PlatformError("MCP server started but its configuration could not be saved; the process was stopped.", 500);
      }
    }
    return summary;
  }

  async startServer(roomId: string, serverId: string, actorUserId: string): Promise<McpServerSummary> {
    this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER]));
    const active = this.servers.get(serverId);
    if (active) {
      if (active.roomId !== roomId) throw new NotFoundError("MCP server was not found.");
      if (active.state === "connected") return this.summary(active);
      if (active.state !== "failed") {
        throw new PlatformError("MCP server is already starting; try again after it finishes.", 409);
      }
      this.servers.delete(serverId);
      await active.client.stop().catch(() => undefined);
    }
    const config = this.configStore?.getMcpServerConfig(roomId, serverId);
    if (!config) throw new NotFoundError("MCP server configuration was not found.");
    const validated = this.validateInput({
      name: config.name,
      command: config.command,
      args: config.args,
      workingDirectory: config.workingDirectory ?? undefined,
      envKeys: config.envKeys,
    });
    if (this.servers.size >= MAX_SERVERS_TOTAL) {
      throw new PlatformError("The platform-wide local MCP server limit has been reached.", 429);
    }
    const activeInRoom = Array.from(this.servers.values()).filter((item) => item.roomId === roomId).length;
    if (activeInRoom >= MAX_SERVERS_PER_ROOM) {
      throw new PlatformError("This room has reached its 12 active local MCP server limit.", 429);
    }
    return this.launchServer(roomId, config.registeredByUserId, validated, serverId, config.createdAt);
  }

  private async launchServer(
    roomId: string,
    actorUserId: string,
    validated: { name: string; command: string; args: string[]; workingDirectory?: string; envKeys: string[] },
    serverId: string,
    createdAt = new Date().toISOString()
  ): Promise<McpServerSummary> {
    const workingDirectory = await this.resolveWorkingDirectory(
      roomId,
      serverId,
      validated.workingDirectory
    );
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
      createdAt,
      client: null as unknown as McpStdioClient,
      state: "connecting",
      tools: [],
      toolsStale: false,
    };
    managed.client = new McpStdioClient(
      child,
      () => {
        managed.toolsStale = true;
        void this.refreshTools(managed).catch(() => {
          if (managed.state !== "stopped") managed.state = "failed";
        });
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
      managed.tools = await managed.client.listTools();
      managed.state = "connected";
      return this.summary(managed);
    } catch {
      managed.state = "failed";
      this.servers.delete(serverId);
      await managed.client.stop().catch(() => undefined);
      throw new PlatformError(
        "Could not connect to the local MCP server. Verify its command, arguments, working directory, and that it speaks MCP over stdio.",
        503
      );
    }
  }

  listServers(roomId: string, actorUserId: string): McpServerSummary[] {
    this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER, RoomRole.EDITOR, RoomRole.VIEWER]));
    const summaries = new Map<string, McpServerSummary>();
    for (const managed of this.servers.values()) {
      if (managed.roomId === roomId) summaries.set(managed.serverId, this.summary(managed));
    }
    for (const config of this.configStore?.listMcpServerConfigs(roomId) ?? []) {
      if (summaries.has(config.serverId)) continue;
      summaries.set(config.serverId, {
        serverId: config.serverId,
        roomId,
        name: config.name,
        command: config.command,
        args: [...config.args],
        workingDirectory: config.workingDirectory ?? ".",
        envKeys: [...config.envKeys],
        state: "stopped",
        toolCount: 0,
        createdAt: config.createdAt,
      });
    }
    return Array.from(summaries.values());
  }

  async listTools(roomId: string, serverId: string, actorUserId: string): Promise<McpToolDefinition[]> {
    const managed = this.requireServer(roomId, serverId, actorUserId);
    if (managed.state !== "connected") {
      throw new PlatformError("MCP server is not connected.", 503);
    }
    return this.refreshTools(managed);
  }

  async callTool(
    roomId: string,
    serverId: string,
    toolName: string,
    args: JsonRecord,
    actorUserId: string
  ): Promise<JsonRecord> {
    const managed = this.requireServer(roomId, serverId, actorUserId);
    if (managed.state !== "connected") {
      throw new PlatformError("MCP server is not connected.", 503);
    }
    const tools = await this.refreshTools(managed);
    if (!tools.some((tool) => tool.name === toolName)) {
      throw new NotFoundError("MCP tool was not found on this server.");
    }
    if (jsonSize(args) > MAX_TOOL_ARGUMENT_BYTES) {
      throw new ValidationError("MCP tool arguments exceed the 64KB limit.");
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

  async stopServer(roomId: string, serverId: string, actorUserId: string): Promise<void> {
    this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER]));
    const managed = this.servers.get(serverId);
    if (managed && managed.roomId !== roomId) throw new NotFoundError("MCP server was not found.");
    const config = this.configStore?.getMcpServerConfig(roomId, serverId);
    if (!managed && !config) throw new NotFoundError("MCP server was not found.");
    if (!managed) return;
    this.servers.delete(serverId);
    managed.state = "stopped";
    await managed.client.stop();
  }

  async removeServer(roomId: string, serverId: string, actorUserId: string): Promise<void> {
    this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER]));
    const managed = this.servers.get(serverId);
    if (managed && managed.roomId !== roomId) throw new NotFoundError("MCP server was not found.");
    const config = this.configStore?.getMcpServerConfig(roomId, serverId);
    if (!managed && !config) throw new NotFoundError("MCP server was not found.");
    if (managed) {
      this.servers.delete(serverId);
      managed.state = "stopped";
      await managed.client.stop();
    }
    this.configStore?.deleteMcpServerConfig(roomId, serverId);
  }

  async stopAll(): Promise<void> {
    const servers = Array.from(this.servers.values());
    this.servers.clear();
    await Promise.all(servers.map(async (managed) => {
      managed.state = "stopped";
      await managed.client.stop().catch(() => undefined);
    }));
  }

  private async refreshTools(managed: ManagedMcpServer): Promise<McpToolDefinition[]> {
    if (!managed.toolsStale && managed.tools.length >= 0 && !managed.refreshPromise) {
      return managed.tools;
    }
    if (!managed.refreshPromise) {
      managed.refreshPromise = managed.client.listTools()
        .then((tools) => {
          managed.tools = tools;
          managed.toolsStale = false;
          return tools;
        })
        .finally(() => {
          managed.refreshPromise = undefined;
        });
    }
    return managed.refreshPromise;
  }

  private requireServer(roomId: string, serverId: string, actorUserId: string): ManagedMcpServer {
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
    await mkdir(candidate, { recursive: true });
    const actual = await realpath(candidate);
    if (!isInside(root, actual)) {
      throw new ValidationError("MCP workingDirectory resolved outside UAP_WORKSPACE_ROOT.");
    }
    return actual;
  }

  private summary(item: ManagedMcpServer): McpServerSummary {
    return {
      serverId: item.serverId,
      roomId: item.roomId,
      name: item.name,
      command: item.command,
      args: [...item.args],
      workingDirectory: item.workingDirectory,
      envKeys: [...item.envKeys],
      state: item.state,
      ...(item.protocolVersion ? { protocolVersion: item.protocolVersion } : {}),
      ...(item.serverInfo ? { serverInfo: item.serverInfo } : {}),
      toolCount: item.tools.length,
      createdAt: item.createdAt,
    };
  }
}
