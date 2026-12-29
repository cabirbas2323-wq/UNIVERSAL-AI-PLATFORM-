import { HttpSignalingProvider } from "/peer-sdk/http-signaling.js";
import { prepareOwnerNegotiation, joinGuestNegotiation } from "/peer-sdk/peer-negotiation.js";
import { peerRtcConfig } from "/peer-sdk/peer-ice-config.js";
import { readConnectedPeerIcePath } from "/peer-sdk/peer-ice-path.js";
import { createBrowserPeerInvitation, BrowserPeerHandshake } from "/peer-sdk/peer-webcrypto.js";
import { FileCapabilityNegotiatorV4, isFileMetadataV4 } from "/peer-sdk/peer-file-share-contract.js";
import { ExperimentalFileSenderV4 } from "/peer-sdk/peer-file-sender.js";
import { ExperimentalFileReceiverV4 } from "/peer-sdk/experimental-file-receiver-v4.js";

const $ = id => document.getElementById(id);
const setup = $("setup");
const roles = [...setup.querySelectorAll('[name="role"]')];
let peer = Object.freeze({ role: "owner", pair: "", state: "idle" });
let ownerHandle, guestHandle, pendingAbort, dataChannel, cryptoChannel, wire, membership, capability;
let sender, receiver, currentOffer, receivedBytes, ownerInvitation, abortHandshake, generation = 0;
let transferBusy = false, closed = false, objectUrl, wireTimer, receiveChain = Promise.resolve();
const receiveWaiters = [], pendingFrames = [], pendingPackets = [];
const turnFields = ["turn-url", "turn-user", "turn-secret", "turn-expiry"];
let turnExpiresAt = null, turnTimer, pathTimer, observedPeer, unwatchPath, pathRevision = 0, transportAvailable = true;

