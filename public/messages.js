import "/ui/appearance.js";
import { capturePeerIcePolicy } from "/peer-sdk/peer-ice-config.js";
import { PeerRoomController, selectedIcePathSummary } from "/peer-sdk/peer-room-controller.js";
import { createBrowserOwnerPeerRoom, joinBrowserGuestPeerRoom } from "/peer-sdk/peer-sdk.js";
import { HttpSignalingProvider } from "/peer-sdk/http-signaling.js";
import { createBrowserDeviceProofVault } from "/peer-sdk/device-proof-vault.js";
import { requestApprovedDeviceGrant, DeviceGrantClientError } from "/peer-sdk/device-grant-client.js";
import { installInternalNavigationGuard, installPersistentMessagingNavigation } from "/internal-navigation-guard.js";

const $ = (id) => document.getElementById(id);
const TRUSTED_ORIGIN_KEY = "uap.messaging.trusted-origin.v1";
function normalizeTrustedOrigin(value) {
  if (typeof value !== "string" || value.length > 2048 || /[?#]/.test(value)) return "";
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return "";
    return url.origin;
  } catch { return ""; }
}
function readTrustedOrigin() {
  try {
    const stored = localStorage.getItem(TRUSTED_ORIGIN_KEY);
    const normalized = normalizeTrustedOrigin(stored);
    if (stored && !normalized) localStorage.removeItem(TRUSTED_ORIGIN_KEY);
    return normalized;
  } catch { return ""; }
}
function writeTrustedOrigin(value) {
  const normalized = normalizeTrustedOrigin(value);
  if (!normalized) return false;
  try { localStorage.setItem(TRUSTED_ORIGIN_KEY, normalized); return true; }
  catch { return false; }
}
function clearTrustedOrigin() {
  try { localStorage.removeItem(TRUSTED_ORIGIN_KEY); return true; }
  catch { return false; }
}
let trustedOrigin = readTrustedOrigin();
const node = (tag, cls, ...parts) => {
  const el = document.createElement(tag);
  el.className = cls;
  el.append(...parts);
  return el;
};
const paths = {
  chat: "M5 4h14q3 0 3 3v9q0 3-3 3h-8l-5 4v-4H5q-3 0-3-3V7q0-3 3-3Z",
  home: "M2 11 12 2l10 9m-3-2v12h-5v-7h-4v7H5V9",
  rooms: "m2 8 10-6 10 6-10 5zM2 12l10 5 10-5M2 16l10 6 10-6",
  settings:
    "M10 2h4l1 3 2 1 3-.5 2 4-2 2v2l2 2-2 4-3-.5-2 1-1 3h-4l-1-3-2-1-3 .5-2-4 2-2v-2l-2-2 2-4L7 6l2-1z M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  users: "M14 21H2v-3q0-5 6-5t6 5zM12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M16 3q7 4 0 8m1 3q5 0 5 6h-5",
  screen: "M2 4h20v13H2zM12 17v4m-5 0h10",
  add: "M12 4v16M4 12h16",
  copy: "M8 8h13v13H8zM4 15H3V3h12v1",
  search: "M16 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M14 15l7 7M6 8h6m-6 4h4",
  send: "M2 3l20 9-20 9 3-9zM5 12h16",
  user: "M17 7a5 5 0 1 1-10 0 5 5 0 1 1 10 0M3 22q0-8 9-8t9 8Z",
  phone: "M4 3h5l2 5-3 2q2 5 6 6l2-3 5 2v5Q5 23 4 3Z",
  video: "M3 5h12v14H3zM15 10l6-4v12l-6-4",
  key: "M12 12a6 6 0 1 1-2-2M10 10l10-8 2 3-3 3-2-1-7 7",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2",
  moon: "M20 16A10 10 0 0 1 8 3a10 10 0 1 0 12 13Z",
  filter: "M2 4h20l-8 9v7l-4 1v-8Z",
  settings: "M10 2h4l1 3 2 1 3-.5 2 4-2 2v2l2 2-2 4-3-.5-2 1-1 3h-4l-1-3-2-1-3 .5-2-4 2-2v-2l-2-2 2-4 3 .5 2-1zM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  pin: "M7 3h10l-1 8 4 4H4l4-4zM12 15v7",
  x: "M5 5l14 14M5 19 19 5",
  leave: "M10 3H3v18h7M9 12h13m-6-6 6 6-6 6",
  mic: "M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0ZM5 12a7 7 0 0 0 14 0m-7 0v3",
  image: "M3 3h18v18H3zM3 17l5-5 4 4 5-6 4 5M9 8h1",
  file: "M5 2h9l5 5v15H5zM14 2v6h5M8 12h8M8 16h8",
};
function symbol(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon icon-" + name);
  svg.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS(ns, "path");
  shape.setAttribute("d", paths[name]);
  svg.append(shape);
  return svg;
}

for (const item of document.querySelectorAll("[data-icon]")) item.prepend(symbol(item.dataset.icon));
const themePicker = $("theme"), themeStatus = $("theme-status");
let theme = "system", themeVersion = 0;
function applyTheme(notice) {
  document.body.classList.toggle("light", UapAppearance.isLight(theme));
  themePicker.value = theme;
  themeStatus.textContent = notice;
}
function readTheme(refresh = false) {
  const version = themeVersion;
  UapAppearance.read().then(value => {
    if (themeVersion === version && (refresh || !version)) { theme=value;applyTheme("Bu tarayıcıda kayıtlı"); }
  }).catch(() => { if(!themeVersion && !refresh)applyTheme("Sistem teması kullanılıyor; kayıtlı tercih okunamadı."); });
}
UapAppearance.subscribe(() => { if(theme==="system")applyTheme("Sistem teması uygulandı."); });
applyTheme("Sistem teması uygulanıyor…");
readTheme();
window.addEventListener("uap-local-dashboard-return", () => readTheme(true));
themePicker.addEventListener("change", async () => {
  const next=themePicker.value;
  if(!["system","light","dark"].includes(next))return;
  theme=next;const version=++themeVersion;applyTheme("Kaydediliyor…");
  try { await UapAppearance.write(theme);if(themeVersion===version)applyTheme("Bu tarayıcıda kaydedildi"); }
  catch { if(themeVersion===version)applyTheme("Bu sekmede geçerli; bu tarayıcıda kaydedilemedi."); }
});
function syncTrustedOrigin() {
  trustedOrigin = readTrustedOrigin();
  updateTrustedOriginButton();
}
function updateTrustedOriginButton() {
  $("origin-settings").title = trustedOrigin ? "Güvenilir adres: " + trustedOrigin : "Henüz güvenilir sinyal adresi ayarlanmadı";
  $("origin-settings").setAttribute("aria-label", trustedOrigin ? "Güvenilir sinyal adresini gözden geçir veya değiştir" : "Güvenilir sinyal adresi ayarla");
  $("origin-settings").replaceChildren(symbol("settings"), trustedOrigin ? "Sinyal adresi · ayarlı" : "Sinyal adresi ayarla");
}
let connectOriginSnapshot = "", groupGrantFixedOrigin = "";
const groupView=location.pathname==="/messages-group";
let connectionDialogOwner = false,
  connectionDialogSerial = 0;
// An approved-device grant is a narrowly scoped, explicit request, not
// automatic room creation or enrollment. Never persist the short token.
let deviceGrantAttempt = null, deviceGrant = null, deviceGrantTimer, deviceGrantRetryTimer;
const deviceGrantRetryUntil = new Map();
function grantOrigin() {
  const origin = normalizeTrustedOrigin($("origin").value);
  return connectionDialogOwner && origin && origin.length <= 253 &&
    origin === trustedOrigin && origin === connectOriginSnapshot &&
    origin === readTrustedOrigin() ? origin : "";
}
function rememberUncertainGrant(origin, milliseconds) {
  for (const [key, expiry] of deviceGrantRetryUntil) if (expiry <= Date.now()) deviceGrantRetryUntil.delete(key);
  if (deviceGrantRetryUntil.size >= 8 && !deviceGrantRetryUntil.has(origin)) {
    // Bounded memory; evict only the earliest deadline. Server-side limits
    // and one-time grants remain authoritative.
    const oldest = [...deviceGrantRetryUntil].sort((a,b)=>a[1]-b[1])[0];
    if (oldest) deviceGrantRetryUntil.delete(oldest[0]);
  }
  deviceGrantRetryUntil.set(origin, Math.max(deviceGrantRetryUntil.get(origin)||0, Date.now()+milliseconds));
}
function updateGrantControls() {
  clearTimeout(deviceGrantRetryTimer);deviceGrantRetryTimer=undefined;
  const origin = grantOrigin();
  const remaining=(deviceGrantRetryUntil.get(origin)||0)-Date.now();
  $("device-grant-request").disabled = !origin || !!deviceGrantAttempt ||
    !!$("token").value || remaining>0;
  $("start").disabled = !!deviceGrantAttempt;
  if(remaining>0) {
    if (!$("device-grant-status").textContent)
      $("device-grant-status").textContent="Önceki kısa kod denemesinin süresi bitene kadar yeniden istek gönderilmez.";
    deviceGrantRetryTimer=setTimeout(()=>{
      if($("device-grant-status").textContent.startsWith("Önceki kısa kod") ||
         $("device-grant-status").textContent.includes("bekleyin") ||
         $("device-grant-status").textContent.includes("sonra yeniden"))
        $("device-grant-status").textContent="Bekleme süresi tamamlandı; isterseniz kodu yeniden isteyin.";
      updateGrantControls();
    },remaining+10);
  }
}
function invalidateDeviceGrant({ consumption = false } = {}) {
  const current = deviceGrantAttempt;
  deviceGrantAttempt = null;
  if (current) {
    if (current.networkPossible) rememberUncertainGrant(current.origin, 5*60_000);
    current.controller.abort();
  }
  clearTimeout(deviceGrantTimer); deviceGrantTimer = undefined;
  if (deviceGrant) {
    if (!consumption && deviceGrant.expiresAt > Date.now())
      rememberUncertainGrant(deviceGrant.origin, deviceGrant.expiresAt - Date.now());
    if ($("token").value === deviceGrant.grant) $("token").value = "";
    deviceGrant = null;
  }
  $("device-grant-status").textContent = "";
  updateGrantControls();
}
$("device-grant-request").addEventListener("click", async () => {
  const origin = grantOrigin();
  if (!$("setup").open || !origin || deviceGrantAttempt || $("token").value ||
      (deviceGrantRetryUntil.get(origin)||0) > Date.now()) return;
  const attempt = {origin, controller:new AbortController(), networkPossible:false};
  deviceGrantAttempt=attempt;updateGrantControls();
  const current = () => deviceGrantAttempt === attempt && $("setup").open &&
    !!grantOrigin() && grantOrigin() === origin && !$("token").value && !attempt.controller.signal.aborted;
  $("device-grant-status").textContent = "Bu tarayıcıdaki onaylı cihaz kaydı kontrol ediliyor…";
  try {
    const vault=createBrowserDeviceProofVault();
    const identity=await vault.read(origin);
    if (!current()) return;
    if (!identity || identity.origin!==origin || !identity.deviceId) {
      $("device-grant-status").textContent="Bu adres için onaylı yerel cihaz kaydı bulunmadı. Ağ isteği gönderilmedi; cihaz onayı ekranına bakın.";
      return;
    }
    attempt.networkPossible=true;
    $("device-grant-status").textContent="Yalnızca kısa oda kodu isteniyor; henüz oda açılmıyor…";
    const result=await requestApprovedDeviceGrant({origin,deviceId:identity.deviceId,fingerprint:identity.fingerprint,vault,signal:attempt.controller.signal});
    if (!current()) return;
    if (result.expiresAt <= Date.now()) throw new Error("Expired");
    deviceGrant={...result,origin};
    $("token").value=result.grant;
    $("device-grant-status").textContent=groupView?"Kısa kod doğrulandı ve güvenli alana yerleştirildi. Davet için ayrıca Davet oluştur düğmesine basın.":"Kısa kod doğrulandı ve güvenli alana yerleştirildi. Oda açmak için ayrıca Oda oluştur düğmesine basın.";
    deviceGrantTimer=setTimeout(()=>{
      if (deviceGrant?.grant===result.grant) {
        invalidateDeviceGrant();
        $("device-grant-status").textContent=groupView?"Kısa kodun süresi doldu; davet oluşturulmadı.":"Kısa kodun süresi doldu; oda açılmadı.";
      }
    },Math.max(0,result.expiresAt-Date.now()));
  } catch(error) {
    if (!current()) return;
    if (error instanceof DeviceGrantClientError && error.reason==="challenge_unverified") {
      rememberUncertainGrant(origin,60_000);
      $("device-grant-status").textContent="Cihaz challenge doğrulanamadı. Otomatik tekrar yok; 60 saniye sonra yeniden deneyebilirsiniz.";
    } else if (error instanceof DeviceGrantClientError && error.reason==="grant_unverified") {
      rememberUncertainGrant(origin,5*60_000);
      $("device-grant-status").textContent="Kısa kod isteği doğrulanamadı. Otomatik tekrar yok; olası izin süresi için 5 dakika bekleyin.";
    } else {
      $("device-grant-status").textContent="Yerel cihaz veya yetki doğrulanamadı. Cihaz özelliği kapalı olabilir; operatör kodunu elle kullanabilirsiniz.";
    }
  } finally {
    if (deviceGrantAttempt===attempt) {
      deviceGrantAttempt=null;updateGrantControls();
    }
  }
});
// Changing the destination invalidates both manual and device-scoped codes.
// Manual editing aborts a pending request, leaving user's new value intact.
$("origin").addEventListener("input",()=>{
  invalidateDeviceGrant();$("token").value="";$("origin").setCustomValidity("");updateGrantControls();
});
$("origin").addEventListener("invalid",()=>{
  $("origin").setCustomValidity($("origin").value.trim()
    ? "Yalnızca doğruladığınız HTTPS origin adresini girin (yol, sorgu veya kullanıcı bilgisi olmadan)."
    : "Doğruladığınız HTTPS sinyal adresini girin.");
});
$("token").addEventListener("input",()=>{
  if(deviceGrantAttempt||deviceGrant)invalidateDeviceGrant();
  $("token").setCustomValidity("");
  updateGrantControls();
});
$("token").addEventListener("invalid",()=>{
  $("token").setCustomValidity("Operatörden aldığınız kısa süreli, tek kullanımlık oda kodunu girin; global operatör anahtarını girmeyin.");
});
$("guest-code").addEventListener("input",()=>$("guest-code").setCustomValidity(""));
$("guest-code").addEventListener("invalid",()=>{
  $("guest-code").setCustomValidity("Oda sahibinin size verdiği özel davet kodunu girin.");
});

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
  $("stun-url").hidden = $("stun-url-label").hidden = relayOnly;
  for (const id of ["turn-url", "turn-user", "turn-secret", "turn-expiry"]) $(id).required = relayOnly;
  // Describe the requested policy, never claim the actual selected network
  // path before the peer connection's verified ICE statistics.
  const description = mode === "host-only"
    ? "Aynı yerel ağda ilk deneme; dış bağlantı servisi kullanılmaz. Farklı ağlarda bağlantı garanti değildir."
    : mode === "direct-preferred"
      ? "Farklı ağlarda kendi STUN adresiniz ve gerekirse geçici TLS TURN bilgisiyle doğrudan bağlantı denenir. Başarı ve otomatik röle kullanımı garanti değildir."
      : "Yalnız kendi TLS TURN röleniz kullanılır. Geçici adres, kullanıcı adı ve parola zorunludur; röle bağlantısı ve maliyet sağlayıcıya bağlıdır.";
  if($("ice-mode-explanation").textContent!==description)$("ice-mode-explanation").textContent=description;
}
$("ice-mode").addEventListener("change", updateIceFields);
function configureConnectDialog(asOwner, currentSerial) {
  invalidateDeviceGrant();
  connectionDialogOwner = asOwner;
  connectionDialogSerial = currentSerial;
  connectOriginSnapshot = trustedOrigin;
  $("connect").reset();
  $("origin").setCustomValidity("");
  $("token").setCustomValidity("");
  $("guest-code").setCustomValidity("");
  $("origin-change-notice").hidden = true;
  $("origin-change-notice").textContent = "";
  $("label").setCustomValidity("");
  $("label").value = "Oda " + (currentSerial + 1);
  const guestHasTrustedOrigin = !asOwner && !!trustedOrigin;
  $("room-name-field").hidden = groupView ? guestHasTrustedOrigin : !asOwner;
  // Only the room owner chooses a local room name. An untrusted-origin guest
  // should be prompted for the address and invite, not blocked by this field.
  $("label").required = groupView ? !guestHasTrustedOrigin : asOwner;
  $("origin-field").hidden = guestHasTrustedOrigin;
  $("origin").required = asOwner || !guestHasTrustedOrigin;
  // Suggest the user-provided pilot address without treating it as trusted.
  // Users still need to verify and explicitly save its origin on this device.
  $("origin").value = trustedOrigin || "https://uap-signaling-pilot.cabirbas2323.workers.dev";
  $("selected-origin").hidden = !guestHasTrustedOrigin;
  $("selected-origin").textContent = guestHasTrustedOrigin ? "Onaylı sinyal adresi · " + trustedOrigin : "";
  $("owner-fields").hidden = !asOwner;
  $("guest-fields").hidden = asOwner;
  $("token").required = asOwner;
  $("guest-code").required = !asOwner;
  $("setup-title").textContent = groupView
    ? (asOwner ? "Yeni Oda" : "Davet koduyla katıl")
    : (asOwner ? "Oda aç" : "Davete katıl");
  $("start").textContent = groupView
    ? (asOwner ? "Davet oluştur" : "Katıl")
    : (asOwner ? "Odayı aç" : "Davete katıl");
  updateIceFields();
  updateGrantControls();
}
function refreshOpenConnectDialog(latest) {
  trustedOrigin = latest;
  updateTrustedOriginButton();
  if(groupView){
    // A preference change cannot substitute another origin for an active
    // group or reset its title/ICE policy/owner mode as a pair dialog.
    invalidateDeviceGrant();connectionDialogOwner=true;
    connectOriginSnapshot=latest;connectionDialogSerial++;
    $("token").value="";$("remember-origin").checked=false;
    $("origin").value=groupGrantFixedOrigin||latest;
    $("origin").setCustomValidity("");
    $("origin-change-notice").textContent=groupGrantFixedOrigin?
      "Güvenilir adres tercihi değişti. Aktif grup adresi değişmedi; açık kısa kod temizlendi. Onaylı cihaz kodu için aynı adres güvenilir olmalıdır.":
      "Güvenilir adres tercihi değişti. Açık kısa kod temizlendi; adresi yeniden kontrol edin.";
    $("origin-change-notice").hidden=false;updateGrantControls();
    return;
  }
  configureConnectDialog(connectionDialogOwner, connectionDialogSerial);
  $("origin-change-notice").textContent = "Sinyal adresi tercihi başka bir sekmede değişti. Açık davet kodu veya kurulum anahtarı temizlendi; bilgileri yeniden girin.";
  $("origin-change-notice").hidden = false;
}
window.addEventListener("storage", (event) => {
  if (event.key !== TRUSTED_ORIGIN_KEY && event.key !== null) return;
  const latest = readTrustedOrigin();
  if (latest === trustedOrigin) return;
  trustedOrigin = latest;
  updateTrustedOriginButton();
  if ($("setup").open && latest !== connectOriginSnapshot) refreshOpenConnectDialog(latest);
});
syncTrustedOrigin();
$("origin-settings").onclick = () => {
  syncTrustedOrigin();
  $("origin-preference-value").value = trustedOrigin;
  $("origin-preference-confirm").checked = !!trustedOrigin;
  $("origin-preference-status").textContent = trustedOrigin ? "Bu cihazda kayıtlı: " + trustedOrigin : "Adres girip güveni açıkça onaylayın.";
  $("origin-preference").showModal();
  $("origin-preference-value").focus();
};
$("origin-cancel").onclick = () => $("origin-preference").close();
$("origin-preference-value").oninput = () => {
  $("origin-preference-confirm").checked = false;
  $("origin-preference-value").setCustomValidity("");
};
$("origin-preference-form").onsubmit = (event) => {
  event.preventDefault();
  const value = normalizeTrustedOrigin($("origin-preference-value").value);
  if (!value) {
    $("origin-preference-value").setCustomValidity("Yalnızca HTTPS origin girin (yol, sorgu veya kullanıcı bilgisi olmadan).");
    $("origin-preference-value").reportValidity();
    return;
  }
  $("origin-preference-value").setCustomValidity("");
  if (!$("origin-preference-confirm").checked) {
    $("origin-preference-status").textContent = "Kaydetmek için adresi bu cihazda güvenilir olarak onaylayın.";
    $("origin-preference-confirm").focus();
    return;
  }
  if (!writeTrustedOrigin(value)) {
    $("origin-preference-status").textContent = "Tarayıcı bu tercihi saklayamadı. Adresi bağlantı formuna her seferinde girebilirsiniz.";
    return;
  }
  syncTrustedOrigin();
  $("origin-preference-status").textContent = "Güvenilir adres bu cihazda kaydedildi: " + value;
  $("origin-preference").close();
};
$("origin-clear").onclick = () => {
  if (!clearTrustedOrigin()) {
    $("origin-preference-status").textContent = "Tarayıcı kaydedilmiş adresi silemedi.";
    return;
  }
  syncTrustedOrigin();
  $("origin-preference-value").value = "";
  $("origin-preference-confirm").checked = false;
  $("origin-preference-status").textContent = "Güvenilir adres bu cihazdan silindi.";
  $("origin-preference").close();
};

