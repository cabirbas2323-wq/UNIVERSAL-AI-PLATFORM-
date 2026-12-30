import { exactKeys, SIGNALING_BASE_PATH, validCapabilityToken, validConnectionId, WireError } from "./http-signaling-protocol.js";
import { DEVICE_PROOF_TTL_MS, type DeviceGrantChallenge, type DevicePublicIdentity } from "./device-provisioning-proof.js";

export const DEVICE_KEY = "signaling-devices-v1";
const routes = ["enroll-device", "revoke-device", "device-challenge", "device-grant", "issue-device-invite", "redeem-device-invite", "revoke-device-invite"] as const;
export function deviceRoute(url: URL, enabled: boolean, target?: string) {
  if (!enabled || url.protocol !== "https:" || target !== url.origin || target.length > 253 || url.search || url.hash) return null;
  return routes.find(r => url.pathname === SIGNALING_BASE_PATH + "/" + r) ?? null;
}

const MINUTE = 60_000, HOUR = 60 * MINUTE;
export const APPROVAL_MS = 24 * HOUR;
export const DEVICE_CAP = 8;
const DAILY_CAP = 24;
type Device = DevicePublicIdentity & {
  deviceId: string;
  revision: string;
  origin: string;
  approvedAt: number;
  lastRequest: number | null;
  pending: DeviceGrantChallenge | null;
  // Retain even consumed hashes until approval expiry for quota accounting.
  issued: Array<{hash: string; at: number}>;
};
export type Devices = { schemaVersion: 1; devices: Device[] };
function invalid(): never { throw new WireError(503); }
function timestamp(n: unknown): n is number { return typeof n === "number" && Number.isSafeInteger(n) && n >= 0; }
function digest(n: unknown) { return typeof n === "string" && /^[a-f0-9]{64}$/.test(n); }
function https(value: unknown) {
  try { return typeof value === "string" && value.length <= 253 && value.startsWith("https://") && new URL(value).origin === value; }
  catch { return false; }
}
export function devicesAt(raw: Devices | undefined, now: number): Devices {
  if (raw === undefined) return { schemaVersion: 1, devices: [] };
  if (!exactKeys(raw, ["schemaVersion","devices"]) || raw.schemaVersion !== 1 ||
      !Array.isArray(raw.devices) || raw.devices.length > DEVICE_CAP) invalid();
  const seen = new Set<string>();
  for (const d of raw.devices) {
    if (!exactKeys(d, ["deviceId","revision","origin","spki","fingerprint","approvedAt","lastRequest","pending","issued"]) ||
        !validConnectionId(d.deviceId) || !validConnectionId(d.revision) || !https(d.origin) ||
        typeof d.spki !== "string" || !/^[A-Za-z0-9_-]{121}[AQgw]$/.test(d.spki) || !digest(d.fingerprint) ||
        !timestamp(d.approvedAt) || d.approvedAt > now || !Array.isArray(d.issued) || d.issued.length > DAILY_CAP ||
        (d.lastRequest !== null && (!timestamp(d.lastRequest) || d.lastRequest > now || d.lastRequest < d.approvedAt ||
          d.lastRequest >= d.approvedAt + APPROVAL_MS))) invalid();
    for (const key of [d.deviceId, d.revision, d.fingerprint]) {
      if (seen.has(key)) invalid();
      seen.add(key);
    }
    let previous = d.approvedAt;
    for (const item of d.issued) {
      if (!exactKeys(item, ["hash","at"]) || !digest(item.hash) || seen.has(item.hash) ||
          !timestamp(item.at) || item.at < previous || item.at > now || item.at >= d.approvedAt + APPROVAL_MS ||
          d.lastRequest === null) invalid();
      previous = item.at;
      seen.add(item.hash);
    }
    const p = d.pending;
    if (p !== null) {
      if (!exactKeys(p, ["v","action","origin","deviceId","nonce","expiresAt"]) || p.v !== 1 ||
          p.action !== "create-grant" || p.deviceId !== d.deviceId || p.origin !== d.origin ||
          !validCapabilityToken(p.nonce) || !timestamp(p.expiresAt) || d.lastRequest === null ||
          p.expiresAt - DEVICE_PROOF_TTL_MS < Math.max(d.lastRequest, previous) ||
          p.expiresAt > d.approvedAt + APPROVAL_MS || p.expiresAt - DEVICE_PROOF_TTL_MS > now) invalid();
      if (p.expiresAt <= now) d.pending = null;
    }
  }
  raw.devices = raw.devices.filter(d => d.approvedAt + APPROVAL_MS > now);
  return raw;
}
export function approved(state: Devices, id: string, origin: string, snapshot?: Device): Device {
  const d = state.devices.find(item => item.deviceId === id && item.origin === origin);
  if (!d || (snapshot && (d.revision !== snapshot.revision || d.spki !== snapshot.spki ||
      d.fingerprint !== snapshot.fingerprint || d.approvedAt !== snapshot.approvedAt))) throw new WireError(403);
  return d;
}
export function checkRequest(d: Device, at: unknown, now: number): asserts at is number {
  if (!timestamp(at) || at < d.approvedAt || at > now || now - at >= 30_000 ||
      (d.lastRequest !== null && at <= d.lastRequest) || d.pending) throw new WireError(403);
}
export function checkChallenge(d: Device, body: unknown) {
  const p = d.pending;
  if (!p || !exactKeys(body, Object.keys(p)) || Object.entries(p).some(([k,v]) => body[k] !== v)) throw new WireError(403);
}
export function checkBudget(d: Device, now: number) {
  if (d.issued.length >= DAILY_CAP || d.issued.filter(i => i.at > now - HOUR).length >= 6 ||
      d.issued.filter(i => i.at > now - MINUTE).length >= 2) throw new WireError(429);
}
