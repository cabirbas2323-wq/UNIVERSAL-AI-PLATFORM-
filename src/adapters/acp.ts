import { projectAcpPlanCounts, type AcpPlanCounts } from "./acp-plan-counts.js";
import { projectAcpModelSelector } from "./acp-model-selector.js";
import { mkdirInside } from "../platform/safe-dir.js";
import { defaultRoomDirectoryName } from "../platform/default-room-folder.js";
/**
 * Real ACP stdio subprocess manager.
 *
 * ACP v1 uses JSON-RPC 2.0 messages separated by newlines over stdin/stdout.
 * Provider processes are started without exposing shell command strings on
 * POSIX. On Windows, only the fixed built-in command profile is passed through
 * cmd.exe so npm-installed .cmd launchers can be used; no request fields are
 * ever interpolated into that command line.
 */

import { randomUUID } from "node:crypto";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  AccessDeniedError,
  AgentSession,
  ConflictError,
  NotFoundError,
  PlatformError,
  RoomRole,
  SessionStatus,
  ValidationError,
  WorkspaceRole,
} from "../platform/models.js";
import { InMemoryPlatformStore, requiredText } from "../platform/store.js";
import { decodeRpcEnvelope, type RpcId } from "./json-rpc-shape.js";
import { parseStrictJson } from "../mcp-host/strict-json.js";
import { isAcpStopReason } from "./acp-stop-reason.js";
import { workRecordInstruction, WORK_RECORD_DISABLED } from "../platform/work-record-preference.js";

export interface ProviderCommand {
  readonly providerId: string;
  readonly executable: string;
  readonly args: readonly string[];
  readonly installHint: string;
}

const PROVIDER_COMMANDS: Record<string, ProviderCommand> = {
  gemini: {
    providerId: "gemini",
    executable: "gemini",
    args: ["--acp"],
    installHint:
      "Install Google Gemini CLI for a supported enterprise or API-key account; individual free/Google AI Pro/Ultra accounts no longer receive Gemini CLI service. Ensure 'gemini' is available on PATH.",
  },
  antigravity: {
    providerId: "antigravity",
    executable: "agy",
    args: ["acp"],
    installHint:
      "Optional: install Antigravity CLI yourself from Google, verify account and usage terms permit this integration, and ensure 'agy' is on PATH. UAP does not verify live account or plan eligibility.",
  },
  codex: {
    providerId: "codex",
    executable: "codex-acp",
    args: [],
    installHint:
      "Install the official ACP bridge with 'npm install -g @agentclientprotocol/codex-acp' and authenticate Codex.",
  },
  claude: {
    providerId: "claude",
    executable: "claude-agent-acp",
    args: [],
    installHint:
      "Install the official ACP bridge with 'npm install -g @agentclientprotocol/claude-agent-acp' and configure Claude credentials.",
  },
};

export function getProviderCommand(providerId: string): ProviderCommand {
  if (typeof providerId !== "string" || !providerId.trim()) {
    throw new ValidationError("provider_id must be a non-empty string");
  }
  const normalized = providerId.trim().toLowerCase();
  const profile = Object.hasOwn(PROVIDER_COMMANDS, normalized) ? PROVIDER_COMMANDS[normalized] : undefined;
  if (!profile) {
    throw new ValidationError("Desteklenmeyen ACP sağlayıcısı. Codex, Claude, Gemini veya Antigravity seçin.");
  }
  return { ...profile, args: [...profile.args] };
}

export function supportedProviderIds(): string[] {
  return Object.keys(PROVIDER_COMMANDS).sort();
}

export function listProviderCommands(): ProviderCommand[] {
  return supportedProviderIds().map((id) => getProviderCommand(id));
}

interface JsonRpcPendingRequest {
  method: string;
  /** Exact upstream ID for the existing load request, not a provider notification. */
  loadSessionId?: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

const MAX_PENDING_PERMISSIONS_PER_SESSION = 16;
const MAX_PERMISSION_OPTIONS = 32;
const MAX_EVENT_BYTES = 16_384;
const MAX_LOCATION_BYTES = 8_192;

interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

interface PermissionOutcome {
  outcome: "cancelled" | "selected";
  optionId?: string;
}

interface PermissionRequest {
  readonly permissionId: string;
  readonly sessionId: string;
  readonly toolCall: Record<string, unknown>;
  readonly options: PermissionOption[];
  readonly createdAt: string;
}

interface PendingPermission extends PermissionRequest {
  readonly promptRunId: string;
  readonly ownerUserId: string;
  readonly resolve: (result: { outcome: PermissionOutcome }) => void;
  readonly timer: NodeJS.Timeout;
}

export interface SessionEvent {
  readonly sequence: number;
  readonly occurredAt: string;
  readonly update: Record<string, unknown>;
}

interface ManagedSession {
  readonly ownerUserId: string;
  readonly provider: ProviderCommand;
  client: AcpStdioClient;
  readonly workingDirectory: string;
  readonly processId: number | null;
  acpSessionId: string;
  canLoadSession: boolean;
  readonly workRecordKey: string;
  workRecordWasEnabled: boolean;
  modelSelector: string|null;
  planCounts: AcpPlanCounts|null;
  modelAuthority: string|null;
  busy: boolean;
  promptAccepting: boolean;
  promptAuthority: string | null;
  promptRunId: string | null;
  clientRequestId: string | null;
  cancelRequested: boolean;
  responseText: string;
  eventSequence: number;
  readonly events: SessionEvent[];
}

export interface ACPPlatformSessionManagerOptions {
  readonly workspaceRoot?: string;
  readonly startupTimeoutMs?: number;
  readonly promptTimeoutMs?: number;
  readonly permissionTimeoutMs?: number;
  readonly providerCommands?: Readonly<Record<string, ProviderCommand>>;
  readonly maxSessions?: number;
  readonly maxSessionsPerRoom?: number;
  readonly workRecordEnabled?: (actorUserId: string) => boolean;
}

interface AcpStdioClientHandlers {
  onUpdate(acpSessionId: string, update: Record<string, unknown>): void;
  onPlanCounts?(acpSessionId:string,counts:AcpPlanCounts|null):void;
  onModelSelector?(acpSessionId:string,selector:string|null):void;
  onPermissionRequest(params: Record<string, unknown>): Promise<{ outcome: PermissionOutcome }>;
  onPromptSettled(): void;
  onExit(): void;
  onClose(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function promptFailureMessage(error: unknown): string {
  // Never echo provider or persistence exception text across the API. It
  // can contain account details, prompt data, paths or database internals.
  if (error instanceof AccessDeniedError) {
    return "ACP prompt failed: authorization changed; this result is no longer permitted.";
  }
  if (error instanceof Error && error.message === "ACP provider authorization was rejected.") {
    return "ACP prompt failed: the provider rejected authorization; check its local login before restarting.";
  }
  if (error instanceof Error && error.message === "ACP request 'session/prompt' timed out.") {
    return "ACP prompt failed: the provider did not complete the prompt in time.";
  }
  if (error instanceof Error && error.message === "ACP agent emitted an invalid or oversized JSON-RPC message.") {
    return "ACP prompt failed: invalid or oversized JSON-RPC message from the provider.";
  }
  if (error instanceof Error && error.message === "ACP agent exceeded the 1MB newline-free output limit.") {
    return "ACP prompt failed: provider output exceeded the 1MB newline-free limit.";
  }
  return "ACP prompt failed: provider execution or response could not be verified.";
}

type StartupDiagnosticKind = "protocol" | "timeout" | "early_exit" | "initialize_rejected";
class AcpStartupDiagnosticError extends Error {
  constructor(readonly kind: StartupDiagnosticKind, message: string) { super(message); }
}

function startupFailureMessage(providerId: string, error: unknown): string {
  const provider = ({ codex: "Codex", claude: "Claude", gemini: "Gemini", antigravity: "Antigravity" } as const)[providerId as "codex" | "claude" | "gemini" | "antigravity"] ?? "ACP";
  const code = error && typeof error === "object" && "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
    ? (error as { code: string }).code : "";
  if (code === "UAP_MISSING_PROVIDER_COMMAND" || (code === "ENOENT" && process.platform !== "win32")) {
    return `${provider} ACP komutu bulunamadı. Sağlayıcı CLI/ACP köprüsünün kurulu olduğunu ve uygulama ortamında PATH üzerinden erişildiğini kontrol edin.`;
  }
  if (code === "EACCES" || code === "EPERM") {
    return `${provider} ACP komutu için yerel çalıştırma izni yok. Sağlayıcı kurulumunu ve işletim sistemi izinlerini kontrol edin.`;
  }
  if (error instanceof Error && error.message === "ACP provider authorization was rejected.") {
    return `${provider} sağlayıcısı yerel oturum açma veya erişim yetkisini doğrulamadı. Sağlayıcının kendi CLI'sinde oturum açıp gerekli yetkiyi kontrol edin; UAP bu bağlantıyı hazır olarak işaretlemedi.`;
  }
  if (error instanceof AcpStartupDiagnosticError) {
    if (error.kind === "protocol") return `${provider} ACP protokolü doğrulanmadı. CLI/ACP köprüsünün sürüm 1 uyumunu kontrol edin; bağlantı hazır olarak işaretlenmedi.`;
    if (error.kind === "timeout") return `${provider} ACP başlatma yanıtı zamanında alınamadı. Yerel sağlayıcının durumunu ve sürümünü kontrol edin; bağlantı hazır olarak işaretlenmedi.`;
    if (error.kind === "initialize_rejected") return `${provider} ACP ilk bağlantı isteğini reddetti. CLI/ACP köprüsünün kurulumunu ve yerel sağlayıcı durumunu kontrol edin; ret nedeni doğrulanmadı.`;
    if (error.kind === "early_exit") return `${provider} ACP işlemi bağlantı kurulmadan kapandı. CLI/ACP köprüsünü ve yerel hesap durumunu kendi terminalinizde kontrol edin; kapanma nedeni doğrulanmadı.`;
  }
  return `${provider} ACP başlatması doğrulanmadı. CLI/ACP kurulumunu, sürüm uyumunu, yerel oturum açma durumunu ve izinleri kontrol edin. Bağlantı hazır olarak işaretlenmedi.`;
}

/** Existing-session HTTP startup may expose these fixed installation/login
 * categories only. Never forward arbitrary spawn, upstream or storage errors. */
export function publicExistingAcpStartupDiagnostic(error: unknown): string | undefined {
  if (!(error instanceof PlatformError) || error.statusCode !== 503) return undefined;
  for (const providerId of supportedProviderIds()) {
    for (const classified of [
      { code: "UAP_MISSING_PROVIDER_COMMAND" }, { code: "EACCES" },
      new Error("ACP provider authorization was rejected."),
      new AcpStartupDiagnosticError("protocol", ""),
      new AcpStartupDiagnosticError("timeout", ""),
      new AcpStartupDiagnosticError("early_exit", ""),
      new AcpStartupDiagnosticError("initialize_rejected", ""),
    ]) {
      const fixed = startupFailureMessage(providerId, classified);
      if (error.message === fixed) return fixed;
    }
  }
  return undefined;
}

class MissingWindowsProviderCommandError extends Error {
  readonly code = "UAP_MISSING_PROVIDER_COMMAND";
}

/** A trusted host-supplied absolute Windows command can be known missing
 * without executing a new search utility or scanning PATH. Bare names and
 * extensionless files with an existing parent remain indeterminate because
 * cmd/PATHEXT resolution could find another executable. Never inspect UNC. */
async function windowsAbsoluteProviderMissing(profile: ProviderCommand): Promise<boolean> {
  if (process.platform !== "win32" || !/^[A-Za-z]:[\\/]/.test(profile.executable) || !isAbsolute(profile.executable)) return false;
  const absent = async (candidate: string): Promise<boolean> => {
    try { await stat(candidate); return false; }
    catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      return code === "ENOENT" || code === "ENOTDIR";
    }
  };
  if (await absent(dirname(profile.executable))) return true;
  return Boolean(extname(profile.executable)) && await absent(profile.executable);
}

function safeString(value: unknown, maxLength = 500): string {
  return typeof value === "string" ? value.slice(0, maxLength) : "";
}

function boundedJsonValue(value: unknown, maxLength = 8_000): unknown {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) return null;
    if (serialized.length <= maxLength) return JSON.parse(serialized) as unknown;
    return `${serialized.slice(0, maxLength)}… [truncated]`;
  } catch {
    return "[unavailable]";
  }
}

