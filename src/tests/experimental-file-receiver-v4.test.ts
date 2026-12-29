import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { ExperimentalFileReceiverV4, type FileReceiverStateV4 } from "../collaboration/experimental-file-receiver-v4.js";
import { FILE_CHUNK_BYTES, MAX_FILE_BYTES, MAX_FILE_CHUNKS, type FileOfferV4, type FileChunkV4 } from "../collaboration/peer-file-share-contract.js";

// Deterministic canonical 16-byte identifiers, no actual files or secrets.
const ID = Buffer.alloc(16, 7).toString("base64url");
const OTHER_ID = Buffer.alloc(16, 8).toString("base64url");
function material(size: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from({ length: size }, (_, i) => (i * 131 + (i >> 8) + 17) & 255);
}
function offer(bytes: Uint8Array, changes: Partial<FileOfferV4> = {}): FileOfferV4 {
  return {
    kind: "file-offer", v: 4, transferId: ID, name: "synthetic.bin",
    mediaType: "application/octet-stream", size: bytes.length, chunkBytes: 12000,
    chunks: Math.ceil(bytes.length / FILE_CHUNK_BYTES),
    // Independent Node Hash API supplies the expected value. Receiver uses
    // native SubtleCrypto itself, not this function or a digest stub.
    sha256: createHash("sha256").update(bytes).digest("hex"), ...changes,
  };
}
function packet(bytes: Uint8Array, i: number, changes: Partial<FileChunkV4> = {}): FileChunkV4 {
  const start = i * FILE_CHUNK_BYTES;
  return { kind: "file-chunk", v: 4, transferId: ID, index: i,
    data: Buffer.from(bytes.subarray(start, start + FILE_CHUNK_BYTES)).toString("base64url"), ...changes };
}
function empty(receiver: ExperimentalFileReceiverV4, state: FileReceiverStateV4) {
  assert.equal(receiver.state, state);
  assert.equal(receiver.allocatedBytes, 0);
  assert.equal(receiver.receivedChunks, 0);
}
function accepted(bytes: Uint8Array, changes: Partial<FileOfferV4> = {}) {
  const receiver = new ExperimentalFileReceiverV4();
  assert.equal(receiver.accept(offer(bytes, changes), true), true);
  assert.equal(receiver.state, "receiving");
  assert.equal(receiver.allocatedBytes, bytes.length);
  return receiver;
}
function feed(receiver: ExperimentalFileReceiverV4, bytes: Uint8Array) {
  for (let i = 0; i < Math.ceil(bytes.length / FILE_CHUNK_BYTES); i++) receiver.receive(packet(bytes, i));
}
function ready(bytes: Uint8Array) {
  const receiver = accepted(bytes);
  feed(receiver, bytes);
  return receiver;
}

test("file receive requires explicit consent and does not read or allocate on rejection", () => {
  const bytes = material(10);
  const receiver = new ExperimentalFileReceiverV4();
  empty(receiver, "idle");
  let reads = 0;
  const evil = new Proxy({}, { ownKeys() { reads++; throw Error("never read"); } });
  assert.equal(receiver.accept(evil, false), false);
  assert.equal(reads, 0);
  empty(receiver, "rejected");
  assert.throws(() => receiver.accept(offer(bytes), true));
  empty(receiver, "rejected");
  const missing = new ExperimentalFileReceiverV4();
  assert.throws(() => missing.accept(offer(bytes), undefined as never));
  empty(missing, "failed");
  const unsolicited = new ExperimentalFileReceiverV4();
  assert.throws(() => unsolicited.receive(packet(bytes, 0)));
  empty(unsolicited, "failed");
});

