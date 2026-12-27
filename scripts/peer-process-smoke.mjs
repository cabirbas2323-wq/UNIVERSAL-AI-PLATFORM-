// Real independent Node processes. IPC supplies only a local ordered fixture transport.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { PeerDataSession, PEER_DATA_CHANNEL_LABEL, PEER_DATA_CHANNEL_PROTOCOL } from "../dist/collaboration/peer-data-channel.js";
import { createPeerInvitation } from "../dist/collaboration/peer-messages.js";

const digest = text => createHash("sha256").update(text).digest("hex");

if (process.argv[2] === "--child") {
  class IpcWire extends EventTarget {
    label = PEER_DATA_CHANNEL_LABEL;
    protocol = PEER_DATA_CHANNEL_PROTOCOL;
    ordered = true;
    maxPacketLifeTime = null;
    maxRetransmits = null;
    readyState = "connecting";
    bufferedAmount = 0;
    send(wire) { process.send({ type: "wire", wire }); }
    close() { this.readyState = "closed"; }
  }
  const transport = new IpcWire();
  let session;
  process.on("message", data => {
    switch (data.type) {
      case "init":
        session = new PeerDataSession({ role: data.role, invitation: data.invite, transport,
          onState: (state, reason) => process.send({ type: "state", state, reason }),
          onMessage: message => process.send({ type: "received", sender: message.sender, digest: digest(message.text) }),
        });
        session.start();
        process.send({ type: "initialised" });
        break;
      case "open":
        transport.readyState = "open";
        transport.dispatchEvent(new Event("open"));
        break;
      case "wire":
        transport.dispatchEvent(new MessageEvent("message", { data: data.wire }));
        break;
      case "send":
        session.send(data.text);
        break;
      case "close":
        session.close();
        break;
    }
  });
} else {
  const script = fileURLToPath(import.meta.url);
  const payloads = ["fixture first room owner", "fixture first room guest", "fixture second room owner"];
  const pairs = ["first", "second"].map(room => {
    const wire = [];
    const processes = ["owner", "guest"].map(role => ({
      role, child: fork(script, ["--child"], { env: {}, stdio: ["ignore", "ignore", "inherit", "ipc"] }), records: [],
    }));
    const invite = createPeerInvitation(room);
    for (const [i, peer] of processes.entries()) {
      peer.child.on("message", data => {
        if (data.type === "wire") {
          wire.push(data.wire);
          processes[1 - i].child.send(data);
        } else peer.records.push(data);
      });
      peer.child.send({ type: "init", invite, role: peer.role });
    }
    return { wire, processes, invite };
  });
  const wait = async predicate => {
    const deadline = Date.now() + 5000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for local peer fixture state");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  const has = (peer, type, state) => peer.records.some(record => record.type === type && (!state || record.state === state));
  const all = pairs.flatMap(pair => pair.processes);
  try {
    await wait(() => all.every(peer => has(peer, "initialised")));
    for (const peer of all) peer.child.send({ type: "open" });
    await wait(() => all.every(peer => has(peer, "state", "ready")));
    const [[a, b], [c, d]] = pairs.map(pair => pair.processes);
    for (const [i, peer] of [a, b, c].entries()) peer.child.send({ type: "send", text: payloads[i] });
    await wait(() => [a, b, d].every(peer => has(peer, "received")));
    assert.deepEqual([b, a, d].map(peer => peer.records.filter(record => record.type === "received").map(record => record.digest)),
      payloads.map(text => [digest(text)]));
    assert.equal(has(c, "received"), false);
    for (const pair of pairs) {
      assert.ok(pair.wire.every(frame => typeof frame === "string" && frame.length <= 34_000));
      assert.ok([pair.invite, ...payloads].every(privateValue => pair.wire.every(frame => !frame.includes(privateValue))));
    }
    a.child.send({ type: "close" });
    await wait(() => has(a, "state", "closed") && has(b, "state", "closed"));
    assert.equal(has(c, "state", "closed") || has(d, "state", "closed"), false);
    console.log("PASS four independent Node peers, two room-isolated IPC fixture channels, ciphertext only, owner closure");
  } finally {
    await Promise.all(all.map(peer => {
      if (peer.child.exitCode !== null || peer.child.signalCode !== null) return;
      const ended = once(peer.child, "exit");
      peer.child.kill();
      return ended;
    }));
  }
}
