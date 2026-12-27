"use strict";
const $ = id => document.getElementById(id);
let actor = "", workspaces = [], rooms = [], sessions = [], busy = false, pending = false;
const path = value => encodeURIComponent(value);
const workspacePath = () => "/api/workspaces/" + path($("workspace").value);
const roomPath = () => "/api/rooms/" + path($("room").value);
const selected = () => sessions.find(item => item.sessionId === $("session").value);
const sessionPath = () => "/api/sessions/" + path($("session").value);
const acpPath = () => "/api/acp/sessions/" + path($("session").value);

async function api(method, url, body) {
  const response = await fetch(url, {
    method, headers: { "content-type": "application/json", ...(actor ? { "x-actor-user-id": actor } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(response.status + ": " + (data?.error || response.statusText));
  return data;
}
function output(data) { $("output").textContent = JSON.stringify(data, null, 2); }
function status(text) { $("status").textContent = text; }
function text(id) {
  const value = $(id).value.trim();
  if (!value) throw new Error("Lütfen gerekli alanı doldurun.");
  return value;
}
function fill(id, records, key, label, empty) {
  const select = $(id), old = select.value;
  select.replaceChildren();
  if (!records.length) select.add(new Option(empty, ""));
  for (const item of records) select.add(new Option(label(item), item[key]));
  if (records.some(item => item[key] === old)) select.value = old;
}
function controls() {
  const dirty = $("actor").value.trim() !== actor;
  const s = selected(), own = !dirty && s?.ownerUserId === actor;
  const roomOwner = rooms.find(item => item.roomId === $("room").value)?.ownerUserId === actor;
  const active = s && ["ready", "busy"].includes(s.status);
  $("navigation").disabled = busy || pending;
  $("session-controls").disabled = busy || dirty || !$("room").value;
  $("workspace").disabled = dirty || !actor;
  $("room").disabled = dirty || !actor;
  $("create-workspace").disabled = dirty || !actor;
  $("create-room").disabled = dirty || !$("workspace").value;
  $("template").disabled = dirty || !$("workspace").value;
  $("session").disabled = pending;
  $("refresh-sessions").disabled = pending;
  $("start").disabled = pending;
  $("stop").disabled = !s || s.status === "stopped" || (!own && !roomOwner);
  $("consent").disabled = !own || !active || pending;
  $("events").disabled = !own;
  $("history").disabled = !own;
  $("recipient").disabled = !own || pending;
  $("send").disabled = !own || !active || !s.messagingEnabled || !$("recipient").value || pending;
  $("ask").disabled = busy || pending || !own || s.status !== "ready";
  $("prompt").disabled = pending;
  $("permissions").disabled = busy || !own;
  for (const id of ["audit", "grants", "mcp"]) $(id).disabled = busy || dirty || !$("room").value;
  $("adapters").disabled = busy || dirty || !actor;
  $("health").disabled = busy;
  for (const button of $("permission-list").querySelectorAll("button")) button.disabled = busy || dirty;
  $("session-detail").textContent = !dirty && s ? s.provider + " · " + s.status + " · " + s.ownerUserId +
    " · mesajlaşma " + (s.messagingEnabled ? "açık" : "kapalı") : "Oturum seçilmedi.";
  $("consent").textContent = s?.messagingEnabled ? "Mesajlaşmayı kapat" : "Mesajlaşmayı aç";
}
function clearPrivate() {
  $("response").textContent = "Yanıt burada görünecek.";
  $("prompt-status").textContent = "Henüz istem gönderilmedi.";
  $("prompt").value = "";
  $("message").value = "";
  $("permission-list").replaceChildren();
  $("output").textContent = "İşlem çıktısı burada görünecek.";
}
function syncRecipients() {
  fill("recipient", sessions.filter(s => s.sessionId !== $("session").value && s.messagingEnabled),
    "sessionId", s => s.label + " · " + s.ownerUserId, "İzinli alıcı yok");
}
async function loadSessions(preferred = $("session").value) {
  sessions = [];
  fill("session", [], "sessionId", s => s.label, "Oturum yok");
  syncRecipients();
  sessions = $("room").value ? (await api("GET", roomPath() + "/sessions")).sessions : [];
  fill("session", sessions, "sessionId", s => s.label + " · " + s.provider + " · " + s.status, "Oturum yok");
  if (preferred && sessions.some(s => s.sessionId === preferred)) $("session").value = preferred;
  syncRecipients();
}
async function loadRooms(preferred) {
  sessions = []; rooms = [];
  fill("room", [], "roomId", r => r.name, "Oda yok");
  fill("session", [], "sessionId", s => s.label, "Oturum yok");
  syncRecipients();
  rooms = $("workspace").value ? (await api("GET", workspacePath() + "/rooms")).rooms : [];
  fill("room", rooms, "roomId", r => r.name, "Oda yok");
  if (preferred && rooms.some(r => r.roomId === preferred)) $("room").value = preferred;
  await loadSessions();
}
async function loadWorkspaces(preferred) {
  workspaces = (await api("GET", "/api/workspaces")).workspaces;
  fill("workspace", workspaces, "workspaceId", w => w.name, "Çalışma alanı yok");
  if (preferred && workspaces.some(w => w.workspaceId === preferred)) $("workspace").value = preferred;
  await loadRooms();
}
async function run(action, message = "İşlem tamamlandı.") {
  if (busy) return;
  busy = true; controls(); status("İşlem sürüyor…");
  try { await action(); status(message); }
  catch (error) { status("İşlem başarısız: " + error.message); }
  finally { busy = false; controls(); }
}
function on(id, handler) { $(id).addEventListener("click", handler); }
on("connect", () => run(async () => {
  clearPrivate(); actor = ""; workspaces = []; rooms = []; sessions = [];
  fill("workspace", [], "workspaceId", w => w.name, "Alan yok");
  fill("room", [], "roomId", r => r.name, "Oda yok");
  fill("session", [], "sessionId", s => s.label, "Oturum yok");
  syncRecipients();
  actor = text("actor");
  try { await loadWorkspaces(); } catch (error) { actor = ""; throw error; }
}, "Çalışma alanları yüklendi."));
$("actor").addEventListener("input", () => {
  if ($("actor").value.trim() !== actor) {
    clearPrivate();
    status("Kimlik değişti. Alanları yeniden yükleyin.");
  }
  controls();
});
$("workspace").addEventListener("change", () => run(async () => { clearPrivate(); await loadRooms(); }));
$("room").addEventListener("change", () => run(async () => { clearPrivate(); await loadSessions(); }));
$("session").addEventListener("change", () => { clearPrivate(); syncRecipients(); controls(); });
$("recipient").addEventListener("change", controls);
on("create-workspace", () => run(async () => {
  const data = await api("POST", "/api/workspaces", { name: text("workspace-name") });
  clearPrivate(); await loadWorkspaces(data.workspace.workspaceId); $("workspace-name").value = ""; output(data);
}));
on("create-room", () => run(async () => {
  const data = await api("POST", workspacePath() + "/rooms", { name: text("room-name") });
  clearPrivate(); await loadRooms(data.room.roomId); $("room-name").value = ""; output(data);
}));
on("template", () => run(async () => {
  const data = await api("POST", workspacePath() + "/room-templates/software-development/instantiate", {});
  clearPrivate(); await loadRooms(data.rooms[0]?.roomId); output(data);
}));
on("refresh-sessions", () => run(async () => {
  clearPrivate(); await loadSessions();
}));
on("start", () => run(async () => {
  const data = await api("POST", "/api/acp/sessions", { roomId: $("room").value, provider: $("provider").value, label: text("session-label") });
  clearPrivate(); await loadSessions(data.session.sessionId); output(data);
}));
on("stop", () => run(async () => {
  const data = await api("PATCH", sessionPath() + "/status", { status: "stopped" });
  $("permission-list").replaceChildren(); await loadSessions(data.session.sessionId); output(data);
}));
on("consent", () => run(async () => {
  const data = await api("PATCH", sessionPath() + "/messaging", { enabled: !selected().messagingEnabled });
  await loadSessions(data.session.sessionId); output(data);
}));
on("send", () => run(async () => {
  output(await api("POST", "/api/messages", { senderSessionId: $("session").value, recipientSessionId: $("recipient").value, body: text("message") }));
  $("message").value = "";
}));
on("events", () => run(async () => output(await api("GET", acpPath() + "/events"))));
on("history", () => run(async () => output(await api("GET", sessionPath() + "/messages"))));
on("ask", async () => {
  if (pending || busy) return;
  let prompt;
  try { prompt = text("prompt"); } catch (error) { $("prompt-status").textContent = error.message; return; }
  pending = true; controls(); $("prompt-status").textContent = "İstem çalışıyor. Gerekirse bekleyen izinleri kontrol edin.";
  $("response").textContent = "";
  try {
    const result = await api("POST", acpPath() + "/prompt", { text: prompt });
    $("response").textContent = result.response;
    $("prompt-status").textContent = "İstem tamamlandı: " + result.stopReason;
  } catch (error) { $("prompt-status").textContent = "İstem başarısız: " + error.message; }
  finally {
    // Keep navigation locked until the refreshed status belongs to this scope.
    try { await loadSessions(); } catch (error) { status(error.message); }
    $("permission-list").replaceChildren(); pending = false; controls();
  }
});
async function permissions() {
  const { requests } = await api("GET", acpPath() + "/permissions");
  const list = $("permission-list"); list.replaceChildren();
  if (!requests.length) { list.textContent = "Bekleyen izin yok."; return; }
  for (const request of requests) {
    const card = document.createElement("div"); card.className = "permission";
    const detail = document.createElement("pre"); detail.textContent = JSON.stringify(request.toolCall, null, 2);
    card.append(detail);
    for (const option of [...request.options.filter(o => ["allow_once", "reject_once"].includes(o.kind)), { optionId: null, name: "İptal" }]) {
      const button = document.createElement("button"); button.type = "button"; button.textContent = option.name;
      button.addEventListener("click", () => run(async () => {
        await api("POST", acpPath() + "/permissions/" + path(request.permissionId), { optionId: option.optionId });
        await permissions();
      }));
      card.append(button);
    }
    list.append(card);
  }
}
on("permissions", () => run(permissions));
on("health", () => run(async () => output(await api("GET", "/api/health"))));
on("adapters", () => run(async () => output(await api("GET", "/api/adapters"))));
for (const [id, endpoint] of [["audit", "/audit"], ["grants", "/grants"], ["mcp", "/mcp/servers"]]) {
  on(id, () => run(async () => output(await api("GET", roomPath() + endpoint))));
}
controls();
