import assert from "node:assert/strict";
import { test } from "node:test";
import { readConnectedPeerIcePath, readSelectedPeerIcePath } from "../collaboration/peer-ice-path.js";

function later<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const timeoutSymbol = Symbol("external test guard");
async function guarded<T>(promise: Promise<T>, ms = 1800): Promise<T | typeof timeoutSymbol> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<typeof timeoutSymbol>(resolve => {
      timer = setTimeout(() => resolve(timeoutSymbol), ms);
    })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
const stats = new Map<string, unknown>([
  ["transport", { type: "transport", selectedCandidatePairId: "selected" }],
  ["selected", { type: "candidate-pair", state: "succeeded", localCandidateId: "local", remoteCandidateId: "remote" }],
  ["local", { type: "local-candidate", candidateType: "relay", relayProtocol: "tls", address: "private-address", url: "turns:private.invalid" }],
  ["remote", { type: "remote-candidate", candidateType: "host", address: "private-remote" }],
]) as unknown as RTCStatsReport;
function fixture(statsRead: () => Promise<RTCStatsReport>) {
  let connectionState: RTCPeerConnectionState = "connected";
  let iceConnectionState: RTCIceConnectionState = "connected";
  const listeners = new Map<string, Set<() => void>>();
  let calls = 0;
  const peer = {
    get connectionState() { return connectionState; },
    get iceConnectionState() { return iceConnectionState; },
    getStats() { calls++; return statsRead(); },
    addEventListener(type: string, callback: () => void) {
      let callbacks = listeners.get(type);
      if (!callbacks) listeners.set(type, callbacks = new Set());
      callbacks.add(callback);
    },
    removeEventListener(type: string, callback: () => void) { listeners.get(type)?.delete(callback); },
  } as unknown as RTCPeerConnection;
  return {
    peer,
    calls: () => calls,
    listeners: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
    transition(type: "connectionstatechange" | "iceconnectionstatechange", state: RTCPeerConnectionState | RTCIceConnectionState) {
      if (type === "connectionstatechange") connectionState = state as RTCPeerConnectionState;
      else iceConnectionState = state as RTCIceConnectionState;
      for (const callback of [...listeners.get(type) ?? []]) callback();
    },
  };
}

test("hung connected ICE stats resolve null internally and remove both state listeners without a controller timeout", async () => {
  const pending = later<RTCStatsReport>();
  const f = fixture(() => pending.promise);
  const read = readConnectedPeerIcePath(f.peer);
  assert.equal(f.listeners(), 2);
  try {
    assert.equal(await guarded(read), null);
    assert.equal(f.listeners(), 0);
    assert.equal(f.calls(), 1);
  } finally {
    pending.resolve(stats);
    await read;
  }
});

test("hung raw selected ICE stats are also bounded without a UI timeout", async () => {
  const pending = later<RTCStatsReport>();
  const f = fixture(() => pending.promise);
  const read = readSelectedPeerIcePath(f.peer);
  try { assert.equal(await guarded(read), null); assert.equal(f.calls(), 1); }
  finally { pending.reject(new Error("late synthetic stats rejection")); await read; }
});

test("transient state change resolves null promptly, removes listeners, and ignores later valid stats", async () => {
  for (const type of ["connectionstatechange", "iceconnectionstatechange"] as const) {
    const pending = later<RTCStatsReport>();
    const f = fixture(() => pending.promise);
    const read = readConnectedPeerIcePath(f.peer);
    assert.equal(f.listeners(), 2);
    await Promise.resolve();
    f.transition(type, "disconnected");
    f.transition(type, "connected");
    try {
      assert.equal(await guarded(read, 400), null);
      assert.equal(f.listeners(), 0);
    } finally {
      pending.resolve(stats);
      await read;
    }
  }
});

test("rejected and synchronously thrown stats are null; healthy ICE path stays exactly address-free", async () => {
  for (const read of [() => Promise.reject<RTCStatsReport>(new Error("private failure")),
    (): Promise<RTCStatsReport> => { throw new Error("private synchronous failure"); }]) {
    const f = fixture(read);
    assert.equal(await readConnectedPeerIcePath(f.peer), null);
    assert.equal(f.listeners(), 0);
  }
  const f = fixture(async () => stats);
  const path = await readConnectedPeerIcePath(f.peer);
  assert.deepEqual(path, { kind: "relay", local: "relay", remote: "host", localRelayProtocol: "tls" });
  assert.doesNotMatch(JSON.stringify(path), /private|address|url|candidate|credential/i);
  assert.equal(f.listeners(), 0);
  f.transition("connectionstatechange", "disconnected");
  assert.equal(await readConnectedPeerIcePath(f.peer), null);
  assert.equal(f.calls(), 1);
  assert.equal(f.listeners(), 0);
});