$("preview").onclick = () => $("local").showModal();
$("dismiss").onclick = () => $("local").close();
let previewGeneration = 0;
function clearPreview() {
  previewGeneration++;
  $("snippet").hidden = true;
  $("snippet").textContent = "";
  $("file").value = "";
  $("image").width = 0;
  $("image").hidden = true;
  $("metadata").textContent = "";
}
$("local").onclose = clearPreview;
$("file").onchange = async () => {
  $("snippet").hidden = true;
  $("snippet").textContent = "";
  const generation = ++previewGeneration;
  const file = $("file").files[0],
    canvas = $("image");
  canvas.hidden = true;
  canvas.width = 0;
  $("metadata").textContent = file ? file.name + " · " + file.size + " bayt" : "";
  if (!file) return;
  try {
    if (["application/json", "text/plain", "text/markdown"].includes(file.type)) {
      const content = await file.slice(0, 4096).text();
      if (generation !== previewGeneration) return;
      $("snippet").textContent = content;
      $("snippet").hidden = false;
      return;
    }
    if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 5000000) return;
    const image = await createImageBitmap(file);
    try {
      if (generation !== previewGeneration) return;
      const ratio = Math.min(1, 720 / image.width, 720 / image.height);
      canvas.width = Math.max(1, Math.round(image.width * ratio));
      canvas.height = Math.max(1, Math.round(image.height * ratio));
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      canvas.hidden = false;
    } finally {
      image.close();
    }
  } catch {
    if (generation === previewGeneration) $("metadata").append(" · Görsel açılamadı.");
  }
};
// Reuse the exact same explicit, same-origin, bound-device grant fence
// for the normal group surface; each guest still gets an independent pair.
const groupDeviceGrant={
  prepare(lockedOrigin){
    syncTrustedOrigin();invalidateDeviceGrant();
    groupGrantFixedOrigin=lockedOrigin||"";connectionDialogOwner=true;connectionDialogSerial++;
    connectOriginSnapshot=trustedOrigin;
    $("token").value="";$("remember-origin").checked=false;
    $("origin-change-notice").hidden=true;$("origin-change-notice").textContent="";
    $("origin").setCustomValidity("");
    $("remember-origin").disabled=!!groupGrantFixedOrigin;
    return groupGrantFixedOrigin||trustedOrigin;
  },
  update:updateGrantControls,
  take(){
    if(deviceGrantAttempt)return null;
    const latest=readTrustedOrigin();
    if(latest!==connectOriginSnapshot){refreshOpenConnectDialog(latest);return null;}
    trustedOrigin=latest;
    const origin=normalizeTrustedOrigin($("origin").value),token=$("token").value;
    if(!origin||(groupGrantFixedOrigin&&origin!==groupGrantFixedOrigin)){
      $("origin").setCustomValidity("Yalnızca geçerli ve aynı grup HTTPS origin adresini kullanın.");$("origin").reportValidity();return null;
    }
    $("origin").setCustomValidity("");
    if(deviceGrant&&(deviceGrant.origin!==origin||deviceGrant.expiresAt<=Date.now()||deviceGrant.grant!==token||grantOrigin()!==origin)){
      invalidateDeviceGrant();$("device-grant-status").textContent="Kısa kod artık geçerli değil. Davet oluşturulmadı.";return null;
    }
    // Saving an origin is an explicit local preference, not a grant request.
    if(!groupGrantFixedOrigin&&!trustedOrigin&&$("remember-origin").checked&&writeTrustedOrigin(origin))syncTrustedOrigin();
    const attempted=deviceGrant?{origin,expiresAt:deviceGrant.expiresAt}:null;
    invalidateDeviceGrant({consumption:true});
    return {origin,token,attempted};
  },
  finish(attempted,id){
    if(!id&&attempted&&attempted.expiresAt>Date.now()){
      rememberUncertainGrant(attempted.origin,attempted.expiresAt-Date.now());updateGrantControls();
    }
  },
  close(){
    connectionDialogOwner=false;groupGrantFixedOrigin="";connectOriginSnapshot="";
    invalidateDeviceGrant();$("token").value="";$("remember-origin").checked=false;
  }
};
if (groupView) {
  const { startGroup } = await import("/messages-group.js");
  startGroup({ $, node, symbol, clearPreview, groupDeviceGrant, renderIceChoice:updateIceFields });
} else startPairs();

