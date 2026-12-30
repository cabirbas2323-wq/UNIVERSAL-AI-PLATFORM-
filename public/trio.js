// A single, immutable three-person cohort per document. Never reads private transcripts.
import {
  BrowserPeerHandshake,
  createBrowserPeerInvitation,
  matchesBrowserPeerInvitationRoom,
} from "/peer-sdk/peer-webcrypto.js";
import {
  prepareOwnerNegotiation,
  joinGuestNegotiation,
} from "/peer-sdk/peer-negotiation.js";
import { HttpSignalingProvider, httpSignalingGuidance } from "/peer-sdk/http-signaling.js";
import { peerRtcConfig, capturePeerIcePolicy, capturePeerRtcConfig, relayDeadlineExpired } from "/peer-sdk/peer-ice-config.js";
import { readSelectedPeerIcePath } from "/peer-sdk/peer-sdk.js";
import { validDistinctCreateGrants } from "/peer-sdk/http-signaling-protocol.js";
import { installInternalNavigationGuard } from "/internal-navigation-guard.js";
const $ = (id) => document.getElementById(id);
const slots = ["slot1", "slot2"];
const name = (id) =>
  id === "owner" ? "Oda sahibi" : id === "slot1" ? "Misafir 1" : "Misafir 2";
const labels = Object.freeze({
  allocating: "Davet hazırlanıyor",
  invited: "Davet hazır",
  connecting: "Bağlanıyor",
  awaiting: "Misafir onayı bekleniyor",
  accepted: "Kabul etti",
  offered: "Teklif doğrulandı",
  approved: "Kabul ettiniz",
  ready: "Bağlı",
});
const other = (id) => (id === "slot1" ? "slot2" : "slot1");
const check = (ok) => {
  if (!ok) throw Error("Oturum doğrulanamadı");
};
const lifetime = new AbortController(),
  links = new Map(),
  sent = [];
let origin,
  role,
  group,
  epoch,
  expires,
  timer,
  active = false,
  started = false,
  rtcConfig = peerRtcConfig(), relayExpiresAt,
  sending = false;
let chain = Promise.resolve(),
  queued = 0;
