/**
 * Read-only Chromium browser observer over the local Chrome DevTools Protocol.
 *
 * This deliberately uses only read commands: page metadata, the accessibility
 * tree, viewport metrics, and element box models. observe() never evaluates page
 * JavaScript, reads form values, reads cookies/storage, or captures screenshots.
 * A separate opt-in host-owned visual session performs bounded screenshot
 * capture only after structural evidence and explicit authorization checks.
 *
 * CDP is an optional Chromium-specific integration, not a stable cross-browser
 * API. The debug endpoint is restricted to loopback and must never be exposed
 * to a LAN or the public internet.
 */

import { createHash, randomUUID } from "node:crypto";
import {
  CoordinateFrame,
  CoordinateOrigin,
  CoordinateSpace,
  CoordinateUnit,
  AxisDirection,
  type Rect,
} from "../environment/coordinates.js";
import {
  EvidenceSource,
  type AdapterDescriptor,
  type ElementSnapshot,
  type EnvironmentObservation,
  type EnvironmentEvent,
  type ObservationRequest,
  type ReadOnlyEnvironmentAdapter,
} from "../environment/models.js";
import { NotFoundError, PlatformError, ValidationError } from "../platform/models.js";
import { VisualFallbackSession, type VisualStructuralEvidence, type VisualPixelSample } from "../environment/visual-fallback.js";

export interface ChromiumVisualFallbackOptions {
  readonly ownerId:string;
  readonly environmentId:string;
  /** Host authorization, not an HTTP request field. */
  readonly authorize:(actor:string,environmentId:string)=>boolean;
  /** Explicitly configured trusted PNG decoder; no dependency or network lookup. */
  readonly decodePng:(bytes:Uint8Array)=>{width:number;height:number;rgba:Uint8Array};
}

