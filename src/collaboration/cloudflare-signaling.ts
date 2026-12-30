/**
 * EXPERIMENTAL Cloudflare signaling-only reference. No cloud deployment or
 * accounts are configured. Web standards only; no Node crypto dependency.
 * One bounded singleton Durable Object coordinates small installations.
 */
import {
  SIGNALING_TTL_MS, routeFrom, isAllowedTransport, exactKeys, validCapabilityToken,
  validCreateGrantToken, validConnectionId, cleanHttpSignal, readBoundedJson, WireError,
} from "./http-signaling-protocol.js";
import { inspectDevicePublicIdentity, makeDeviceGrantChallenge, verifyDeviceChallengeRequest,
  verifyDeviceGrantProof, verifyDeviceEnrollmentInvite } from "./device-provisioning-proof.js";
import { APPROVAL_MS, DEVICE_CAP, DEVICE_KEY, approved, checkBudget, checkChallenge, checkRequest,
  deviceRoute, devicesAt, type Devices } from "./device-enrollment.js";
import { DEVICE_INVITE_KEY, DEVICE_INVITE_TTL_MS, validDeviceInviteToken, validDeviceFingerprint,
  invitesAt, issueDeviceInvite, activeDeviceInvite, reserveInviteProofAttempt, revokeDeviceInvite,
  inviteCleanupTimes, revokeInvitesForFingerprint, parseInviteJson, type DeviceInvites } from "./device-enrollment-invite.js";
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
type CreateGrantState = {
  schemaVersion: 1;
  grants: Array<{ hash: string; expiresAt: number }>;
  issueMinute: number;
  issueCount: number;
  audit: Array<{ action: "issued" | "consumed" | "revoked" | "expired"; hash: string; at: number }>;
};
export interface SignalingHandlerOptions {
  storage: AtomicSignalingStorage;
  /** Trusted operator-provisioned random 32-byte base64url secret. */
  operatorToken?: string;
  devicePilot?: boolean;
  deviceOrigin?: string;
  /** Exactly one explicit Origin; never "*", no credentials. */
  allowedOrigin?: string;
  /** Tests only: deployed worker always requires HTTPS. */
  allowLoopbackHttp?: boolean;
  now?: () => number;
  maxConnections?: number;
  maxRoomRequestsPerMinute?: number;
  maxCreatesPerMinute?: number;
  /** Durable per-minute issue budget for operator-authenticated scoped grants. */
  maxGrantsPerMinute?: number;
  maxRequestsPerTenSeconds?: number;
  /** Separately bounded close admission lane; not a DDoS defense. */
  maxCloseRequestsPerTenSeconds?: number;
}
const KEY = "signaling-mailboxes-v1";
const GRANTS_KEY = "signaling-create-grants-v1";
const HARD_CONNECTION_CAP = 16;
const HARD_GRANT_CAP = 128;
const HARD_GRANT_AUDIT_CAP = 256;
const GRANT_AUDIT_RETENTION_MS = 24 * 60 * 60_000;
const GRANT_TTL_MS = 5 * 60_000;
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
function randomGrantToken(): string { return "uapg1_" + randomToken(); }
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
  const match = /^Bearer (.+)$/.exec(authorization);
  if (!match || (!validCapabilityToken(match[1]) && !validCreateGrantToken(match[1]))) deny();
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
function validateGrantState(raw: CreateGrantState | undefined, minute: number): CreateGrantState {
  if (raw === undefined) return { schemaVersion: 1, grants: [], issueMinute: minute, issueCount: 0, audit: [] };
  if (!exactKeys(raw, ["schemaVersion", "grants", "issueMinute", "issueCount", "audit"]) || raw.schemaVersion !== 1 ||
      !Array.isArray(raw.grants) || raw.grants.length > HARD_GRANT_CAP || !count(raw.issueMinute) || !count(raw.issueCount) ||
      !Array.isArray(raw.audit) || raw.audit.length > HARD_GRANT_AUDIT_CAP) deny(503);
  const seen = new Set<string>();
  for (const grant of raw.grants) {
    if (!exactKeys(grant, ["hash", "expiresAt"]) || !validHash(grant.hash) || seen.has(grant.hash) || !count(grant.expiresAt)) deny(503);
    seen.add(grant.hash);
  }
  for (const item of raw.audit) {
    if (!exactKeys(item, ["action", "hash", "at"]) || !["issued", "consumed", "revoked", "expired"].includes(item.action) ||
        !validHash(item.hash) || !count(item.at)) deny(503);
  }
  return raw;
}
function pruneGrantState(state: CreateGrantState, now: number): CreateGrantState {
  const expired = state.grants.filter(grant => grant.expiresAt <= now);
  state.grants = state.grants.filter(grant => grant.expiresAt > now);
  for (const grant of expired) state.audit.push({ action: "expired", hash: grant.hash, at: now });
  state.audit = state.audit.filter(item => item.at + GRANT_AUDIT_RETENTION_MS > now).slice(-HARD_GRANT_AUDIT_CAP);
  return state;
}
function issueGrant(state: CreateGrantState, hash: string, expiry: number, now: number, limit: number) {
  const minute = currentMinute(now);
  if (state.issueMinute > minute || state.grants.length >= HARD_GRANT_CAP ||
      state.grants.some(g => g.hash === hash)) deny(429);
  if (state.issueMinute !== minute) { state.issueMinute = minute; state.issueCount = 0; }
  if (state.issueCount >= limit) deny(429);
  state.issueCount++;
  state.grants.push({ hash, expiresAt: expiry });
  state.audit.push({ action: "issued", hash, at: now });
  state.audit = state.audit.slice(-HARD_GRANT_AUDIT_CAP);
}
function currentMinute(now: number): number { return Math.floor(now / 60_000); }
function checkedTime(clock: () => number): number {
  const now = clock();
  if (!count(now) || !Number.isSafeInteger(now + SIGNALING_TTL_MS) || !Number.isSafeInteger(now + GRANT_AUDIT_RETENTION_MS)) deny(503);
  return now;
}

