import { HttpSignalingProvider } from "/peer-sdk/http-signaling.js";
import { prepareOwnerNegotiation, joinGuestNegotiation } from "/peer-sdk/peer-negotiation.js";
import { createBrowserPeerInvitation, BrowserPeerHandshake } from "/peer-sdk/peer-webcrypto.js";
import { FileCapabilityNegotiatorV4 } from "/peer-sdk/peer-file-share-contract.js";
import { ExperimentalFileSenderV4 } from "/peer-sdk/peer-file-sender.js";
import { ExperimentalFileReceiverV4 } from "/peer-sdk/experimental-file-receiver-v4.js";

const $ = id => document.getElementById(id);
const setup = $("setup");
const roles = [...setup.querySelectorAll('[name="role"]')];
let peer = Object.freeze({ role: "owner", pair: "", state: "idle" });
let ownerHandle, guestHandle, pendingAbort, dataChannel, cryptoChannel, wire, membership, capability;
let sender, receiver, currentOffer, receivedBytes, ownerInvitation, generation = 0;
let transferBusy = false, closed = false, objectUrl, wireTimer, receiveChain = Promise.resolve();
const receiveWaiters = [], pendingFrames = [], pendingPackets = [];

function setPeer(state, pair = peer.pair, role = peer.role) {
  peer = Object.freeze({ role, pair, state });
}
function status(value) { $("status").textContent = value; }
function pairStatus(value) { $("pair-status").textContent = value; }
function transferStatus(value) { $("transfer-status").textContent = value; }
function showError() {
  $("error").hidden = false;
  $("error").textContent = "Bağlantı kurulamadı veya işlem reddedildi. Daveti, HTTPS sinyal origin'ini ve tek kullanımlık oda kodunu denetleyin.";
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
  for (const field of setup.querySelectorAll("input, textarea, button")) field.disabled = locked;
}
function write(envelope) {
  if (closed || dataChannel?.readyState !== "open" || dataChannel.bufferedAmount > 65536) {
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
async function dispatchFrame(frame) {
  const body = await wire.receive(frame);
  dispatchWaiter(body);
}
function connectionEnded(run) {
  if (run !== generation || closed) return;
  if (peer.state === "connecting") {
    const controller = pendingAbort;
    pendingAbort = undefined;
    controller?.abort();
    return;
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
  const handshakeTimer = setTimeout(() => rejectReady(new Error("Handshake timed out.")), 20000);
  const startHello = () => {
    if (helloStarted) return helloSent;
    if (closed || run !== generation) return Promise.reject(new Error("Stale pair."));
    helloStarted = true;
    helloSent = (async () => {
      try {
        write({ type: "hello", value: await handshake.hello() });
        return true;
      } catch {
        rejectReady(new Error("Handshake unavailable."));
        return false;
      }
    })();
    return helloSent;
  };
  channel.addEventListener("open", () => { void startHello(); }, { once: true });
  channel.addEventListener("close", () => {
    rejectReady(new Error("Transport ended."));
    connectionEnded(run);
  }, { once: true });
  channel.addEventListener("error", () => {
    rejectReady(new Error("Transport error."));
    connectionEnded(run);
  }, { once: true });
  channel.addEventListener("message", event => {
    receiveChain = receiveChain.then(async () => {
      if (closed || run !== generation) return;
      const raw = event.data;
      if (typeof raw !== "string" || raw.length > 34000) throw new Error("Invalid peer frame.");
      const envelope = JSON.parse(raw);
      if (!envelope || Array.isArray(envelope) || typeof envelope !== "object" ||
          Object.keys(envelope).length !== 2) throw new Error("Invalid peer envelope.");
      if (!cryptoChannel) {
        if (envelope.type !== "hello") throw new Error("Expected peer hello.");
        if (!helloStarted) await startHello();
        if (!await helloSent) throw new Error("Local hello failed.");
        cryptoChannel = await handshake.complete(envelope.value, Date.now());
        clearTimeout(handshakeTimer);
        resolveReady();
        return;
      }
      if (envelope.type !== "frame") throw new Error("Unexpected peer envelope.");
      if (!wire) {
        if (pendingFrames.length >= 2) throw new Error("Too many pending encrypted frames.");
        pendingFrames.push(envelope.value);
      } else await dispatchFrame(envelope.value);
    }).catch(() => {
      clearTimeout(handshakeTimer);
      rejectReady(new Error("Authenticated peer protocol failed."));
      connectionEnded(run);
    });
  });
  if (channel.readyState === "open") void startHello();
  ready.then(() => {
    if (closed || run !== generation) return;
    setPeer("ready", pairId, role);
    pairStatus("Yeni doğrulanmış dosya eşi hazır. Mevcut mesaj oturumları bu eşe bağlı değil.");
    $("enable").disabled = false;
    $("close").disabled = false;
    status("Şifreli eş bağlantısı kuruldu.");
  }, () => connectionEnded(run));
}

let ownerConnectionId = "";
function wipeTransient() {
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
  $("close").disabled = true;
}
function activateFileMode() {
  if (peer.state !== "ready" || !cryptoChannel || wire) throw new Error("Fresh authenticated pair unavailable.");
  membership = new AbortController();
  wire = cryptoChannel.experimentalFile({ pair: peer.pair, expires: Date.now() + 120000,
    membership: membership.signal }, true);
  capability = new FileCapabilityNegotiatorV4(peer.pair, peer.role);
  wireTimer = setTimeout(() => closePair("İki dakikalık aktarım süresi doldu; karşı cihazın durumu bilinmiyor."), 120000);
}
async function drainPendingFrames() {
  for (const frame of pendingFrames.splice(0)) {
    if (closed || !wire) return;
    await dispatchFrame(frame);
  }
}
async function send(body) { write({ type: "frame", value: await wire.send(body) }); }
async function receive() {
  if (pendingPackets.length) return pendingPackets.shift();
  return await new Promise((resolve, reject) => receiveWaiters.push({ resolve, reject }));
}
async function beginSender() {
  const file = $("file").files?.[0];
  if (!file || file.size < 1 || file.size > 1048576) throw new Error("Select one file from 1 byte through 1 MiB.");
  const packet = capability.offer(nextNonce(), Date.now());
  await send(packet);
  transferStatus("Alıcının dosya eşine onayı bekleniyor.");
  const answer = await receive();
  const confirm = capability.confirm(answer, Date.now());
  if (!confirm) throw new Error("Receiver declined file mode.");
  await send(confirm);
  if (!capability.ready) throw new Error("File mode not ready.");
  sender = new ExperimentalFileSenderV4(capability, membership.signal);
  const bytes = new Uint8Array(await file.arrayBuffer());
  $("file").value = "";
  try {
    if (membership.signal.aborted) throw new Error("Pair revoked.");
    currentOffer = await sender.prepare({ bytes, name: file.name.normalize("NFC"),
      mediaType: file.type || "application/octet-stream" }, true);
  } finally { bytes.fill(0); }
  await send(currentOffer);
  transferStatus("Dosya teklifi gönderildi; alıcının ayrı onayı bekleniyor.");
  const decision = await receive();
  if (decision.kind !== "file-decision" || decision.transferId !== currentOffer.transferId) {
    throw new Error("Offer decision mismatch.");
  }
  sender.accept(decision.transferId, decision.accepted);
  if (!decision.accepted) { transferStatus("Alıcı dosya teklifini reddetti."); return; }
  for (let index = 0; index < currentOffer.chunks; index++) {
    await send(sender.nextChunk());
    const ack = await receive();
    if (ack.kind !== "file-ack") throw new Error("Missing authenticated ACK.");
    sender.acknowledge(ack.transferId, ack.index);
    transferStatus(`${index + 1}/${currentOffer.chunks} parça gönderildi ve onaylandı.`);
  }
  const result = await receive();
  if (result.kind !== "file-result") throw new Error("Missing digest result.");
  sender.confirmDigest(result.transferId, result.sha256);
  transferStatus("Alıcı SHA-256 özetini doğruladı. İndirme, alıcının ayrıca başlatacağı bir işlemdir.");
}
async function beginReceiver() {
  const packet = await receive();
  if (packet.kind !== "file-capability") throw new Error("Expected file capability offer.");
  const answer = capability.answer(packet, true, nextNonce(), Date.now());
  await send(answer);
  const confirm = await receive();
  capability.finish(confirm, Date.now());
  if (!capability.ready) throw new Error("File mode not ready.");
  const offer = await receive();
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
  if (transferBusy || !currentOffer) return;
  transferBusy = true;
  $("accept").disabled = true;
  $("reject").disabled = true;
  try {
    const offer = currentOffer;
    receiver = new ExperimentalFileReceiverV4();
    receiver.accept(offer, accepted);
    await send({ kind: "file-decision", v: 4, transferId: offer.transferId, accepted });
    $("offer-card").hidden = true;
    if (!accepted) { transferStatus("Teklif reddedildi; dosya verisi alınmadı."); return; }
    for (let index = 0; index < offer.chunks; index++) {
      const chunk = await receive();
      receiver.receive(chunk);
      await send({ kind: "file-ack", v: 4, transferId: chunk.transferId, index: chunk.index });
      transferStatus(`${index + 1}/${offer.chunks} parça alındı; özet kontrol ediliyor.`);
    }
    await receiver.finish(offer.transferId);
    receivedBytes = receiver.take(offer.transferId);
    await send({ kind: "file-result", v: 4, transferId: offer.transferId, sha256: offer.sha256 });
    $("download").hidden = false;
    transferStatus("SHA-256 doğrulandı. Kaydetmek için bir kez indir düğmesine basın; bu sayfa dosyayı açmaz.");
  } catch {
    transferStatus("Aktarım durdu veya doğrulanamadı. Eşi kapatıp yeni davet oluşturun.");
    closePair("Aktarım başarısız; karşı cihazın durumu bilinmiyor.");
  } finally { transferBusy = false; }
}

setup.addEventListener("change", event => {
  if (event.target.matches('[name="role"]') && peer.state === "idle") {
    setPeer("idle", "", event.target.value);
    setRoleFields();
  }
});
setRoleFields();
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
  pendingAbort = new AbortController();
  const signal = pendingAbort.signal;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
      throw new Error("HTTPS origin required.");
    }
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
      await room.ready;
      if (run !== generation || closed || signal.aborted) { await room.close(); return; }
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
      await room.ready;
      if (run !== generation || closed || signal.aborted) { await room.close(); return; }
      pendingAbort = undefined;
    }
    if (run === generation && !closed) status("Diğer kişinin bağlantısı bekleniyor.");
  } catch {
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
      showError();
      status("Bağlantı kurulamadı.");
      setRoleFields();
    }
  }
});

$("enable").addEventListener("click", async () => {
  if (transferBusy) return;
  transferBusy = true;
  $("enable").disabled = true;
  try {
    activateFileMode();
    await drainPendingFrames();
    if (peer.role === "owner") await beginSender();
    else await beginReceiver();
  } catch {
    transferStatus("Dosya aktarımı adımı başarısız. Eşi kapatıp yeni davet oluşturun.");
    closePair("Dosya aktarımı başarısız; karşı cihazın durumu bilinmiyor.");
  } finally { transferBusy = false; }
});
$("accept").addEventListener("click", () => { void acceptOffer(true); });
$("reject").addEventListener("click", () => { void acceptOffer(false); });
$("download").addEventListener("click", () => {
  if (!receivedBytes || !currentOffer) return;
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
    setTimeout(() => { if (objectUrl) URL.revokeObjectURL(objectUrl); objectUrl = undefined; }, 30000);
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