function boundedEventUpdate(update: Record<string, unknown>): Record<string, unknown> {
  try {
    const json = JSON.stringify(update);
    if (Buffer.byteLength(json, "utf8") <= MAX_EVENT_BYTES) return JSON.parse(json);
  } catch {
    // Deeply nested provider data may not serialize safely.
  }
  // Preserve a small event marker, not arbitrary nested provider data.
  return { sessionUpdate: safeString(update.sessionUpdate, 128), truncated: true };
}

function boundedLocations(value: unknown): { locations: unknown[]; locationsTruncated?: true } {
  if (!Array.isArray(value)) return { locations: [] };
  try {
    const json = JSON.stringify(value.slice(0, 20));
    if (Buffer.byteLength(json, "utf8") <= MAX_LOCATION_BYTES) {
      return { locations: JSON.parse(json), ...(value.length > 20 ? { locationsTruncated: true as const } : {}) };
    }
  } catch {}
  return { locations: [], locationsTruncated: true };
}

function isPathInside(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate);
  return pathFromRoot === "" ||
    (!pathFromRoot.startsWith(`..${sep}`) &&
      pathFromRoot !== ".." &&
      !isAbsolute(pathFromRoot));
}

function providerEnvironment(providerId: string): NodeJS.ProcessEnv {
  const commonKeys = [
    "PATH", "Path", "PATHEXT", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
    "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR", "SYSTEMROOT", "WINDIR",
    "ComSpec", "LANG", "LC_ALL", "TERM", "NO_COLOR", "SSL_CERT_FILE",
    "NODE_EXTRA_CA_CERTS",
  ];
  const providerKeys: Record<string, string[]> = {
    codex: ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME", "NO_BROWSER"],
    claude: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR"],
    gemini: [
      "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS",
      "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GOOGLE_GENAI_USE_VERTEXAI",
      "CLOUDSDK_CONFIG",
    ],
  };
  const allowed = new Set([...commonKeys, ...(providerKeys[providerId] ?? [])]);
  const env: NodeJS.ProcessEnv = {};
  for (const key of allowed) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function spawnProvider(
  profile: ProviderCommand,
  cwd: string
): ChildProcessWithoutNullStreams {
  const common = {
    cwd,
    env: providerEnvironment(profile.providerId),
    stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
    windowsHide: true,
  };

  if (process.platform !== "win32") {
    return spawn(profile.executable, [...profile.args], {
      ...common,
      shell: false,
    });
  }

  // Built-in profiles contain fixed executable names and fixed arguments.
  // Windows npm global installs commonly expose .cmd shims, which CreateProcess
  // cannot launch directly. No prompt, path, or HTTP value is interpolated.
  const commandLine = [profile.executable, ...profile.args]
    .map((argument) => `"${argument.replace(/"/g, '""')}"`)
    .join(" ");
  return spawn(
    process.env.ComSpec || "cmd.exe",
    ["/d", "/s", "/c", `"${commandLine}"`],
    {
      ...common,
      windowsVerbatimArguments: true,
      shell: false,
    }
  );
}

class AcpStdioClient {
  private readonly pending = new Map<RpcId, JsonRpcPendingRequest>();
  private readonly providerRequests = new Set<RpcId>();
  private readonly exitPromise: Promise<void>;
  // Timed-out observers detach immediately instead of remaining as reactions
  // on a never-yet-resolved shared close promise across repeated stop retries.
  private readonly closeWaiters = new Set<() => void>();
  private nextRequestId = 1;
  private closed = false;
  private processClosed = false;
  private stopping = false;
  private stopAttempt: Promise<void> | null = null;
  private terminationPromise: Promise<void> | null = null;
  private stdoutBuffer = "";
  private probeProtocolInvalid = false;
  private probeOutputBytes = 0;
  // Capture setup result in wire order, before subsequent lines in the same
  // stdio chunk; only the bounded projection is retained until READY.
  private setupModelSessionId: string|null = null;
  private setupModelSelector: string|null = null;
  private setupModelTaken = false;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly handlers: AcpStdioClientHandlers,
    private readonly initializeOnly = false,
  ) {
    const receive = (chunk: string) => {
      if (this.stopping || this.closed) return;
      this.stdoutBuffer += chunk;
      let newlineIndex = this.stdoutBuffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = this.stdoutBuffer.slice(0, newlineIndex);
        this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
        this.handleLine(line);
        if (this.stopping) { this.stdoutBuffer = ""; return; }
        newlineIndex = this.stdoutBuffer.indexOf("\n");
      }
      if (Buffer.byteLength(this.stdoutBuffer, "utf8") > (this.initializeOnly ? 64 * 1024 : 1_000_000)) {
        if(this.initializeOnly)this.probeProtocolInvalid = true;
        this.failPending(new AcpStartupDiagnosticError("protocol", this.initializeOnly ? "ACP initialize-only output exceeded its limit." : "ACP agent exceeded the 1MB newline-free output limit."));
        this.terminationPromise ??= this.stop().catch(() => undefined);
      }
    };
    if (this.initializeOnly) {
      // The optional standalone probe is stricter than the runtime adapter:
      // fatal UTF-8, bounded total response, no replacement-character decode.
      const utf8 = new TextDecoder("utf-8", {fatal:true});
      child.stdout.on("data", (chunk:Buffer)=>{
        if(this.stopping||this.closed)return;
        try{
          this.probeOutputBytes+=chunk.length;
          if(this.probeOutputBytes>256*1024)throw new Error();
          receive(utf8.decode(chunk,{stream:true}));
        }catch{
          this.probeProtocolInvalid=true;
          this.failPending(new AcpStartupDiagnosticError("protocol","ACP initialize-only output invalid."));
          this.terminationPromise??=this.stop().catch(()=>undefined);
        }
      });
    } else {
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", receive);
    }
    // Drain stderr without retaining it; provider output can contain secrets.
    child.stderr.on("data", () => undefined);
    child.stdin.on("error", (error) => this.failPending(error));
    child.on("error", (error) => this.failPending(error));
    child.once("close", () => {
      this.processClosed = true;
      this.handlers.onClose();
      for (const notify of this.closeWaiters) notify();
      this.closeWaiters.clear();
    });
    this.exitPromise = new Promise((resolveExit) => {
      child.once("exit", () => {
        this.closed = true;
        this.setupModelSessionId=null;this.setupModelSelector=null;
        this.stdoutBuffer = "";
        this.failPending(new AcpStartupDiagnosticError("early_exit", "ACP process exited."));
        this.handlers.onExit();
        resolveExit();
      });
    });
  }

  async initializeHandshake(timeoutMs:number):Promise<{canLoadSession:boolean}> {
    const initialized = await this.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: {
          name: "universal-ai-platform",
          title: "Universal AI Platform",
          version: "0.3.0",
        },
      },
      timeoutMs
    );

    if (!isRecord(initialized) || initialized.protocolVersion !== 1) {
      throw new AcpStartupDiagnosticError("protocol", "ACP agent did not negotiate protocol version 1.");
    }

    const capabilities = initialized.agentCapabilities;
    return {canLoadSession:isRecord(capabilities) && capabilities.loadSession === true};
  }

  get initializeProbeInvalid():boolean {return this.probeProtocolInvalid;}

  async initializeSession(cwd: string, timeoutMs: number, resumeId?: string, beforeSessionOperation?: () => void): Promise<{
    sessionId: string; canLoadSession: boolean;
  }> {
    const {canLoadSession}=await this.initializeHandshake(timeoutMs);
    // The handshake may await a provider for seconds. Revalidate before
    // sending the new/load operation, not just before spawning and returning.
    beforeSessionOperation?.();
    if (resumeId !== undefined) {
      if (!canLoadSession) throw new AcpStartupDiagnosticError("protocol", "ACP agent did not negotiate session loading.");
      const loaded = await this.request("session/load", { cwd, mcpServers: [], sessionId: resumeId }, timeoutMs);
      if (!isRecord(loaded)) throw new AcpStartupDiagnosticError("protocol", "ACP agent returned an invalid session/load response.");
      return { sessionId: resumeId, canLoadSession };
    }

    const created = await this.request(
      "session/new",
      { cwd, mcpServers: [] },
      timeoutMs
    );
    if (!isRecord(created) || typeof created.sessionId !== "string" || !created.sessionId) {
      throw new AcpStartupDiagnosticError("protocol", "ACP agent returned an invalid session/new response.");
    }
    return { sessionId: created.sessionId, canLoadSession };
  }

  takeSetupModelSelector(sessionId:string):string|null {
    const result=this.setupModelSessionId===sessionId?this.setupModelSelector:null;
    this.setupModelTaken=true;this.setupModelSessionId=null;this.setupModelSelector=null;
    return result;
  }

  async prompt(
    sessionId: string,
    promptText: string,
    timeoutMs: number
  ): Promise<{ stopReason: string }> {
    let result: unknown;
    try {
      result = await this.request(
        "session/prompt",
        {
          sessionId,
          prompt: [{ type: "text", text: promptText }],
        },
        timeoutMs
      );
    } catch (error) {
      // Oversized protocol output triggers asynchronous process-tree shutdown.
      // Do not report the failed prompt until the child has released its cwd.
      if (this.terminationPromise) await this.terminationPromise;
      throw error;
    }
    if (!isRecord(result) || !isAcpStopReason(result.stopReason)) {
      // A provider can place arbitrary private text in an invalid reason.
      // Never return it or treat an unknown completion as verified.
      throw new Error("ACP agent returned an invalid session/prompt response.");
    }
    return { stopReason: result.stopReason };
  }

  cancel(sessionId: string): boolean {
    return this.notify("session/cancel", { sessionId });
  }

  async stop(sessionId?: string): Promise<void> {
    if (this.processClosed) return;
    // All shutdown paths (explicit stop, startup/prompt failure and protocol
    // abort) share the actual bounded process-close attempt. A shorter private
    // timer must not report a failure while an escalation is still underway.
    if (this.stopAttempt) return this.stopAttempt;
    // Send cancellation once, before stopping permanently fences all RPCs.
    if (!this.stopping) {
      if (sessionId && !this.closed) this.cancel(sessionId);
      this.stopping = true;
      // No subsequent stdout can establish a result past this fence. Reject
      // held requests now; their manager cleanup shares the real bounded stop
      // attempt below rather than waiting out a separate long RPC timeout.
      this.failPending(new Error("ACP process is stopping."));
    }
    const attempt = this.terminateProcess();
    this.stopAttempt = attempt;
    try {
      await attempt;
    } finally {
      // A failed attempt leaves stopping true, not a live/reusable client.
      // An explicit later cleanup retry must actually retry termination after
      // a transient failure, rather than only wait on the old failed attempt.
      if (this.stopAttempt === attempt) this.stopAttempt = null;
    }
  }

  private async terminateProcess(): Promise<void> {
    const endInput = () => {
      if (!this.child.stdin.destroyed && !this.child.stdin.writableEnded) this.child.stdin.end();
    };
    const windowsLiveTree = process.platform === "win32" && typeof this.child.pid === "number" && !this.closed &&
      this.child.exitCode === null && this.child.signalCode === null;
    if (!windowsLiveTree) {
      endInput();
      // POSIX and already-exited root: keep the bounded graceful close.
      if (await this.waitForProcessClose(200)) return;
    }

    if (windowsLiveTree) {
      // Request tree termination while the root is still live. Closing stdin
      // first lets a cooperative wrapper exit, losing taskkill's tree anchor.
      // This is best effort, not an OS-level containment guarantee.
      const taskkillSucceeded = await new Promise<boolean>((resolveResult) => {
        execFile(
          "taskkill.exe",
          ["/PID", String(this.child.pid), "/T", "/F"],
          { windowsHide: true, timeout: 3_000 },
          (error) => resolveResult(!error)
        );
      });
      endInput();
      if (!taskkillSucceeded && !this.closed) {
        try {
          this.child.kill("SIGKILL");
        } catch {
          // Process may already be exiting.
        }
      }
    } else if (!this.closed) {
      try {
        this.child.kill("SIGTERM");
      } catch {
        // Process may already be exiting.
      }
    }

    if (!await this.waitForProcessClose(1_500)) {
      try {
        this.child.kill("SIGKILL");
      } catch {
        // Process may already be exiting.
      }
      const closed = await this.waitForProcessClose(5_000);
      if (!closed) {
        throw new PlatformError("ACP child process did not close after termination.", 504);
      }
    }
  }

  private async waitForProcessClose(timeoutMs: number): Promise<boolean> {
    if (this.processClosed) return true;
    return new Promise<boolean>((resolveClose) => {
      const notify = () => finish(true);
      const finish = (closed: boolean) => {
        clearTimeout(timer);
        this.closeWaiters.delete(notify);
        resolveClose(closed);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.closeWaiters.add(notify);
    });
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number
  ): Promise<unknown> {
    if (
      this.closed ||
      this.stopping ||
      this.child.stdin.destroyed ||
      this.child.stdin.writableEnded ||
      !this.child.stdin.writable
    ) {
      return Promise.reject(new Error("ACP process is not running."));
    }
    const id = this.nextRequestId++;
    const message = { jsonrpc: "2.0", id, method, params };

    return new Promise((resolveResult, rejectResult) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const message = `ACP request '${method}' timed out.`;
        rejectResult(["initialize", "session/new", "session/load"].includes(method)
          ? new AcpStartupDiagnosticError("timeout", message) : new Error(message));
      }, timeoutMs);
      this.pending.set(id, {
        method,
        ...(method==="session/load"&&typeof params.sessionId==="string"?{loadSessionId:params.sessionId}:{}),
        resolve: resolveResult,
        reject: rejectResult,
        timer,
      });
      try {
        this.child.stdin.write(`${JSON.stringify(message)}\n`, "utf8", (error) => {
          if (error) {
            const pending = this.pending.get(id);
            if (pending) {
              clearTimeout(pending.timer);
              this.pending.delete(id);
              pending.reject(error);
            }
          }
        });
      } catch (error) {
        const pending = this.pending.get(id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(id);
          pending.reject(error instanceof Error ? error : new Error(String(error)));
        }
      }
    });
  }

  private notify(method: string, params: Record<string, unknown>): boolean {
    if (
      this.closed ||
      this.stopping ||
      this.child.stdin.destroyed ||
      this.child.stdin.writableEnded ||
      !this.child.stdin.writable
    ) return false;
    try {
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
      return true;
    } catch {
      // A closed process will be reported by its exit handler.
      return false;
    }
  }

  private respond(id: RpcId, result: unknown): void {
    if (this.closed || this.stopping || this.child.stdin.destroyed || this.child.stdin.writableEnded) return;
    try {
      this.child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`
      );
    } catch {
      // A closed process will be reported by its exit handler.
    }
  }

  private respondWithError(id: RpcId, code: number, message: string): void {
    if (this.closed || this.stopping || this.child.stdin.destroyed || this.child.stdin.writableEnded) return;
    try {
      this.child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code, message },
        })}\n`
      );
    } catch {
      // A closed process will be reported by its exit handler.
    }
  }

  private handleLine(line: string): void {
    if (!line.trim() || this.stopping) return;
    const terminate = () => {
      if(this.initializeOnly)this.probeProtocolInvalid=true;
      this.failPending(new AcpStartupDiagnosticError("protocol", "ACP agent emitted an invalid or oversized JSON-RPC message."));
      this.terminationPromise ??= this.stop().catch(() => undefined);
    };
    if (Buffer.byteLength(line, "utf8") > (this.initializeOnly?64*1024:1_000_000)) { terminate(); return; }
    let message;
    try {
      if(this.initializeOnly)parseStrictJson(line); // reject duplicate decoded keys
      message = decodeRpcEnvelope(line);
    } catch { terminate(); return; }
    // This probe has no sessions/capabilities and never serves provider-side
    // requests, permissions or notifications. Any unsolicited RPC is invalid.
    if(this.initializeOnly&&((message.kind!=="result"&&message.kind!=="error")||!this.pending.has(message.id))){
      terminate();return;
    }
    if (message.kind === "result" || message.kind === "error") {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer); this.pending.delete(message.id);
      // Close the permission window before handling any subsequent lines in
      // this stdout chunk. The async prompt continuation has not run yet.
      if (pending.method === "session/prompt") this.handlers.onPromptSettled();
      if (message.kind === "error") {
        if (message.authenticationRejected) pending.reject(new Error("ACP provider authorization was rejected."));
        else if (pending.method === "initialize") {
          // A valid error envelope did arrive, but its opaque message/code
          // cannot establish a login, installation, or compatibility cause.
          pending.reject(new AcpStartupDiagnosticError("initialize_rejected", "ACP initialize request rejected."));
        } else pending.reject(new Error(`ACP protocol error ${message.code}.`));
      } else {
        if(!this.initializeOnly&&!this.setupModelTaken&&(pending.method==="session/new"||pending.method==="session/load")){
          const result=message.result;
          const upstream=pending.method==="session/load"?pending.loadSessionId:isRecord(result)?result.sessionId:undefined;
          this.setupModelSessionId=null;this.setupModelSelector=null;
          if(isRecord(result)&&typeof upstream==="string"&&upstream.length>0&&upstream.length<=512&&
             (pending.method!=="session/load"||!Object.hasOwn(result,"sessionId")||result.sessionId===upstream)){
            this.setupModelSessionId=upstream;
            try{parseStrictJson(line);this.setupModelSelector=projectAcpModelSelector(result.configOptions);}catch{/* ambiguous result stays unknown */}
          }
        }
        pending.resolve(message.result);
      }
      return;
    }
    if (message.kind === "notification" && message.method === "session/update" && isRecord(message.params)) {
      const update = message.params.update;
      if(typeof message.params.sessionId==="string"&&isRecord(update)){
        const upstream=message.params.sessionId;
        if(update.sessionUpdate==="plan"||update.sessionUpdate==="plan_update"||update.sessionUpdate==="plan_removed"||Object.hasOwn(update,"entries")||Object.hasOwn(update,"plan")){
          let counts:AcpPlanCounts|null=null;
          if(update.sessionUpdate==="plan")try{parseStrictJson(line);counts=projectAcpPlanCounts(update.entries);}catch{}
          this.handlers.onPlanCounts?.(upstream,counts);
          return; // Never retain plan text or optional plan metadata.
        }
        if(update.sessionUpdate==="config_option_update"||Object.hasOwn(update,"configOptions")||
          update.sessionUpdate==="current_model_update"||Object.hasOwn(update,"models")||Object.hasOwn(update,"currentModelId")){
          let selector:string|null=null;
          if(update.sessionUpdate==="config_option_update")try{parseStrictJson(line);selector=projectAcpModelSelector(update.configOptions);}catch{}
          if(!this.setupModelTaken){
            // Ignore pre-result setup/replay updates with unknown session
            // identity; a setup result is the initial authoritative snapshot.
            if(this.setupModelSessionId===upstream)this.setupModelSelector=selector;
          }else this.handlers.onModelSelector?.(upstream,selector);
          return; // Never retain provider config options in event history.
        }
        // Ambiguous decoded keys can disguise a plan as another update.
        // Drop the malformed notification before generic event retention.
        try{parseStrictJson(line);}catch{this.handlers.onPlanCounts?.(upstream,null);return;}
        this.handlers.onUpdate(upstream,update);
      }
      return;
    }
    if (message.kind === "request") {
      if (message.method === "session/request_permission" && isRecord(message.params)) {
        const id = message.id;
        // A second in-flight request with the same ID makes a single
        // approval ambiguous. Fail the offending provider closed.
        if (this.providerRequests.has(id)) { terminate(); return; }
        if (this.providerRequests.size >= MAX_PENDING_PERMISSIONS_PER_SESSION) {
          this.respond(id, {outcome:{outcome:"cancelled"}});
          return;
        }
        this.providerRequests.add(id);
        void this.handlers.onPermissionRequest(message.params)
          .then(result => this.respond(id, result))
          .catch(() => this.respond(id,{outcome:{outcome:"cancelled"}}))
          .finally(() => this.providerRequests.delete(id));
      } else this.respondWithError(message.id,-32601,"Unsupported client capability.");
    }
  }

  private failPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

}