interface CdpSocket {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

type SocketFactory = (url: string) => CdpSocket;
type Fetcher = (input: string | URL, init?: RequestInit) => Promise<Response>;

interface CdpTarget {
  readonly id: string;
  readonly type: string;
  readonly title?: string;
  readonly origin: string;
  readonly webSocketDebuggerUrl: string;
}

export interface BrowserTargetSummary {
  readonly environmentId: string;
  readonly pageOrigin: string;
}

export interface ChromiumCdpBrowserAdapterOptions {
  readonly endpoint?: string;
  readonly fetcher?: Fetcher;
  readonly socketFactory?: SocketFactory;
  readonly commandTimeoutMs?: number;
}

interface PendingCommand {
  readonly resolve: (result: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

interface CdpMessage {
  readonly method?: string;
  readonly id?: number;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message?: string };
}

interface AccessibilityProperty {
  readonly name?: string;
  readonly value?: { readonly value?: unknown };
}

interface AccessibilityNode {
  readonly nodeId?: string;
  readonly childIds?: unknown;
  readonly backendDOMNodeId?: number;
  readonly ignored?: boolean;
  readonly role?: { readonly value?: unknown };
  readonly name?: { readonly value?: unknown };
  readonly properties?: AccessibilityProperty[];
}

const MAX_TARGETS_RESPONSE_BYTES = 1_000_000;
const TARGET_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_AX_NODES = 5_000;
const MAX_INTERACTIVE_ELEMENTS = 120;
const MAX_GEOMETRY_TARGETS = 64;
const MAX_LABEL_LENGTH = 160;
const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "slider",
  "spinbutton",
  "switch",
  "treeitem",
]);
const SAFE_STATE_PROPERTIES = new Set([
  "checked",
  "disabled",
  "expanded",
  "focusable",
  "focused",
  "invalid",
  "pressed",
  "required",
  "selected",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

function parseEndpoint(value: string): URL {
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    throw new PlatformError("UAP_CHROME_CDP_URL must be a valid loopback HTTP URL.", 503);
  }
  if (
    endpoint.protocol !== "http:" ||
    !isLoopbackHost(endpoint.hostname) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    (endpoint.pathname !== "/" && endpoint.pathname !== "")
  ) {
    throw new PlatformError(
      "Chrome DevTools endpoint must be a plain HTTP URL bound to a loopback address (127.0.0.1 or [::1]).",
      503
    );
  }
  return endpoint;
}

function parseTarget(value: unknown, endpoint: URL): CdpTarget | null {
  if (!isRecord(value)) return null;
  if (
    value.type !== "page" ||
    typeof value.id !== "string" ||
    !TARGET_ID.test(value.id) ||
    typeof value.url !== "string" ||
    typeof value.webSocketDebuggerUrl !== "string"
  ) {
    return null;
  }

  let pageUrl: URL;
  let socketUrl: URL;
  try {
    pageUrl = new URL(value.url);
    socketUrl = new URL(value.webSocketDebuggerUrl);
  } catch {
    return null;
  }

  if (pageUrl.protocol !== "http:" && pageUrl.protocol !== "https:") return null;
  // A same-port loopback socket is not necessarily the same local listener
  // or selected browser target. Require the exact canonical page endpoint;
  // this also excludes browser-level sockets, credentials, query and hash.
  const expectedSocket = new URL("/devtools/page/" + value.id, endpoint);
  expectedSocket.protocol = "ws:";
  if (socketUrl.href !== expectedSocket.href) return null;

  return {
    id: value.id,
    type: "page",
    origin: pageUrl.origin,
    webSocketDebuggerUrl: socketUrl.toString(),
    ...(typeof value.title === "string" ? { title: value.title } : {}),
  };
}

/** Do not materialize an unbounded local CDP target list before checking its
 * size. Count UTF-8 bytes as they arrive and cancel the body immediately on
 * failure; neither the raw body nor a parser error is exposed to the caller. */
async function readTargetListBody(response: Response, signal: AbortSignal): Promise<string> {
  if (!response.body) throw new PlatformError("Chrome DevTools returned an invalid target list.", 502);
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let body = "";
  let bytes = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      if (signal.aborted) throw new PlatformError("Chrome DevTools target listing timed out.", 504);
      const { done, value } = await reader.read();
      if (signal.aborted) throw new PlatformError("Chrome DevTools target listing timed out.", 504);
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_TARGETS_RESPONSE_BYTES) {
        throw new PlatformError("Chrome DevTools target listing exceeded the response-size limit.", 502);
      }
      body += decoder.decode(value, { stream: true });
    }
    return body + decoder.decode();
  } catch (error) {
    cancel();
    if (error instanceof PlatformError) throw error;
    if (signal.aborted) throw new PlatformError("Chrome DevTools target listing timed out.", 504);
    throw new PlatformError("Chrome DevTools returned an invalid target-list body.", 502);
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

/** Read only the top-frame navigation identity; never return raw URL or loader ID. */
function documentBoundary(result: Record<string, unknown>): { identity: string; origin: string } {
  const tree = result.frameTree;
  const frame = isRecord(tree) ? tree.frame : undefined;
  if (!isRecord(frame) || typeof frame.id !== "string" || typeof frame.loaderId !== "string" ||
      !frame.id || !frame.loaderId || frame.id.length > 512 || frame.loaderId.length > 512 ||
      typeof frame.url !== "string" || frame.url.length > 16_384) {
    throw new PlatformError("Chrome did not provide a valid document identity.", 502);
  }
  let url: URL;
  try { url = new URL(frame.url); } catch { throw new PlatformError("Chrome document URL is invalid.", 502); }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new PlatformError("The selected Chrome document is no longer an HTTP(S) page.", 409);
  }
  return { identity: createHash("sha256").update(JSON.stringify([frame.id, frame.loaderId])).digest("hex"), origin: url.origin };
}

function structuralViewport(layout: Record<string, unknown>) {
  const kind = isRecord(layout.cssVisualViewport) ? "cssVisualViewport" : "cssLayoutViewport";
  const viewport = layout[kind];
  if (!isRecord(viewport)) throw new PlatformError("Chrome returned no CSS viewport.", 502);
  const { clientWidth: width, clientHeight: height, pageX, pageY } = viewport;
  const scale = kind === "cssVisualViewport" ? viewport.scale : undefined;
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0 ||
      typeof height !== "number" || !Number.isFinite(height) || height <= 0 ||
      typeof pageX !== "number" || !Number.isFinite(pageX) ||
      typeof pageY !== "number" || !Number.isFinite(pageY) ||
      (scale !== undefined && (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0))) {
    throw new PlatformError("Chrome returned invalid CSS viewport geometry.", 502);
  }
  return { kind, width, height, pageX, pageY, scale };
}

