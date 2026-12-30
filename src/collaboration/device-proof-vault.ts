/** Explicit, browser-local storage for experimental device grant proofs.
 * IndexedDB is isolated by the app's browser origin, NOT by signaling origin;
 * the latter is additionally an exact canonical HTTPS record key. Same-origin
 * scripts/compromise can use the nonextractable CryptoKey (or delete/replace
 * it). Binding a local device ID is not enrollment/authorization, and local
 * forget is not remote revocation. No automatic scan, network or grant. */
import {
  generateDeviceProofIdentity, signDeviceGrantProof, signDeviceChallengeRequest, signDeviceEnrollmentInvite,
  type DeviceGrantChallenge, type DevicePublicIdentity,
} from "./device-provisioning-proof.js";

const DB = "uap-device-proof-vault-v1";
const STORE = "identities";
const MAX_RECORDS = 16;
const MAX_ACTIVE = 32;
const TIMEOUT = 5_000;
const CHALLENGE_FIELDS = ["v", "action", "origin", "deviceId", "nonce", "expiresAt"] as const;

export interface BrowserDeviceProofMetadata extends DevicePublicIdentity {
  readonly origin: string;
  readonly deviceId: string | null;
}
export interface BrowserDeviceProofVault {
  create(origin: string): Promise<BrowserDeviceProofMetadata>;
  read(origin: string): Promise<BrowserDeviceProofMetadata | null>;
  bind(origin: string, expectedFingerprint: string, approvedDeviceId: string): Promise<BrowserDeviceProofMetadata>;
  sign(origin: string, expectedFingerprint: string, approvedDeviceId: string, approvedChallenge: unknown): Promise<string>;
  signChallengeRequest(origin: string, expectedFingerprint: string, approvedDeviceId: string, issuedAt: number): Promise<string>;
  signEnrollmentInvite(origin: string, expectedFingerprint: string, invitation: string): Promise<string>;
  forget(origin: string, expectedFingerprint: string): Promise<boolean>;
}

interface StoredIdentity {
  readonly v: 1;
  readonly origin: string;
  readonly generation: string;
  readonly spki: string;
  readonly fingerprint: string;
  readonly deviceId: string | null;
  readonly privateKey: CryptoKey;
}
interface Active { origin: string; fingerprint?: string; cancelled: boolean }
function invalid(): Error { return new Error("Local device proof vault invalid or unavailable."); }
function fail(): never { throw invalid(); }
function requireOrigin(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length > 253) fail();
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.origin !== value || url.username || url.password) fail();
  } catch { fail(); }
}
function requireFingerprint(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) fail();
}
function requireDeviceId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{32}$/.test(value)) fail();
}
function requireFreshRequestTime(issuedAt: unknown): asserts issuedAt is number {
  const now=Date.now();
  if(typeof issuedAt!=="number"||!Number.isSafeInteger(issuedAt)||issuedAt<0||issuedAt>now||now-issuedAt>=30_000)fail();
}
function copyChallenge(input: unknown): DeviceGrantChallenge {
  try {
    if (typeof input !== "object" || input === null || Array.isArray(input)) fail();
    const proto = Object.getPrototypeOf(input);
    const keys = Reflect.ownKeys(input);
    if ((proto !== Object.prototype && proto !== null) || keys.length !== CHALLENGE_FIELDS.length ||
        keys.some(k => typeof k !== "string" || !CHALLENGE_FIELDS.includes(k as typeof CHALLENGE_FIELDS[number]))) fail();
    const copy: Record<string, unknown> = Object.create(null);
    for (const key of CHALLENGE_FIELDS) {
      const d = Object.getOwnPropertyDescriptor(input, key);
      if (!d || !("value" in d) || !d.enumerable) fail();
      copy[key] = d.value;
    }
    requireOrigin(copy.origin); requireDeviceId(copy.deviceId);
    if (copy.v !== 1 || copy.action !== "create-grant" || typeof copy.nonce !== "string" ||
        !Number.isSafeInteger(copy.expiresAt)) fail();
    return Object.freeze({ v: 1, action: "create-grant", origin: copy.origin, deviceId: copy.deviceId,
      nonce: copy.nonce, expiresAt: copy.expiresAt as number });
  } catch { return fail(); }
}
function requireBrowser(): void {
  if (typeof window === "undefined" || !globalThis.isSecureContext || typeof indexedDB === "undefined" ||
      typeof crypto === "undefined" || !crypto.subtle || typeof CryptoKey === "undefined") fail();
}
function stored(raw: unknown, origin: string): StoredIdentity | null {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== "object") return fail();
  const r = raw as StoredIdentity;
  if (r.v !== 1 || r.origin !== origin || typeof r.generation !== "string" ||
      !/^[a-f0-9-]{36}$/.test(r.generation) ||
      typeof r.spki !== "string" || !/^[A-Za-z0-9_-]{1,342}$/.test(r.spki)) fail();
  requireFingerprint(r.fingerprint);
  if (r.deviceId !== null) requireDeviceId(r.deviceId);
  const key = r.privateKey;
  if (!(key instanceof CryptoKey) || key.type !== "private" || key.extractable ||
      key.algorithm.name !== "ECDSA" || (key.algorithm as EcKeyAlgorithm).namedCurve !== "P-256" ||
      key.usages.length !== 1 || key.usages[0] !== "sign") fail();
  return r;
}
function metadata(r: StoredIdentity): BrowserDeviceProofMetadata {
  return Object.freeze({ origin: r.origin, spki: r.spki, fingerprint: r.fingerprint, deviceId: r.deviceId });
}
function database(): Promise<IDBDatabase> {
  requireBrowser();
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    let settled = false;
    const timeout = setTimeout(() => finish(), TIMEOUT);
    function finish(db?: IDBDatabase): void {
      if (settled) { db?.close(); return; }
      settled = true; clearTimeout(timeout);
      if (!db) reject(invalid());
      else { db.onversionchange = () => db.close(); resolve(db); }
    }
    req.onupgradeneeded = () => {
      try {
        if (!settled) req.result.createObjectStore(STORE, { keyPath: "origin" });
        else req.transaction?.abort();
      } catch { req.transaction?.abort(); }
    };
    req.onsuccess = () => finish(req.result);
    req.onerror = () => finish();
    req.onblocked = () => finish();
  });
}
/** Work queues all requests in IDB callbacks so transaction lifetime isn't
 * dependent on asynchronous WebCrypto or platform-specific auto-commit. */