export type AcpInitializeProbeStatus="protocol_v1"|"initialize_rejected"|"protocol_invalid"|"timeout"|"launch_failed"|"cleanup_unconfirmed";

/** Internal trusted local CLI boundary: caller already spawned the process in
 * its offline PID/network namespace with an empty credential-free profile.
 * This helper never starts/loads a provider session or grants any capability. */
export async function probeAcpInitializeChild(child:ChildProcessWithoutNullStreams,timeoutMs:number):Promise<AcpInitializeProbeStatus>{
  const client=new AcpStdioClient(child,{
    onUpdate(){},onPermissionRequest:async()=>({outcome:{outcome:"cancelled"}}),
    onPromptSettled(){},onExit(){},onClose(){},
  },true);
  let result:AcpInitializeProbeStatus="launch_failed";
  try{
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>15_000)throw new Error();
    await client.initializeHandshake(timeoutMs);
    result=client.initializeProbeInvalid?"protocol_invalid":"protocol_v1";
  }catch(error){
    if(error instanceof AcpStartupDiagnosticError){
      result=error.kind==="protocol"?"protocol_invalid":error.kind==="timeout"?"timeout":
        error.kind==="initialize_rejected"?"initialize_rejected":"launch_failed";
    }else if(error instanceof Error&&error.message==="ACP provider authorization was rejected."){
      result="initialize_rejected";
    }
    if(client.initializeProbeInvalid)result="protocol_invalid";
  }
  try{await client.stop();}catch{return "cleanup_unconfirmed";}
  return client.initializeProbeInvalid?"protocol_invalid":result;
}


