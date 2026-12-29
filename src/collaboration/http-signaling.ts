/** Experimental HTTPS signaling provider; browser/host compatible. No default
 * endpoint or operator secret, no messages/data channel frames sent here. */
import type { SignalingProvider, SignalingCapability, SignalingJoin, SignalDescription } from "./signaling.js";
import {
  SIGNALING_BASE_PATH, SIGNALING_TTL_MS, validCapabilityToken, validConnectionId, exactKeys,
  validCreateGrantToken, isAllowedTransport, cleanHttpSignal, readBoundedJson, type SignalingRoute,
} from "./http-signaling-protocol.js";

export interface HttpSignalingOptions {
  /** Explicit HTTPS origin; no path, query, credentials or fallback. */
  endpoint: string;
  /** Optional operator secret required only to provision a connection.
   * Keep this in a trusted owner host, never ship it in a public browser bundle. */
  provisionToken?: string;
  /** Explicit test/local mode only. */
  allowLoopbackHttp?: boolean;
  timeoutMs?: number;
  fetcher?: typeof fetch;
  now?: () => number;
}
function fail(): never { throw new Error("HTTP signaling request rejected or unavailable."); }
function validCapability(value: unknown): value is SignalingCapability {
  return exactKeys(value, ["connectionId", "token"]) &&
    validConnectionId(value.connectionId) && validCapabilityToken(value.token);
}
function validJoin(value: unknown): value is SignalingJoin {
  return exactKeys(value, ["connectionId", "ticket"]) &&
    validConnectionId(value.connectionId) && validCapabilityToken(value.ticket);
}

export class HttpSignalingProvider implements SignalingProvider {
  readonly #origin: string;
  readonly #provisionToken: string | undefined;
  readonly #fetcher: typeof fetch;
  readonly #timeoutMs: number;
  readonly #now: () => number;
  constructor(options: HttpSignalingOptions) {
    let url: URL;
    try { url = new URL(options.endpoint); } catch { fail(); }
    if (!isAllowedTransport(url, options.allowLoopbackHttp === true) ||
        url.pathname !== "/" || url.search || url.hash) fail();
    if (options.provisionToken !== undefined && !validCapabilityToken(options.provisionToken) && !validCreateGrantToken(options.provisionToken)) fail();
    const timeout = options.timeoutMs ?? 10_000;
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 30_000) fail();
    this.#origin = url.origin;
    this.#provisionToken = options.provisionToken;
    this.#fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    this.#timeoutMs = timeout;
    this.#now = options.now ?? Date.now;
  }
  async #request(route: SignalingRoute, token: string, body: Record<string, unknown>, expectedStatus = 200): Promise<unknown> {
    if (!validCapabilityToken(token) && !validCreateGrantToken(token)) return fail();
    const url = this.#origin + SIGNALING_BASE_PATH + "/" + route;
    try {
      const response = await this.#fetcher(url, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify(body), credentials: "omit", redirect: "error", cache: "no-store",
        referrerPolicy: "no-referrer", signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (response.status !== expectedStatus || response.redirected || (response.url && response.url !== url)) {
        await response.body?.cancel();
        return fail();
      }
      return await readBoundedJson(response);
    } catch { return fail(); }
  }
  async create() {
    if (this.#provisionToken === undefined) return fail();
    const result = await this.#request("create", this.#provisionToken, {}, 201);
    if (!exactKeys(result, ["owner", "join", "expiresAt"]) || !validCapability(result.owner) ||
      !validJoin(result.join) || result.owner.connectionId !== result.join.connectionId ||
      result.owner.token === result.join.ticket || typeof result.expiresAt !== "number" ||
      !Number.isSafeInteger(result.expiresAt)) return fail();
    const now = this.#now();
    // The service has at most a five-minute TTL; permit two minutes of
    // client/server clock drift rather than trust an unbounded remote expiry.
    if (!Number.isSafeInteger(now) || result.expiresAt <= now ||
      result.expiresAt > now + SIGNALING_TTL_MS + 120_000) return fail();
    return { owner: { ...result.owner }, join: { ...result.join }, expiresAt: result.expiresAt };
  }
  async join(request: SignalingJoin): Promise<SignalingCapability> {
    if (!validJoin(request)) return fail();
    const result = await this.#request("join", request.ticket, { connectionId: request.connectionId });
    if (!validCapability(result) || result.connectionId !== request.connectionId || result.token === request.ticket) return fail();
    return { ...result };
  }
  async publish(capability: SignalingCapability, description: SignalDescription): Promise<void> {
    if (!validCapability(capability)) return fail();
    const clean = cleanHttpSignal(description);
    const result = await this.#request("publish", capability.token, { connectionId: capability.connectionId, description: clean });
    if (!exactKeys(result, ["ok"]) || result.ok !== true) fail();
  }
  async poll(capability: SignalingCapability): Promise<SignalDescription | null> {
    if (!validCapability(capability)) return fail();
    const result = await this.#request("poll", capability.token, { connectionId: capability.connectionId });
    if (!exactKeys(result, ["description"])) return fail();
    return result.description === null ? null : cleanHttpSignal(result.description);
  }
  async close(capability: SignalingCapability): Promise<void> {
    if (!validCapability(capability)) return fail();
    const result = await this.#request("close", capability.token, { connectionId: capability.connectionId });
    if (!exactKeys(result, ["ok"]) || result.ok !== true) fail();
  }
}