test("reject oversized, malformed and noncanonical offers before allocating bytes", () => {
  const bytes = material(5), metadata = offer(bytes);
  const invalid = [
    null, {}, { ...metadata, size: 0 }, { ...metadata, size: MAX_FILE_BYTES + 1, chunks: MAX_FILE_CHUNKS + 1 },
    { ...metadata, size: 1.5 }, { ...metadata, chunks: 2 }, { ...metadata, chunkBytes: 12001 },
    { ...metadata, sha256: "f".repeat(63) }, { ...metadata, sha256: "A".repeat(64) },
    { ...metadata, transferId: ID.slice(0, -1) + "B" }, { ...metadata, transferId: ID + "=" },
    { ...metadata, v: 3 }, { ...metadata, name: "../escape.bin" }, { ...metadata, mediaType: "text/html" },
    { ...metadata, unexpected: true }, Object.assign(Object.create({ inherited: true }), metadata),
  ];
  for (const value of invalid) {
    const receiver = new ExperimentalFileReceiverV4();
    assert.throws(() => receiver.accept(value, true));
    empty(receiver, "failed");
  }
  let invoked = false;
  const accessor = { ...metadata };
  Object.defineProperty(accessor, "name", { enumerable: true, get() { invoked = true; return "x"; } });
  const receiver = new ExperimentalFileReceiverV4();
  assert.throws(() => receiver.accept(accessor, true));
  assert.equal(invoked, false);
  empty(receiver, "failed");
});

test("actual SHA-256 and exact assembly at single-byte, boundary, multi-chunk and 1 MiB maximum", async () => {
  for (const length of [1, 2, FILE_CHUNK_BYTES - 1, FILE_CHUNK_BYTES, FILE_CHUNK_BYTES + 1, MAX_FILE_BYTES]) {
    const bytes = material(length), receiver = accepted(bytes);
    feed(receiver, bytes);
    assert.equal(receiver.receivedChunks, Math.ceil(length / FILE_CHUNK_BYTES));
    if (length === MAX_FILE_BYTES) assert.equal(receiver.receivedChunks, MAX_FILE_CHUNKS);
    const finishing = receiver.finish(ID);
    assert.equal(receiver.state, "verifying");
    assert.equal(await finishing, undefined);
    assert.equal(receiver.state, "verified");
    const output = receiver.take(ID);
    assert.deepEqual(output, bytes);
    empty(receiver, "taken");
    assert.throws(() => receiver.take(ID));
    assert.throws(() => receiver.accept(offer(bytes), true));
    receiver.close();
    empty(receiver, "closed");
    assert.deepEqual(output, bytes, "returned array is owned by caller, not erased on later close");
  }
});

test("invalid chunk, duplicate, gap, wrong id, oversize and noncanonical base64 irreversibly clear assembly", () => {
  const bytes = material(FILE_CHUNK_BYTES + 1);
  const invalid: unknown[] = [
    packet(bytes, 1), packet(bytes, 0, { transferId: OTHER_ID }), packet(bytes, 0, { data: "A" }),
    packet(bytes, 0, { data: "A".repeat(16_001) }), packet(bytes, 0, { data: "=".repeat(16_000) }),
    { ...packet(bytes, 0), v: 3 }, { ...packet(bytes, 0), extra: "no" },
    Object.assign(Object.create({ inherited: true }), packet(bytes, 0)),
  ];
  for (const value of invalid) {
    const receiver = accepted(bytes);
    assert.throws(() => receiver.receive(value));
    empty(receiver, "failed");
    assert.throws(() => receiver.receive(packet(bytes, 0)));
    assert.throws(() => receiver.accept(offer(bytes), true));
  }
  const duplicate = accepted(bytes);
  duplicate.receive(packet(bytes, 0));
  assert.throws(() => duplicate.receive(packet(bytes, 0)));
  empty(duplicate, "failed");
  const noncanonicalTail = accepted(bytes);
  noncanonicalTail.receive(packet(bytes, 0));
  const last = packet(bytes, 1);
  assert.throws(() => noncanonicalTail.receive({ ...last, data: last.data.slice(0, -1) + "B" }));
  empty(noncanonicalTail, "failed");
  const overrun = ready(bytes);
  assert.throws(() => overrun.receive(packet(bytes, 1)));
  empty(overrun, "failed");
});