const ACP_HARD_SESSION_LIMIT = 50;
function sessionLimit(value: number | string | undefined, fallback: number, name: string): number {
  const limit = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > ACP_HARD_SESSION_LIMIT) {
    throw new ValidationError(name + " must be an integer between 1 and 50.");
  }
  return limit;
}

interface ResumeGrant {
  acpSessionId: string;
  workingDirectory: string;
  expiresAt: number;
  workRecordKey: string;
  workRecordWasEnabled: boolean;
  // Bind to the committed STOPPED state and continuous room authority.
  authority: string;
}

export class ACPPlatformSessionManager {
  private readonly resumable = new Map<string, ResumeGrant>();
  private readonly managed = new Map<string, ManagedSession>();
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  private readonly starting = new Set<string>();
  // Includes startups and processes still closing their stdio, not just READY.
  private readonly reserved = new Map<string, string>();
  private readonly maxSessions: number;
  private readonly maxSessionsPerRoom: number;
  private readonly tracked = new Set<string>();
  private readonly stopping = new Set<string>();
  private readonly stopRequests = new Map<string, Promise<AgentSession>>();
  // A room-owner stop overrides an in-flight graceful session-owner stop.
  private readonly forcedStops = new Set<string>();
  private readonly workspaceRoot: string;
  private shuttingDown = false;

  constructor(
    private readonly store: InMemoryPlatformStore,
    private readonly options: ACPPlatformSessionManagerOptions = {}
  ) {
    this.workspaceRoot = resolve(
      options.workspaceRoot ?? process.env.UAP_WORKSPACE_ROOT ?? "./workspaces"
    );
    this.maxSessions = sessionLimit(options.maxSessions ?? process.env.UAP_ACP_MAX_SESSIONS, 12, "UAP_ACP_MAX_SESSIONS");
    this.maxSessionsPerRoom = sessionLimit(options.maxSessionsPerRoom ?? process.env.UAP_ACP_MAX_SESSIONS_PER_ROOM,
      Math.min(6, this.maxSessions), "UAP_ACP_MAX_SESSIONS_PER_ROOM");
    if (this.maxSessionsPerRoom > this.maxSessions) {
      throw new ValidationError("Per-room ACP session limit cannot exceed the total limit.");
    }
    store.observeRoomMemberRemoval(({affectedSessionIds})=>{
      for(const id of affectedSessionIds) {
        this.resumable.delete(id);
        const managed=this.managed.get(id);if(managed){managed.modelSelector=null;managed.modelAuthority=null;managed.planCounts=null;}
        this.cancelPermissionsForSession(id);
        const session=this.store.getSessionInternal(id);
        // Publish the stopping barrier synchronously with membership loss,
        // even before the HTTP cleanup begins or if a trusted store caller
        // later restores the role without going through the route.
        if (session && (session.status!==SessionStatus.STOPPED || this.managed.has(id) || this.reserved.has(id))) {
          this.stopping.add(id);
        }
      }
    });
  }

  /** Aggregate reservations only; not provider account readiness or
   * model limits. The HTTP entry point separately requires platform-owner
   * authority; this method verifies the requested room and workspace. */
  localCapacityForRoom(roomId: string, actorUserId: string) {
    const room=this.store.getRoom(roomId,actorUserId);
    this.store.requireWorkspaceRole(room.workspaceId,actorUserId,new Set(Object.values(WorkspaceRole)));
    const occupiedTotal=this.reserved.size;
    const occupiedRoom=Array.from(this.reserved.values()).filter(id=>id===room.roomId).length;
    return {
      source:"local-acp-reservations" as const,roomId:room.roomId,
      maxTotal:this.maxSessions,maxPerRoom:this.maxSessionsPerRoom,
      occupiedTotal,occupiedRoom,
      availableForRoom:this.shuttingDown?0:Math.max(0,Math.min(this.maxSessions-occupiedTotal,this.maxSessionsPerRoom-occupiedRoom)),
      shuttingDown:this.shuttingDown,
    };
  }

  private assertCapacity(roomId: string): void {
    if (this.reserved.size >= this.maxSessions) {
      throw new PlatformError("The local ACP session limit has been reached.", 429);
    }
    const inRoom = Array.from(this.reserved.values()).filter(id => id === roomId).length;
    if (inRoom >= this.maxSessionsPerRoom) {
      throw new PlatformError("The room ACP session limit has been reached.", 429);
    }
  }

  private profileForProvider(provider: string): ProviderCommand {
    if (typeof provider !== "string" || !provider.trim()) {
      throw new ValidationError("ACP sağlayıcısı seçilmedi. Codex, Claude, Gemini veya Antigravity seçin.");
    }
    const providerId = provider.trim().toLowerCase();
    const overrides = this.options.providerCommands;
    return overrides && Object.hasOwn(overrides, providerId)
      ? overrides[providerId] : getProviderCommand(providerId);
  }