function pathStatus(value = "Ölçülen ağ yolu: doğrulanmadı.") { $("ice-path").textContent = value; }
function clearTurnFields() {
  for (const id of turnFields) $(id).value = "";
  $("turn-consent").checked = false;
}
function setIceFields() {
  const enabled = $("ice-mode").value !== "host-only", locked = peer.state !== "idle";
  $("ice-server-fields").hidden = !enabled;
  for (const id of [...turnFields, "turn-consent"]) {
    $(id).required = enabled;
    $(id).disabled = !enabled || locked;
  }
}
function captureUtcExpiry(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) throw new Error("Temporary TURN expiry required.");
  const time = Date.parse(value), expected = value.length === 20 ? value.slice(0,-1) + ".000Z" : value;
  if (!Number.isSafeInteger(time) || new Date(time).toISOString() !== expected) throw new Error("Invalid TURN expiry.");
  return time;
}
function captureIceConfig() {
  const mode = $("ice-mode").value;
  try {
    if (mode === "host-only") return { config: peerRtcConfig(), expiresAt: null };
    if ((mode !== "direct-preferred" && mode !== "relay-only") || !$("turn-consent").checked) throw new Error("Explicit temporary TURN consent required.");
    const now = Date.now(), expiresAt = captureUtcExpiry($("turn-expiry").value);
    const url = $("turn-url").value, username = $("turn-user").value, credential = $("turn-secret").value;
    // UAP create/master/capability-shaped credentials are not temporary
    // TURN credentials. No automatic account/server credential reuse.
    const uapCredential = /^(?:uapg1_)?[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
    if ([username, credential].some(v => uapCredential.test(v) || v.startsWith("uapg1_") || v.startsWith("uapd1_"))) throw new Error("Do not enter UAP credentials.");
    return { config: peerRtcConfig({ mode, relays: [{url,username,credential,expiresAt}] },now), expiresAt };
  } finally { clearTurnFields(); }
}
/** Native RTCPeerConnection copies its configuration at construction.
 * Drop the JS references immediately; the browser retains what ICE needs
 * until that connection is closed. Neither description nor invitation
 * is constructed from this configuration object. */
function forgetIceConfig(config) {
  if (!config) return;
  for (const server of config.iceServers ?? []) {
    server.urls = []; delete server.username; delete server.credential;
  }
  config.iceServers = [];
}
function checkTurnLifetime() {
  if (turnExpiresAt !== null && Date.now() >= turnExpiresAt) {
    closePair("Yerel geçici TURN süresi doldu; dosya eşi kapandı.");
    return false;
  }
  return !closed;
}
function resetIce() {
  clearTimeout(turnTimer); turnTimer = undefined; turnExpiresAt = null;
  clearTimeout(pathTimer); pathTimer = undefined;
  pathRevision++; unwatchPath?.(); unwatchPath = undefined; observedPeer = undefined;
  transportAvailable = true; clearTurnFields(); $("ice-mode").value = "host-only";
  pathStatus();
}
function refreshIcePath() {
  clearTimeout(pathTimer); pathTimer = undefined;
  const pc = observedPeer, run = generation, revision = ++pathRevision;
  pathStatus();
  if (closed || !checkTurnLifetime() || !transportAvailable || peer.state !== "ready" || !pc) return;
  const current = () => !closed && run === generation && revision === pathRevision &&
    pc === observedPeer && checkTurnLifetime() && transportAvailable && peer.state === "ready";
  const measure = async attempt => {
    if (!current()) return;
    const path = await readConnectedPeerIcePath(pc).catch(() => null);
    if (!current()) return;
    if (path?.kind === "direct") pathStatus("Ölçülen ağ yolu: doğrudan bağlantı.");
    else if (path?.kind === "relay") pathStatus(path.localRelayProtocol === "tls"
      ? "Ölçülen ağ yolu: TURN rölesi · yerel TLS doğrulandı."
      : "Ölçülen ağ yolu: TURN rölesi · yerel TLS bilgisi doğrulanamadı.");
    else {
      pathStatus();
      // A newly connected browser can publish its selected candidate stats
      // slightly later than the data channel event. Bounded local re-read
      // only (three samples, no signaling/reconnect or inferred path).
      if (attempt < 3) pathTimer = setTimeout(() => { pathTimer = undefined; void measure(attempt + 1); }, 250);
    }
  };
  void measure(1);
}
function watchIcePath(pc, run) {
  if (closed || run !== generation || !checkTurnLifetime()) return;
  unwatchPath?.(); observedPeer = pc;
  const changed = () => { if (run === generation && pc === observedPeer && !closed) refreshIcePath(); };
  pc.addEventListener("connectionstatechange", changed);
  pc.addEventListener("iceconnectionstatechange", changed);
  unwatchPath = () => { pc.removeEventListener("connectionstatechange",changed);pc.removeEventListener("iceconnectionstatechange",changed); };
  refreshIcePath();
}

function setPeer(state, pair = peer.pair, role = peer.role) {
  peer = Object.freeze({ role, pair, state });
}
function status(value) { $("status").textContent = value; }
function pairStatus(value) { $("pair-status").textContent = value; }
function transferStatus(value) { $("transfer-status").textContent = value; }
class InvalidFileSelectionError extends Error {}
function selectedFileMetadata() {
  const files = $("file").files;
  if (!files || files.length !== 1) throw new InvalidFileSelectionError();
  const file = files[0], name = file.name.normalize("NFC");
  const mediaType = file.type || "application/octet-stream", size = file.size;
  if (!isFileMetadataV4(name, mediaType, size)) throw new InvalidFileSelectionError();
  return { file, name, mediaType, size };
}
function showError(fileSelection = false) {
  $("error").hidden = false;
  $("error").textContent = fileSelection
    ? "Geçerli tek bir dosya seçin: 1 bayt–1 MiB, güvenli dosya adı ve desteklenen tür (PNG, JPEG, PDF, düz metin veya genel ikili)."
    : "Bağlantı kurulamadı veya işlem reddedildi. Daveti, HTTPS sinyal origin'ini, tek kullanımlık oda kodunu ve seçtiğiniz geçici TLS TURN ayarını/süresini denetleyin.";
}
function clearError() { $("error").hidden = true; $("error").textContent = ""; }
function randomNonce() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}
function setRoleFields() {
  const owner = (peer.state === "idle" ? roles.find(input => input.checked)?.value : peer.role) === "owner";
  $("owner-fields").hidden = !owner;
  $("guest-fields").hidden = owner;
  $("provision").required = owner;
  $("file").required = owner;
  $("guest-invite").required = !owner;
  $("connect").textContent = owner ? "Yeni dosya eşi aç" : "Dosya davetine katıl";
}
function lockSetup(locked) {
  for (const field of setup.querySelectorAll("input, textarea, select, button")) field.disabled = locked;
}
function write(envelope) {
  if (!checkTurnLifetime() || !transportAvailable || dataChannel?.readyState !== "open" || dataChannel.bufferedAmount > 65536) {
    throw new Error("File pair transport unavailable.");
  }
  const encoded = JSON.stringify(envelope);
  if (encoded.length > 34000) throw new Error("File pair frame too large.");
  dataChannel.send(encoded);
}
function nextNonce() { return randomNonce(); }
function dispatchWaiter(value) {
  const waiter = receiveWaiters.shift();
  if (waiter) waiter.resolve(value);
  else if (pendingPackets.length < 2) pendingPackets.push(value);
  else throw new Error("Too many pending file packets.");
}
function assertRun(run) {
  if (run !== generation || closed || !checkTurnLifetime()) throw new Error("Stale or expired file pair.");
}
async function dispatchFrame(frame) {
  const selected = wire, run = generation;
  const body = await selected.receive(frame);
  if (run !== generation || closed || selected !== wire || !checkTurnLifetime()) return;
  dispatchWaiter(body);
}
function connectionEnded(run) {
  if (run !== generation || closed) return;
  if (peer.state === "connecting") {
    const controller = pendingAbort;
    pendingAbort = undefined;
    if (controller) { controller.abort(); return; }
  }
  closePair("Bağlantı sona erdi; karşı cihazın alım sonucu bilinmiyor.");
}