function visualViewport(layout:Record<string,unknown>): {width:number;height:number;x:number;y:number;scale:number} {
  const v=layout.cssVisualViewport;
  if(!isRecord(v))throw new ValidationError("Chrome visual viewport unavailable");
  const {clientWidth:width,clientHeight:height,pageX:x,pageY:y,scale}=v;
  if([width,height,x,y,scale].some(v=>typeof v!=="number"||!Number.isFinite(v))||
     (width as number)<8||(height as number)<8||(width as number)>4096||(height as number)>4096||
     (width as number)*(height as number)>8_388_608||(scale as number)<=0)throw new ValidationError("Chrome visual viewport outside capture bounds");
  return {width:width as number,height:height as number,x:x as number,y:y as number,scale:scale as number};
}
function viewportIdentity(viewport:ReturnType<typeof visualViewport>):string { return createHash("sha256").update(JSON.stringify(viewport)).digest("hex"); }
function boundedPng(data:unknown):{bytes:Uint8Array;width:number;height:number}{
  if(typeof data!=="string"||data.length>1_800_000||data.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))throw new ValidationError("Invalid or oversized CDP screenshot");
  const bytes=Buffer.from(data,"base64");
  if(bytes.length<33||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||
     bytes.readUInt32BE(8)!==13||bytes.toString("ascii",12,16)!=="IHDR")throw new ValidationError("Invalid CDP PNG header");
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  if(width<8||height<8||width>4096||height>4096||width*height>8_388_608)throw new ValidationError("CDP PNG dimensions exceed visual bounds");
  return {bytes,width,height};
}
function propertyMap(node: AccessibilityNode): Map<string, unknown> {
  const result = new Map<string, unknown>();
  for (const property of Array.isArray(node.properties) ? node.properties : []) {
    if (property && typeof property.name === "string") {
      // Conflicting or repeated AX properties are ambiguous; never allow
      // a later duplicate to overwrite evidence or create a reported state.
      result.set(property.name, result.has(property.name) ? undefined : property.value?.value);
    }
  }
  return result;
}

function normalizeRole(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const role = value.trim();
  const mapped: Record<string, string> = {
    radioButton: "radio",
    textField: "textbox",
    menuItem: "menuitem",
    menuItemCheckbox: "menuitemcheckbox",
    menuItemRadio: "menuitemradio",
    treeItem: "treeitem",
    spinButton: "spinbutton",
  };
  const normalized = mapped[role] ?? role.toLowerCase();
  return INTERACTIVE_ROLES.has(normalized) ? normalized : null;
}

function readBounds(value: unknown, pageX: number, pageY: number): Rect | null {
  if (!Array.isArray(value) || value.length !== 8) return null;
  const numbers = value.slice(0, 8);
  if (!numbers.every((item) => typeof item === "number" && Number.isFinite(item))) {
    return null;
  }
  const xs = [numbers[0], numbers[2], numbers[4], numbers[6]] as number[];
  const ys = [numbers[1], numbers[3], numbers[5], numbers[7]] as number[];
  const left = Math.min(...xs) - pageX;
  const right = Math.max(...xs) - pageX;
  const top = Math.min(...ys) - pageY;
  const bottom = Math.max(...ys) - pageY;
  const width = right - left;
  const height = bottom - top;
  if (![left, top, width, height].every(Number.isFinite)) return null;
  return { x: left, y: top, width, height };
}

function safeStateAttributes(properties: Map<string, unknown>): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const key of SAFE_STATE_PROPERTIES) {
    const value = properties.get(key);
    if (key === "checked" && value !== "mixed" && value !== "true" && value !== "false" && typeof value !== "boolean") continue;
    if (typeof value === "boolean" || typeof value === "string" || typeof value === "number") {
      attributes[key] = String(value);
    }
  }
  return attributes;
}

