import { capturePeerIcePolicy } from "/peer-sdk/peer-ice-config.js";
// Root server must expose only the documented module allowlist at /peer-sdk/.
// No fallback endpoint, token, remote script, AI action or persistence.
import { PeerRoomController } from "/peer-sdk/peer-room-controller.js";
import { createBrowserOwnerPeerRoom, joinBrowserGuestPeerRoom } from "/peer-sdk/peer-sdk.js";
import { HttpSignalingProvider } from "/peer-sdk/http-signaling.js";

const byId = id => document.getElementById(id);
const setup = byId("setup"), origin = byId("origin"), provision = byId("provision");
const guestInvite = byId("guest-invite"), ownerInvite = byId("owner-invite");
const ownerFields = byId("owner-fields"), guestFields = byId("guest-fields");
const connect = byId("connect"), disconnect = byId("disconnect"), transcript = byId("transcript");
const message = byId("message"), send = byId("send"), msgForm = byId("message-form");
const iceMode = byId("ice-mode"), iceFields = byId("ice-fields");
const roleInputs = [...setup.querySelectorAll('input[name="role"]')];
function updateIceFields() {
  const enabled = iceMode.value !== "host-only";
  iceFields.hidden = !enabled;
  const relayOnly = iceMode.value === "relay-only";
  byId("stun-url").hidden = relayOnly;
  byId("turn-url").required = relayOnly;
  byId("turn-user").required = relayOnly;
  byId("turn-secret").required = byId("turn-expiry").required = relayOnly;
}
function readIcePolicy() {
  return capturePeerIcePolicy(byId("ice-mode").value, {
    url: byId("turn-url").value.trim(), username: byId("turn-user").value.trim(),
    credential: byId("turn-secret").value, expiryUtc: byId("turn-expiry").value,
    stun: byId("stun-url").value.trim()
  });
}
function reportIceError() {
  const field = byId("turn-expiry");
  const target = field.disabled || field.closest("[hidden]") ? byId("ice-mode") : field;
  target.setCustomValidity("Ağ bilgisi geçersiz. TURN için sağlayıcının gerçek UTC bitiş zamanını girin (en çok 1 saat).");
  target.reportValidity();
  target.setCustomValidity("");
}

function role() { return roleInputs.find(input => input.checked)?.value || "owner"; }
function updateRole() {
  const owner = role() === "owner";
  ownerFields.hidden = !owner;
  guestFields.hidden = owner;
  provision.required = owner;
  guestInvite.required = !owner;
  connect.textContent = owner ? "Oda aç" : "Katıl";
  if (owner) guestInvite.value = "";
  else provision.value = "";
}
function render(view) {
  const working = view.state === "connecting" || view.state === "ready" || view.state === "reconnecting";
  origin.disabled = working;
  roleInputs.forEach(input => { input.disabled = working; });
  provision.disabled = working; guestInvite.disabled = working;
  iceMode.disabled = working;
  for (const id of ["stun-url", "turn-url", "turn-user", "turn-secret", "turn-expiry"]) byId(id).disabled = working;
  connect.disabled = working; disconnect.disabled = !working;
  message.disabled = view.state !== "ready" || view.sending;
  send.disabled = message.disabled;
  byId("status").textContent = ({
    idle:"Bağlantı bekleniyor", connecting:"Sinyal ve şifreli onay bekleniyor",
    ready:"Şifreli oturum hazır", reconnecting:"Bağlantı geçici kesildi; gönderim durduruldu", closed:"Oda kapandı, geçmiş temizlendi",
  })[view.state];
  const path = view.icePath;
  byId("ice-status").textContent = view.state !== "ready" ? "" : !path
    ? "Şifreli oturum hazır; seçili ağ yolu tarayıcı tarafından doğrulanamadı."
    : path.kind === "relay" ? "Şifreli oturum hazır · TURN rölesi seçildi" + (path.localRelayProtocol ? " (" + path.localRelayProtocol + ")" : "")
      : "Şifreli oturum hazır · doğrudan eşler arası yol seçildi";
  byId("error").hidden = !view.error;
  byId("error").textContent = view.error;
  byId("invite-section").hidden = !view.invite;
  ownerInvite.value = view.invite;
  if (!view.invite) byId("copy-status").textContent = "";
  // Every message is untrusted display text; never use innerHTML, links, eval or tool calls.
  const rows = view.transcript.map(item => {
    const row = document.createElement("li"), who = document.createElement("strong"), body = document.createElement("span");
    who.textContent = item.sender === "owner" ? "Oda sahibi" : "Misafir";
    body.textContent = item.text; row.append(who, body); return row;
  });
  transcript.replaceChildren(...rows);
  transcript.scrollTop = transcript.scrollHeight;
  if (view.state === "closed") {
    provision.value = ""; guestInvite.value = ""; message.value = ""; origin.value = "";
  }
}
const controller = new PeerRoomController({
  provider: (endpoint, provisionToken) => new HttpSignalingProvider({endpoint, provisionToken}),
  createOwner: createBrowserOwnerPeerRoom, joinGuest: joinBrowserGuestPeerRoom, render,
});
roleInputs.forEach(input => input.addEventListener("change", updateRole));
iceMode.addEventListener("change", updateIceFields);
updateRole();
updateIceFields();
setup.addEventListener("submit", event => {
  event.preventDefault();
  const endpoint = origin.value;
  let ice;
  try { ice = readIcePolicy(); } catch { reportIceError(); return; }
  if (role() === "owner") {
    const secret = provision.value;
    provision.value = "";
    guestInvite.value = "";
    for (const id of ["stun-url", "turn-url", "turn-user", "turn-secret", "turn-expiry"]) byId(id).value = "";
    void controller.create(endpoint, secret, ice);
  } else {
    const invite = guestInvite.value;
    guestInvite.value = "";
    provision.value = "";
    for (const id of ["stun-url", "turn-url", "turn-user", "turn-secret", "turn-expiry"]) byId(id).value = "";
    void controller.join(endpoint, invite, ice);
  }
});
disconnect.addEventListener("click", () => controller.close());
msgForm.addEventListener("submit", async event => {
  event.preventDefault();
  const text = message.value;
  if (await controller.send(text) && message.value === text) message.value = "";
  if (!message.disabled) message.focus();
});
byId("copy").addEventListener("click", async () => {
  const invite = ownerInvite.value;
  if (!invite || !navigator.clipboard) {
    ownerInvite.select(); byId("copy-status").textContent = "Davet kodunu elle kopyalayın."; return;
  }
  try {
    await navigator.clipboard.writeText(invite);
    if (ownerInvite.value === invite) byId("copy-status").textContent = "Davet kopyalandı; özel olarak paylaşın.";
  } catch {
    if (ownerInvite.value === invite) { ownerInvite.select(); byId("copy-status").textContent = "Davet kodunu elle kopyalayın."; }
  }
});
window.addEventListener("pagehide", () => controller.close());