/** Attach an authenticated fresh pair. Invitation and role are fixed by the
 * caller before this function. Every inbound record is serialized like the
 * verified text session so async hello/decrypt work cannot reorder frames. */
function attachChannel(channel, invitation, role, pairId, run) {
  if (run !== generation || closed || dataChannel || role !== peer.role) {
    try { channel.close(); } catch {}
    throw new Error("Stale or duplicate file pair channel.");
  }
  dataChannel = channel;
  receiveChain = Promise.resolve();
  setPeer(peer.state, pairId, role);
  const handshake = new BrowserPeerHandshake(invitation, role, Date.now(), globalThis.crypto);
  let helloStarted = false;
  let helloSent;
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const authTimeoutMs = 20000;
  let handshakeTimer, authDeadline = null, authSettled = false;
  const clearAuthDeadline = () => {
    clearTimeout(handshakeTimer); handshakeTimer = undefined; authDeadline = null;
  };
  const cancelHandshake = () => {
    if (authSettled) return;
    authSettled = true; clearAuthDeadline(); handshake.abort();
    rejectReady(new Error("Handshake closed or timed out."));
  };
  abortHandshake = cancelHandshake;
  const assertAuthLive = () => {
    assertRun(run);
    if (authSettled || authDeadline === null || performance.now() >= authDeadline)
      throw new Error("Handshake deadline elapsed.");
  };
  const startHello = () => {
    if (helloStarted) return helloSent;
    if (closed || run !== generation || channel.readyState !== "open" || !checkTurnLifetime()) {
      cancelHandshake(); return Promise.resolve(false);
    }
    helloStarted = true;
    // Owner creates this data channel before collecting ICE and showing the
    // invitation. The existing negotiation/mailbox TTL bounds that wait.
    // The separate finite authentication deadline begins only on the first
    // actual open (or first received hello on an already-open channel).
    authDeadline = performance.now() + authTimeoutMs;
    handshakeTimer = setTimeout(cancelHandshake, authTimeoutMs);
    helloSent = (async () => {
      try {
        const hello = await handshake.hello();
        assertAuthLive();
        write({ type: "hello", value: hello });
        return true;
      } catch {
        cancelHandshake();
        return false;
      }
    })();
    return helloSent;
  };
  channel.addEventListener("open", () => { void startHello(); }, { once: true });
  channel.addEventListener("close", () => {
    cancelHandshake();
    connectionEnded(run);
  }, { once: true });
  channel.addEventListener("error", () => {
    cancelHandshake();
    connectionEnded(run);
  }, { once: true });
  channel.addEventListener("message", event => {
    receiveChain = receiveChain.then(async () => {
      if (closed || run !== generation || !checkTurnLifetime()) return;
      const raw = event.data;
      if (typeof raw !== "string" || raw.length > 34000) throw new Error("Invalid peer frame.");
      const envelope = JSON.parse(raw);
      if (!envelope || Array.isArray(envelope) || typeof envelope !== "object" ||
          Object.keys(envelope).length !== 2) throw new Error("Invalid peer envelope.");
      if (!cryptoChannel) {
        if (envelope.type !== "hello") throw new Error("Expected peer hello.");
        if (!helloStarted) await startHello();
        if (!await helloSent) throw new Error("Local hello failed.");
        assertAuthLive();
        const completed = await handshake.complete(envelope.value, Date.now());
        // A delayed crypto result cannot become ready after expiration,
        // another generation or cancellation, even if the timer task itself
        // has not yet been delivered by a busy/suspended browser.
        try { assertAuthLive(); } catch (error) { completed.close(); throw error; }
        authSettled = true; clearAuthDeadline();
        cryptoChannel = completed;
        if (abortHandshake === cancelHandshake) abortHandshake = undefined;
        resolveReady();
        return;
      }
      if (envelope.type !== "frame") throw new Error("Unexpected peer envelope.");
      if (!wire) {
        if (pendingFrames.length >= 2) throw new Error("Too many pending encrypted frames.");
        pendingFrames.push(envelope.value);
      } else await dispatchFrame(envelope.value);
    }).catch(() => {
      cancelHandshake();
      connectionEnded(run);
    });
  });
  if (channel.readyState === "open") void startHello();
  ready.then(() => {
    if (closed || run !== generation || !checkTurnLifetime()) return;
    setPeer("ready", pairId, role);
    refreshIcePath();
    pairStatus("Yeni doğrulanmış dosya eşi hazır. Mevcut mesaj oturumları bu eşe bağlı değil.");
    $("enable").disabled = false;
    $("close").disabled = false;
    status("Şifreli eş bağlantısı kuruldu.");
  }, () => connectionEnded(run));
}