function startPairs() {
const rooms = new Set();
const navigation = installPersistentMessagingNavigation({
  shouldKeep: () => rooms.size > 0,
  onReturn: () => {
    if (selected) selected.unread = 0;
    draw();
  },
});
installInternalNavigationGuard({
  shouldWarn: () => rooms.size > 0 || !!$("message").value || !!$("token").value || !!$("guest-code").value || $("setup").open || deviceGrantAttempt !== null,
  message: "Bu sekmede oda, davet veya taslak durumu var. Devam ederseniz geçici bilgiler temizlenir ve açık P2P odaları kapanır. Bu sayfada kalmak için İptal'i seçin.",
});
let selected,
  readyOnly = false,
  owner = true;
const roleLabel = (role) => (role === "owner" ? "Oda sahibi" : "Misafir");
const stateLabel = (state) =>
  ({ idle: "Oda açılmadı", connecting: "Onay bekleniyor", ready: "P2P bağlı", reconnecting: "Bağlantı kesildi · toparlanma bekleniyor", closed: "Oda kapandı" })[state];
const isReady = (room) => room?.view?.state === "ready";
function selectedIceSummary(view) {
  if (view?.state !== "ready") return "";
  const path = view.icePath;
  return selectedIcePathSummary(path);
}
const active = (room) => isReady(room) || room.view.state === "connecting" || room.view.state === "reconnecting";
const participants = (room) =>
  !room?.view.role ? [] : (isReady(room) || room.view.state === "reconnecting") ? ["owner", "guest"] : [room.view.role];
const avatar = (role) => node("span", "avatar " + role, role === "owner" ? "O" : "M");
const searchText = (s) => s.normalize("NFC").toLocaleLowerCase("tr");
function directory() {
  navigation.updateUnread([...rooms].reduce((sum, room) => sum + room.unread, 0));
  const live = [...rooms].filter(active);
  const online = live.filter(isReady);
  $("signal").textContent = "Bağlı oda · " + online.length;
  $("count").textContent = "Aktif oda · " + live.length;
  $("active").textContent = "Aktif Odalar (" + live.length + ")";
  const filter = searchText($("search").value.trim());
  const focused = document.activeElement?.id;
  const rows = [];
  for (const room of rooms) {
    if (readyOnly && !isReady(room)) continue;
    if (!searchText([room.name, ...participants(room).map(roleLabel)].join(" ")).includes(filter)) continue;
    const item = node(
      "button",
      "room",
      node("span", "orb", symbol("chat")),
      node(
        "span",
        "entry",
        node("strong", "", room.name),
        node("small", "", stateLabel(room.view.state) + " · " + participants(room).length + " kişi"),
      ),
    );
    item.id = room.id;
    item.setAttribute("aria-current", room === selected ? "true" : "false");
    if (room.unread) item.append(node("span", "unread", String(room.unread)));
    item.onclick = () => select(room);
    rows.push(item);
  }
  $("rooms").replaceChildren(
    ...(rows.length
      ? rows
      : [node("p", "soft", rooms.size ? "Eşleşen oda yok." : "Henüz bir oda açmadınız.")]),
  );
  if (focused?.startsWith("pair-")) $(focused)?.focus({ preventScroll: true });
  const roles = participants(selected);
  $("people").textContent = "Katılımcılar (" + roles.length + ")";
  $("members").replaceChildren(
    ...roles.map((role) =>
      node(
        "div",
        "member",
        avatar(role),
        node(
          "span",
          "entry",
          node("strong", "", roleLabel(role) + (role === selected.view.role ? " · Siz" : "")),
          node("small", "", isReady(selected) ? "Şifreli bağlantı" : "Bağlantı bekleniyor"),
        ),
      ),
    ),
  );
  $("total").replaceChildren(symbol("users"), roles.length + " kullanıcı");
  $("connection").textContent = selected ? stateLabel(selected.view.state) : "P2P bekliyor";
  $("connection").classList.toggle("online", isReady(selected));
  $("join").disabled = $("create").disabled = rooms.size >= 8;
  $("active").title = rooms.size >= 8 ? "Yeni oda için bir bağlantıyı kapatın." : "";
}
function select(room) {
  selected = room;
  if (room) room.unread = 0;
  $("message").value = room?.draft || "";
  draw();
  if (room) {
    $("chat").focus();
    if (matchMedia("(max-width:760px)").matches) $("chat").scrollIntoView({ block: "start" });
  }
}
function drawPin() {
  $("pin").hidden = !selected?.pin;
  $("pinned").textContent = selected?.pin || "";
}
function controls() {
  const blocked = !isReady(selected) || selected.view.sending;
  $("message").disabled = blocked;
  $("send").disabled = blocked || !$("message").value.trim();
}
function draw() {
  directory();
  drawPin();
  controls();
  const view = selected?.view;
  $("room-title").textContent = selected?.name || "Bir oda seçin";
  $("subtitle").textContent = view?.role
    ? participants(selected).length +
      " katılımcı · " +
      roleLabel(view.role) +
      " olarak siz" +
      (isReady(selected) ? " · Şifreli P2P" : "")
    : "Oda oluşturun veya özel bir davetle katılın.";
  $("status").textContent = [
    selected?.preferenceNotice,
    view?.state === "reconnecting" ? "Bağlantı geçici olarak kesildi; gönderim yeniden hazır olana kadar durduruldu." :
      view?.error || (view?.state === "connecting" ? "Şifreli bağlantı onayı bekleniyor…" : ""),
    selectedIceSummary(view),
  ].filter(Boolean).join(" ");
  $("invite").hidden = !view?.invite;
  if ($("code").value !== (view?.invite || "")) $("code").value = view?.invite || "";
  $("leave").disabled = !selected;
  const log = $("log");
  const focus = document.activeElement;
  const restore = focus?.classList.contains("pin-action") ? focus.id : null;
  const nearEnd = log.scrollHeight - log.clientHeight - log.scrollTop < 40;
  const switched = log.dataset.room !== selected?.id;
  log.dataset.room = selected?.id || "";
  const transcript = view?.transcript || [];
  // A send-state change should not re-announce the conversation to screen readers.
  if (!switched && transcript.length && selected.rendered === selected.sequence) return;
  if (selected) selected.rendered = selected.sequence;
  const rows = transcript.map((m, i) => {
    const mine = m.sender === view.role;
    const button = node("button", "pin-action", symbol("pin"));
    button.id = "pin-" + i;
    button.setAttribute("aria-label", "Mesajı bu cihazda sabitle · " + (i + 1));
    button.title = "Yalnızca bu cihazda sabitle";
    const room = selected;
    button.onclick = () => {
      if (selected === room && isReady(room)) {
        room.pin = m.text;
        drawPin();
      }
    };
    const meta = node(
      "div",
      "meta",
      node("strong", "", mine ? "Siz" : roleLabel(m.sender)),
      node("time", "", room.times[i] || ""),
      button,
    );
    const content = node("div", "content", meta, node("div", "bubble", m.text));
    return node("div", "post" + (mine ? " self" : ""), ...(mine ? [] : [avatar(m.sender)]), content);
  });
  if (!rows.length) {
    const empty = node(
      "div",
      "empty",
      symbol("chat"),
      node(
        "strong",
        "",
        isReady(selected) ? "İlk mesajınızı yazın" : selected ? "Henüz mesaj yok" : "Bir odayla başlayın",
      ),
      node(
        "span",
        "soft",
        selected ? "Geçmiş bu sekmede tutulur." : "Mevcut bir davet koduyla katılabilir veya yeni bir oda açabilirsiniz.",
      ),
    );
    if (!selected) {
      const actions = node("div", "empty-actions");
      const create = node("button", "primary", "Oda aç");
      create.type = "button";
      create.onclick = () => $("create").click();
      const join = node("button", "", "Davete katıl");
      join.type = "button";
      join.onclick = () => $("join").click();
      actions.append(create, join);
      empty.append(actions);
    }
    rows.push(empty);
  }
  if (
    !switched &&
    transcript.length > 1 &&
    log.children.length === transcript.length - 1 &&
    !log.querySelector(".empty")
  )
    log.append(rows.at(-1));
  else log.replaceChildren(...rows);
  if (restore) $(restore)?.focus({ preventScroll: true });
  if (switched || nearEnd || view?.sending) log.scrollTop = log.scrollHeight;
}
let serial = 0;
function openDialog(asOwner) {
  owner = asOwner;
  syncTrustedOrigin();
  configureConnectDialog(asOwner, serial);
  $("setup").showModal();
  // Keep keyboard focus on the first actionable input after the native dialog
  // finishes its own initial focus pass.
  if (!asOwner && !groupView) {
    // Let the native dialog finish its initial focus pass before choosing the
    // first useful guest field (address first when this device has none).
    requestAnimationFrame(() => {
      if ($("setup").open) (connectOriginSnapshot ? $("guest-code") : $("origin")).focus();
    });
  } else if (asOwner || !connectOriginSnapshot) { $("label").focus(); $("label").select(); }
  else $("guest-code").focus();
}
$("create").onclick = () => openDialog(true);
$("join").onclick = () => openDialog(false);
$("label").oninput = () => $("label").setCustomValidity("");
$("cancel").onclick = () => $("setup").close();
$("setup").onclose = () => { invalidateDeviceGrant(); $("connect").reset(); updateGrantControls(); };
$("connect").onsubmit = (e) => {
  e.preventDefault();
  if (deviceGrantAttempt) return;
  const latestTrustedOrigin = readTrustedOrigin();
  if (latestTrustedOrigin !== connectOriginSnapshot) {
    refreshOpenConnectDialog(latestTrustedOrigin);
    return;
  }
  trustedOrigin = latestTrustedOrigin;
  const name = owner || (groupView && !trustedOrigin)
    ? $("label").value.trim()
    : "Davet edilen oda " + (serial + 1);
  if (rooms.size >= 8) return;
  if (!name || [...rooms].some((item) => searchText(item.name) === searchText(name))) {
    $("label").setCustomValidity("Bu sekmede kullanılmayan bir oda adı girin.");
    $("label").reportValidity();
    return;
  }
  if (!owner && !$("guest-code").value.trim()) {
    $("guest-code").setCustomValidity("Oda sahibinin size verdiği özel davet kodunu girin.");
    $("guest-code").reportValidity();
    return;
  }
  $("guest-code").setCustomValidity("");
  const origin = owner || !trustedOrigin ? $("origin").value : trustedOrigin;
  const saveOrigin = !trustedOrigin && $("remember-origin").checked;
  const normalizedOrigin = normalizeTrustedOrigin(origin);
  if (!normalizedOrigin) {
    $("origin").setCustomValidity("Yalnızca HTTPS origin girin (yol, sorgu veya kullanıcı bilgisi olmadan).");
    $("origin").reportValidity();
    return;
  }
  $("origin").setCustomValidity("");
  let ice;
  try { ice = readIcePolicy(); } catch { reportIceError(); return; }
  let preferenceNotice = "";
  if (saveOrigin) {
    if (writeTrustedOrigin(normalizedOrigin)) syncTrustedOrigin();
    else preferenceNotice = "Adres saklanamadı; bu bağlantıda yalnızca bir kez kullanılacak.";
  }
  const input = owner ? $("token").value : $("guest-code").value;
  if (owner && deviceGrant && (deviceGrant.origin!==normalizedOrigin || deviceGrant.expiresAt<=Date.now() || deviceGrant.grant!==input)) {
    invalidateDeviceGrant();
    $("device-grant-status").textContent="Kısa kod artık geçerli değil. Oda açılmadı.";
    return;
  }
  invalidateDeviceGrant({consumption:true});
  $("connect").reset();
  $("setup").close();
  const room = { id: "pair-" + ++serial, name, unread: 0, draft: "", pin: "", times: [], sequence: 0,
    preferenceNotice };
  room.controller = new PeerRoomController({
    provider: (endpoint, provisionToken) => new HttpSignalingProvider({ endpoint, provisionToken }),
    createOwner: createBrowserOwnerPeerRoom,
    joinGuest: joinBrowserGuestPeerRoom,
    render(view) {
      const previous = room.view;
      room.view = view;
      if (!rooms.has(room)) return;
      if (!view.role) {
        room.draft = "";
        room.pin = "";
        room.times = [];
        room.unread = 0;
        if (selected === room) $("message").value = "";
      } else if (
        view.transcript.length &&
        (previous.transcript.length !== view.transcript.length ||
          view.transcript.at(-1)?.text !== previous.transcript.at(-1)?.text ||
          view.transcript.at(-1)?.sender !== previous.transcript.at(-1)?.sender)
      ) {
        room.sequence++;
        room.times.push(new Date().toLocaleTimeString("tr", { hour: "2-digit", minute: "2-digit" }));
        room.times = room.times.slice(-view.transcript.length);
        if ((selected !== room || navigation.isHidden()) && view.transcript.at(-1).sender !== view.role) room.unread++;
      }
      if (selected === room) draw();
      else directory();
    },
  });
  rooms.add(room);
  $("search").value = "";
  readyOnly = false;
  $("filter").setAttribute("aria-pressed", "false");
  select(room);
  if (owner) void room.controller.create(origin, input, ice);
  else void room.controller.join(origin, input, ice);
};
$("leave").onclick = () => {
  if (!selected || !confirm("Bu odadan ayrılıp yerel mesaj geçmişini temizlemek istiyor musunuz?")) return;
  const room = selected;
  room.controller.close();
  rooms.delete(room);
  select(rooms.values().next().value);
  $("create").focus();
};
$("message").oninput = () => {
  if (selected) selected.draft = $("message").value;
  controls();
};
$("message").onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!$("send").disabled) $("composer").requestSubmit();
  }
};
$("composer").onsubmit = async (e) => {
  e.preventDefault();
  const room = selected,
    text = $("message").value;
  if (!isReady(room) || room.view.sending || !text.trim()) return;
  if ((await room.controller.send(text)) && room.draft === text) {
    room.draft = "";
    if (selected === room) $("message").value = "";
  }
  controls();
  if (selected === room && !$("message").disabled) $("message").focus();
};
$("unpin").onclick = () => {
  if (selected) selected.pin = "";
  drawPin();
  $("log").focus();
};
$("filter").onclick = () => {
  readyOnly = !readyOnly;
  $("filter").setAttribute("aria-pressed", String(readyOnly));
  directory();
};
$("search").oninput = directory;
$("mine").onclick = () => {
  $("search").value = "";
  readyOnly = false;
  $("filter").setAttribute("aria-pressed", "false");
  directory();
};
$("copy").onclick = async () => {
  const invite = $("code").value;
  if (!invite) return;
  try {
    await navigator.clipboard.writeText(invite);
    if ($("code").value === invite) $("status").textContent = "Davet kopyalandı. Özel olarak paylaşın.";
  } catch {
    if ($("code").value === invite) {
      $("code").select();
      $("status").textContent = "Seçili kodu elle kopyalayın.";
    }
  }
};
window.addEventListener("pagehide", () => {
  invalidateDeviceGrant();clearTimeout(deviceGrantRetryTimer);
  for (const room of rooms) room.controller.close();
  rooms.clear();
  select(null);
  $("connect").reset();
  $("search").value = "";
  clearPreview();
  $("setup").close();
  $("origin-preference").close();
  $("local").close();
});
draw();
}