export function createSignalingHandler(options: SignalingHandlerOptions) {
  const clock = options.now ?? Date.now;
  const cap = numberLimit(options.maxConnections, 8, HARD_CONNECTION_CAP);
  const roomLimit = numberLimit(options.maxRoomRequestsPerMinute, 200, 600);
  const createLimit = numberLimit(options.maxCreatesPerMinute, 8, 32);
  const grantLimit = numberLimit(options.maxGrantsPerMinute, 8, 32);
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
        } else if (raw !== undefined) await tx.put(KEY, state);
        const grantsRaw = await tx.get<CreateGrantState>(GRANTS_KEY);
        const grantsState = pruneGrantState(validateGrantState(grantsRaw, currentMinute(now)), now);
        if (grantsState.grants.length === 0 && grantsState.audit.length === 0 && grantsState.issueMinute < currentMinute(now)) {
          if (grantsRaw !== undefined) await tx.delete(GRANTS_KEY);
        } else if (grantsRaw !== undefined) await tx.put(GRANTS_KEY, grantsState);
        const times = active.map(room => room.expiresAt).concat(grantsState.grants.map(grant => grant.expiresAt));
        if (raw !== undefined && state.createMinute === currentMinute(now)) times.push((state.createMinute + 1) * 60_000);
        if (grantsRaw !== undefined && grantsState.issueMinute === currentMinute(now)) times.push((grantsState.issueMinute + 1) * 60_000);
        for (const event of grantsState.audit) times.push(event.at + GRANT_AUDIT_RETENTION_MS);
        const registry = await tx.get<Devices>(DEVICE_KEY);
        if (registry !== undefined) {
          const current = devicesAt(registry, now);
          for (const d of current.devices) {
            times.push(d.approvedAt + APPROVAL_MS);
            if (d.pending) times.push(d.pending.expiresAt);
          }
          if (current.devices.length) await tx.put(DEVICE_KEY, current);
          else await tx.delete(DEVICE_KEY);
        }
        const invites = await tx.get<DeviceInvites>(DEVICE_INVITE_KEY);
        if (invites !== undefined) {
          const current = invitesAt(invites, now);
          times.push(...inviteCleanupTimes(current, now));
          if (current.invites.length) await tx.put(DEVICE_INVITE_KEY, current);
          else await tx.delete(DEVICE_INVITE_KEY);
        }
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
        const pilot = deviceRoute(url, options.devicePilot === true, options.deviceOrigin);
        const route = pilot ?? routeFrom(url);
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
        const signed = pilot === "device-challenge" || pilot === "device-grant";
        const redeemInvite = pilot === "redeem-device-invite";
        const auth = redeemInvite
          ? /^Bearer (uapi1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])$/.exec(request.headers.get("authorization") ?? "")?.[1]
          : signed ? /^Bearer uapd1_([A-Za-z0-9_-]{86})$/.exec(request.headers.get("authorization") ?? "")?.[1]
          : readAuth(request);
        if (!auth) deny();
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
        const isInviteRoute = redeemInvite || pilot === "issue-device-invite" || pilot === "revoke-device-invite";
        const body = await readBoundedJson(request, isInviteRoute ? parseInviteJson : undefined);
        if (pilot) {
          const target = url.origin;
          if (!signed && !redeemInvite && !equalHash(await hash(auth), await hash(configured))) deny();
          if (pilot === "issue-device-invite") {
            if (!exactKeys(body, ["fingerprint"]) || !validDeviceFingerprint(body.fingerprint)) deny(400);
            const fingerprint = body.fingerprint, invitation = "uapi1_" + randomToken(), inviteHash = await hash(invitation);
            const expiresAt = await serial(async () => {
              await armBeforeWrite(checkedTime(clock) + DEVICE_INVITE_TTL_MS);
              return storage.transaction(async tx => {
                const time = checkedTime(clock), state = invitesAt(await tx.get<DeviceInvites>(DEVICE_INVITE_KEY), time);
                const registry = devicesAt(await tx.get<Devices>(DEVICE_KEY), time);
                if (registry.devices.length >= DEVICE_CAP) deny(429);
                if (registry.devices.some(d => d.fingerprint === fingerprint)) deny();
                const issued = issueDeviceInvite(state, inviteHash, target, fingerprint, time);
                await tx.put(DEVICE_INVITE_KEY, invitesAt(state, time));
                return issued.expiresAt;
              });
            });
            return response({ invitation, expiresAt }, 201, origin);
          }
          if (pilot === "revoke-device-invite") {
            if (!exactKeys(body, ["invitation"]) || !validDeviceInviteToken(body.invitation)) deny(400);
            const inviteHash = await hash(body.invitation);
            await serial(() => storage.transaction(async tx => {
              const raw = await tx.get<DeviceInvites>(DEVICE_INVITE_KEY);
              if (raw === undefined) return;
              const time = checkedTime(clock), state = invitesAt(raw, time);
              revokeDeviceInvite(state, inviteHash, target, time);
              if (state.invites.length) await tx.put(DEVICE_INVITE_KEY, invitesAt(state, time));
              else await tx.delete(DEVICE_INVITE_KEY);
            }));
            return response({ ok: true }, 200, origin);
          }
          if (redeemInvite) {
            if (!exactKeys(body, ["spki", "fingerprint", "signature"]) ||
                typeof body.spki !== "string" || !/^[A-Za-z0-9_-]{121}[AQgw]$/.test(body.spki) ||
                !validDeviceFingerprint(body.fingerprint) || typeof body.signature !== "string" ||
                !/^[A-Za-z0-9_-]{85}[AQgw]$/.test(body.signature) || !validDeviceInviteToken(auth)) deny(400);
            const fingerprint = body.fingerprint, inviteHash = await hash(auth);
            // Spend a bounded durable attempt *before* expensive public key verification.
            // Unknown/mismatched tokens create no durable records; bad proofs never enroll.
            await serial(() => storage.transaction(async tx => {
              const time = checkedTime(clock), state = invitesAt(await tx.get<DeviceInvites>(DEVICE_INVITE_KEY), time);
              const invite = activeDeviceInvite(state, inviteHash, target, fingerprint, time);
              reserveInviteProofAttempt(invite);
              await tx.put(DEVICE_INVITE_KEY, invitesAt(state, time));
            }));
            const identity = await verifyDeviceEnrollmentInvite(body.spki, fingerprint, target, auth, body.signature);
            if (!identity) deny();
            const deviceId = randomId(), revision = randomId();
            await serial(async () => {
              await armBeforeWrite(checkedTime(clock) + APPROVAL_MS);
              await storage.transaction(async tx => {
                const time = checkedTime(clock), inviteState = invitesAt(await tx.get<DeviceInvites>(DEVICE_INVITE_KEY), time);
                const invite = activeDeviceInvite(inviteState, inviteHash, target, fingerprint, time);
                const state = devicesAt(await tx.get<Devices>(DEVICE_KEY), time);
                if (invite.attempts < 1) deny();
                if (state.devices.length >= DEVICE_CAP) deny(429);
                if (state.devices.some(d => d.fingerprint === fingerprint)) deny();
                state.devices.push({ ...identity, deviceId, revision, approvedAt: time, origin: target,
                  lastRequest: null, pending: null, issued: [] });
                invite.status = "consumed";
                // One transaction: a consumed invitation can never exist without enrollment,
                // and a successfully approved device cannot retain a usable invitation.
                await tx.put(DEVICE_KEY, devicesAt(state, time));
                await tx.put(DEVICE_INVITE_KEY, invitesAt(inviteState, time));
              });
            });
            return response({ deviceId }, 201, origin);
          }
          if (pilot === "enroll-device") {
            if (!exactKeys(body, ["spki", "fingerprint"])) deny(400);
            const identity = await inspectDevicePublicIdentity(body.spki).catch(() => deny());
            if (identity.fingerprint !== body.fingerprint) deny();
            const deviceId = randomId(), revision = randomId();
            await serial(async () => {
              await armBeforeWrite(checkedTime(clock) + APPROVAL_MS);
              await storage.transaction(async tx => {
                const raw = await tx.get<Devices>(DEVICE_KEY);
                const approvedAt = checkedTime(clock), state = devicesAt(raw, approvedAt);
                if (state.devices.length >= DEVICE_CAP) deny(429);
                if (state.devices.some(d => d.fingerprint === identity.fingerprint)) deny();
                state.devices.push({ ...identity, deviceId, revision, approvedAt, origin: target,
                  lastRequest: null, pending: null, issued: [] });
                await tx.put(DEVICE_KEY, devicesAt(state, approvedAt));
                const rawInvites = await tx.get<DeviceInvites>(DEVICE_INVITE_KEY);
                if (rawInvites !== undefined) {
                  const invites = invitesAt(rawInvites, approvedAt);
                  revokeInvitesForFingerprint(invites, identity.fingerprint, approvedAt);
                  await tx.put(DEVICE_INVITE_KEY, invitesAt(invites, approvedAt));
                }
              });
            });
            return response({ deviceId }, 201, origin);
          }
          if (typeof body !== "object" || !body || !("deviceId" in body) || !validConnectionId(body.deviceId)) deny();
          const id = body.deviceId;
          if (pilot === "revoke-device") {
            if (!exactKeys(body, ["deviceId"])) deny(400);
            await serial(() => storage.transaction(async tx => {
              const raw = await tx.get<Devices>(DEVICE_KEY), grants = await tx.get<CreateGrantState>(GRANTS_KEY);
              const time = checkedTime(clock), state = devicesAt(raw, time);
              const device = approved(state, id, target);
              const hashes = new Set(device.issued.map(item => item.hash));
              const ledger = pruneGrantState(validateGrantState(grants, currentMinute(time)), time);
              for (const g of ledger.grants) {
                if (hashes.has(g.hash)) ledger.audit.push({ action: "revoked", hash: g.hash, at: time });
              }
              ledger.audit = ledger.audit.slice(-HARD_GRANT_AUDIT_CAP);
              ledger.grants = ledger.grants.filter(g => !hashes.has(g.hash));
              state.devices = state.devices.filter(d => d.deviceId !== id);
              if (grants) await tx.put(GRANTS_KEY, ledger);
              if (state.devices.length) await tx.put(DEVICE_KEY, state);
              else await tx.delete(DEVICE_KEY);
              const rawInvites = await tx.get<DeviceInvites>(DEVICE_INVITE_KEY);
              if (rawInvites !== undefined) {
                const invites = invitesAt(rawInvites, time);
                revokeInvitesForFingerprint(invites, device.fingerprint, time);
                await tx.put(DEVICE_INVITE_KEY, invitesAt(invites, time));
              }
            }));
            return response({ ok: true }, 200, origin);
          }
          // Detached snapshot only. No key import, signature verification or randomness in a retryable callback.
          const snapshot = await storage.transaction(async tx => {
            const state = devicesAt(await tx.get<Devices>(DEVICE_KEY), checkedTime(clock));
            return approved(state, id, target);
          });
          if (pilot === "device-challenge") {
            if (!exactKeys(body, ["deviceId","issuedAt"])) deny();
            const at = (body as Record<string, unknown>).issuedAt;
            checkRequest(snapshot, at, checkedTime(clock));
            if (!await verifyDeviceChallengeRequest(snapshot, target, id, at, auth)) deny();
            const challenge = await serial(async () => {
              const ch = makeDeviceGrantChallenge(target, id, checkedTime(clock));
              await armBeforeWrite(ch.expiresAt);
              return storage.transaction(async tx => {
                const raw = await tx.get<Devices>(DEVICE_KEY);
                const time = checkedTime(clock), state = devicesAt(raw, time);
                const d = approved(state, id, target, snapshot);
                checkRequest(d, at, time);
                checkBudget(d, time);
                if (ch.expiresAt > d.approvedAt + APPROVAL_MS || ch.expiresAt <= time) deny();
                d.lastRequest = at;
                d.pending = ch;
                await tx.put(DEVICE_KEY, devicesAt(state, time));
                return ch;
              });
            });
            return response(challenge, 201, origin);
          }
          checkChallenge(snapshot, body);
          if (!await verifyDeviceGrantProof({ challenge: body, signature: auth, enrolledSpki: snapshot.spki,
              enrolledFingerprint: snapshot.fingerprint, expectedOrigin: target, expectedDeviceId: id, now: checkedTime(clock) })) deny();
          const grant = randomGrantToken(), grantHash = await hash(grant);
          const expiresAt = await serial(async () => {
            const expiry = Math.min(checkedTime(clock) + GRANT_TTL_MS, snapshot.approvedAt + APPROVAL_MS);
            await armBeforeWrite(expiry);
            return storage.transaction(async tx => {
              const raw = await tx.get<Devices>(DEVICE_KEY), grants = await tx.get<CreateGrantState>(GRANTS_KEY);
              const time = checkedTime(clock), state = devicesAt(raw, time);
              const d = approved(state, id, target, snapshot);
              checkChallenge(d, body);
              checkBudget(d, time);
              if (expiry <= time || expiry > time + GRANT_TTL_MS) deny();
              const ledger = pruneGrantState(validateGrantState(grants, currentMinute(time)), time);
              issueGrant(ledger, grantHash, expiry, time, grantLimit);
              d.pending = null;
              d.issued.push({hash: grantHash, at: time});
              await tx.put(GRANTS_KEY, ledger);
              await tx.put(DEVICE_KEY, devicesAt(state, time));
              return expiry;
            });
          });
          return response({ grant, expiresAt }, 201, origin);
        }
        const expected = route === "create" || route === "grant" ? [] : route === "revoke-grant" ? ["grant"] :
          route === "publish" ? ["connectionId", "description"] : ["connectionId"];
        if (!exactKeys(body, expected)) deny(400);
        const digest = await hash(auth);
        if (route === "grant") {
          if (!equalHash(digest, await hash(configured))) deny();
          const token = randomGrantToken(), grantHash = await hash(token);
          const expiresAt = await serial(async () => {
            const time = checkedTime(clock), expiry = time + GRANT_TTL_MS;
            await armBeforeWrite(expiry);
            return storage.transaction(async tx => {
              const state = pruneGrantState(validateGrantState(await tx.get<CreateGrantState>(GRANTS_KEY), currentMinute(time)), time);
              issueGrant(state, grantHash, expiry, time, grantLimit);
              await tx.put(GRANTS_KEY, state);
              return expiry;
            });
          });
          return response({ grant: token, expiresAt }, 201, origin);
        }
        if (route === "revoke-grant") {
          if (!equalHash(digest, await hash(configured)) || !validCreateGrantToken(body.grant)) deny();
          const grantHash = await hash(body.grant);
          await serial(() => storage.transaction(async tx => {
            const time = checkedTime(clock);
            const state = pruneGrantState(validateGrantState(await tx.get<CreateGrantState>(GRANTS_KEY), currentMinute(time)), time);
            const wasPresent = state.grants.some(grant => equalHash(grantHash, grant.hash));
            state.grants = state.grants.filter(grant => !equalHash(grantHash, grant.hash));
            if (wasPresent) state.audit.push({ action: "revoked", hash: grantHash, at: time });
            state.audit = state.audit.slice(-HARD_GRANT_AUDIT_CAP);
            if (state.grants.length === 0 && state.audit.length === 0 && state.issueMinute < currentMinute(time)) await tx.delete(GRANTS_KEY);
            else await tx.put(GRANTS_KEY, state);
          }));
          return response({ ok: true }, 200, origin);
        }
        if (route === "create") {
          const operatorAuthorized = equalHash(digest, await hash(configured));
          if (!operatorAuthorized) {
            const time = checkedTime(clock);
            const mayCreate = await storage.transaction(async tx => {
              const grantsState = validateGrantState(await tx.get<CreateGrantState>(GRANTS_KEY), currentMinute(time));
              return grantsState.grants.some(grant => grant.expiresAt > time && equalHash(digest, grant.hash));
            });
            if (!mayCreate) deny();
          }
          // Precompute randomness outside transaction callback (which may retry).
          const id = randomId(), token = randomToken(), ticket = randomToken();
          const ownerHash = await hash(token), ticketHash = await hash(ticket);
          const created = await serial(async () => {
            const time = checkedTime(clock), expiresAt = time + SIGNALING_TTL_MS;
            await armBeforeWrite(expiresAt);
            return storage.transaction(async tx => {
              const grantsState = validateGrantState(await tx.get<CreateGrantState>(GRANTS_KEY), currentMinute(time));
              const state = validateState(await tx.get<State>(KEY), currentMinute(time));
              state.rooms = state.rooms.filter(room => room.expiresAt > time);
              if (state.rooms.length >= cap || state.rooms.some(room => room.id === id)) deny(429);
              const minute = currentMinute(time);
              if (state.createMinute !== minute) { state.createMinute = minute; state.createCount = 0; }
              if (state.createCount >= createLimit) deny(429);
              let grantIndex = -1;
              if (!operatorAuthorized) {
                grantIndex = grantsState.grants.findIndex(grant => grant.expiresAt > time && equalHash(digest, grant.hash));
                if (grantIndex < 0) deny();
              }
              state.createCount++;
              if (grantIndex >= 0) {
                const [grant] = grantsState.grants.splice(grantIndex, 1);
                grantsState.audit.push({ action: "consumed", hash: grant.hash, at: time });
                grantsState.audit = grantsState.audit.slice(-HARD_GRANT_AUDIT_CAP);
                if (grantsState.grants.length === 0 && grantsState.audit.length === 0 && grantsState.issueMinute < currentMinute(time)) await tx.delete(GRANTS_KEY);
                else await tx.put(GRANTS_KEY, grantsState);
              }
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
  SIGNALING_DEVICE_PILOT?: string;
  SIGNALING_DEVICE_ORIGIN?: string;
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
      devicePilot: env.SIGNALING_DEVICE_PILOT === "staging" && !!env.SIGNAL_LIMIT,
      deviceOrigin: env.SIGNALING_DEVICE_ORIGIN,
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
      const pilot = deviceRoute(url, env.SIGNALING_DEVICE_PILOT === "staging" && !!env.SIGNAL_LIMIT, env.SIGNALING_DEVICE_ORIGIN);
      const route = pilot ?? routeFrom(url);
      if (!route) deny(404);
      if (request.headers.has("upgrade")) deny(405);
      if (request.method !== "POST" && request.method !== "OPTIONS") deny(405);
      if (!validCapabilityToken(env.SIGNALING_OPERATOR_TOKEN) || !env.SIGNALING_MAILBOX) deny(503);
      if (env.SIGNAL_LIMIT && request.method === "POST" && (pilot || ["grant", "revoke-grant", "create", "join"].includes(route))) {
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
