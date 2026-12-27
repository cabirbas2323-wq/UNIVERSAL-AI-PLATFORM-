import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { loadLocalIdentity, localBearerFingerprint } from "../platform/local-identity.js";
import { PlatformError } from "../platform/models.js";

// Deterministic synthetic values used only in tests; never provision these.
const owner = Buffer.alloc(32, 17).toString("base64url");
const guest = Buffer.alloc(32, 231).toString("base64url");
const other = Buffer.alloc(32, 87).toString("base64url");
const entry = (actorId: string, token: string) => ({ actorId, sha256: localBearerFingerprint(token) });
const env = (entries = [entry("user_owner", owner), entry("guest", guest)]) => ({
  UAP_LOCAL_AUTH_JSON: JSON.stringify(entries),
});
const req = (rawHeaders: string[], remoteAddress = "127.0.0.1") => ({ rawHeaders, socket: { remoteAddress } });
const tokenReq = (token: string, remoteAddress?: string) => req(["Authorization", `Bearer ${token}`], remoteAddress);
const deny = (fn: () => void) => assert.throws(fn, (e: unknown) => e instanceof PlatformError && e.statusCode === 401 && e.message === "Local bearer authentication required.");

test("secure local identity is opt-in and canonical hash interoperates", () => {
  assert.equal(loadLocalIdentity({}), undefined);
  assert.equal(localBearerFingerprint(owner), createHash("sha256").update(owner).digest("hex"));
  assert.throws(() => localBearerFingerprint(owner + "="));
  assert.throws(() => localBearerFingerprint("a".repeat(43))); // noncanonical final base64url bits
});
test("local credentials resolve only configured actors and supported loopback peers", () => {
  const p = loadLocalIdentity(env())!;
  assert.equal(p.resolve(tokenReq(owner)), "user_owner");
  assert.equal(p.resolve(tokenReq(guest, "::1")), "guest");
  assert.equal(p.resolve(tokenReq(guest, "::ffff:127.0.0.1")), "guest");
  deny(() => p.resolve(tokenReq(other)));
  deny(() => p.resolve(tokenReq(owner, "192.0.2.5")));
  deny(() => p.resolve({ rawHeaders: ["Authorization", "Bearer " + owner], socket: {} }));
});
test("missing, malformed or conflicting bearer and spoofed identity fail closed", () => {
  const p = loadLocalIdentity(env())!;
  for (const headers of [
    [], ["x-actor-user-id", "user_owner"],
    ["Authorization", "Bearer " + owner, "x-actor-user-id", "guest"],
    ["Authorization", "Bearer " + owner, "X-ACTOR-USER-ID", ""],
    ["Authorization", "Bearer " + owner, "authorization", "Bearer " + guest],
    ["Authorization", "Bearer " + owner + ", Bearer " + guest],
    ["Authorization", "Basic " + owner],
    ["Authorization", "Bearer " + owner + "="],
    ["Authorization", "Bearer  " + owner],
    ["Authorization", "Bearer " + owner + " "],
    ["Authorization"],
  ]) deny(() => p.resolve(req(headers)));
});
test("reject proxy hints even if transport is loopback", () => {
  const p = loadLocalIdentity(env())!;
  for (const name of ["Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Real-IP", "Via"]) {
    deny(() => p.resolve(req(["Authorization", "Bearer " + owner, name, "127.0.0.1"])));
  }
});
test("invalid config, duplicate actor or fingerprint, unsafe combinations are fatal", () => {
  for (const raw of ["", "{}", "[]", "[null]", "not json", JSON.stringify([{ actorId: "bad id", sha256: localBearerFingerprint(owner) }]),
    JSON.stringify([{ actorId: "user_owner", sha256: owner }]),
    JSON.stringify([{ ...entry("user_owner", owner), extra: true }]),
    JSON.stringify([entry("user_owner", owner), entry("user_owner", guest)]),
    JSON.stringify([entry("user_owner", owner), entry("guest", owner)]),
    " ".repeat(16385),
  ]) assert.throws(() => loadLocalIdentity({ UAP_LOCAL_AUTH_JSON: raw }), { message: "Invalid UAP_LOCAL_AUTH_JSON configuration." });
  assert.throws(() => loadLocalIdentity({ ...env(), NODE_ENV: "production" }));
  assert.throws(() => loadLocalIdentity({ ...env(), UAP_ENABLE_INSECURE_DEV_AUTH: "true" }));
  assert.throws(() => loadLocalIdentity({ ...env(), HOST: "0.0.0.0" }));
});
test("configuration errors never reflect candidate values", () => {
  const privateValue = "private-config-value";
  assert.throws(() => loadLocalIdentity({ UAP_LOCAL_AUTH_JSON: privateValue }), (err: unknown) =>
    err instanceof Error && !err.message.includes(privateValue));
});

test("real local HTTP request raw headers preserve duplicate credential rejection", async () => {
  const { createServer, request } = await import("node:http");
  const provider = loadLocalIdentity(env())!;
  const server = createServer((request, response) => {
    try {
      response.end(provider.resolve(request));
    } catch (e) {
      response.statusCode = e instanceof PlatformError ? e.statusCode : 500;
      response.end("denied");
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const get = (headers: string[]) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const r = request({ host: "127.0.0.1", port: address.port, headers: ["Host", "127.0.0.1:" + address.port, ...headers] }, res => {
        res.setEncoding("utf8");
        let body = "";
        res.on("data", chunk => body += chunk);
        res.on("end", () => resolve({ status: res.statusCode!, body }));
      });
      r.once("error", reject);
      r.end();
    });
    assert.deepEqual(await get(["Authorization", "Bearer " + owner]), { status: 200, body: "user_owner" });
    assert.deepEqual(await get(["Authorization", "Bearer " + owner, "Authorization", "Bearer " + guest]), { status: 401, body: "denied" });
    assert.deepEqual(await get(["Authorization", "Bearer " + guest, "x-actor-user-id", "user_owner"]), { status: 401, body: "denied" });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
  }
});
