/**
 * Opt-in, static loopback bearer identity. NOT production authentication.
 * Tokens are independently generated 256-bit values; configuration stores only
 * their SHA-256 fingerprints. No credential or config contents enter errors.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { PlatformError } from "./models.js";

const ENV_KEY = "UAP_LOCAL_AUTH_JSON";
const MAX_CONFIG_BYTES = 16_384;
const MAX_USERS = 64;
const USER_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const PROXY_HEADERS = new Set([
  "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto",
  "x-forwarded-port", "x-real-ip", "via", "proxy-authorization",
]);

type Credential = { actorId: string; digest: Buffer };
type LocalRequest = {
  readonly rawHeaders: readonly string[];
  readonly socket: { readonly remoteAddress?: string };
};
export interface LocalIdentityProvider {
  /** Throws generic 401 on malformed, conflicting or absent credentials. */
  resolve(req: LocalRequest): string;
}

function invalidConfig(): never {
  throw new Error("Invalid UAP_LOCAL_AUTH_JSON configuration.");
}
function denied(): never {
  throw new PlatformError("Local bearer authentication required.", 401);
}
function hashToken(token: string): Buffer | undefined {
  if (!TOKEN.test(token)) return undefined;
  const bytes = Buffer.from(token, "base64url");
  if (bytes.length !== 32 || bytes.toString("base64url") !== token) return undefined;
  // Fingerprint the canonical bearer string so operators can reproduce it.
  return createHash("sha256").update(token, "utf8").digest();
}

/** Fingerprint an independently generated canonical token during local setup. */
export function localBearerFingerprint(token: string): string {
  const digest = hashToken(token);
  if (!digest) throw new Error("Token must be canonical base64url of 32 random bytes.");
  return digest.toString("hex");
}

function parse(raw: string): Credential[] {
  if (Buffer.byteLength(raw, "utf8") > MAX_CONFIG_BYTES) invalidConfig();
  let value: unknown;
  try { value = JSON.parse(raw); } catch { invalidConfig(); }
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_USERS) invalidConfig();
  const actors = new Set<string>();
  const digests = new Set<string>();
  const credentials: Credential[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) invalidConfig();
    const keys = Object.keys(entry);
    if (keys.length !== 2 || !keys.includes("actorId") || !keys.includes("sha256")) invalidConfig();
    const { actorId, sha256 } = entry;
    if (typeof actorId !== "string" || !USER_ID.test(actorId) ||
        typeof sha256 !== "string" || !SHA256.test(sha256) ||
        actors.has(actorId) || digests.has(sha256)) invalidConfig();
    actors.add(actorId);
    digests.add(sha256);
    credentials.push({ actorId, digest: Buffer.from(sha256, "hex") });
  }
  return credentials;
}

/**
 * The presence of UAP_LOCAL_AUTH_JSON opts in. Empty/malformed configuration
 * is fatal, never a signal to fall back to the insecure development identity.
 * Call once before runtime startup. The provider captures a static map.
 */
export function loadLocalIdentity(env: NodeJS.ProcessEnv = process.env): LocalIdentityProvider | undefined {
  const raw = env[ENV_KEY];
  if (raw === undefined) return undefined;
  if (env.NODE_ENV === "production" || env.UAP_ENABLE_INSECURE_DEV_AUTH === "true") {
    throw new Error("Local bearer identity cannot be combined with production or insecure development authentication.");
  }
  const host = env.HOST || "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
    throw new Error("Local bearer identity requires a loopback listener.");
  }
  const credentials = parse(raw);
  return {
    resolve(req: LocalRequest): string {
      if (!req.socket.remoteAddress || !LOOPBACK.has(req.socket.remoteAddress)) denied();
      if (!Array.isArray(req.rawHeaders) || req.rawHeaders.length % 2 !== 0) denied();
      let authorization: string | undefined;
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i].toLowerCase();
        const value = req.rawHeaders[i + 1];
        if (name === "x-actor-user-id" || PROXY_HEADERS.has(name)) denied();
        if (name === "authorization") {
          if (authorization !== undefined) denied();
          authorization = value;
        }
      }
      if (!authorization) denied();
      const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization);
      if (!match) denied();
      const digest = hashToken(match[1]);
      if (!digest) denied();
      // Compare all entries: no data-dependent early return by credential index.
      let actorId: string | undefined;
      for (const credential of credentials) {
        if (timingSafeEqual(digest, credential.digest)) actorId = credential.actorId;
      }
      return actorId ?? denied();
    },
  };
}
