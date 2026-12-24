const ICE = { iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] };
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const $ = (id) => document.getElementById(id);

const channels = new Map(); // karşı taraf -> açık veri kanalı
const peers = new Map();    // karşı taraf -> RTCPeerConnection
let socket;
let isHost = false;

const status = (text) => { $("status").textContent = text; };
const myName = () => $("name").value.trim().slice(0, 30) || "Anonim";

function show(name, text) {
  const line = document.createElement("div");
  line.textContent = `${name}: ${text}`; // textContent: mesaj HTML olarak çalışmaz
  $("log").append(line);
  $("log").scrollTop = $("log").scrollHeight;
}

function signal(to, data) {
  socket.send(JSON.stringify({ type: "signal", to, data }));
}

function createPeer(id) {
  const peer = new RTCPeerConnection(ICE);
  peers.set(id, peer);
  peer.onicecandidate = (e) => e.candidate && signal(id, { candidate: e.candidate });
  peer.onconnectionstatechange = () => {
    if (["failed", "closed"].includes(peer.connectionState)) {
      channels.delete(id);
      status("Bağlantı koptu veya kurulamadı.");
    }
  };
  return peer;
}

function useChannel(id, channel) {
  channel.onopen = () => { channels.set(id, channel); status(isHost ? `Bağlı kişi: ${channels.size}` : "Bağlandı"); };
  channel.onclose = () => { channels.delete(id); status(isHost ? `Bağlı kişi: ${channels.size}` : "Oda kapandı"); };
  channel.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    const clean = { name: String(msg.name).slice(0, 30), text: String(msg.text).slice(0, 1000) };
    show(clean.name, clean.text);
    if (isHost) broadcast(clean, id); // oda sahibi diğerlerine dağıtır
  };
}

function broadcast(msg, except) {
  for (const [id, channel] of channels) {
    if (id !== except && channel.readyState === "open") channel.send(JSON.stringify(msg));
  }
}

let queue = Promise.resolve(); // sinyalleri sırayla işle

async function handle(message) {
  if (message.type === "error") return status(message.message);
  if (message.type === "join") {
    const peer = createPeer(message.from);
    useChannel(message.from, peer.createDataChannel("chat"));
    await peer.setLocalDescription(await peer.createOffer());
    return signal(message.from, { sdp: peer.localDescription });
  }
  const id = message.from;
  let peer = peers.get(id);
  if (!peer) {
    peer = createPeer(id);
    peer.ondatachannel = (e) => useChannel(id, e.channel);
  }
  const { sdp, candidate } = message.data;
  if (candidate) return peer.addIceCandidate(candidate);
  await peer.setRemoteDescription(sdp);
  if (sdp.type === "offer") {
    await peer.setLocalDescription(await peer.createAnswer());
    signal(id, { sdp: peer.localDescription });
  }
}

function connect(code, role) {
  socket?.close();
  for (const peer of peers.values()) peer.close();
  peers.clear();
  channels.clear();
  isHost = role === "host";
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  socket = new WebSocket(`${scheme}://${location.host}/signal?room=${code}&role=${role}`);
  socket.onopen = () => status(isHost ? `Davet kodu: ${code}` : "Bağlanıyor...");
  socket.onclose = (e) => {
    if (e.reason !== "host-left") return;
    // Oda sahibi ayrıldı: doğrudan bağlantının zaman aşımını bekleme.
    for (const peer of peers.values()) peer.close();
    peers.clear();
    channels.clear();
    status("Oda kapandı");
  };
  socket.onmessage = (e) => {
    queue = queue.then(() => handle(JSON.parse(e.data))).catch(() => status("Bağlantı hatası"));
  };
}

$("create").onclick = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const code = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
  $("code").value = code;
  connect(code, "host");
};

$("join").onclick = () => connect($("code").value.trim().toUpperCase(), "guest");

$("send").onsubmit = (event) => {
  event.preventDefault();
  const text = $("text").value.trim();
  if (!text || channels.size === 0) return;
  const msg = { name: myName(), text };
  broadcast(msg);
  show(msg.name, msg.text);
  $("text").value = "";
};
