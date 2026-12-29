import assert from "node:assert/strict";
import test from "node:test";
import {
  FILE_CHUNK_BYTES, FILE_TRANSFER_PROTOCOL_VERSION, isFileChunkV4, isFileOfferV4,
  MAX_FILE_BYTES, type FileOfferV4,
} from "../collaboration/peer-file-share-contract.js";

const base: FileOfferV4 = {
  kind: "file-offer", v: FILE_TRANSFER_PROTOCOL_VERSION, transferId: "AAAAAAAAAAAAAAAAAAAAAA",
  name: "fixture.txt", mediaType: "text/plain", size: FILE_CHUNK_BYTES + 1,
  chunkBytes: FILE_CHUNK_BYTES, chunks: 2, sha256: "a".repeat(64),
};

test("v4 offer contract accepts only bounded, canonical synthetic file metadata", () => {
  assert.equal(isFileOfferV4(base), true);
  assert.equal(isFileOfferV4({ ...base, size: MAX_FILE_BYTES, chunks: Math.ceil(MAX_FILE_BYTES / FILE_CHUNK_BYTES) }), true);
  for (const bad of [
    { ...base, name: "../fixture.txt" }, { ...base, name: "folder\\fixture.txt" },
    { ...base, name: ".." }, { ...base, name: ".secret" }, { ...base, name: "bad\u0000name" },
    { ...base, name: "e\u0301.txt" }, { ...base, name: "x".repeat(121) },
    { ...base, mediaType: "text/html" }, { ...base, mediaType: "text/plain; charset=utf-8" },
    { ...base, size: 0 }, { ...base, size: MAX_FILE_BYTES + 1 }, { ...base, size: 1.5 },
    { ...base, chunks: 3 }, { ...base, chunkBytes: 12001 }, { ...base, sha256: "A".repeat(64) },
    { ...base, transferId: "short" }, { ...base, extra: "raw-metadata" },
  ]) assert.equal(isFileOfferV4(bad), false);
  assert.equal(isFileOfferV4(null), false);
  assert.equal(isFileOfferV4([]), false);
  assert.equal(isFileOfferV4(Object.assign(Object.create({ inherited: true }), base)), false);
  const accessor = { ...base };
  Object.defineProperty(accessor, "name", { enumerable: true, get: () => "secret.txt" });
  assert.equal(isFileOfferV4(accessor), false);
  const hostile = new Proxy({ ...base }, { ownKeys: () => { throw new Error("fixture"); } });
  assert.equal(isFileOfferV4(hostile), false);
});

test("v4 chunk contract binds exact transfer, order and chunk byte length", () => {
  const first = { kind: "file-chunk", v: 4, transferId: base.transferId, index: 0, data: "A".repeat(16_000) };
  const final = { kind: "file-chunk", v: 4, transferId: base.transferId, index: 1, data: "AA" };
  assert.equal(isFileChunkV4(first, base, 0), true);
  assert.equal(isFileChunkV4(final, base, 1), true);
  for (const bad of [
    { ...first, index: 1 }, { ...first, transferId: "BBBBBBBBBBBBBBBBBBBBBB" },
    { ...first, data: "A".repeat(15_999) }, { ...first, data: "A".repeat(16_001) },
    { ...final, data: "AB" }, { ...final, data: "A=" }, { ...final, extra: true },
  ]) assert.equal(isFileChunkV4(bad, base, bad.index), false);
  assert.equal(isFileChunkV4(first, base, 1), false);
  assert.equal(isFileChunkV4(final, base, 2), false);
  assert.equal(isFileChunkV4(final, { ...base, size: 1, chunks: 1 }, 0), false);
});

test("legacy text and sharing contracts do not accept file metadata or chunks", async () => {
  const { BrowserPeerHandshake, createBrowserPeerInvitation } = await import("../collaboration/peer-webcrypto.js");
  const invitation = createBrowserPeerInvitation("file-compat");
  const a = new BrowserPeerHandshake(invitation, "owner"), b = new BrowserPeerHandshake(invitation, "guest");
  const [ah, bh] = await Promise.all([a.hello(), b.hello()]);
  const owner = await a.complete(bh), guest = await b.complete(ah);
  const scope = { pair: "file-compat", group: "group-file-compat-1234", member: "guest-1", epoch: 1,
    expires: Date.now() + 30_000, membership: new AbortController().signal };
  const legacy = owner.experimentalSharing(scope);
  const frame = await legacy.offer(true);
  await assert.rejects(guest.openPacket(frame));
  assert.throws(() => owner.experimentalSharing(scope));
});


test("v4 file display names reject misleading Unicode and nonportable Windows names", () => {
  for (const name of ["a\u202Efdp.exe", "a\u2066.txt", "a\u0085.txt", "file. ", "file.", " file.txt", "CON", "nul.txt", "COM1.png", "LPT9.pdf", "a?.txt", "a|b.txt"]) {
    assert.equal(isFileOfferV4({...base,name}),false,name);
  }
  assert.equal(isFileOfferV4({...base,name:"Türkçe çalışma notu.txt"}),true);
  assert.equal(isFileOfferV4({...base,transferId:"A".repeat(21)+"B"}),false,"noncanonical 128-bit ID");
});