  async startSession(params: {
    roomId: string;
    actorUserId: string;
    provider: string;
    label: string;
    workingDirectory?: string;
    resumeFromSessionId?: string;
  }): Promise<{
    session: AgentSession;
    acpSessionId: string;
    provider: string;
    workingDirectory: string;
    processId: number | null;
    simulated: false;
  }> {
    if (this.shuttingDown) throw new PlatformError("ACP manager is shutting down.", 503);
    const profile = this.profileForProvider(params.provider);
    const roomId = requiredText("room_id", params.roomId, 128);
    const actorUserId = requiredText("actor_user_id", params.actorUserId, 128);
    this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
    this.assertCapacity(roomId);
    let grant: ResumeGrant | undefined;
    if (params.resumeFromSessionId !== undefined) {
      const sourceId = requiredText("resume_from_session_id", params.resumeFromSessionId, 128);
      const source = this.store.getAgentSession(sourceId, actorUserId);
      if (source.ownerUserId !== actorUserId || source.roomId !== roomId ||
          source.provider !== profile.providerId) {
        throw new AccessDeniedError("ACP resume is restricted to its original session owner, provider and room.");
      }
      grant = this.resumable.get(sourceId);
      if (source.status !== SessionStatus.STOPPED || !grant || grant.expiresAt <= Date.now() ||
          this.reserved.has(sourceId) || this.stopping.has(sourceId) ||
          this.store.captureActionAuthorityRevision(source.roomId, source.ownerUserId, sourceId) !== grant.authority) {
        throw new ConflictError("ACP session is not eligible for resume.");
      }
      if (params.workingDirectory !== undefined) throw new ValidationError("ACP resume uses the original working directory.");
      // Consume before the first await, including ambiguous provider failures.
      this.resumable.delete(sourceId);
    }
    const session = this.store.createAgentSession(
      roomId,
      actorUserId,
      profile.providerId,
      params.label
    );

    return this.launchSession(session, profile, params.workingDirectory, grant);
  }