let ownerConnectionId = "";
function wipeTransient() {
  resetIce();
  abortHandshake?.(); abortHandshake = undefined;
  cryptoChannel?.close(); transferBusy = false;
  clearTimeout(wireTimer);
  wireTimer = undefined;
  membership?.abort();
  wire?.close();
  capability?.close();
  sender?.close();
  receiver?.close();
  receivedBytes?.fill(0);
  receivedBytes = undefined;
  currentOffer = undefined;
  wire = undefined;
  capability = undefined;
  sender = undefined;
  receiver = undefined;
  membership = undefined;
  cryptoChannel = undefined;
  ownerInvitation = undefined;
  ownerConnectionId = "";
  receiveWaiters.splice(0).forEach(waiter => waiter.reject(new Error("Pair closed.")));
  pendingFrames.length = 0;
  pendingPackets.length = 0;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = undefined;
  $("offer-card").hidden = true;
  for (const id of ["offer-name","offer-mime","offer-size","offer-hash"]) $(id).textContent = "";
  $("download").hidden = true;
  $("download").disabled = false; // A later fresh pair gets its own one-time download.
  $("enable").disabled = true;
  $("accept").disabled = false;
  $("reject").disabled = false;
}
function closePair(reason = "Dosya eşi kapandı; karşı cihazın alım sonucu bilinmiyor.") {
  if (closed) return;
  closed = true;
  generation++;
  pendingAbort?.abort();
  pendingAbort = undefined;
  wipeTransient();
  try { dataChannel?.close(); } catch {}
  dataChannel = undefined;
  for (const handle of [ownerHandle, guestHandle]) {
    if (handle) void Promise.resolve(handle.close()).catch(() => {});
  }
  ownerHandle = undefined;
  guestHandle = undefined;
  setPeer("idle", "", peer.role);
  status("Dosya eşi kapandı; geçici uygulama verileri temizlendi.");
  pairStatus(reason);
  transferStatus("");
  $("owner-invite").value = "";
  $("copy-status").textContent = "";
  $("invite-section").hidden = true;
  $("file").value = "";
  $("provision").value = "";
  $("guest-invite").value = "";
  $("origin").value = "";
  lockSetup(false);
  setRoleFields();
  setIceFields();
  $("close").disabled = true;
}
function activateFileMode() {
  if (!checkTurnLifetime() || !transportAvailable || peer.state !== "ready" || !cryptoChannel || wire) throw new Error("Fresh authenticated pair unavailable.");
  membership = new AbortController();
  wire = cryptoChannel.experimentalFile({ pair: peer.pair, expires: Date.now() + 120000,
    membership: membership.signal }, true);
  capability = new FileCapabilityNegotiatorV4(peer.pair, peer.role);
  wireTimer = setTimeout(() => closePair("İki dakikalık aktarım süresi doldu; karşı cihazın durumu bilinmiyor."), 120000);
}
async function drainPendingFrames(run) {
  for (const frame of pendingFrames.splice(0)) {
    assertRun(run);
    if (!wire) return;
    await dispatchFrame(frame);
  }
}
async function send(body, run) {
  assertRun(run);
  const selected = wire, value = await selected.send(body);
  assertRun(run);
  if (selected !== wire) throw new Error("Stale file wire.");
  write({ type: "frame", value });
}
async function receive(run) {
  assertRun(run);
  const value = pendingPackets.length ? pendingPackets.shift() :
    await new Promise((resolve, reject) => receiveWaiters.push({ resolve, reject }));
  assertRun(run);
  return value;
}
async function beginSender(run) {
  // Recheck the exact selection before the first encrypted file capability
  // packet. This may have changed since setup despite the locked control.
  const { file, name, mediaType, size } = selectedFileMetadata();
  const packet = capability.offer(nextNonce(), Date.now());
  await send(packet, run); assertRun(run);
  transferStatus("Alıcının dosya eşine onayı bekleniyor.");
  const answer = await receive(run); assertRun(run);
  const confirm = capability.confirm(answer, Date.now());
  if (!confirm) throw new Error("Receiver declined file mode.");
  await send(confirm, run); assertRun(run);
  if (!capability.ready) throw new Error("File mode not ready.");
  sender = new ExperimentalFileSenderV4(capability, membership.signal);
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    assertRun(run);
    $("file").value = "";
    if (membership.signal.aborted || bytes.byteLength !== size) throw new Error("Pair revoked or file size changed.");
    const prepared = await sender.prepare({ bytes, name, mediaType }, true);
    assertRun(run); currentOffer = prepared;
  } finally { bytes.fill(0); }
  await send(currentOffer, run); assertRun(run);
  transferStatus("Dosya teklifi gönderildi; alıcının ayrı onayı bekleniyor.");
  const decision = await receive(run); assertRun(run);
  if (decision.kind !== "file-decision" || decision.transferId !== currentOffer.transferId) {
    throw new Error("Offer decision mismatch.");
  }
  sender.accept(decision.transferId, decision.accepted);
  if (!decision.accepted) { transferStatus("Alıcı dosya teklifini reddetti."); return; }
  for (let index = 0; index < currentOffer.chunks; index++) {
    await send(sender.nextChunk(), run); assertRun(run);
    const ack = await receive(run); assertRun(run);
    if (ack.kind !== "file-ack") throw new Error("Missing authenticated ACK.");
    sender.acknowledge(ack.transferId, ack.index);
    transferStatus(`${index + 1}/${currentOffer.chunks} parça gönderildi ve onaylandı.`);
  }
  const result = await receive(run); assertRun(run);
  if (result.kind !== "file-result") throw new Error("Missing digest result.");
  sender.confirmDigest(result.transferId, result.sha256);
  transferStatus("Alıcı SHA-256 özetini doğruladı. İndirme, alıcının ayrıca başlatacağı bir işlemdir.");
}
async function beginReceiver(run) {
  const packet = await receive(run); assertRun(run);
  if (packet.kind !== "file-capability") throw new Error("Expected file capability offer.");
  const answer = capability.answer(packet, true, nextNonce(), Date.now());
  await send(answer, run); assertRun(run);
  const confirm = await receive(run); assertRun(run);
  capability.finish(confirm, Date.now());
  if (!capability.ready) throw new Error("File mode not ready.");
  const offer = await receive(run); assertRun(run);
  if (offer.kind !== "file-offer") throw new Error("Expected file offer.");
  currentOffer = offer;
  $("offer-name").textContent = offer.name;
  $("offer-mime").textContent = offer.mediaType;
  $("offer-size").textContent = `${offer.size.toLocaleString("tr-TR")} bayt`;
  $("offer-hash").textContent = offer.sha256;
  $("offer-card").hidden = false;
  pairStatus("Teklif gösterildi. Dosya bilgilerini inceleyip kabul veya ret seçin.");
}
async function acceptOffer(accepted) {
  if (!checkTurnLifetime() || !transportAvailable || transferBusy || !currentOffer) return;
  const run = generation;
  transferBusy = true;
  $("accept").disabled = true;
  $("reject").disabled = true;
  try {
    const offer = currentOffer;
    receiver = new ExperimentalFileReceiverV4();
    receiver.accept(offer, accepted);
    await send({ kind: "file-decision", v: 4, transferId: offer.transferId, accepted }, run); assertRun(run);
    $("offer-card").hidden = true;
    if (!accepted) { transferStatus("Teklif reddedildi; dosya verisi alınmadı."); return; }
    for (let index = 0; index < offer.chunks; index++) {
      const chunk = await receive(run); assertRun(run);
      receiver.receive(chunk);
      await send({ kind: "file-ack", v: 4, transferId: chunk.transferId, index: chunk.index }, run); assertRun(run);
      transferStatus(`${index + 1}/${offer.chunks} parça alındı; özet kontrol ediliyor.`);
    }
    await receiver.finish(offer.transferId);
    assertRun(run);
    receivedBytes = receiver.take(offer.transferId);
    await send({ kind: "file-result", v: 4, transferId: offer.transferId, sha256: offer.sha256 }, run); assertRun(run);
    $("download").hidden = false;
    transferStatus("SHA-256 doğrulandı. Kaydetmek için bir kez indir düğmesine basın; bu sayfa dosyayı açmaz.");
  } catch {
    if (run === generation && !closed) {
      transferStatus("Aktarım durdu veya doğrulanamadı. Eşi kapatıp yeni davet oluşturun.");
      closePair("Aktarım başarısız; karşı cihazın durumu bilinmiyor.");
    }
  } finally { if (run === generation) transferBusy = false; }
}