test("accepted metadata is snapshotted, not mutable through the caller's offer", async () => {
  const bytes = material(15), template = { ...offer(bytes) };
  const receiver = new ExperimentalFileReceiverV4();
  assert.equal(receiver.accept(template, true), true);
  template.sha256 = "0".repeat(64);
  template.transferId = OTHER_ID;
  template.chunks = 88;
  feed(receiver, bytes);
  await receiver.finish(ID);
  assert.deepEqual(receiver.take(ID), bytes);
});

test("wrong digest, tampering, premature finish/take and incorrect completion/result IDs never return bytes", async () => {
  const bytes = material(97);
  const wrong = accepted(bytes, { sha256: "0".repeat(64) });
  feed(wrong, bytes);
  await assert.rejects(wrong.finish(ID));
  empty(wrong, "failed");
  assert.throws(() => wrong.take(ID));
  const tamper = accepted(bytes);
  const different = bytes.slice(); different[32] ^= 1;
  feed(tamper, different);
  await assert.rejects(tamper.finish(ID));
  empty(tamper, "failed");
  const partial = accepted(bytes);
  await assert.rejects(partial.finish(ID));
  empty(partial, "failed");
  const early = accepted(bytes);
  assert.throws(() => early.take(ID));
  empty(early, "failed");
  const wrongFinish = ready(bytes);
  await assert.rejects(wrongFinish.finish(OTHER_ID));
  empty(wrongFinish, "failed");
  const wrongTake = ready(bytes);
  await wrongTake.finish(ID);
  assert.throws(() => wrongTake.take(OTHER_ID));
  empty(wrongTake, "failed");
});

test("abort, revoke and close immediately clear receiving and verified state", async () => {
  for (const [action, state] of [["abort", "aborted"], ["revoke", "revoked"], ["close", "closed"]] as const) {
    for (const verified of [false, true]) {
      const bytes = material(FILE_CHUNK_BYTES + 3), receiver = ready(bytes);
      if (verified) await receiver.finish(ID);
      receiver[action]();
      empty(receiver, state);
      assert.throws(() => receiver.take(ID));
      assert.throws(() => receiver.accept(offer(bytes), true));
      empty(receiver, state);
    }
  }
});

test("real asynchronous digest cannot expose bytes after abort, revoke, close or concurrent duplicate completion", async () => {
  for (const [action, state] of [["abort", "aborted"], ["revoke", "revoked"], ["close", "closed"]] as const) {
    const bytes = material(MAX_FILE_BYTES), receiver = ready(bytes);
    const digest = receiver.finish(ID);
    assert.equal(receiver.state, "verifying");
    receiver[action]();
    empty(receiver, state);
    await assert.rejects(digest);
    assert.throws(() => receiver.take(ID));
    empty(receiver, state);
  }
  const bytes = material(100), duplicate = ready(bytes);
  const first = duplicate.finish(ID);
  const second = duplicate.finish(ID);
  await Promise.all([assert.rejects(first), assert.rejects(second)]);
  empty(duplicate, "failed");
  const early = ready(bytes), pending = early.finish(ID);
  assert.throws(() => early.take(ID));
  await assert.rejects(pending);
  empty(early, "failed");
  const overrun = ready(bytes), verifying = overrun.finish(ID);
  assert.throws(() => overrun.receive(packet(bytes, 0)));
  await assert.rejects(verifying);
  empty(overrun, "failed");
});

test("reentrant untrusted descriptor snapshots cannot restore state after close or revoke", () => {
  const bytes = material(61);
  const receiver = new ExperimentalFileReceiverV4();
  const reentrantOffer = new Proxy(offer(bytes), {
    getOwnPropertyDescriptor(target, key) { receiver.close(); return Reflect.getOwnPropertyDescriptor(target, key); },
  });
  assert.throws(() => receiver.accept(reentrantOffer, true));
  empty(receiver, "closed");
  const receiving = accepted(bytes);
  const reentrantChunk = new Proxy(packet(bytes, 0), {
    getOwnPropertyDescriptor(target, key) { receiving.revoke(); return Reflect.getOwnPropertyDescriptor(target, key); },
  });
  assert.throws(() => receiving.receive(reentrantChunk));
  empty(receiving, "revoked");
});