  /** Only a fresh, unstarted configuration may receive a new provider
   * session. Existing terminal IDs and arbitrary provider/path overrides
   * cannot be used to restart a previously authorized runtime. */
  async startExistingSession(sessionId: string, actorUserId: string): Promise<AgentSession> {
    if (this.shuttingDown) throw new PlatformError("ACP manager is shutting down.", 503);
    const actor = requiredText("actor_user_id", actorUserId, 128);
    const session = this.store.getAgentSession(sessionId, actor);
    this.store.requireRoomRole(session.roomId, actor, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
    if (session.status !== SessionStatus.CREATED || session.messagingEnabled ||
      this.tracked.has(session.sessionId) || this.starting.has(session.sessionId) ||
      this.reserved.has(session.sessionId) || this.stopping.has(session.sessionId)) {
      throw new ConflictError("Only an unstarted ACP configuration can be started.");
    }
    const profile = this.profileForProvider(session.provider);
    if (profile.providerId !== session.provider) throw new ValidationError("ACP provider configuration does not match.");
    this.assertCapacity(session.roomId);
    return (await this.launchSession(session, profile)).session;
  }

  private async launchSession(
    session: AgentSession, profile: ProviderCommand, requestedDirectory?: string, grant?: ResumeGrant,
  ): Promise<{
    session: AgentSession; acpSessionId: string; provider: string;
    workingDirectory: string; processId: number | null; simulated: false;
  }> {
    const {roomId, ownerUserId: actorUserId} = session;
    // This compare-and-transition is synchronous, including SQLite stores.
    // A concurrent start or move sees CONNECTING, never the old CREATED row.
    this.store.updateAgentSessionStatus(session.sessionId, actorUserId, SessionStatus.CONNECTING);
    const startupAuthority = this.store.captureActionAuthorityRevision(roomId, actorUserId, session.sessionId);

    this.tracked.add(session.sessionId);
    this.starting.add(session.sessionId);
    // Reserve synchronously before the first await, so concurrent starts count.
    this.reserved.set(session.sessionId, roomId);
    let client: AcpStdioClient | undefined;
    try {
      const workingDirectory = await this.resolveWorkingDirectory(
        roomId,
        requestedDirectory,
        grant?.workingDirectory
      );
      this.assertStartupAllowed(session, startupAuthority);
      if (process.platform === "win32") {
        const missingCommand = await windowsAbsoluteProviderMissing(profile);
        // No asynchronous operation may separate this authority fence from spawn.
        this.assertStartupAllowed(session, startupAuthority);
        if (missingCommand) throw new MissingWindowsProviderCommandError();
      }
      const child = spawnProvider(profile, workingDirectory);

      const managed: ManagedSession = {
        ownerUserId: actorUserId,
        provider: profile,
        client: null as unknown as AcpStdioClient,
        workingDirectory,
        processId: child.pid ?? null,
        acpSessionId: "",
        canLoadSession: false,
        workRecordKey: grant?.workRecordKey ?? randomUUID(),
        workRecordWasEnabled: grant?.workRecordWasEnabled ?? false,
        modelSelector:null,modelAuthority:null,planCounts:null,
        busy: false,
        promptAccepting: false,
        promptAuthority: null,
        promptRunId: null,
        clientRequestId: null,
        cancelRequested: false,
        responseText: "",
        eventSequence: 0,
        events: [],
      };
      client = new AcpStdioClient(child, {
        onUpdate: (acpSessionId, update) => this.recordUpdate(session.sessionId, acpSessionId, update),
        onPlanCounts:(acpSessionId,counts)=>this.recordPlanCounts(session.sessionId,acpSessionId,counts),
        onModelSelector:(acpSessionId,selector)=>this.recordModelSelector(session.sessionId,acpSessionId,selector),
        onPermissionRequest: (request) =>
          this.handlePermissionRequest(session.sessionId, request),
        onPromptSettled: () => {
          managed.promptAccepting = false;
          managed.planCounts=null;
          this.cancelPermissionsForSession(session.sessionId);
        },
        onExit: () => this.handleProcessExit(session.sessionId, actorUserId),
        onClose: () => {
          this.reserved.delete(session.sessionId);
          this.managed.delete(session.sessionId);
        },
      });
      managed.client = client;
      this.managed.set(session.sessionId, managed);

      const upstream = await client.initializeSession(
        workingDirectory,
        this.options.startupTimeoutMs ?? 30_000,
        grant?.acpSessionId,
        () => this.assertStartupAllowed(session, startupAuthority)
      );
      managed.acpSessionId = upstream.sessionId;
      managed.canLoadSession = upstream.canLoadSession;
      this.assertStartupAllowed(session, startupAuthority);
      const ready = this.store.updateAgentSessionStatus(
        session.sessionId,
        actorUserId,
        SessionStatus.READY
      );
      try{
        const initialModel=client.takeSetupModelSelector(managed.acpSessionId);
        const modelRoom=this.store.getRoom(roomId,actorUserId);
        this.store.requireWorkspaceRole(modelRoom.workspaceId,actorUserId,new Set([WorkspaceRole.OWNER]));
        managed.modelSelector=initialModel;
        managed.modelAuthority=this.store.captureActionAuthorityRevision(roomId,actorUserId,session.sessionId);
      }catch{managed.modelSelector=null;managed.modelAuthority=null;managed.planCounts=null;}

      return {
        session: ready,
        acpSessionId: managed.acpSessionId,
        provider: profile.providerId,
        workingDirectory,
        processId: managed.processId,
        simulated: false,
      };
    } catch (error) {
      this.cancelPermissionsForSession(session.sessionId);
      let stateWriteFailed = false;
      try {
        const current = this.store.getSessionInternal(session.sessionId);
        if (current?.status === SessionStatus.CONNECTING) {
          this.store.updateAgentSessionStatus(session.sessionId, actorUserId, SessionStatus.FAILED);
        }
      } catch { stateWriteFailed = true; }
      // A persistence failure cannot skip child cleanup. Retain the
      // reservation/barrier on uncertain cleanup; an explicit stop can retry.
      try { if (client) await client.stop(); }
      catch {
        this.stopping.add(session.sessionId);
        throw new PlatformError("ACP başlatma başarısız; sağlayıcı sürecinin kapanışı henüz doğrulanmadı.", 503);
      }
      this.managed.delete(session.sessionId);
      if (stateWriteFailed) {
        throw new PlatformError("ACP başlatma başarısız; oturum durumu güvenli biçimde kaydedilemedi.", 503);
      }
      if (error instanceof AccessDeniedError) {
        throw new AccessDeniedError("ACP başlatma yetkisi değişti; sağlayıcı bağlantısı kurulmadı.");
      }
      if (error instanceof ConflictError) {
        throw new ConflictError("ACP oturumu başlatma sırasında durduruldu veya oturum durumu değişti.");
      }
      if (error instanceof ValidationError) {
        throw new ValidationError("ACP çalışma alanı ayarı geçersiz veya izin verilen yerel çalışma alanının dışında.");
      }
      if (error instanceof NotFoundError) {
        throw new NotFoundError("ACP oturumu veya odası bulunamadı.");
      }
      // Spawn errors can contain executable/workspace paths and provider
      // failures can contain account or project details. Return only a
      // fixed Turkish category; stderr and raw error text stay undisclosed.
      throw new PlatformError(startupFailureMessage(profile.providerId, error), 503);
    } finally {
      this.starting.delete(session.sessionId);
      if (!client) this.reserved.delete(session.sessionId);
    }
  }

  private requireCurrentOperator(sessionId: string): AgentSession {
    const current = this.store.getSessionInternal(sessionId);
    if (!current) throw new NotFoundError("ACP session was not found.");
    this.store.requireRoomRole(current.roomId, current.ownerUserId, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
    return current;
  }
  private canOperate(sessionId: string): boolean {
    try { this.requireCurrentOperator(sessionId); return true; } catch { return false; }
  }
  private hasPromptAuthority(sessionId: string, managed: ManagedSession): boolean {
    const current = this.store.getSessionInternal(sessionId);
    return !!current && current.status === SessionStatus.BUSY &&
      this.store.captureActionAuthorityRevision(current.roomId, current.ownerUserId, sessionId) === managed.promptAuthority;
  }
  private assertStartupAllowed(session: AgentSession, authority: string): void {
    if (this.shuttingDown) throw new PlatformError("ACP manager is shutting down.", 503);
    const {sessionId, roomId, ownerUserId, provider} = session;
    const current = this.requireCurrentOperator(sessionId);
    if (this.stopping.has(sessionId) || current.status !== SessionStatus.CONNECTING) {
      throw new ConflictError("ACP session was stopped during startup.");
    }
    if (current.roomId !== roomId || current.ownerUserId !== ownerUserId || current.provider !== provider ||
      this.store.captureActionAuthorityRevision(roomId, ownerUserId, sessionId) !== authority) {
      throw new AccessDeniedError("ACP startup authorization changed.");
    }
  }

  /** Generic status changes must never impersonate a locally managed process. */
  async setSessionStatus(sessionId: string, actorUserId: string, status: SessionStatus): Promise<AgentSession> {
    const id = requiredText("session_id", sessionId, 128);
    if (this.stopping.has(id)) {
      if (status!==SessionStatus.STOPPED) throw new ConflictError("ACP session is stopping.");
      return this.stopSession(id,actorUserId);
    }
    if (!this.tracked.has(id)) return this.store.updateAgentSessionStatus(id, actorUserId, status);
    const current = this.store.getSessionInternal(id);
    if (!current) throw new NotFoundError("ACP session was not found.");
    if (current.ownerUserId !== actorUserId) {
      this.store.requireRoomRole(current.roomId, actorUserId, new Set([RoomRole.OWNER]));
      if (status !== SessionStatus.STOPPED) {
        throw new AccessDeniedError("Room owners may stop, but not impersonate, another session.");
      }
    }
    if (status !== SessionStatus.STOPPED) {
      throw new ConflictError("This ACP session lifecycle is managed by its provider process.");
    }
    return this.stopSession(id, actorUserId);
  }

  assertNotStopping(sessionId: string): void {
    if (this.stopping.has(sessionId)) throw new ConflictError("ACP session is stopping.");
  }

  async prompt(
    sessionId: string,
    actorUserId: string,
    text: string,
    clientRequestId?: string
  ): Promise<{
    session: AgentSession;
    acpSessionId: string;
    response: string;
    stopReason: string;
    promptRunId: string;
    cancelRequested: boolean;
    simulated: false;
  }> {
    if (this.shuttingDown) throw new PlatformError("ACP manager is shutting down.", 503);
    if (typeof text !== "string" || !text.trim()) {
      throw new ValidationError("prompt must not be empty");
    }
    if (text.length > 100_000) {
      throw new ValidationError("prompt must be at most 100000 characters");
    }
    if (clientRequestId !== undefined && (typeof clientRequestId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientRequestId))) {
      throw new ValidationError("client_request_id must be a UUID v4, when provided.");
    }
    const current = this.store.getAgentSession(sessionId, actorUserId);
    this.requireCurrentOperator(sessionId);
    this.assertNotStopping(sessionId);
    const managed = this.managed.get(sessionId);
    if (!managed) {
      throw new NotFoundError(
        `session '${sessionId}' has no live ACP process in this manager`
      );
    }
    if (managed.ownerUserId !== actorUserId) {
      throw new AccessDeniedError("ACP process is private to its session owner");
    }
    if (current.status !== SessionStatus.READY || managed.busy) {
      throw new ConflictError(`session '${sessionId}' is not ready to receive a prompt`);
    }

    // Only the authenticated session owner's setting applies, including approved
    // handoffs through this same path. No extra unsolicited provider turn.
    const recordEnabled = this.options.workRecordEnabled?.(actorUserId) === true;
    const instruction = recordEnabled ? workRecordInstruction(managed.workRecordKey) :
      managed.workRecordWasEnabled ? WORK_RECORD_DISABLED : "";
    const providerText = instruction ? instruction + "\n\nUser task:\n" + text.trim() : text.trim();
    const promptRunId = randomUUID();
    this.store.updateAgentSessionStatus(sessionId, actorUserId, SessionStatus.BUSY);
    managed.planCounts=null;
    managed.busy = true;
    managed.promptAccepting = true;
    managed.promptAuthority = this.store.captureActionAuthorityRevision(current.roomId, current.ownerUserId, sessionId);
    managed.promptRunId = promptRunId;
    managed.clientRequestId = clientRequestId ?? null;
    managed.cancelRequested = false;
    managed.responseText = "";
    try {
      // Once enabled guidance may have reached the provider, retain the
      // state until a successful disabled reminder (including ambiguous errors).
      if (recordEnabled) managed.workRecordWasEnabled = true;
      const result = await managed.client.prompt(
        managed.acpSessionId,
        providerText,
        this.options.promptTimeoutMs ?? 10 * 60 * 1000
      );
      this.assertNotStopping(sessionId);
      this.requireCurrentOperator(sessionId);
      if (!this.hasPromptAuthority(sessionId, managed)) {
        throw new AccessDeniedError("ACP prompt authorization changed before completion.");
      }
      if (this.managed.get(sessionId) !== managed ||
        this.store.getSessionInternal(sessionId)?.status !== SessionStatus.BUSY) {
        throw new ConflictError("ACP session ended before the prompt completed.");
      }
      const ready = this.store.updateAgentSessionStatus(
        sessionId,
        actorUserId,
        SessionStatus.READY
      );
      if (!recordEnabled && instruction && !managed.cancelRequested && result.stopReason === "end_turn")
        managed.workRecordWasEnabled = false;
      return {
        session: ready,
        acpSessionId: managed.acpSessionId,
        response: managed.responseText,
        stopReason: result.stopReason,
        promptRunId,
        cancelRequested: managed.cancelRequested,
        simulated: false,
      };
    } catch (error) {
      managed.promptAccepting = false;
      managed.planCounts=null;
      managed.promptAuthority = null;
      this.cancelPermissionsForSession(sessionId);
      let stateWriteFailed = false;
      try {
        const latest = this.store.getSessionInternal(sessionId);
        if (!this.stopping.has(sessionId) && latest && latest.status === SessionStatus.BUSY) {
          this.store.updateAgentSessionStatus(sessionId, actorUserId, SessionStatus.FAILED);
        }
      } catch {
        // A failed persistence write must not skip provider shutdown or
        // reopen a stale READY/BUSY record. Explicit stop can reconcile it.
        stateWriteFailed = true;
        this.stopping.add(sessionId);
      }
      try {
        await managed.client.stop(managed.acpSessionId);
      } catch {
        this.stopping.add(sessionId);
        throw new PlatformError("ACP prompt failed: provider shutdown could not be verified; retry stopping the session.", 503);
      }
      this.managed.delete(sessionId);
      if (stateWriteFailed) {
        throw new PlatformError("ACP prompt failed: provider stopped, but the session state could not be saved; explicitly stop the session before retrying.", 503);
      }
      throw new PlatformError(promptFailureMessage(error), 502);
    } finally {
      managed.promptAccepting = false;
      managed.planCounts=null;
      managed.promptAuthority = null;
      this.cancelPermissionsForSession(sessionId);
      managed.busy = false;
      managed.promptRunId = null;
      managed.clientRequestId = null;
      managed.cancelRequested = false;
    }
  }

  /** Active prompt ID prevents a retried cancellation from cancelling a later turn. */
  activePrompt(sessionId: string, actorUserId: string): { promptRunId: string; cancelRequested: boolean; clientRequestId: string | null } | null {
    this.store.getAgentSession(sessionId, actorUserId);
    this.requireCurrentOperator(sessionId);
    const managed = this.managed.get(sessionId);
    if (!managed?.busy || !managed.promptRunId || this.stopping.has(sessionId)) return null;
    return { promptRunId: managed.promptRunId, cancelRequested: managed.cancelRequested, clientRequestId: managed.clientRequestId };
  }

  cancelPrompt(sessionId: string, actorUserId: string, promptRunId: string): { promptRunId: string; cancelRequested: true; verifiedCancelled: false } {
    const run = this.activePrompt(sessionId, actorUserId);
    const id = requiredText("prompt_run_id", promptRunId, 128);
    if (!run || run.promptRunId !== id) throw new ConflictError("No matching active ACP prompt.");
    const managed = this.managed.get(sessionId)!;
    if (!managed.cancelRequested) {
      if (!managed.client.cancel(managed.acpSessionId)) throw new PlatformError("ACP cancellation could not be queued.", 503);
      managed.cancelRequested = true;
      managed.planCounts=null;
      this.cancelPermissionsForSession(sessionId);
    }
    return { promptRunId: id, cancelRequested: true, verifiedCancelled: false };
  }

  async stopSession(
    sessionId: string,
    actorUserId: string,
    options: { permanent?: boolean } = {},
  ): Promise<AgentSession> {
    const id = requiredText("session_id", sessionId, 128);
    const current = this.store.getSessionInternal(id);
    if (!current) throw new NotFoundError("ACP session was not found.");
    const requestedByOwner = current.ownerUserId === actorUserId;
    if (!requestedByOwner) {
      this.store.requireRoomRole(current.roomId, actorUserId, new Set([RoomRole.OWNER]));
    }
    if (!requestedByOwner || options.permanent === true) {
      // Revocation also applies to an already-stopped resumable session,
      // or to one whose owner's graceful stop is still in flight. Permanent
      // owner stops use the same fence and never mint a new resume grant.
      this.resumable.delete(id);
      this.forcedStops.add(id);
    }
    const ongoing = this.stopRequests.get(id);
    if (ongoing) return ongoing;
    // A pre-existing stop fence indicates an earlier uncertain shutdown or
    // authority withdrawal. Its retry is cleanup only, even if the session
    // owner now retries a previous room-owner-forced stop.
    const eligibleOwnerStop = requestedByOwner && options.permanent !== true && !this.stopping.has(id);
    this.stopping.add(id);
    const task = this.stopAuthorized(id, current, eligibleOwnerStop);
    this.stopRequests.set(id, task);
    try {
      const stopped = await task;
      this.stopping.delete(id);
      return stopped;
    } finally {
      // On process cleanup failure, leave the stopping barrier active; a later
      // explicit stop may retry cleanup, but prompts and new tool use stay blocked.
      this.stopRequests.delete(id);
      this.forcedStops.delete(id);
    }
  }

  private async stopAuthorized(sessionId: string, current: AgentSession, eligibleOwnerStop: boolean): Promise<AgentSession> {
    // The synchronous stop fence is already set. Close the permission
    // window before attempting any storage operation that may fail.
    const managed = this.managed.get(sessionId);
    if (managed) {
      managed.promptAccepting = false;
      managed.promptAuthority = null;
      managed.modelSelector=null;managed.modelAuthority=null;managed.planCounts=null;
    }
    this.cancelPermissionsForSession(sessionId);
    let messagingWriteFailed = false;
    try {
      if (current.messagingEnabled) this.store.setAgentMessaging(sessionId, current.ownerUserId, false);
    } catch {
      // Do not let a persistence outage strand the running provider. The
      // terminal STOPPED write below also clears consent if it succeeds.
      // Uncertain consent continuity must never generate a resume grant.
      messagingWriteFailed = true;
      this.resumable.delete(sessionId);
    }

    let resumeCandidate: Omit<ResumeGrant, "authority"> | undefined;
    if (managed) {
      const canResume = !messagingWriteFailed && eligibleOwnerStop && managed.canLoadSession && !managed.busy &&
        current.status === SessionStatus.READY && !this.shuttingDown && this.canOperate(sessionId);
      let stopAuthority: string | undefined;
      // Optional resume bookkeeping cannot make required process cleanup fail.
      if (canResume) {
        try { stopAuthority = this.store.captureActionAuthorityRevision(current.roomId, current.ownerUserId, sessionId); }
        catch { /* Cannot verify resume authority. */ }
      }
      try {
        await managed.client.stop(managed.acpSessionId);
      } catch (error) {
        this.resumable.delete(sessionId);
        // Keep the managed client/reservation and stop fence on uncertain
        // closure. The close listener releases capacity only after it ends.
        throw new PlatformError("ACP provider shutdown could not be verified; retry stopping the session.",
          error instanceof PlatformError && error.statusCode === 504 ? 504 : 503);
      }
      try {
        if (stopAuthority !== undefined && !this.shuttingDown && this.canOperate(sessionId) &&
          this.store.captureActionAuthorityRevision(current.roomId, current.ownerUserId, sessionId) === stopAuthority) {
          // Stage the grant until the terminal status has actually committed.
          resumeCandidate = {
            acpSessionId: managed.acpSessionId,
            workingDirectory: managed.workingDirectory,
            expiresAt: Date.now() + 30 * 60_000,
            workRecordKey: managed.workRecordKey,
            workRecordWasEnabled: managed.workRecordWasEnabled,
          };
        }
      } catch { /* Cannot verify resume continuity. */ }
      this.managed.delete(sessionId);
    }

    // For a start still resolving its cwd, STOPPED also prevents later spawn.
    // On confirmed closure, reconcile the authoritative record even if the
    // earlier independent consent write failed. Never report success while
    // the terminal state or disabled messaging cannot be confirmed.
    let stopped: AgentSession;
    try {
      const latest = this.store.getSessionInternal(sessionId);
      if (!latest) throw new NotFoundError("ACP session was not found.");
      stopped = latest.status === SessionStatus.STOPPED ? latest :
        this.store.updateAgentSessionStatus(sessionId, current.ownerUserId, SessionStatus.STOPPED);
      if (stopped.status !== SessionStatus.STOPPED || stopped.messagingEnabled) {
        throw new Error("ACP terminal state was not confirmed.");
      }
    } catch {
      this.resumable.delete(sessionId);
      // stopSession deliberately retains its barrier when this throws.
      throw new PlatformError("ACP provider stopped, but the terminal state could not be saved; explicitly retry stopping the session.", 503);
    }
    // Reconciliation supersedes a failed intermediate consent write. We
    // still refuse an old resume grant when that earlier continuity was
    // uncertain, or when the room owner vetoed the stop.
    if (resumeCandidate && !this.forcedStops.has(sessionId) && !this.shuttingDown && this.canOperate(sessionId)) {
      try {
        this.resumable.set(sessionId, {
          ...resumeCandidate,
          authority: this.store.captureActionAuthorityRevision(stopped.roomId, stopped.ownerUserId, sessionId),
        });
        if (this.resumable.size > 256) {
          const oldest = this.resumable.keys().next();
          if (!oldest.done) this.resumable.delete(oldest.value);
        }
      } catch { this.resumable.delete(sessionId); }
    }
    return stopped;
  }

  async stopAll(): Promise<void> {
    this.shuttingDown = true;
    this.resumable.clear();
    const ids = new Set([...this.starting, ...this.managed.keys(), ...this.stopping]);
    const outcomes = await Promise.allSettled(Array.from(ids, id => {
      const session = this.store.getSessionInternal(id);
      return session ? this.stopSession(id, session.ownerUserId) : Promise.resolve();
    }));
    const failures = outcomes.filter((outcome) => outcome.status === "rejected");
    if (failures.length > 0) {
      throw new Error(`Failed to close ${failures.length} ACP session(s).`);
    }
  }

  canResume(session: AgentSession, actorUserId: string): boolean {
    const grant = this.resumable.get(session.sessionId);
    return session.ownerUserId === actorUserId && session.status === SessionStatus.STOPPED &&
      !!grant && grant.expiresAt > Date.now() && !this.reserved.has(session.sessionId) &&
      !this.stopping.has(session.sessionId) && this.canOperate(session.sessionId) &&
      this.store.captureActionAuthorityRevision(session.roomId, session.ownerUserId, session.sessionId) === grant.authority;
  }

  managedSessionIds(actorUserId: string): string[] {
    return Array.from(this.managed.entries())
      .filter(([, entry]) => entry.ownerUserId === actorUserId)
      .map(([id]) => id)
      .sort();
  }

  listSessionEvents(
    sessionId: string,
    requestedBy: string,
    sinceSequence = 0
  ): SessionEvent[] {
    this.store.getAgentSession(sessionId, requestedBy);
    if (!Number.isInteger(sinceSequence) || sinceSequence < 0) {
      throw new ValidationError("since_sequence must be a non-negative integer");
    }
    const managed = this.managed.get(sessionId);
    if (!managed || !this.canOperate(sessionId) ||
      (managed.busy && !this.hasPromptAuthority(sessionId, managed))) return [];
    return managed.events
      .filter((event) => event.sequence > sinceSequence)
      .map((event) => ({
        ...event,
        update: JSON.parse(JSON.stringify(event.update)),
      }));
  }

  listPendingPermissions(sessionId: string, requestedBy: string): PermissionRequest[] {
    this.store.getAgentSession(sessionId, requestedBy);
    const managed = this.managed.get(sessionId);
    if (!managed || !managed.promptAccepting || managed.cancelRequested ||
      !this.canOperate(sessionId) || !this.hasPromptAuthority(sessionId, managed)) return [];
    return Array.from(this.pendingPermissions.values())
      .filter((item) => item.sessionId === sessionId && item.ownerUserId === requestedBy)
      .map((item) => ({
        permissionId: item.permissionId,
        sessionId: item.sessionId,
        toolCall: JSON.parse(JSON.stringify(item.toolCall)),
        options: item.options.map((option) => ({ ...option })),
        createdAt: item.createdAt,
      }));
  }

  resolvePermissionRequest(
    sessionId: string,
    actorUserId: string,
    permissionId: string,
    optionId: string | null
  ): { resolved: boolean } {
    this.store.getAgentSession(sessionId, actorUserId);
    const pending = this.pendingPermissions.get(permissionId);
    if (!pending || pending.sessionId !== sessionId) {
      throw new NotFoundError("pending ACP permission request was not found");
    }
    if (pending.ownerUserId !== actorUserId) {
      throw new AccessDeniedError("only the session owner may decide this permission request");
    }
    if (optionId === null) {
      this.finishPermission(pending, { outcome: "cancelled" });
      return { resolved: true };
    }
    const managed = this.managed.get(sessionId);
    if (!managed || !managed.promptAccepting || managed.promptRunId !== pending.promptRunId ||
      managed.cancelRequested || !this.hasPromptAuthority(sessionId, managed) || !this.canOperate(sessionId)) {
      this.finishPermission(pending, { outcome: "cancelled" });
      throw new AccessDeniedError("Current prompt authorization no longer allows ACP permission decisions.");
    }
    this.assertNotStopping(sessionId);
    const option = pending.options.find((item) => item.optionId === optionId);
    if (!option) {
      throw new ValidationError("option_id is not an available one-time permission option");
    }
    this.finishPermission(pending, {
      outcome: "selected",
      optionId: option.optionId,
    });
    return { resolved: true };
  }

  private async resolveWorkingDirectory(
    roomId: string,
    requestedPath?: string,
    resumeDirectory?: string
  ): Promise<string> {
    await mkdir(this.workspaceRoot, { recursive: true });
    const root = await realpath(this.workspaceRoot);
    if (resumeDirectory !== undefined) {
      const actual = await realpath(resumeDirectory);
      if (actual !== resumeDirectory || !isPathInside(root, actual)) {
        throw new ValidationError("ACP resume working directory changed.");
      }
      return actual;
    }

    let target: string;
    if (requestedPath === undefined || requestedPath === "") {
      target = join(root, defaultRoomDirectoryName(roomId));
    } else {
      if (
        typeof requestedPath !== "string" ||
        !requestedPath.trim() ||
        requestedPath.length > 240 ||
        requestedPath.includes("\0") ||
        isAbsolute(requestedPath) ||
        /^[a-zA-Z]:[\\/]/.test(requestedPath) ||
        requestedPath.startsWith("\\\\") ||
        requestedPath.split(/[\\/]/).includes("..")
      ) {
        throw new ValidationError(
          "working_directory must be a relative path inside UAP_WORKSPACE_ROOT"
        );
      }
      target = resolve(root, requestedPath);
    }

    if (!isPathInside(root, target)) {
      throw new ValidationError("working_directory escapes the configured workspace root");
    }
    return mkdirInside(root, target);
  }

  private handleProcessExit(sessionId: string, ownerUserId: string): void {
    const managed=this.managed.get(sessionId);if(!managed)return;
    managed.modelSelector=null;managed.modelAuthority=null;managed.planCounts=null;
    // Keep the client and capacity reservation until the actual close event,
    // even if the process has exited but a descendant still holds its stdio.
    if (this.stopping.has(sessionId)) return;
    this.cancelPermissionsForSession(sessionId);
    const current = this.store.getSessionInternal(sessionId);
    if (
      current &&
      (current.status === SessionStatus.CONNECTING ||
        current.status === SessionStatus.READY ||
        current.status === SessionStatus.BUSY)
    ) {
      try { this.store.updateAgentSessionStatus(sessionId, ownerUserId, SessionStatus.FAILED); }
      catch {
        // Child-process listeners must never throw into the host. Block
        // use until an explicit stop can reconcile the persisted state.
        this.stopping.add(sessionId);
      }
    }
  }

  private currentModelScope(sessionId:string,managed:ManagedSession):boolean{
    try{
      const session=this.requireCurrentOperator(sessionId);
      const room=this.store.getRoom(session.roomId,session.ownerUserId);
      this.store.requireWorkspaceRole(room.workspaceId,session.ownerUserId,new Set([WorkspaceRole.OWNER]));
      const valid=!!managed.modelAuthority&&this.managed.get(sessionId)===managed&&!this.shuttingDown&&!this.stopping.has(sessionId)&&
        session.ownerUserId===managed.ownerUserId&&(session.status===SessionStatus.READY||session.status===SessionStatus.BUSY)&&
        this.store.captureActionAuthorityRevision(session.roomId,session.ownerUserId,sessionId)===managed.modelAuthority;
      if(valid)return true;
    }catch{}
    managed.modelSelector=null;managed.modelAuthority=null;managed.planCounts=null;
    return false;
  }
  private currentPlanScope(sessionId:string,managed:ManagedSession):boolean{
    return this.currentModelScope(sessionId,managed)&&managed.busy&&managed.promptAccepting&&
      !managed.cancelRequested&&this.hasPromptAuthority(sessionId,managed);
  }
  private recordPlanCounts(sessionId:string,upstreamId:string,counts:AcpPlanCounts|null):void{
    const managed=this.managed.get(sessionId);
    if(!managed||!managed.acpSessionId||managed.acpSessionId!==upstreamId)return;
    managed.planCounts=this.currentPlanScope(sessionId,managed)?counts:null;
  }
  /** Session-scoped provider report, not attributable to a particular prompt. */
  planCounts(sessionId:string,actorUserId:string):AcpPlanCounts|null{
    const session=this.store.getAgentSession(sessionId,actorUserId);
    this.requireCurrentOperator(sessionId);
    const room=this.store.getRoom(session.roomId,actorUserId);
    this.store.requireWorkspaceRole(room.workspaceId,actorUserId,new Set([WorkspaceRole.OWNER]));
    const managed=this.managed.get(sessionId);
    if(!managed||managed.ownerUserId!==actorUserId)return null;
    if(!this.currentPlanScope(sessionId,managed)){managed.planCounts=null;return null;}
    return managed.planCounts?{...managed.planCounts}:null;
  }
  private recordModelSelector(sessionId:string,upstreamId:string,selector:string|null):void{
    const managed=this.managed.get(sessionId);
    if(!managed||managed.acpSessionId!==upstreamId||!this.currentModelScope(sessionId,managed))return;
    // A stale prompt authorization may not publish a new selector. Unknown
    // is safer than keeping an old value after an ambiguous update.
    if(managed.busy&&(!managed.promptAccepting||!this.hasPromptAuthority(sessionId,managed))){managed.modelSelector=null;return;}
    managed.modelSelector=selector;
  }
  /** Owner-private current provider selector, never a model inference proof. */
  modelSelector(sessionId:string,actorUserId:string):string|null{
    const session=this.store.getAgentSession(sessionId,actorUserId);
    this.requireCurrentOperator(sessionId);
    const room=this.store.getRoom(session.roomId,actorUserId);
    this.store.requireWorkspaceRole(room.workspaceId,actorUserId,new Set([WorkspaceRole.OWNER]));
    const managed=this.managed.get(sessionId);
    return managed&&this.currentModelScope(sessionId,managed)?managed.modelSelector:null;
  }

  private recordUpdate(sessionId: string, acpSessionId: string, update: Record<string, unknown>): void {
    const managed = this.managed.get(sessionId);
    // A provider-provided update is not evidence that it belongs to this session.
    // Discard mismatched or pre-initialization events rather than attributing them.
    if (!managed || this.stopping.has(sessionId) || !this.canOperate(sessionId) ||
      !managed.acpSessionId || managed.acpSessionId !== acpSessionId ||
      (managed.busy && (!managed.promptAccepting || !this.hasPromptAuthority(sessionId, managed)))) return;
    if (
      update.sessionUpdate === "agent_message_chunk" &&
      isRecord(update.content) &&
      update.content.type === "text"
    ) {
      managed.responseText = (
        managed.responseText + safeString(update.content.text, 100_000)
      ).slice(0, 100_000);
    }
    // The per-line protocol bound alone would retain as much as 200MB
    // per session. Never retain megabyte updates in the event history.
    const eventUpdate = boundedEventUpdate(update);
    managed.eventSequence += 1;
    managed.events.push({
      sequence: managed.eventSequence,
      occurredAt: new Date().toISOString(),
      update: eventUpdate,
    });
    if (managed.events.length > 200) managed.events.shift();
  }

  private async handlePermissionRequest(
    sessionId: string,
    params: Record<string, unknown>
  ): Promise<{ outcome: PermissionOutcome }> {
    const managed = this.managed.get(sessionId);
    if (
      !managed || !managed.busy || !managed.promptAccepting || !managed.promptRunId ||
      !this.hasPromptAuthority(sessionId, managed) || managed.cancelRequested || this.stopping.has(sessionId) || !this.canOperate(sessionId) ||
      !managed.acpSessionId || typeof params.sessionId !== "string" ||
      params.sessionId !== managed.acpSessionId
    ) {
      return { outcome: { outcome: "cancelled" } };
    }

    // IDs are opaque protocol tokens, not display labels. Never truncate
    // them, and reject duplicate IDs even when one choice is persistent.
    const rawOptions = Array.isArray(params.options) ? params.options : [];
    if (rawOptions.length === 0 || rawOptions.length > MAX_PERMISSION_OPTIONS ||
      Array.from(this.pendingPermissions.values()).filter(p => p.sessionId === sessionId).length >= MAX_PENDING_PERMISSIONS_PER_SESSION) {
      return { outcome: { outcome: "cancelled" } };
    }
    const ids = new Set<string>();
    const options: PermissionOption[] = [];
    for (const item of rawOptions) {
      if (!isRecord(item) || typeof item.optionId !== "string" || item.optionId.length > 128 ||
        !item.optionId.trim() || typeof item.name !== "string" || item.name.length > 200 ||
        typeof item.kind !== "string" || ids.has(item.optionId)) {
        return { outcome: { outcome: "cancelled" } };
      }
      ids.add(item.optionId);
      if (item.kind === "allow_once" || item.kind === "reject_once") {
        options.push({ optionId: item.optionId, name: item.name, kind: item.kind });
      }
    }
    if (options.length === 0) return { outcome: { outcome: "cancelled" } };

    const rawToolCall = isRecord(params.toolCall) ? params.toolCall : {};
    const permissionId = randomUUID();
    const permission = {
      permissionId,
      sessionId,
      toolCall: {
        toolCallId: safeString(rawToolCall.toolCallId, 128),
        title: safeString(rawToolCall.title, 500),
        name: safeString(rawToolCall.name, 128),
        kind: safeString(rawToolCall.kind, 64),
        status: safeString(rawToolCall.status, 64),
        rawInput: boundedJsonValue(rawToolCall.rawInput ?? null),
        ...boundedLocations(rawToolCall.locations),
      },
      options,
      createdAt: new Date().toISOString(),
    };

    return await new Promise((resolvePermission) => {
      const timer = setTimeout(() => {
        this.pendingPermissions.delete(permissionId);
        resolvePermission({ outcome: { outcome: "cancelled" } });
      }, this.options.permissionTimeoutMs ?? 120_000);
      this.pendingPermissions.set(permissionId, {
        ...permission,
        ownerUserId: managed.ownerUserId,
        promptRunId: managed.promptRunId!,
        resolve: resolvePermission,
        timer,
      });
    });
  }

  private finishPermission(
    pending: PendingPermission,
    outcome: PermissionOutcome
  ): void {
    clearTimeout(pending.timer);
    this.pendingPermissions.delete(pending.permissionId);
    pending.resolve({ outcome });
  }

  private cancelPermissionsForSession(sessionId: string): void {
    for (const pending of this.pendingPermissions.values()) {
      if (pending.sessionId === sessionId) {
        this.finishPermission(pending, { outcome: "cancelled" });
      }
    }
  }
}