setup.addEventListener("change", event => {
  if (event.target.matches('[name="role"]') && peer.state === "idle") {
    clearTurnFields();
    setPeer("idle", "", event.target.value);
    setRoleFields();
  }
});
$("ice-mode").addEventListener("change", () => {
  if (peer.state === "idle") { clearTurnFields(); setIceFields(); pathStatus(); }
});
setRoleFields(); setIceFields();
setup.addEventListener("submit", async event => {
  event.preventDefault();
  if (peer.state !== "idle") return;
  clearError();
  closed = false;
  const run = ++generation;
  const role = roles.find(input => input.checked)?.value || "owner";
  const origin = $("origin").value.trim();
  setPeer("connecting", "", role);
  lockSetup(true);
  $("close").disabled = false;
  pendingAbort = new AbortController();
  const signal = pendingAbort.signal;
  let pendingRtcConfig;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
      throw new Error("HTTPS origin required.");
    }
    // Reject malformed local metadata without allocating an RTC peer,
    // consuming the create grant, reading file bytes or opening signaling.
    if (role === "owner") selectedFileMetadata();
    const selected = captureIceConfig();
    pendingRtcConfig = selected.config;
    turnExpiresAt = selected.expiresAt;
    if (turnExpiresAt !== null) {
      const remaining = turnExpiresAt - Date.now();
      if (remaining <= 0) throw new Error("TURN expiry elapsed.");
      turnTimer = setTimeout(() => {
        if (run === generation && !closed) closePair("Yerel geçici TURN süresi doldu; dosya eşi kapandı.");
      }, remaining);
    }
    const rtcOptions = {
      rtcConfig: pendingRtcConfig,
      rtcFactory: config => {
        try {
          if (run !== generation || signal.aborted || !checkTurnLifetime()) throw new Error("Pair unavailable.");
          return new RTCPeerConnection(config);
        } finally { forgetIceConfig(config); forgetIceConfig(pendingRtcConfig); pendingRtcConfig = undefined; }
      },
      onTransportAvailability: available => {
        if (run === generation && !closed) { transportAvailable = available; refreshIcePath(); }
      },
    };
    status("Yeni sinyal eşi kuruluyor; sinyal servisine dosya verisi gönderilmiyor.");
    if (role === "owner") {
      let token = $("provision").value;
      if (!/^uapg1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(token)) throw new Error("Scoped create grant required.");
      $("provision").value = "";
      let oneTimeGrant = token;
      token = "";
      signal.addEventListener("abort", () => { oneTimeGrant = undefined; }, { once: true });
      const ordinary = new HttpSignalingProvider({ endpoint: origin });
      const scopedProvider = {
        create: async () => {
          const grant = oneTimeGrant;
          oneTimeGrant = undefined;
          if (!grant || signal.aborted) throw new Error("Scoped grant unavailable.");
          return await new HttpSignalingProvider({ endpoint: origin, provisionToken: grant }).create();
        },
        join: request => ordinary.join(request),
        publish: (capability, description) => ordinary.publish(capability, description),
        poll: capability => ordinary.poll(capability),
        close: capability => ordinary.close(capability),
      };
      const room = await prepareOwnerNegotiation({
        signaling: scopedProvider,
        ...rtcOptions,
        signal,
        onChannel: (channel, context) => {
          if (run !== generation || closed || (peer.pair && context.connectionId !== peer.pair)) {
            try { channel.close(); } catch {}
            return;
          }
          const invitation = createBrowserPeerInvitation(context.connectionId, Date.now(), globalThis.crypto);
          ownerConnectionId = context.connectionId;
          ownerInvitation = invitation;
          setPeer(peer.state, context.connectionId, role);
          attachChannel(channel, invitation, role, context.connectionId, run);
        },
        onClosed: () => connectionEnded(run),
      });
      if (run !== generation || closed || signal.aborted) { await room.close(); return; }
      ownerHandle = room;
      if (!ownerInvitation || ownerConnectionId !== room.join.connectionId) {
        await room.close();
        throw new Error("Signaling connection scope mismatch.");
      }
      $("owner-invite").value = JSON.stringify({
        v: 1, origin, invite: { v: 1, ...room.join, invitation: ownerInvitation },
      });
      $("invite-section").hidden = false;
      const endpoint = await room.ready;
      if (run !== generation || closed || signal.aborted || !checkTurnLifetime()) { await room.close(); return; }
      watchIcePath(endpoint.connection, run);
      pendingAbort = undefined;
      $("owner-invite").value = "";
      $("invite-section").hidden = true;
    } else {
      let rawInvite = $("guest-invite").value;
      $("guest-invite").value = "";
      let invite;
      try {
        const parsed = JSON.parse(rawInvite);
        const candidate = parsed?.invite;
        if (!parsed || parsed.v !== 1 || parsed.origin !== origin || Object.keys(parsed).length !== 3 ||
            !candidate || candidate.v !== 1 || Object.keys(candidate).length !== 4 ||
            typeof candidate.ticket !== "string" || !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(candidate.ticket) ||
            typeof candidate.connectionId !== "string" || !/^[a-f0-9]{32}$/.test(candidate.connectionId) ||
            typeof candidate.invitation !== "string") throw new Error("Invalid dedicated invite.");
        invite = { v: 1, ticket: candidate.ticket, connectionId: candidate.connectionId, invitation: candidate.invitation };
      } finally { rawInvite = ""; }
      const room = await joinGuestNegotiation({ connectionId: invite.connectionId, ticket: invite.ticket }, {
        signaling: new HttpSignalingProvider({ endpoint: origin }),
        ...rtcOptions,
        signal,
        onChannel: (channel, context) => {
          if (run !== generation || closed || context.connectionId !== invite.connectionId) {
            try { channel.close(); } catch {}
            return;
          }
          const invitation = invite.invitation;
          setPeer(peer.state, context.connectionId, role);
          attachChannel(channel, invitation, role, context.connectionId, run);
          invite.invitation = "";
        },
        onClosed: () => connectionEnded(run),
      });
      if (run !== generation || closed || signal.aborted) { await room.close(); return; }
      guestHandle = room;
      watchIcePath(room.connection, run);
      if (run !== generation || closed || signal.aborted || !checkTurnLifetime()) { await room.close(); return; }
      pendingAbort = undefined;
    }
    if (run === generation && !closed && peer.state === "connecting") status("Diğer kişinin bağlantısı bekleniyor.");
  } catch (error) {
    if (run === generation && !closed) {
      pendingAbort?.abort();
      pendingAbort = undefined;
      for (const handle of [ownerHandle, guestHandle]) if (handle) void Promise.resolve(handle.close()).catch(() => {});
      ownerHandle = undefined;
      guestHandle = undefined;
      try { dataChannel?.close(); } catch {}
      dataChannel = undefined;
      wipeTransient();
      setPeer("idle", "", role);
      lockSetup(false);
      $("owner-invite").value = "";
      $("invite-section").hidden = true;
      $("provision").value = "";
      $("guest-invite").value = "";
      $("file").value = "";
      showError(error instanceof InvalidFileSelectionError);
      status("Bağlantı kurulamadı.");
      setRoleFields(); setIceFields();
      $("close").disabled = true;
    }
  } finally { forgetIceConfig(pendingRtcConfig); }
});