installInternalNavigationGuard({
  shouldWarn: () => started || active || links.size > 0 || ["token1", "token2", "join-code", "message", "turn-secret"].some((id) => $(id).value),
  message: "Bu deneysel oturumda davet, mesaj veya geçici bağlantı bilgisi var. Devam ederseniz oturum kapanır ve geçici alanlar silinir. Bu sayfada kalmak için İptal'i seçin.",
});
function live() {
  if (relayDeadlineExpired(relayExpiresAt)) close("Geçici TURN süresi doldu; oda kapandı.");
  check(!lifetime.signal.aborted && Date.now() < expires);
}
function close(reason = "Oda kapandı") {
  if (lifetime.signal.aborted) return;
  active = false;
  clearTimeout(timer);
  lifetime.abort();
  for (const l of links.values()) {
    l.handshake?.abort();
    l.api?.revoke();
    l.channel?.close();
  }
  links.clear();
  for (const id of ["message", "token1", "token2", "join-code", "stun-url", "turn-url", "turn-user", "turn-secret", "turn-expiry", ...slots])
    $(id).value = "";
  rtcConfig = peerRtcConfig(); relayExpiresAt=undefined;
  for (const id of ["confirm", "accept", "stop", "codes", "setup"])
    $(id).hidden = true;
  $("retry").hidden = false;
  $("members").replaceChildren();
  $("log").replaceChildren();
  $("feedback").textContent = $("binding").textContent = "";
  $("message").disabled = $("send").disabled = true;
  $("state").classList.remove("open");
  $("state").textContent = reason;
}
function fail() {
  close("Bağlantı kapandı veya doğrulanamadı");
}
function enqueue(work) {
  if (lifetime.signal.aborted) return;
  if (++queued > 12) {
    fail();
    return;
  }
  chain = chain
    .then(async () => {
      live();
      await work();
      live();
    })
    .catch(fail)
    .finally(() => queued--);
}
function draw() {
  live();
  const owner = role === "owner",
    peers = [...links.values()];
  $("role").textContent = name(role) + " · Siz";
  $("binding").textContent =
    origin +
    " · Oda " +
    group +
    " · Sürüm " +
    epoch +
    " · Bitiş " +
    new Date(expires).toLocaleTimeString("tr");
  $("members").replaceChildren(
    ...peers.map((l) => {
      const row = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = owner ? name(l.member) : "Oda sahibi";
      const state = document.createElement("span");
      state.textContent = labels[l.status];
      row.append(title, state);
      if (l.status === "ready") {
        const path = document.createElement("small");
        path.textContent = l.icePath === "direct"
          ? " · Doğrudan P2P"
          : l.icePath === "relay-tls"
            ? " · TURN rölesi (TLS)"
            : l.icePath === "relay-tcp"
              ? " · TURN rölesi (TCP)"
              : l.icePath === "relay-udp"
                ? " · TURN rölesi (UDP)"
                : " · Bağlantı yolu doğrulanamadı";
        row.append(path);
      }
      return row;
    }),
  );
  if (!owner && active) {
    const info = document.createElement("div");
    info.textContent = name(other(role)) + " · Sahip üzerinden";
    $("members").append(info);
  }
  $("state").classList.toggle("open", active);
  $("accept").hidden = owner || peers[0]?.status !== "offered" || peers[0]?.transportReady !== true;
  $("confirm").hidden =
    !owner ||
    peers.length !== 2 ||
    !peers.every((l) => l.status === "accepted" && l.transportReady === true);
  $("state").textContent = active
    ? "Ortak sohbet açık"
    : owner
      ? "İki katılımcı bekleniyor"
      : "Onay bekleniyor";
  $("message").disabled = !active;
  $("send").disabled = !active || sending;
}
function observeIcePath(l) {
  l.icePath = "unknown";
  const connection = l.connection;
  if (!connection || lifetime.signal.aborted) return;
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), 1000);
  });
  void Promise.race([readSelectedPeerIcePath(connection), timeout])
    .then((path) => {
      if (lifetime.signal.aborted || links.get(l.member) !== l || l.status !== "ready" || l.connection !== connection) return;
      l.icePath = path?.kind === "direct"
        ? "direct"
        : path?.kind === "relay"
          ? path.localRelayProtocol === "tls"
            ? "relay-tls"
            : path.localRelayProtocol === "tcp"
              ? "relay-tcp"
              : path.localRelayProtocol === "udp"
                ? "relay-udp"
                : "unknown"
          : "unknown";
      draw();
    })
    .catch(() => {})
    .finally(() => clearTimeout(timer));
}
function display(author, text) {
  live();
  const row = document.createElement("div"),
    content = document.createElement("div");
  row.className = "post" + (author === role ? " self" : "");
  content.className = "content";
  const title = document.createElement("strong"),
    bubble = document.createElement("div");
  title.className = "meta";
  title.textContent = name(author) + (author === role ? " · Siz" : "");
  bubble.className = "bubble";
  bubble.textContent = text;
  content.append(title, bubble);
  row.append(content);
  $("log").append(row);
  if ($("log").childElementCount > 80) $("log").firstChild.remove();
  $("log").scrollTop = $("log").scrollHeight;
}
function wire(l, data) {
  live();
  check(
    links.get(l.member) === l &&
      l.channel.readyState === "open" &&
      l.channel.bufferedAmount < 65536,
  );
  if (active)
    check([...links.values()].every((p) => p.channel?.readyState === "open"));
  l.channel.send(JSON.stringify(data));
}
async function receive(l, raw) {
  live();
  const input = JSON.parse(raw);
  check(JSON.stringify(input) === raw);
  if (!l.api) {
    const session = await l.handshake.complete(input);
    live();
    l.api = session.experimentalTrio({
      pair: l.pair,
      group,
      epoch,
      member: l.member,
      expires,
      membership: lifetime.signal,
    });
    if (role === "owner") {
      $(l.member).value = "";
      if (slots.every((id) => !$(id).value)) $("codes").hidden = true;
      wire(l, await l.api.offer(true));
      l.status = "awaiting";
    }
    draw();
    return;
  }
  const packet = await l.api.receive(input);
  live();
  check(packet.v === 3 && packet.member === l.member);
  if (role === "owner") {
    if (packet.step === "accept") {
      l.status = "accepted";
      draw();
      return;
    }
    check(active && packet.step === "request");
    const target = links.get(other(l.member));
    check(target?.status === "ready");
    // Only the authenticated request step can reach the other fixed slot.
    wire(target, await target.api.deliver(packet.text, "other", true));
    display(l.member, packet.text);
  } else if (packet.step === "offer") {
    l.status = "offered";
    draw();
  } else if (packet.step === "ready") {
    check(l.status === "approved" && l.transportReady === true);
    active = true;
    l.status = "ready";
    observeIcePath(l);
    draw();
  } else {
    check(
      active && (packet.step === "owner-post" || packet.step === "other-post"),
    );
    display(packet.step === "owner-post" ? "owner" : other(role), packet.text);
  }
}
function options(signaling, l) {
  return {
    signaling,
    rtcConfig, relayExpiresAt,
    signal: lifetime.signal,
    onClosed: fail,
    onTransportAvailability: (available) => {
      if (!available) fail();
    },
    onChannel(channel, { connectionId }) {
      live();
      check(!l.channel && links.get(l.member) === l);
      if (role === "owner") {
        check(![...links.values()].some((p) => p.pair === connectionId));
        l.pair = connectionId;
        l.secret = l.handshakeCode = createBrowserPeerInvitation(connectionId);
      }
      check(l.pair === connectionId);
      l.channel = channel;
      l.handshake = new BrowserPeerHandshake(
        l.secret,
        role === "owner" ? "owner" : "guest",
      );
      l.secret = "";
      const start = () =>
        enqueue(async () => wire(l, await l.handshake.hello()));
      if (channel.readyState === "open") start();
      else channel.addEventListener("open", start, { once: true });
      channel.addEventListener("message", (e) => {
        if (typeof e.data !== "string" || e.data.length > 24576) {
          fail();
          return;
        }
        enqueue(() => receive(l, e.data));
      });
    },
  };
}
function begin(id) {
  check(!started && !lifetime.signal.aborted);
  started = true;
  $("feedback").textContent = "";
  role = id;
  $("setup").hidden = true;
  $("stop").hidden = false;
  const deadline = Math.min(expires, relayExpiresAt ?? expires);
  timer = setTimeout(() => close(relayDeadlineExpired(relayExpiresAt)?"Geçici TURN süresi doldu; oda kapandı.":"Oturum süresi doldu"), Math.max(0,deadline-Date.now()));
  draw();
}
function address() {
  const value = $("origin").value.trim(),
    url = new URL(value);
  check(
    url.protocol === "https:" &&
      (value === url.origin || value === url.origin + "/"),
  );
  return url.origin;
}
function readIcePolicy() {
  return capturePeerIcePolicy($("ice-mode").value, {
    url: $("turn-url").value.trim(), username: $("turn-user").value.trim(),
    credential: $("turn-secret").value, expiryUtc: $("turn-expiry").value,
    stun: $("stun-url").value.trim()
  });
}
function reportIceError() {
  const field = $("turn-expiry");
  const target = field.disabled || field.closest("[hidden]") ? $("ice-mode") : field;
  target.setCustomValidity("Ağ bilgisi geçersiz. TURN için sağlayıcının gerçek UTC bitiş zamanını girin (en çok 1 saat).");
  target.reportValidity();
  target.setCustomValidity("");
}

