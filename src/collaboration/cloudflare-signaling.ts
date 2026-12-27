/**
 * EXPERIMENTAL Cloudflare signaling-only reference. No cloud deployment or
 * accounts are configured. Web standards only; no Node crypto dependency.
 * One bounded singleton Durable Object coordinates small installations.
 */
import {
  SIGNALING_TTL_MS, routeFrom, isAllowedTransport, exactKeys, validCapabilityToken,
  validConnectionId, cleanHttpSignal, readBoundedJson, WireError,
} from "./http-signaling-protocol.js";
import type { DataChannelDescription } from "./peer-sdp.js";

export interface SignalingTransaction {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<unknown>;
}
export interface AtomicSignalingStorage {
  /** Must serialize/retry atomically; never expose a partial write. */
  transaction<T>(closure: (tx: SignalingTransaction) => Promise<T>): Promise<T>;
  getAlarm(): Promise<number | null>;
  setAlarm(time: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}
type Mailbox = {
  id: string;
  expiresAt: number;
  ownerHash: string;
  ticketHash: string | null;
  guestHash: string | null;
  offer: DataChannelDescription | null;
  answer: DataChannelDescription | null;
  rateMinute: number;
  rateCount: number;
};
type State = {
  schemaVersion: 1;
  rooms: Mailbox[];
  createMinute: number;
  createCount: number;
};
export interface SignalingHandlerOptions {
  storage: AtomicSignalingStorage;
  /** Trusted operator-provisioned random 32-byte base64url secret. */
  operatorToken?: string;
  /** Exactly one explicit Origin; never "*", no credentials. */
  allowedOrigin?: string;
  /** Tests only: deployed worker always requires HTTPS. */
  allowLoopbackHttp?: boolean;
  now?: () => number;
  maxConnections?: number;
  maxRoomRequestsPerMinute?: number;
  maxCreatesPerMinute?: number;
  maxRequestsPerTenSeconds?: number;
  /** Separately bounded close admission lane; not a DDoS defense. */
  maxCloseRequestsPerTenSeconds?: number;
}
const KEY = "signaling-mailboxes-v1";
const HARD_CONNECTION_CAP = 16;
const MAX_REGULAR_PARALLEL = 12;
const MAX_CLOSE_PARALLEL = 4;
const SHA256 = /^[a-f0-9]{64}$/;
function deny(status = 403): never { throw new WireError(status); }
function numberLimit(n: number | undefined, fallback: number, max: number): number {
  const value = n ?? fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > max) deny(503);
  return value;
}
function hex(bytes: Uint8Array): string {
  return [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
}
function randomId(): string { return hex(globalThis.crypto.getRandomValues(new Uint8Array(16))); }
function randomToken(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
async function hash(value: string): Promise<string> {
  return hex(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}
function equalHash(a: string, b: string | null): boolean {
  if (!b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function readAuth(request: Request): string {
  const authorization = request.headers.get("authorization") ?? "";
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization);
  if (!match || !validCapabilityToken(match[1])) deny();
  return match[1];
}
function acceptedOrigin(value: string | undefined): string | null {
  if (value === undefined) return null;
  try {
    const url = new URL(value);
    // Explicit localhost desktop origins may be configured, but the public
    // signaling service itself must still be HTTPS.
    if (url.origin !== value || !isAllowedTransport(url, true)) deny(503);
    return value;
  } catch { return deny(503); }
}
function headers(origin?: string | null): Headers {
  const response = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Vary": "Origin",
  });
  if (origin) {
    response.set("Access-Control-Allow-Origin", origin);
    response.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    response.set("Access-Control-Allow-Headers", "authorization, content-type");
    response.set("Access-Control-Max-Age", "60");
  }
  return response;
}
function response(value: unknown, status = 200, origin?: string | null): Response {
  return new Response(JSON.stringify(value), { status, headers: headers(origin) });
}
function genericError(error: unknown, origin?: string | null): Response {
  return response({ error: "Signaling request rejected." }, error instanceof WireError ? error.status : 503, origin);
}
function validHash(value: unknown, nullable = false): boolean {
  return (nullable && value === null) || (typeof value === "string" && SHA256.test(value));
}
function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function validateState(raw: State | undefined, minute: number): State {
  if (raw === undefined) return { schemaVersion: 1, rooms: [], createMinute: minute, createCount: 0 };
  if (!exactKeys(raw, ["schemaVersion", "rooms", "createMinute", "createCount"]) || raw.schemaVersion !== 1 ||
      !Array.isArray(raw.rooms) || raw.rooms.length > HARD_CONNECTION_CAP || !count(raw.createMinute) || !count(raw.createCount)) deny(503);
  const seen = new Set<string>();
  for (const room of raw.rooms) {
    if (!exactKeys(room, ["id", "expiresAt", "ownerHash", "ticketHash", "guestHash", "offer", "answer", "rateMinute", "rateCount"]) ||
      !validConnectionId(room.id) || seen.has(room.id) || !count(room.expiresAt) ||
      !validHash(room.ownerHash) || !validHash(room.ticketHash, true) || !validHash(room.guestHash, true) ||
      !count(room.rateMinute) || !count(room.rateCount) ||
      (room.offer !== null && (!exactKeys(room.offer, ["type", "sdp"]) || room.offer.type !== "offer" ||
        typeof room.offer.sdp !== "string" || room.offer.sdp.length > 16 * 1024)) ||
      (room.answer !== null && (!exactKeys(room.answer, ["type", "sdp"]) || room.answer.type !== "answer" ||
        typeof room.answer.sdp !== "string" || room.answer.sdp.length > 16 * 1024)) ||
      (room.ticketHash === null) === (room.guestHash === null) ||
      (room.answer !== null && (room.offer === null || room.guestHash === null))) deny(503);
    seen.add(room.id);
  }
  return raw;
}
function currentMinute(now: number): number { return Math.floor(now / 60_000); }
function checkedTime(clock: () => number): number {
  const now = clock();
  if (!count(now) || !Number.isSafeInteger(now + SIGNALING_TTL_MS)) deny(503);
  return now;
}

export function createSignalingHandler(options: SignalingHandlerOptions) {
  const clock = options.now ?? Date.now;
  const cap = numberLimit(options.maxConnections, 8, HARD_CONNECTION_CAP);
  const roomLimit = numberLimit(options.maxRoomRequestsPerMinute, 200, 600);
  const createLimit = numberLimit(options.maxCreatesPerMinute, 8, 32);
  const globalLimit = numberLimit(options.maxRequestsPerTenSeconds, 200, 600);
  let tail: Promise<unknown> = Promise.resolve();
  const closeLimit = numberLimit(options.maxCloseRequestsPerTenSeconds, 40, 100);
  let regularParallel = 0, closeParallel = 0;
  let requestWindow = -1;
  let requestCount = 0, closeCount = 0;
  const storage = options.storage;
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.then(work, work);
    tail = result.then(() => undefined, () => undefined);
    return result;
  };
  async function armBeforeWrite(expiry: number): Promise<void> {
    // Schedule before a new record commits. A crash after alarm, before write,
    // may cause a harmless early wake but not an unarmed mailbox.
    const alarm = await storage.getAlarm();
    if (alarm === null || alarm > expiry) await storage.setAlarm(expiry);
  }
  async function cleanup() {
    await serial(async () => {
      const now = checkedTime(clock);
      const next = await storage.transaction(async tx => {
        const raw = await tx.get<State>(KEY);
        const state = validateState(raw, currentMinute(now));
        const active = state.rooms.filter(room => room.expiresAt > now);
        state.rooms = active;
        if (active.length === 0 && state.createMinute < currentMinute(now)) {
          if (raw !== undefined) await tx.delete(KEY);
          return null;
        }
        if (raw === undefined) return null;
        await tx.put(KEY, state);
        const times = active.map(room => room.expiresAt);
        if (state.createMinute === currentMinute(now)) times.push((state.createMinute + 1) * 60_000);
        return times.length ? Math.min(...times) : null;
      });
      if (next === null) await storage.deleteAlarm();
      else await storage.setAlarm(next);
    });
  }

  return {
    async fetch(request: Request): Promise<Response> {
      let origin: string | null = null;
      let admitted: "regular" | "close" | null = null;
      try {
        // Entire service fails closed without explicit provision credentials.
        const configured = options.operatorToken;
        if (!validCapabilityToken(configured)) deny(503);
        const allowed = acceptedOrigin(options.allowedOrigin);
        const incoming = request.headers.get("origin");
        if (incoming !== null) {
          if (incoming !== allowed) deny();
          origin = incoming;
        }
        const url = new URL(request.url);
        if (!isAllowedTransport(url, options.allowLoopbackHttp === true)) deny();
        if (request.headers.has("upgrade")) deny(405);
        const route = routeFrom(url);
        if (!route) deny(404);
        if (request.method === "OPTIONS") {
          if (!origin || request.headers.get("access-control-request-method") !== "POST") deny();
          const requestedHeaders = (request.headers.get("access-control-request-headers") ?? "")
            .split(",").map(v => v.trim().toLowerCase()).filter(Boolean);
          if (requestedHeaders.some(h => h !== "content-type" && h !== "authorization")) deny();
          return new Response(null, { status: 204, headers: headers(origin) });
        }
        if (request.method !== "POST") deny(405);
        // Cheap syntax rejection before admission: no body read, crypto or
        // storage on missing/malformed bearer. A syntactically valid bogus
        // bearer still consumes its lane budget to limit expensive work.
        const auth = readAuth(request);
        // Separate bounded close admission keeps ordinary polling/create flood
        // from monopolizing all admission slots. FIFO storage remains shared;
        // an attacker flooding close itself or hung storage can still deny it.
        // This is best-effort per-instance protection, NOT a public WAF quota.
        const now = checkedTime(clock);
        const window = Math.floor(now / 10_000);
        if (requestWindow !== window) { requestWindow = window; requestCount = 0; closeCount = 0; }
        if (route === "close") {
          if (closeParallel >= MAX_CLOSE_PARALLEL || closeCount >= closeLimit) deny(429);
          closeParallel++; closeCount++; admitted = "close";
        } else {
          if (regularParallel >= MAX_REGULAR_PARALLEL || requestCount >= globalLimit) deny(429);
          regularParallel++; requestCount++; admitted = "regular";
        }
        const body = await readBoundedJson(request);
        const expected = route === "create" ? [] :
          route === "publish" ? ["connectionId", "description"] : ["connectionId"];
        if (!exactKeys(body, expected)) deny(400);
        const digest = await hash(auth);
        if (route === "create") {
          if (!equalHash(digest, await hash(configured))) deny();
          // Precompute randomness outside transaction callback (which may retry).
          const id = randomId(), token = randomToken(), ticket = randomToken();
          const ownerHash = await hash(token), ticketHash = await hash(ticket);
          const created = await serial(async () => {
            const time = checkedTime(clock), expiresAt = time + SIGNALING_TTL_MS;
            await armBeforeWrite(expiresAt);
            return storage.transaction(async tx => {
              const state = validateState(await tx.get<State>(KEY), currentMinute(time));
              state.rooms = state.rooms.filter(room => room.expiresAt > time);
              if (state.rooms.length >= cap || state.rooms.some(room => room.id === id)) deny(429);
              const minute = currentMinute(time);
              if (state.createMinute !== minute) { state.createMinute = minute; state.createCount = 0; }
              if (state.createCount >= createLimit) deny(429);
              state.createCount++;
              state.rooms.push({ id, expiresAt, ownerHash, ticketHash, guestHash: null,
                offer: null, answer: null, rateMinute: minute, rateCount: 0 });
              await tx.put(KEY, state);
              return { owner: { connectionId: id, token }, join: { connectionId: id, ticket }, expiresAt };
            });
          });
          return response(created, 201, origin);
        }
        const connectionId = body.connectionId;
        if (!validConnectionId(connectionId)) deny(400);
        const signal = route === "publish" ? cleanHttpSignal(body.description) : null;
        const guestToken = route === "join" ? randomToken() : null;
        const guestHash = guestToken ? await hash(guestToken) : null;
        const result = await serial(() => storage.transaction(async tx => {
          const time = checkedTime(clock);
          const state = validateState(await tx.get<State>(KEY), currentMinute(time));
          state.rooms = state.rooms.filter(room => room.expiresAt > time);
          const entry = state.rooms.find(room => room.id === connectionId);
          if (!entry) deny();
          const owner = equalHash(digest, entry.ownerHash);
          const guest = equalHash(digest, entry.guestHash);
          if (route === "join") {
            if (!equalHash(digest, entry.ticketHash) || entry.guestHash !== null) deny();
          } else if (!owner && !guest) deny();
          // Close must remain available to an authorized peer at its room
          // rate limit. Its own bounded close admission lane still applies.
          if (route === "close") {
            state.rooms = state.rooms.filter(room => room.id !== connectionId);
            await tx.put(KEY, state);
            return { ok: true };
          }
          const minute = currentMinute(time);
          if (entry.rateMinute !== minute) { entry.rateMinute = minute; entry.rateCount = 0; }
          if (entry.rateCount >= roomLimit) deny(429);
          entry.rateCount++;
          let output: unknown;
          if (route === "join") {
            entry.guestHash = guestHash!;
            entry.ticketHash = null;
            output = { connectionId, token: guestToken! };
          } else if (route === "publish") {
            if (!signal) deny(400);
            if (owner) {
              if (signal.type !== "offer" || (entry.offer && entry.offer.sdp !== signal.sdp)) deny();
              entry.offer ??= signal;
            } else {
              if (signal.type !== "answer" || !entry.offer || (entry.answer && entry.answer.sdp !== signal.sdp)) deny();
              entry.answer ??= signal;
            }
            output = { ok: true };
          } else {
            const description = owner ? entry.answer : entry.offer;
            output = { description: description ? cleanHttpSignal(description) : null };
          }
          await tx.put(KEY, state);
          return output;
        }));
        return response(result, 200, origin);
      } catch (error) {
        return genericError(error, origin);
      } finally {
        if (admitted === "close") closeParallel--;
        else if (admitted === "regular") regularParallel--;
      }
    },
    /** Idempotent; invocation by real Cloudflare alarm is not locally verified. */
    alarm: cleanup,
  };
}

/** Minimal shape of SQLite-backed DO asynchronous KV and alarm API. In this
 * backend, operations on ctx.storage inside transaction() participate in it.
 * See Cloudflare SQLite storage docs; no runtime types/package are imported. */
interface CloudflareSqliteStorage extends SignalingTransaction {
  transaction<T>(closure: () => Promise<T>): Promise<T>;
  getAlarm(): Promise<number | null>;
  setAlarm(time: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}
export interface CloudflareSignalingEnv {
  SIGNALING_OPERATOR_TOKEN?: string;
  SIGNALING_ALLOWED_ORIGIN?: string;
  SIGNAL_LIMIT?: { limit(input: { key: string }): Promise<{ success: boolean }> };
  SIGNALING_MAILBOX?: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
}
export class SignalMailboxDurableObject {
  private readonly handler;
  constructor(ctx: { storage: CloudflareSqliteStorage }, env: CloudflareSignalingEnv) {
    const s = ctx.storage;
    this.handler = createSignalingHandler({
      storage: {
        transaction: closure => s.transaction(() => closure(s)),
        getAlarm: () => s.getAlarm(),
        setAlarm: time => s.setAlarm(time),
        deleteAlarm: () => s.deleteAlarm(),
      },
      operatorToken: env.SIGNALING_OPERATOR_TOKEN,
      allowedOrigin: env.SIGNALING_ALLOWED_ORIGIN,
    });
  }
  fetch(request: Request): Promise<Response> { return this.handler.fetch(request); }
  alarm(): Promise<void> { return this.handler.alarm(); }
}

/** Public Worker entry forwards only exact signaling routes to one private
 * named Durable Object; no WebSocket upgrade or arbitrary relay destination. */
export default {
  async fetch(request: Request, env: CloudflareSignalingEnv): Promise<Response> {
    let origin: string | null = null;
    try {
      const url = new URL(request.url);
      if (!isAllowedTransport(url, false)) deny();
      const route = routeFrom(url);
      if (!route) deny(404);
      if (request.headers.has("upgrade")) deny(405);
      if (request.method !== "POST" && request.method !== "OPTIONS") deny(405);
      if (!validCapabilityToken(env.SIGNALING_OPERATOR_TOKEN) || !env.SIGNALING_MAILBOX) deny(503);
      if (env.SIGNAL_LIMIT && request.method === "POST" && (route === "create" || route === "join")) {
        const incoming = request.headers.get("origin");
        if (incoming !== null) {
          if (incoming !== acceptedOrigin(env.SIGNALING_ALLOWED_ORIGIN)) deny();
          origin = incoming;
        }
        const ip = request.headers.get("CF-Connecting-IP");
        const key = ip && /^[a-f0-9:.]{1,45}$/i.test(ip) ? ip : "unknown";
        if (!(await env.SIGNAL_LIMIT.limit({ key })).success) deny(429);
      }
      return await env.SIGNALING_MAILBOX.get(env.SIGNALING_MAILBOX.idFromName("uap-signaling-v1")).fetch(request);
    } catch (error) { return genericError(error, origin); }
  },
};