function selectAccessibility(accessibility: Record<string, unknown>, targetId: string, documentIdentity: string) {
  if (!Array.isArray(accessibility.nodes)) {
    throw new PlatformError("Chrome returned invalid accessibility tree metadata.", 502);
  }
  const rawNodes = accessibility.nodes;
  const axNodes = rawNodes.slice(0, MAX_AX_NODES).filter(isRecord) as AccessibilityNode[];
  const axIds = new Set(axNodes.map(node => node.nodeId));
  const treeIncomplete = axNodes.length !== rawNodes.length || axNodes.some(node =>
    node.childIds !== undefined &&
    (!Array.isArray(node.childIds) || node.childIds.some(id => typeof id !== "string" || !axIds.has(id))));
  const interactive = axNodes
    .filter(node => node.ignored !== true)
    .flatMap(node => {
      const role = normalizeRole(node.role?.value);
      if (!role) return [];
      const backend = node.backendDOMNodeId;
      const backendId = typeof backend === "number" && Number.isSafeInteger(backend) && backend > 0
        ? backend : undefined;
      const key = backendId !== undefined ? ["backend", String(backendId)] :
        typeof node.nodeId === "string" && node.nodeId.trim() && node.nodeId.length <= 512
          ? ["ax", node.nodeId] : null;
      // Scope references to the document because backend IDs may be reused after navigation.
      const elementId = key && "cdp:" + createHash("sha256").update(JSON.stringify([
        targetId, documentIdentity, ...key,
      ])).digest("hex");
      return [{ node, role, backendId, elementId }];
    });
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { elementId } of interactive) {
    if (elementId === null) continue;
    if (seen.has(elementId)) duplicates.add(elementId);
    seen.add(elementId);
  }
  const identified = interactive.filter(
    (item): item is typeof item & { elementId: string } => item.elementId !== null && !duplicates.has(item.elementId)
  );
  const selectedNodes = identified.slice(0, MAX_INTERACTIVE_ELEMENTS);
  return { selectedNodes, rawNodeCount: rawNodes.length, totalInteractiveNodes: interactive.length, treeIncomplete,
    elementsTruncated: selectedNodes.length !== interactive.length };
}
function projectedSemantics(node: AccessibilityNode, role: string, includeLabels: boolean) {
  const properties = propertyMap(node);
  return {
    role,
    visible: typeof properties.get("hidden") === "boolean" ? properties.get("hidden") === false : null,
    enabled: typeof properties.get("disabled") === "boolean" ? properties.get("disabled") === false : null,
    attributes: safeStateAttributes(properties),
    ...(includeLabels && typeof node.name?.value === "string" && node.name.value.trim()
      ? { label: node.name.value.trim().slice(0, MAX_LABEL_LENGTH) } : {}),
  };
}
function sameSelectedSemantics(
  before: ReturnType<typeof selectAccessibility>,
  after: ReturnType<typeof selectAccessibility>,
  includeLabels: boolean,
): boolean {
  if (before.selectedNodes.length !== after.selectedNodes.length ||
      before.totalInteractiveNodes !== after.totalInteractiveNodes ||
      before.treeIncomplete !== after.treeIncomplete ||
      before.elementsTruncated !== after.elementsTruncated) return false;
  const byId = new Map(after.selectedNodes.map(item => [item.elementId, item]));
  return before.selectedNodes.every(item => {
    const next = byId.get(item.elementId);
    return next !== undefined &&
      JSON.stringify(projectedSemantics(item.node, item.role, includeLabels)) ===
      JSON.stringify(projectedSemantics(next.node, next.role, includeLabels));
  });
}

function defaultSocketFactory(url: string): CdpSocket {
  if (typeof globalThis.WebSocket !== "function") {
    throw new PlatformError("This Node.js runtime does not provide a WebSocket client.", 503);
  }
  return new globalThis.WebSocket(url) as unknown as CdpSocket;
}

// Never retain notification params; a DOM/AX notification can include page data.
const EVENT_METHODS = new Map<string, string>([
  ["Page.frameResized", "viewport_resized"], ["Page.loadEventFired", "page_loaded"],
  ["DOM.documentUpdated", "document_updated"], ["Accessibility.nodesUpdated", "accessibility_updated"],
]);
const MAX_SAMPLE_EVENTS = 256;
class CdpConnection {
  private readonly pending = new Map<number, PendingCommand>();
  private nextCommandId = 1;
  private closed = false;
  private readonly sampleEvents: EnvironmentEvent[] = [];
  private eventsTruncated = false;
  getEventSample(): { events: EnvironmentEvent[]; truncated: boolean } {
    return {events: [...this.sampleEvents], truncated: this.eventsTruncated};
  }

  constructor(private readonly socket: CdpSocket) {
    socket.addEventListener("message", this.handleMessage);
    socket.addEventListener("close", this.handleClose);
    socket.addEventListener("error", this.handleError);
  }