function updateIceFields() {
  const mode = $("ice-mode").value, enabled = mode !== "host-only", relayOnly = mode === "relay-only";
  $("ice-server-fields").hidden = !enabled;
  $("stun-url").hidden = relayOnly;
  for (const id of ["turn-url", "turn-user", "turn-secret", "turn-expiry"]) $(id).required = relayOnly;
}
$("ice-mode").addEventListener("change", updateIceFields);
updateIceFields();
async function provision(member, suppliedToken) {
  const l = { member, status: "allocating" };
  links.set(member, l);
  const ordinary = new HttpSignalingProvider({ endpoint: origin });
  let token = suppliedToken;
  suppliedToken = "";
  const provider = {
    create: () => {
      const once = new HttpSignalingProvider({
        endpoint: origin,
        provisionToken: token,
      });
      token = "";
      return once.create();
    },
  };
  for (const method of ["publish", "poll", "close"])
    provider[method] = ordinary[method].bind(ordinary);
  const owner = await prepareOwnerNegotiation(options(provider, l));
  void owner.ready.then((endpoint) => {
    if (lifetime.signal.aborted || links.get(l.member) !== l) return;
    l.connection = endpoint.connection;
    l.transportReady = true;
    if (l.status === "ready") observeIcePath(l);
    draw();
  }).catch(fail);
  live();
  check(owner.join.connectionId === l.pair);
  const invitation = l.handshakeCode;
  check(invitation);
  $(member).value = JSON.stringify({
    v: 3,
    origin,
    group,
    epoch,
    member,
    expires,
    pair: l.pair,
    ticket: owner.join.ticket,
    invitation,
  });
  l.handshakeCode = "";
  l.status = "invited";
  draw();
}
function invalid(error) {
  if (started) fail();
  else $("feedback").textContent = httpSignalingGuidance(error) || "Adres, anahtar veya davet doğrulanamadı.";
}
$("create").onclick = async () => {
  try {
    let ice;
    try { ice = readIcePolicy(); peerRtcConfig(ice); } catch { reportIceError(); return; }
    origin = address();
    const tokens = [$("token1").value, $("token2").value];
    $("token1").value = $("token2").value = $("join-code").value = "";
    check(validDistinctCreateGrants(tokens));
    for (const id of ["stun-url", "turn-url", "turn-user", "turn-secret", "turn-expiry"]) $(id).value = "";
    if (
      !confirm(
        "İki bağlantı oluşturulsun mu? Her iki misafir de kabul edip siz onayladığınızda ortak mesajlar cihazınızdan dağıtılır. Sinyal adresi " +
          origin,
      )
    )
      return;
    group = crypto.randomUUID();
    epoch = Date.now();
    expires = epoch + 240000;
    ({rtcConfig,relayExpiresAt} = capturePeerRtcConfig(ice));
    begin("owner");
    const work = slots.map((id, index) => provision(id, tokens[index]));
    tokens.fill("");
    await Promise.all(work);
    live();
    $("codes").hidden = false;
  } catch (error) {
    invalid(error);
  }
};
$("join").onclick = async () => {
  try {
    let ice;
    try { ice = readIcePolicy(); peerRtcConfig(ice); } catch { reportIceError(); return; }
    origin = address();
    const raw = $("join-code").value.trim();
    $("token1").value = $("token2").value = $("join-code").value = "";
    for (const id of ["stun-url", "turn-url", "turn-user", "turn-secret", "turn-expiry"]) $(id).value = "";
    check(raw.length <= 2048);
    const data = JSON.parse(raw);
    ({ group, epoch, expires } = data);
    const { member, pair, ticket, invitation } = data;
    check(
      JSON.stringify({
        v: 3,
        origin,
        group,
        epoch,
        member,
        expires,
        pair,
        ticket,
        invitation,
      }) === raw &&
        typeof group === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          group,
        ) &&
        slots.includes(member) &&
        Number.isSafeInteger(epoch) &&
        epoch <= Date.now() + 30000 &&
        expires === epoch + 240000 &&
        Date.now() < expires &&
        typeof pair === "string" &&
        /^[a-f0-9]{32}$/.test(pair) &&
        typeof ticket === "string" &&
        /^[A-Za-z0-9_-]{43}$/.test(ticket) &&
        typeof invitation === "string" &&
        matchesBrowserPeerInvitationRoom(invitation, pair, Date.now()),
    );
    ({rtcConfig,relayExpiresAt} = capturePeerRtcConfig(ice));
    begin(member);
    const l = { member, pair, secret: invitation, status: "connecting" };
    links.set(member, l);
    draw();
    const endpoint = await joinGuestNegotiation(
      { connectionId: pair, ticket },
      options(new HttpSignalingProvider({ endpoint: origin }), l),
    );
    if (lifetime.signal.aborted || links.get(member) !== l) return;
    l.connection = endpoint.connection;
    l.transportReady = true;
    draw();
  } catch (error) {
    invalid(error);
  }
};
$("accept").onclick = () => {
  if (role === "owner" || $("accept").hidden) return;
  $("accept").hidden = true;
  enqueue(async () => {
    const l = links.get(role);
    check(l?.transportReady === true);
    wire(l, await l.api.accept(true));
    l.status = "approved";
    draw();
  });
};
$("confirm").onclick = () => {
  if (role !== "owner" || $("confirm").hidden) return;
  $("confirm").hidden = true;
  enqueue(async () => {
    check(
      links.size === 2 &&
        [...links.values()].every((l) => l.status === "accepted" && l.transportReady === true),
    );
    const peers = [...links.values()];
    const frames = await Promise.all(peers.map((l) => l.api.confirm(true)));
    peers.forEach((l, i) => {
      wire(l, frames[i]);
      l.status = "ready";
      observeIcePath(l);
    });
    active = true;
    draw();
  });
};
$("send").onclick = () => {
  if (!active || sending) return;
  const text = $("message").value;
  if (!text.trim() || new TextEncoder().encode(text).length > 2048) {
    $("feedback").textContent = "1–2048 bayt metin girin.";
    return;
  }
  const now = Date.now();
  while (sent.length && now - sent[0] >= 10000) sent.shift();
  if (sent.length >= 5) {
    $("feedback").textContent = "Gönderim sınırına ulaştınız. Biraz bekleyin.";
    return;
  }
  if (
    !confirm(
      "Mesajı oda sahibi ve iki misafirin bulunduğu ortak sohbete gönder?",
    )
  )
    return;
  sending = true;
  $("send").disabled = true;
  enqueue(async () => {
    check(active);
    sent.push(Date.now());
    if (role === "owner") {
      const peers = [...links.values()];
      const frames = await Promise.all(
        peers.map((l) => l.api.deliver(text, "owner", true)),
      );
      peers.forEach((l, i) => wire(l, frames[i]));
    } else {
      const l = links.get(role);
      wire(l, await l.api.request(text, true));
    }
    display(role, text);
    if ($("message").value === text) $("message").value = "";
    $("feedback").textContent = "Yerel bağlantıya verildi.";
    sending = false;
    draw();
  });
};
$("stop").onclick = () => close();
$("theme").onclick = () => {
  $("theme").textContent = document.body.classList.toggle("light")
    ? "Koyu tema"
    : "Açık tema";
};
for (const slot of slots) $(slot).onclick = () => $(slot).select();
window.addEventListener("pagehide", () => close());
