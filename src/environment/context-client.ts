import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { IncomingMessage } from "node:http";
import { createHash } from "node:crypto";
import { parseStrictJson } from "../mcp-host/strict-json.js";
import type { StructuralContextUpdate } from "./context.js";
import { validElementCatalogLimit } from "./context-element-catalog.js";
import { validControlStateSelection } from "./context-control-states.js";
import { projectEnvironmentAdapterDiscovery, type DiscoveredEnvironmentAdapter } from "./adapter-discovery.js";
import { createContextWatch, type ContextWatchOptions } from "./context-watch.js";
import { contextId, contextResponse, resetResponse, localTargetResponse, type LocalStructuralAdapterId, type LocalStructuralTarget, type ContextResetResult } from "./context-client-validation.js";

export type { ContextWatchOptions, ContextWatchItem, ContextWatchUpdateReason } from "./context-watch.js";
export type { ContextResetResult, LocalStructuralAdapterId, LocalStructuralTarget } from "./context-client-validation.js";
export type ContextClientAuth =
  | { readonly kind: "bearer"; readonly token: string }
  | { readonly kind: "development"; readonly actorId: string };
export interface ContextClientOptions {
  readonly origin: string;
  readonly auth: ContextClientAuth;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}
export interface ContextScope {
  readonly adapterId: string;
  readonly environmentId: string;
}
export interface ContextObserveRequest extends ContextScope {
  readonly diagnoseElementIds?: readonly string[];
  readonly geometryElementIds?: readonly string[];
  readonly deltaElementIds?: readonly string[];
  /** Explicit bounded catalog of observed structural IDs; never labels or raw geometry. */
  readonly elementCatalogLimit?: number;
  /** Read current target-level structural state from the same authorized sample. */
  readonly includeTargetState?: boolean;
  /** Explicit bounded opaque IDs for AX checked-state projection. */
  readonly controlStateElementIds?: readonly string[];
}
export interface ContextCallOptions {
  readonly signal?: AbortSignal;
}
type ClientErrorCode = "invalid_input" | "http_error" | "transport_error" |
  "aborted" | "timeout" | "invalid_response" | "response_too_large";
const errorMessages: Record<ClientErrorCode, string> = {
  invalid_input: "Invalid structural context client configuration or request",
  http_error: "Structural context endpoint returned an HTTP error",
  transport_error: "Structural context request failed",
  aborted: "Structural context request was aborted",
  timeout: "Structural context request timed out",
  invalid_response: "Invalid structural context response",
  response_too_large: "Structural context response exceeded its size limit",
};

export class StructuralContextClientError extends Error {
  constructor(readonly code: ClientErrorCode, readonly status?: number) {
    super(errorMessages[code]);
    this.name = "StructuralContextClientError";
  }
}

function configuredLimit(value: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new StructuralContextClientError("invalid_input");
  return value;
}

function readScope(scope: ContextScope): ContextScope {
  if (!contextId(scope?.adapterId) || !contextId(scope?.environmentId)) {
    throw new StructuralContextClientError("invalid_input");
  }
  return { adapterId: scope.adapterId, environmentId: scope.environmentId };
}

function selection(value: readonly string[] | undefined): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 64 || !Array.from(value).every(contextId) ||
      new Set(value).size !== value.length) throw new StructuralContextClientError("invalid_input");
  return [...value];
}

async function readJson(response: IncomingMessage, maxBytes: number): Promise<unknown> {
  const bytes = Number(response.headers["content-length"]);
  if (bytes > maxBytes) throw new StructuralContextClientError("response_too_large");
  if (!/^application\/json(?:\s*;|\s*$)/i.test(response.headers["content-type"] ?? "") ||
      (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity")) {
    throw new StructuralContextClientError("invalid_response");
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response) {
    total += chunk.length;
    if (total > maxBytes) throw new StructuralContextClientError("response_too_large");
    chunks.push(chunk);
  }
  try {
    const text=new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, total));
    return parseStrictJson(text);
  } catch {
    throw new StructuralContextClientError("invalid_response");
  }
}