$("enable").addEventListener("click", async () => {
  if (!checkTurnLifetime() || !transportAvailable || transferBusy) return;
  refreshIcePath();
  const run = generation;
  transferBusy = true;
  $("enable").disabled = true;
  try {
    activateFileMode();
    await drainPendingFrames(run); assertRun(run);
    if (peer.role === "owner") await beginSender(run);
    else await beginReceiver(run);
  } catch {
    if (run === generation && !closed) {
      transferStatus("Dosya aktarımı adımı başarısız. Eşi kapatıp yeni davet oluşturun.");
      closePair("Dosya aktarımı başarısız; karşı cihazın durumu bilinmiyor.");
    }
  } finally { if (run === generation) transferBusy = false; }
});
$("accept").addEventListener("click", () => { void acceptOffer(true); });
$("reject").addEventListener("click", () => { void acceptOffer(false); });
$("download").addEventListener("click", () => {
  if (!checkTurnLifetime() || !receivedBytes || !currentOffer) return;
  try {
    objectUrl = URL.createObjectURL(new Blob([receivedBytes], { type: "application/octet-stream" }));
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = currentOffer.name;
    link.rel = "noopener";
    link.click();
    receivedBytes.fill(0);
    receivedBytes = undefined;
    receiver?.close();
    $("download").disabled = true;
    transferStatus("İndirme bir kez istendi. Bu sayfa dosyayı açmadı.");
    const usedUrl = objectUrl;
    setTimeout(() => { URL.revokeObjectURL(usedUrl); if (objectUrl === usedUrl) objectUrl = undefined; }, 30000);
  } catch { closePair("İndirme başarısız; karşı cihazın durumu bilinmiyor."); }
});
$("close").addEventListener("click", () => closePair("Yerel kapatma istendi; karşı cihazın alım sonucu bilinmiyor."));
$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("owner-invite").value);
    $("copy-status").textContent = "Davet kopyalandı; yalnız alıcıyla özel olarak paylaşın.";
  } catch {
    $("owner-invite").select();
    $("copy-status").textContent = "Daveti seçip elle kopyalayın.";
  }
});
window.addEventListener("pagehide", () => closePair("Sayfa kapandı; karşı cihazın alım sonucu bilinmiyor."));