  static async connect(
    url: string,
    socketFactory: SocketFactory,
    timeoutMs: number
  ): Promise<CdpConnection> {
    let socket: CdpSocket;
    try {
      socket = socketFactory(url);
    } catch (error) {
      throw new PlatformError(
        "Could not create the local Chrome DevTools connection: " +
          (error instanceof Error ? error.message : String(error)),
        503
      );
    }

    const connection = new CdpConnection(socket);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.removeEventListener("open", onOpen);
        socket.removeEventListener("error", onError);
        socket.removeEventListener("close", onClose);
        if (error) reject(error);
        else resolve();
      };
      const onOpen = () => finish();
      const onError = () => finish(new Error("Chrome DevTools WebSocket connection failed."));
      const onClose = () => finish(new Error("Chrome DevTools closed before connecting."));
      const timer = setTimeout(
        () => finish(new Error("Chrome DevTools connection timed out.")),
        timeoutMs
      );
      socket.addEventListener("open", onOpen);
      socket.addEventListener("error", onError);
      socket.addEventListener("close", onClose);
      if (socket.readyState === 1) finish();
    }).catch((error: unknown) => {
      connection.close();
      throw new PlatformError(
        error instanceof Error ? error.message : String(error),
        503
      );
    });
    return connection;
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (this.closed || this.socket.readyState !== 1) {
      return Promise.reject(new PlatformError("Chrome DevTools connection is closed.", 503));
    }

    const id = this.nextCommandId++;
    const message = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new PlatformError("Chrome DevTools command timed out: " + method, 504));
      }, 5_000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.send(message);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new PlatformError("Chrome DevTools connection closed.", 503));
    }
    this.pending.clear();
    this.socket.removeEventListener("message", this.handleMessage);
    this.socket.removeEventListener("close", this.handleClose);
    this.socket.removeEventListener("error", this.handleError);
    if (this.socket.readyState < 2) {
      try {
        this.socket.close();
      } catch {
        // Connection may already have closed.
      }
    }
  }

  private readonly handleMessage = (event: Event): void => {
    const raw = (event as MessageEvent).data;
    if (typeof raw !== "string" || raw.length > 2_000_000) {
      this.failAll(new Error("Chrome DevTools returned an invalid or oversized message."));
      this.close();
      return;
    }

    let message: CdpMessage;
    try {
      message = JSON.parse(raw) as CdpMessage;
    } catch {
      this.failAll(new Error("Chrome DevTools returned malformed JSON."));
      this.close();
      return;
    }

    if (!isRecord(message)) { this.failAll(new Error("Invalid Chrome DevTools message.")); this.close(); return; }
    if (typeof message.id !== "number") {
      if (typeof message.method === "string" && EVENT_METHODS.has(message.method)) {
        if (this.sampleEvents.length >= MAX_SAMPLE_EVENTS) this.eventsTruncated = true;
        else this.sampleEvents.push({ eventId: randomUUID(), eventType: EVENT_METHODS.get(message.method)!,
          occurredAt: new Date().toISOString(), payload: {}, schemaVersion: 1, sequence: this.sampleEvents.length + 1 });
      }
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(message.id);
    if (message.error !== undefined) {
      pending.reject(new Error("Chrome DevTools command failed."));
    } else if (isRecord(message.result)) {
      pending.resolve(message.result);
    } else {
      pending.reject(new Error("Chrome DevTools command returned an invalid result."));
    }
  };

  private readonly handleClose = (): void => {
    this.failAll(new Error("Chrome DevTools connection closed."));
  };

  private readonly handleError = (): void => {
    this.failAll(new Error("Chrome DevTools connection error."));
  };

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

export class ChromiumCdpBrowserAdapter implements ReadOnlyEnvironmentAdapter {
  public readonly descriptor: AdapterDescriptor = {
    adapterId: "chromium-cdp-browser",
    displayName: "Chromium Accessibility Observer",
    version: "0.4.0",
    supportedSpaces: [CoordinateSpace.VIEWPORT],
    capabilities: [
      "observe.dom.interactive-elements",
      "observe.viewport-geometry",
      "observe.page-origin",
      "observe.accessibility-tree",
      "observe.events.sample-only",
    ],
    metadata: {
      access_mode: "read_only",
      driver: "Chrome DevTools Protocol over loopback WebSocket",
      labels: "opt_in",
      page_title: "opt_in",
      form_values: "never_collected",
      cookies_and_storage: "never_collected",
      page_text: "never_collected",
      screenshots: "never_collected",
      actions: "not_supported",
    },
  };

  private readonly endpoint: string;
  private readonly fetcher: Fetcher;
  private readonly socketFactory: SocketFactory;
  private readonly commandTimeoutMs: number;

  constructor(options: ChromiumCdpBrowserAdapterOptions = {}) {
    this.endpoint = options.endpoint ?? process.env.UAP_CHROME_CDP_URL ?? "http://127.0.0.1:9222";
    this.fetcher = options.fetcher ?? fetch;
    this.socketFactory = options.socketFactory ?? defaultSocketFactory;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 4_000;
  }

  async listTargets(): Promise<BrowserTargetSummary[]> {
    const targets = await this.fetchTargets();
    return targets.map((target) => ({
      environmentId: target.id,
      pageOrigin: target.origin,
    }));
  }

  async observe(request: ObservationRequest): Promise<EnvironmentObservation> {
    if (request.includeVisualEvidence) {
      throw new ValidationError("This adapter is structural-only and does not capture screenshots.");
    }

    const hints = request.geometryTargetIds;
    if (hints !== undefined && (!Array.isArray(hints) || hints.length > MAX_GEOMETRY_TARGETS ||
        hints.some(id => typeof id !== "string" || id.length === 0 || id.length > 512 ||
          id !== id.trim() || /[\u0000-\u001f\u007f]/u.test(id)) || new Set(hints).size !== hints.length)) {
      throw new ValidationError("Invalid bounded geometry target identities.");
    }
    // Snapshot explicit selection before awaiting any I/O.
    const requestedGeometry = hints === undefined ? undefined : new Set(hints);
    const targets = await this.fetchTargets();
    const selected = request.environmentId
      ? targets.find((target) => target.id === request.environmentId)
      : targets.length === 1
        ? targets[0]
        : undefined;

    if (!selected) {
      if (request.environmentId) {
        throw new NotFoundError("The requested local Chromium page target was not found.");
      }
      if (targets.length === 0) {
        throw new PlatformError(
          "No inspectable Chrome page was found. Start Chrome with a loopback remote-debugging port.",
          503
        );
      }
      throw new ValidationError(
        "More than one Chrome page is open; pass environmentId from GET /api/browser/targets."
      );
    }

    const connection = await CdpConnection.connect(
      selected.webSocketDebuggerUrl,
      this.socketFactory,
      this.commandTimeoutMs
    );

    try {
      await Promise.all([
        connection.send("Page.enable"),
        connection.send("Accessibility.enable"),
        connection.send("DOM.enable"),
      ]);
      const documentBefore = documentBoundary(await connection.send("Page.getFrameTree"));
      if (documentBefore.origin !== selected.origin) throw new PlatformError("Chrome target navigated before observation; retry.", 409);
      const [layout, accessibility] = await Promise.all([
        connection.send("Page.getLayoutMetrics"),
        connection.send("Accessibility.getFullAXTree", { depth: 20 }),
      ]);

      const viewport = structuralViewport(layout);
      const { width, height, pageX, pageY } = viewport;
      let visualViewportIdentity:string|null=null;
      try{visualViewportIdentity=viewportIdentity(visualViewport(layout));}catch{/* structural observation remains valid without visual readiness */}

      const initialAccessibility = selectAccessibility(accessibility, selected.id, documentBefore.identity);
      const selectedNodes = initialAccessibility.selectedNodes;

      // Only already selected AX node identities can lead to a box read. A
      // caller cannot supply a backend node ID or selector. Broad discovery
      // retains all semantic nodes and preserves the existing 120-node ceiling.
      const eligibleNodes = selectedNodes.filter(item => item.backendId !== undefined &&
        (requestedGeometry === undefined || requestedGeometry.has(item.elementId)));
      const geometryNodes = eligibleNodes.slice(0, requestedGeometry === undefined ? MAX_INTERACTIVE_ELEMENTS : MAX_GEOMETRY_TARGETS);
      const readBox = async (backendNodeId: number): Promise<Rect | null> => {
        try {
          const box = await connection.send("DOM.getBoxModel", { backendNodeId });
          return isRecord(box.model) ? readBounds(box.model.border, pageX, pageY) : null;
        } catch {
          // Detached, timed-out or non-layout nodes are still semantic evidence.
          return null;
        }
      };
      // Two bounded parallel rounds, with the existing 5s per-command timeout.
      // Only successful first reads need reconciliation. Never invent a
      // coordinate for an unselected, invalid or changing box.
      const first = await Promise.all(geometryNodes.map(async item => ({
        item, bounds: await readBox(item.backendId!),
      })));
      const stable = new Map<string, Rect>();
      let unstableGeometryCount = 0;
      await Promise.all(first.filter(result => result.bounds !== null).map(async ({ item, bounds }) => {
        const next = await readBox(item.backendId!);
        if (next && bounds && next.x === bounds.x && next.y === bounds.y &&
            next.width === bounds.width && next.height === bounds.height) stable.set(item.elementId, next);
        else unstableGeometryCount++;
      }));
      const elements: ElementSnapshot[] = selectedNodes.map(({ node, role, elementId }) => ({
        elementId,
        bounds: stable.get(elementId) ?? null,
        frameId: "viewport:" + selected.id,
        ...projectedSemantics(node, role, request.includeLabels === true),
      }));

      // AX, both box reads, viewport and document are separate CDP reads.
      // Reconciliation detects selected changes but is not an atomic sample.
      const finalAccessibility = selectAccessibility(await connection.send("Accessibility.getFullAXTree", { depth: 20 }),
        selected.id, documentBefore.identity);
      const viewportAfter = structuralViewport(await connection.send("Page.getLayoutMetrics"));
      const documentAfter = documentBoundary(await connection.send("Page.getFrameTree"));
      if (documentAfter.identity !== documentBefore.identity || documentAfter.origin !== documentBefore.origin) {
        throw new PlatformError("Chrome document changed during observation; retry.", 409);
      }
      if (JSON.stringify(viewportAfter) !== JSON.stringify(viewport)) {
        throw new PlatformError("Chrome viewport changed during observation; retry.", 409);
      }
      if (!sameSelectedSemantics(initialAccessibility, finalAccessibility, request.includeLabels === true)) {
        throw new PlatformError("Chrome accessibility state changed during observation; retry.", 409);
      }
      const eventSample = connection.getEventSample();
      const capturedAt = new Date().toISOString();
      const frame = new CoordinateFrame({
        frameId: "viewport:" + selected.id,
        space: CoordinateSpace.VIEWPORT,
        width,
        height,
        unit: CoordinateUnit.PIXEL,
        origin: CoordinateOrigin.TOP_LEFT,
        xAxis: AxisDirection.POSITIVE_RIGHT,
        yAxis: AxisDirection.POSITIVE_DOWN,
        scaleFactor: 1,
        screenOffsetX: null,
        screenOffsetY: null,
      });

      return {
        observationId: randomUUID(),
        environmentId: selected.id,
        adapterId: this.descriptor.adapterId,
        capturedAt,
        frames: [frame],
        elements,
        events: eventSample.events,
        evidence: [
          {
            source: EvidenceSource.STRUCTURAL,
            description: "Chromium accessibility tree and viewport layout metrics.",
            reference: selected.id,
            capturedAt,
          },
        ],
        metadata: {
          source: "chrome-devtools-protocol",
          viewportUnits: "css_pixels",
          viewportSampleKind: viewport.kind,
          viewportScale: viewport.scale ?? null,
          pageOrigin: documentBefore.origin,
          documentIdentity: documentBefore.identity,
          visualViewportIdentity,
          eventCoverage: "sample_only",
          eventsTruncated: eventSample.truncated,
          pageTitleIncluded: request.includePageTitle === true,
          ...(request.includePageTitle === true && selected.title
            ? { pageTitle: selected.title.slice(0, 128) }
            : {}),
          labelsIncluded: request.includeLabels === true,
          formValuesCollected: false,
          cookiesAndStorageCollected: false,
          pageTextCollected: false,
          screenshotsCollected: false,
          geometryCoverage: stable.size === selectedNodes.length && !initialAccessibility.treeIncomplete &&
            !initialAccessibility.elementsTruncated ? "all_selected_reported" : "bounded_or_unknown",
          geometryReconciledCount: stable.size,
          geometryWithheldCount: selectedNodes.length - stable.size,
          geometryUnstableCount: unstableGeometryCount,
          geometryTargetLimit: requestedGeometry === undefined ? MAX_INTERACTIVE_ELEMENTS : MAX_GEOMETRY_TARGETS,
          totalAccessibilityNodes: initialAccessibility.rawNodeCount,
          totalInteractiveNodes: initialAccessibility.totalInteractiveNodes,
          elementsTruncated: initialAccessibility.elementsTruncated,
          accessibilityTreeTruncated: initialAccessibility.treeIncomplete,
        },
      };
    } finally {
      try {
        await connection.send("Accessibility.disable");
      } catch {
        // Best-effort cleanup; the observation result is already bounded/read-only.
      }
      connection.close();
    }
  }

  /** Separate, opt-in host-owned session; observe() and HTTP routes remain
   * structural-only. No encoded PNG or raw pixels leave this local fallback. */
  createVisualFallbackSession(options:ChromiumVisualFallbackOptions):VisualFallbackSession {
    const {ownerId,environmentId,authorize,decodePng}=options;
    if(typeof decodePng!=="function"||typeof authorize!=="function")throw new ValidationError("Trusted PNG decoder and host authorization required");
    return new VisualFallbackSession({ownerId,environmentId,structuralAdapterId:this.descriptor.adapterId,authorize,
      capture:({actor,environmentId,structuralEvidence})=>this.captureDocumentVisual(actor,environmentId,structuralEvidence,authorize,decodePng)});
  }

  private async captureDocumentVisual(actor:string,environmentId:string,evidence:VisualStructuralEvidence,
    authorize:ChromiumVisualFallbackOptions["authorize"],decodePng:ChromiumVisualFallbackOptions["decodePng"]):Promise<VisualPixelSample>{
    const checkPermission=()=>{if(!authorize(actor,environmentId))throw new PlatformError("Chrome visual capture is not authorized",403);};
    checkPermission();
    if(!evidence.documentIdentity||!evidence.pageOrigin||!evidence.viewport||!evidence.viewportIdentity)throw new ValidationError("Chrome visual capture requires a known structural document and viewport");
    const target=(await this.fetchTargets()).find(t=>t.id===environmentId);
    if(!target||target.origin!==evidence.pageOrigin)throw new PlatformError("Chrome visual target changed; refresh structural observation",409);
    checkPermission();
    const connection=await CdpConnection.connect(target.webSocketDebuggerUrl,this.socketFactory,this.commandTimeoutMs);
    try{
      const before=documentBoundary(await connection.send("Page.getFrameTree"));
      if(before.identity!==evidence.documentIdentity||before.origin!==evidence.pageOrigin)throw new PlatformError("Chrome document changed before visual capture",409);
      const viewport=visualViewport(await connection.send("Page.getLayoutMetrics"));
      if(viewport.width!==evidence.viewport.width||viewport.height!==evidence.viewport.height||viewportIdentity(viewport)!==evidence.viewportIdentity)throw new PlatformError("Chrome viewport changed before visual capture",409);
      checkPermission();
      const result=await connection.send("Page.captureScreenshot",{format:"png",fromSurface:true,captureBeyondViewport:false});
      checkPermission();
      const after=documentBoundary(await connection.send("Page.getFrameTree"));
      const afterViewport=visualViewport(await connection.send("Page.getLayoutMetrics"));
      if(after.identity!==before.identity||after.origin!==before.origin||JSON.stringify(afterViewport)!==JSON.stringify(viewport))throw new PlatformError("Chrome document or viewport changed during visual capture",409);
      checkPermission();
      const png=boundedPng(result.data);
      const decoded=decodePng(png.bytes);
      if(decoded.width!==png.width||decoded.height!==png.height||!(decoded.rgba instanceof Uint8Array)||decoded.rgba.length!==png.width*png.height*4)throw new ValidationError("Decoded PNG dimensions or byte count mismatch");
      checkPermission();
      return {environmentId,surfaceIdentity:createHash("sha256").update(JSON.stringify([before.identity,viewport])).digest("hex"),
        capturedAt:new Date().toISOString(),width:decoded.width,height:decoded.height,rgba:decoded.rgba};
    }finally{connection.close();}
  }

  private async fetchTargets(): Promise<CdpTarget[]> {
    const endpoint = parseEndpoint(this.endpoint);
    let response: Response;
    const signal = AbortSignal.timeout(this.commandTimeoutMs);
    try {
      response = await this.fetcher(new URL("/json/list", endpoint), {
        signal,
        redirect: "manual",
      });
    } catch (error) {
      throw new PlatformError(
        "Could not reach local Chrome DevTools. Start Chrome with remote debugging enabled. " +
          (error instanceof Error ? error.message : String(error)),
        503
      );
    }
    if (!response.ok) {
      // The status is sufficient; never retain or consume an error response.
      void response.body?.cancel().catch(() => {});
      throw new PlatformError("Chrome DevTools target listing returned HTTP " + response.status + ".", 503);
    }

    const body = await readTargetListBody(response, signal);
    let parsed: unknown;
    try {
      parsed = JSON.parse(body) as unknown;
    } catch {
      throw new PlatformError("Chrome DevTools returned malformed target-list JSON.", 502);
    }
    if (!Array.isArray(parsed)) {
      throw new PlatformError("Chrome DevTools returned an invalid target list.", 502);
    }

    const targets: CdpTarget[] = [];
    const seen = new Set<string>();
    for (const raw of parsed) {
      const target = parseTarget(raw, endpoint);
      if (!target) continue;
      // A repeated usable identity is ambiguous. Check the entire bounded
      // listing, including entries beyond the returned catalog limit.
      if (seen.has(target.id)) {
        throw new PlatformError("Chrome DevTools returned an ambiguous target identity.", 502);
      }
      seen.add(target.id);
      if (targets.length < 100) targets.push(target);
    }
    return targets;
  }
}