/** Explicit, direct Node.js client for the local structural context API. */
export function createStructuralContextClient(options: ContextClientOptions) {
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?\/?$/.test(options.origin)) {
    throw new StructuralContextClientError("invalid_input");
  }
  let origin: URL;
  try { origin = new URL(options.origin); }
  catch { throw new StructuralContextClientError("invalid_input"); }
  const timeoutMs = configuredLimit(options.timeoutMs ?? 30_000, 60_000);
  const maxBytes = configuredLimit(options.maxResponseBytes ?? 2 * 1024 * 1024, 4 * 1024 * 1024);
  const auth = options.auth;
  let headers: Record<string, string>;
  let secret: string | undefined;
  if (auth?.kind === "bearer" && typeof auth.token === "string" && /^[A-Za-z0-9_-]{43}$/.test(auth.token)) {
    secret = auth.token;
    headers = { Authorization: "Bearer " + secret };
  } else if (auth?.kind === "development" && contextId(auth.actorId) && /^[\x20-\x7e]+$/.test(auth.actorId)) {
    headers = { "X-Actor-User-Id": auth.actorId };
  } else {
    throw new StructuralContextClientError("invalid_input");
  }
  const protectedCredentialMarkers = secret ?
    [secret.toLowerCase(), createHash("sha256").update(secret).digest("hex")] : [];
  const secure = origin.protocol === "https:";
  const send = secure ? httpsRequest : httpRequest;
  const hostname = origin.hostname === "[::1]" ? "::1" : "127.0.0.1";

  async function request(route: "observe" | "reset" | "discovery" | "browser-targets" | "desktop-targets", payload: ContextScope | undefined, call: ContextCallOptions): Promise<unknown> {
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = call.signal ? AbortSignal.any([call.signal, deadline]) : deadline;
    let response: IncomingMessage | undefined;
    try {
      signal.throwIfAborted();
      const readOnly = route !== "observe" && route !== "reset";
      const body = readOnly ? undefined : JSON.stringify(payload);
      response = await new Promise<IncomingMessage>((resolve, reject) => {
        const req = send({
          hostname, port: origin.port || undefined,
          path: route === "discovery" ? "/api/adapters" : route === "browser-targets" ? "/api/browser/targets" :
            route === "desktop-targets" ? "/api/desktop/targets" : "/api/environment/context/" + route,
          method: readOnly ? "GET" : "POST",
          ...(secure && origin.hostname === "localhost" ? { servername: "localhost" } : {}),
          agent: false, signal,
          headers: { ...headers, Host: origin.host, "Accept": "application/json",
            ...(body === undefined ? {} : { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body)) }),
            ...(readOnly ? { "Cache-Control": "no-store" } : {}) },
        }, resolve);
        req.once("error", reject);
        req.end(body);
      });
      const status = response.statusCode;
      if (status === undefined || status < 200 || status >= 300) {
        throw new StructuralContextClientError("http_error", status);
      }
      // All fixed local routes return exactly 200; an ambiguous partial or
      // asynchronous success cannot establish a structural observation.
      if(status!==200)throw new StructuralContextClientError("invalid_response");
      return await readJson(response, maxBytes);
    } catch (error) {
      if (signal.aborted) throw new StructuralContextClientError(signal.reason === deadline.reason ? "timeout" : "aborted");
      if (error instanceof StructuralContextClientError) throw error;
      throw new StructuralContextClientError("transport_error");
    } finally {
      response?.destroy();
    }
  }

  async function observe(input: ContextObserveRequest, call: ContextCallOptions = {}): Promise<StructuralContextUpdate> {
    if (input.controlStateElementIds !== undefined && !validControlStateSelection(input.controlStateElementIds)) {
      throw new StructuralContextClientError("invalid_input");
    }
    if (input.includeTargetState !== undefined && typeof input.includeTargetState !== "boolean") {
      throw new StructuralContextClientError("invalid_input");
    }
    if (input.elementCatalogLimit !== undefined && !validElementCatalogLimit(input.elementCatalogLimit)) {
      throw new StructuralContextClientError("invalid_input");
    }
    const payload = { ...readScope(input), diagnoseElementIds: selection(input.diagnoseElementIds),
      geometryElementIds: selection(input.geometryElementIds), deltaElementIds: selection(input.deltaElementIds),
      elementCatalogLimit: input.elementCatalogLimit, includeTargetState: input.includeTargetState,
      controlStateElementIds: input.controlStateElementIds === undefined ? undefined : [...input.controlStateElementIds] };
    const result = contextResponse(await request("observe", payload, call), payload);
    if (!result || containsProtectedCredential(result)) {
      throw new StructuralContextClientError("invalid_response");
    }
    return result;
  }

  function containsProtectedCredential(value: unknown): boolean {
    if (!protectedCredentialMarkers.length) return false;
    const projected = JSON.stringify(value).toLowerCase();
    return protectedCredentialMarkers.some(marker => projected.includes(marker));
  }

  return {
    /** List registered built-in adapters; does not probe or observe any target. */
    async discoverAdapters(call: ContextCallOptions = {}): Promise<readonly DiscoveredEnvironmentAdapter[]> {
      const result = projectEnvironmentAdapterDiscovery(await request("discovery", undefined, call));
      if (!result || containsProtectedCredential(result)) {
        throw new StructuralContextClientError("invalid_response");
      }
      return result;
    },
    /** Explicit owner-only local target enumeration; never invoked by observe/watch/discovery. */
    async listLocalTargets(adapterId: LocalStructuralAdapterId, call: ContextCallOptions = {}): Promise<readonly LocalStructuralTarget[]> {
      if (adapterId !== "chromium-cdp-browser" && adapterId !== "touchpoint-native-desktop") {
        throw new StructuralContextClientError("invalid_input");
      }
      const route = adapterId === "chromium-cdp-browser" ? "browser-targets" : "desktop-targets";
      const result = localTargetResponse(await request(route, undefined, call), adapterId);
      if (!result || containsProtectedCredential(result)) {
        throw new StructuralContextClientError("invalid_response");
      }
      return result;
    },
    observe,
    watch(scope: ContextScope, options: ContextWatchOptions) {
      return createContextWatch((payload, signal) => observe(payload, { signal }), readScope(scope), options);
    },
    async reset(input: ContextScope, call: ContextCallOptions = {}): Promise<ContextResetResult> {
      const result = resetResponse(await request("reset", readScope(input), call));
      if (!result) throw new StructuralContextClientError("invalid_response");
      return result;
    },
  };
}