async function transaction<T>(mode: IDBTransactionMode,
  work: (store: IDBObjectStore, done: (value: T) => void, abort: () => void) => void): Promise<T> {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      let value: T, ready = false, settled = false;
      const finish = (success: boolean) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (success && ready) resolve(value); else reject(invalid());
      };
      const abort = () => { try { tx.abort(); } catch { finish(false); } };
      const timer = setTimeout(abort, TIMEOUT);
      tx.oncomplete = () => finish(true);
      tx.onabort = () => finish(false);
      tx.onerror = () => { /* IDB default abort; onabort settles. */ };
      try { work(tx.objectStore(STORE), result => { value = result; ready = true; }, abort); }
      catch { abort(); }
    });
  } catch { return fail(); }
  finally { db.close(); }
}
function readRecord(origin: string): Promise<StoredIdentity | null> {
  return transaction("readonly", (store, done, abort) => {
    const req = store.get(origin);
    req.onsuccess = () => { try { done(stored(req.result, origin)); } catch { abort(); } };
  });
}

/** Construct without touching storage. Only explicit methods open IndexedDB. */
export function createBrowserDeviceProofVault(): BrowserDeviceProofVault {
  const active = new Set<Active>();
  const forgetting = new Set<string>();
  const forgetKey = (origin: string, fingerprint: string) => JSON.stringify([origin, fingerprint]);
  function start(origin: string, fingerprint?: string): Active {
    requireBrowser();
    if (active.size >= MAX_ACTIVE || (fingerprint && forgetting.has(forgetKey(origin, fingerprint)))) fail();
    const token = { origin, fingerprint, cancelled: false };
    active.add(token); return token;
  }
  function check(token: Active): void { if (token.cancelled) fail(); }

  return {
    async create(origin) {
      requireOrigin(origin);
      const token = start(origin);
      try {
        const generated = await generateDeviceProofIdentity();
        check(token);
        const record: StoredIdentity = { v: 1, origin, generation: crypto.randomUUID(),
          spki: generated.identity.spki, fingerprint: generated.identity.fingerprint, deviceId: null,
          privateKey: generated.privateKey };
        const result = await transaction<BrowserDeviceProofMetadata>("readwrite", (store, done, abort) => {
          const count = store.count();
          count.onsuccess = () => {
            try {
              check(token);
              if (count.result >= MAX_RECORDS) fail();
              const req = store.add(record); // uniqueness in same write transaction
              req.onsuccess = () => done(metadata(record));
            } catch { abort(); }
          };
        });
        check(token); return result;
      } finally { active.delete(token); }
    },
    async read(origin) {
      requireOrigin(origin);
      const record = await readRecord(origin);
      return record && metadata(record);
    },
    async bind(origin, expectedFingerprint, approvedDeviceId) {
      requireOrigin(origin); requireFingerprint(expectedFingerprint); requireDeviceId(approvedDeviceId);
      const token = start(origin, expectedFingerprint);
      try {
        const result = await transaction<BrowserDeviceProofMetadata>("readwrite", (store, done, abort) => {
          const req = store.get(origin);
          req.onsuccess = () => {
            try {
              check(token);
              const record = stored(req.result, origin);
              if (!record || record.fingerprint !== expectedFingerprint || record.deviceId !== null) fail();
              const bound = { ...record, deviceId: approvedDeviceId };
              const put = store.put(bound); put.onsuccess = () => done(metadata(bound));
            } catch { abort(); }
          };
        });
        check(token); return result;
      } finally { active.delete(token); }
    },
    async sign(origin, expectedFingerprint, approvedDeviceId, approvedChallenge) {
      requireOrigin(origin); requireFingerprint(expectedFingerprint); requireDeviceId(approvedDeviceId);
      // Snapshot the exact approved challenge synchronously before storage I/O.
      const challenge = copyChallenge(approvedChallenge);
      if (challenge.origin !== origin || challenge.deviceId !== approvedDeviceId) fail();
      const token = start(origin, expectedFingerprint);
      try {
        const before = await readRecord(origin);
        check(token);
        if (!before || before.fingerprint !== expectedFingerprint || before.deviceId !== approvedDeviceId) fail();
        const signature = await signDeviceGrantProof(before.privateKey, challenge, origin, approvedDeviceId);
        check(token);
        const after = await readRecord(origin);
        check(token);
        if (!after || after.generation !== before.generation || after.fingerprint !== expectedFingerprint ||
            after.deviceId !== approvedDeviceId || challenge.expiresAt <= Date.now()) fail();
        return signature;
      } finally { active.delete(token); }
    },
    async signChallengeRequest(origin, expectedFingerprint, approvedDeviceId, issuedAt) {
      requireOrigin(origin); requireFingerprint(expectedFingerprint); requireDeviceId(approvedDeviceId);
      // The caller explicitly supplies the same timestamp sent to the Worker.
      // Nothing here issues a challenge, enrolls a device, or contacts a network.
      requireFreshRequestTime(issuedAt);
      const token = start(origin, expectedFingerprint);
      try {
        const before = await readRecord(origin);
        check(token);
        if (!before || before.fingerprint !== expectedFingerprint || before.deviceId !== approvedDeviceId) fail();
        requireFreshRequestTime(issuedAt);
        const signature = await signDeviceChallengeRequest(before.privateKey, origin, approvedDeviceId, issuedAt);
        check(token);
        const after = await readRecord(origin);
        check(token);
        if (!after || after.generation !== before.generation || after.fingerprint !== expectedFingerprint ||
            after.deviceId !== approvedDeviceId) fail();
        requireFreshRequestTime(issuedAt);
        return signature;
      } finally { active.delete(token); }
    },
    async signEnrollmentInvite(origin, expectedFingerprint, invitation) {
      requireOrigin(origin); requireFingerprint(expectedFingerprint);
      if(typeof invitation!=="string"||!/^uapi1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(invitation))fail();
      const token=start(origin,expectedFingerprint);
      try {
        const before=await readRecord(origin);check(token);
        // Enrollment proof is for a currently-unbound local key only.
        if(!before||before.fingerprint!==expectedFingerprint||before.deviceId!==null)fail();
        const signature=await signDeviceEnrollmentInvite(before.privateKey,origin,invitation,expectedFingerprint);
        check(token);const after=await readRecord(origin);check(token);
        if(!after||after.generation!==before.generation||after.fingerprint!==expectedFingerprint||after.deviceId!==null)fail();
        return signature;
      } finally {active.delete(token);}
    },
    async forget(origin, expectedFingerprint) {
      requireOrigin(origin); requireFingerprint(expectedFingerprint);
      requireBrowser();
      const key = forgetKey(origin, expectedFingerprint);
      if (forgetting.size >= MAX_ACTIVE || forgetting.has(key)) fail();
      forgetting.add(key);
      // A same-instance approved forget fences late local proof before any
      // asynchronous deletion completes, including new sign/bind requests
      // arriving while that deletion is pending. Failure is NOT revocation.
      for (const token of active) {
        if (token.origin === origin && token.fingerprint === expectedFingerprint) token.cancelled = true;
      }
      try {
        return await transaction("readwrite", (store, done, abort) => {
          const req = store.get(origin);
          req.onsuccess = () => {
            try {
              const record = stored(req.result, origin);
              if (!record) { done(false); return; }
              if (record.fingerprint !== expectedFingerprint) fail();
              const removal = store.delete(origin); removal.onsuccess = () => done(true);
            } catch { abort(); }
          };
        });
      } finally { forgetting.delete(key); }
    },
  };
}
