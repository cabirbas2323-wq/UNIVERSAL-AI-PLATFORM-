/** Bounded, operator-issued staging invitations. Bearer values are never stored.
 * An invitation authorizes one specific public key, not anyone holding a code. */
import { exactKeys, validCapabilityToken, WireError } from "./http-signaling-protocol.js";

export const DEVICE_INVITE_KEY = "signaling-device-invites-v1";
export const DEVICE_INVITE_TTL_MS = 10 * 60_000;
export const DEVICE_INVITE_RETENTION_MS = 24 * 60 * 60_000;
const ACTIVE_CAP = 8, DAILY_CAP = 24, HOURLY_CAP = 6, MINUTE_CAP = 2;
export const DEVICE_INVITE_ATTEMPT_CAP = 5;
const SHA = /^[a-f0-9]{64}$/;

type Invite = {
  hash: string;
  origin: string;
  fingerprint: string;
  issuedAt: number;
  expiresAt: number;
  attempts: number;
  status: "active" | "consumed" | "revoked";
};
export type DeviceInvites = { schemaVersion: 1; invites: Invite[] };
/** Invitation envelopes are flat. Reject duplicate decoded member names or
 * nested containers before the exact-field/type checks. Native parser first
 * validates syntax, then this bounded linear pass catches ambiguous aliases. */
export function parseInviteJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  const keys = new Set<string>();
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "{" || char === "[") {
      if (++depth > 1 || char === "[") throw new WireError(400);
    } else if (char === "}") depth--;
    else if (char === '"') {
      const start = i;
      for (i++; i < text.length; i++) {
        if (text[i] === "\\") i++;
        else if (text[i] === '"') break;
      }
      let next = i + 1;
      while (next < text.length && /[ \t\r\n]/.test(text[next])) next++;
      if (text[next] === ":") {
        const key: string = JSON.parse(text.slice(start, i + 1));
        if (keys.has(key)) throw new WireError(400);
        keys.add(key);
      }
    }
  }
  return parsed;
}
export function validDeviceInviteToken(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("uapi1_") && validCapabilityToken(value.slice(6));
}
export function validDeviceFingerprint(value: unknown): value is string {
  return typeof value === "string" && SHA.test(value);
}
function time(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function https(value: unknown): value is string {
  try { return typeof value === "string" && value.length <= 253 && value.startsWith("https://") && new URL(value).origin === value; }
  catch { return false; }
}
function invalid(): never { throw new WireError(503); }
function active(i: Invite, now: number): boolean { return i.status === "active" && i.expiresAt > now; }

export function invitesAt(raw: DeviceInvites | undefined, now: number): DeviceInvites {
  if (raw === undefined) return { schemaVersion: 1, invites: [] };
  if (!exactKeys(raw, ["schemaVersion", "invites"]) || raw.schemaVersion !== 1 ||
      !Array.isArray(raw.invites) || raw.invites.length > DAILY_CAP) invalid();
  const hashes = new Set<string>(), activeKeys = new Set<string>();
  let previous = 0, live = 0;
  for (const i of raw.invites) {
    if (!exactKeys(i, ["hash", "origin", "fingerprint", "issuedAt", "expiresAt", "attempts", "status"]) ||
        !validDeviceFingerprint(i.hash) || hashes.has(i.hash) || !https(i.origin) ||
        !validDeviceFingerprint(i.fingerprint) || !time(i.issuedAt) || i.issuedAt < previous || i.issuedAt > now ||
        !time(i.expiresAt) || i.expiresAt !== i.issuedAt + DEVICE_INVITE_TTL_MS ||
        !Number.isSafeInteger(i.issuedAt + DEVICE_INVITE_RETENTION_MS) ||
        !time(i.attempts) || i.attempts > DEVICE_INVITE_ATTEMPT_CAP ||
        !["active","consumed","revoked"].includes(i.status) || (i.status === "consumed" && i.attempts === 0)) invalid();
    hashes.add(i.hash); previous = i.issuedAt;
    if (active(i, now)) {
      if (++live > ACTIVE_CAP || activeKeys.has(i.fingerprint)) invalid();
      activeKeys.add(i.fingerprint);
    }
  }
  return { schemaVersion: 1, invites: raw.invites.filter(i => i.issuedAt + DEVICE_INVITE_RETENTION_MS > now) };
}
export function issueDeviceInvite(state: DeviceInvites, hash: string, origin: string, fingerprint: string, now: number): Invite {
  if (state.invites.length >= DAILY_CAP || state.invites.filter(i => i.issuedAt > now - 60*60_000).length >= HOURLY_CAP ||
      state.invites.filter(i => i.issuedAt > now - 60_000).length >= MINUTE_CAP ||
      state.invites.filter(i => active(i, now)).length >= ACTIVE_CAP ||
      state.invites.some(i => i.hash === hash)) throw new WireError(429);
  if (state.invites.some(i => active(i, now) && i.fingerprint === fingerprint)) throw new WireError(403);
  const invite: Invite = { hash, origin, fingerprint, issuedAt: now, expiresAt: now + DEVICE_INVITE_TTL_MS, attempts: 0, status: "active" };
  state.invites.push(invite);
  return invite;
}
/** Exact scoped lookup, including expired/consumed/revoked rejection. */
export function activeDeviceInvite(state: DeviceInvites, hash: string, origin: string, fingerprint: string, now: number): Invite {
  const invite = state.invites.find(i => i.hash === hash && i.origin === origin && i.fingerprint === fingerprint && active(i, now));
  if (!invite) throw new WireError(403);
  return invite;
}
export function reserveInviteProofAttempt(invite: Invite): void {
  if (invite.attempts >= DEVICE_INVITE_ATTEMPT_CAP) throw new WireError(429);
  invite.attempts++;
}
export function revokeDeviceInvite(state: DeviceInvites, hash: string, origin: string, now: number): void {
  const i = state.invites.find(i => i.hash === hash && i.origin === origin && active(i, now));
  if (i) i.status = "revoked";
}
/** Direct operator enrollment supersedes any previously issued invite for that key.
 * Revoking a device must not leave a still-live route to restore the same key. */
export function revokeInvitesForFingerprint(state: DeviceInvites, fingerprint: string, now: number): void {
  for (const i of state.invites) if (i.fingerprint === fingerprint && active(i, now)) i.status = "revoked";
}
export function inviteCleanupTimes(state: DeviceInvites, now: number): number[] {
  return state.invites.flatMap(i => [i.issuedAt + DEVICE_INVITE_RETENTION_MS, ...(active(i, now) ? [i.expiresAt] : [])]);
}
