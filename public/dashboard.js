"use strict";
const $ = id => document.getElementById(id);
let token = "", generation = 0;
const mode = () => $("auth-mode").value === "bearer" ? "bearer" : "dev";
const dirtyIdentity = () => !actor || (mode() === "bearer" ? !token : Boolean(token) || $("actor").value.trim() !== actor);
const STALE = Symbol("stale identity scope");
let actor = "", workspaces = [], rooms = [], sessions = [], catalog = [], busy = false, pending = false;
let pendingPrompt = null;
let mcpCatalogServers = [], mcpRevision = 0, contextRevision = 0;
const contextAdapters = new Set(["chromium-cdp-browser", "touchpoint-native-desktop"]);
const mcpChoice = () => mcpCatalogServers.find(item => item.serverId === $("mcp-catalog-server").value);
const scopeStamp = () => [generation, $("workspace").value, $("room").value].join("\u0000");

const path = value => encodeURIComponent(value);
const workspacePath = () => "/api/workspaces/" + path($("workspace").value);
const roomPath = () => "/api/rooms/" + path($("room").value);
const selected = () => sessions.find(item => item.sessionId === $("session").value);
const sessionPath = () => "/api/sessions/" + path($("session").value);
const acpPath = () => "/api/acp/sessions/" + path($("session").value);
const workspaceRole = () => workspaces.find(item => item.workspaceId === $("workspace").value)?.selfRole;
const roomRole = () => rooms.find(item => item.roomId === $("room").value)?.selfRole;
const mayWrite = role => ["owner", "editor"].includes(role);
const roleLabel = role => ({owner:"Sahip",editor:"Düzenleyici",viewer:"Görüntüleyici"})[role] || "Bilinmiyor";
function requireWriteScope(role) {
  if (dirtyIdentity() || !mayWrite(role)) throw new Error("Bu kapsamda düzenleme yetkiniz yok. Yetkileri yenileyin.");
}
const catalogChoice = () => catalog.find(item => item.versionId === $("catalog-template").value);
const templateTitles = new Map([
  ["software-development", "Yazılım geliştirme"], ["troubleshooting", "Sorun giderme"],
  ["research", "Araştırma"], ["video-editing", "Video düzenleme"], ["design", "Tasarım"],
  ["testing", "Test"], ["administration", "Yönetim"],
]);
const templateLabel = item => (templateTitles.get(item.templateId) || item.name) + " · " + item.versionId;


async function api(method, url, body) {
  if (!url.startsWith("/api/")) throw new Error("Sadece yerel API kullanılabilir.");
  const started = generation;
  const auth = token ? { Authorization: "Bearer " + token } : actor ? { "x-actor-user-id": actor } : {};
  try {
    const response = await fetch(url, {
      method, headers: { "content-type": "application/json", ...auth },
      redirect: "error", credentials: "omit", cache: "no-store",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (started !== generation) throw STALE;
    const data = response.status === 204 ? null : await response.json();
    if (started !== generation) throw STALE;
    if (!response.ok) throw new Error(response.status + ": " + (data?.error || response.statusText));
    return data;
  } catch (error) {
    if (started !== generation) throw STALE;
    throw error;
  }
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
  const dirty = dirtyIdentity();
  $("actor-input").hidden = mode() === "bearer";
  $("token-input").hidden = mode() !== "bearer";
  $("actor").disabled = busy || pending || mode() === "bearer";
  $("token").disabled = busy || pending || mode() !== "bearer" || Boolean(token);
  $("connect").disabled = busy || pending || (mode() === "bearer" && Boolean(token));
  $("disconnect").disabled = !actor && !token && !busy && !pending;
  $("identity-detail").textContent = !dirty ? "Bağlı yerel kimlik: " + actor : "Bağlı kimlik yok.";
  const s = selected(), own = !dirty && s?.ownerUserId === actor;
  const roomOwner = !dirty && roomRole() === "owner";
  const roomWrite = !dirty && mayWrite(roomRole());
  const workspaceWrite = !dirty && mayWrite(workspaceRole());
  const active = s && ["ready", "busy"].includes(s.status);
  $("navigation").disabled = busy || pending;
  $("session-controls").disabled = busy || dirty || !$("room").value;
  $("workspace").disabled = dirty || !actor;
  $("room").disabled = dirty || !actor;
  $("create-workspace").disabled = dirty || !actor;
  $("refresh-scope").disabled = busy || pending || dirty;
  $("scope-role").textContent = dirty ? "Alan veya oda seçilmedi." : "Alan: " + roleLabel(workspaceRole()) + " · Oda: " + roleLabel(roomRole()) + " (son okunan yetkiler)";
  $("create-room").disabled = !workspaceWrite;
  $("template").disabled = !workspaceWrite;
  const workspaceReady = !busy && !pending && !dirty && Boolean(actor && $("workspace").value);
  $("catalog-load").disabled = !workspaceReady;
  $("catalog-template").disabled = !workspaceReady || !catalog.length;
  $("catalog-create").disabled = !workspaceReady || !workspaceWrite || !catalogChoice();
  $("recommend-input").disabled = !workspaceReady;
  $("catalog-recommend").disabled = !workspaceReady;
  const roomReady = workspaceReady && rooms.some(item => item.roomId === $("room").value);
  $("mcp-catalog-load").disabled = !roomReady;
  $("mcp-catalog-server").disabled = !roomReady || !mcpCatalogServers.length;
  $("mcp-catalog-input").disabled = !roomReady;
  $("mcp-catalog-recommend").disabled = !roomReady || !mcpChoice();
  $("context-controls").disabled = busy || pending || dirty;
  const contextReady = !busy && !pending && !dirty;
  $("context-observe").disabled = !contextReady || !contextAdapters.has($("context-adapter").value) || !$("context-environment").value.trim();
  $("context-reset").disabled = $("context-observe").disabled;
  $("session").disabled = pending;
  $("refresh-sessions").disabled = pending;
  $("start").disabled = pending || !roomWrite;
  $("resume").disabled = pending || !roomWrite || !own || s.canResume !== true;
  $("stop").disabled = !s || s.status === "stopped" || (!own && !roomOwner);
  $("consent").disabled = !own || !roomWrite || !active || pending;
  $("events").disabled = !own;
  $("history").disabled = !own;
  $("recipient").disabled = !own || pending;
  $("send").disabled = !own || !roomWrite || !active || !s.messagingEnabled || !$("recipient").value || pending;
  $("handoff-offer").disabled = $("send").disabled;
  $("handoff-refresh").disabled = !own || !roomWrite || !active || !s.messagingEnabled || pending;
  $("ask").disabled = busy || pending || !own || !roomWrite || s.status !== "ready";
  $("cancel-prompt").disabled = busy || dirty || !own || !roomWrite || !pendingPrompt ||
    pendingPrompt.sessionId !== s?.sessionId || pendingPrompt.cancelState !== "idle";
  $("prompt").disabled = pending;
  $("permissions").disabled = busy || !own || !roomWrite || Boolean(pendingPrompt && pendingPrompt.cancelState !== "idle");
  for (const id of ["audit", "grants", "mcp"]) $(id).disabled = busy || dirty || !$("room").value;
  $("adapters").disabled = busy || dirty || !actor;
  $("health").disabled = busy;
  for (const button of $("permission-list").querySelectorAll("button")) button.disabled = busy || dirty || !roomWrite || Boolean(pendingPrompt && pendingPrompt.cancelState !== "idle");
  $("session-detail").textContent = !dirty && s ? s.provider + " · " + s.status + " · " + s.ownerUserId +
    " · mesajlaşma " + (s.messagingEnabled ? "açık" : "kapalı") : "Oturum seçilmedi.";
  $("consent").textContent = s?.messagingEnabled ? "Mesajlaşmayı kapat" : "Mesajlaşmayı aç";
}
function clearRecommendationResult() {
  $("recommend-status").textContent = "Henüz öneri alınmadı.";
  $("recommend-output").textContent = "Öneriler burada gösterilecek.";
}
function clearRecommendation() {
  $("recommend-input").value = "";
  clearRecommendationResult();
}
function showCatalogDetail() {
  const choice = catalogChoice();
  $("catalog-detail").textContent = choice ? [
    templateLabel(choice), choice.description, "Gereken kaynak beyanları: " + (choice.requiredResources.join(", ") || "yok"),
    ...choice.rooms.map(room => room.name + " · " + room.recommendedAgentRole + "\n" + room.purpose + "\nYetenek ipuçları: " + room.capabilityHints.join(", ")),
    "Yetenek ipuçları erişim izni değildir.",
  ].join("\n\n") : "Şablon seçilmedi.";
}
function clearCatalog() {
  catalog = [];
  fill("catalog-template", [], "versionId", templateLabel, "Önce kataloğu getirin");
  showCatalogDetail();
}
function requireCatalogScope() {
  if (pending || dirtyIdentity() ||
      !workspaces.some(item => item.workspaceId === $("workspace").value)) {
    throw new Error("Önce güncel kimliği ve çalışma alanını seçin.");
  }
}
async function loadCatalog() {
  requireCatalogScope();
  clearCatalog();
  const data = await api("GET", "/api/room-templates");
  if (!Array.isArray(data.templates)) throw new Error("Geçersiz katalog yanıtı.");
  // Only exact, positive server catalog versions may be instantiated.
  const seen = new Set();
  const entries = data.templates.map(item => {
    if (!item || typeof item.templateId !== "string" || !/^[a-z][a-z0-9-]*$/.test(item.templateId) ||
        !Number.isSafeInteger(item.version) || item.version < 1 || typeof item.name !== "string" ||
        typeof item.description !== "string" || !Array.isArray(item.requiredResources) ||
        !item.requiredResources.every(value => typeof value === "string") || !Array.isArray(item.rooms) ||
        !item.rooms.every(room => room && typeof room.name === "string" && typeof room.purpose === "string" &&
          typeof room.recommendedAgentRole === "string" && Array.isArray(room.capabilityHints) &&
          room.capabilityHints.every(value => typeof value === "string"))) throw new Error("Geçersiz şablon kaydı.");
    const versionId = item.templateId + "@" + item.version;
    if (seen.has(versionId)) throw new Error("Tekrarlanan şablon sürümü.");
    seen.add(versionId);
    return { ...item, versionId };
  });
  catalog = entries;
  const select = $("catalog-template");
  select.replaceChildren();
  select.add(new Option(catalog.length ? "Bir şablon ve sürüm seçin" : "Şablon yok", ""));
  for (const item of catalog) select.add(new Option(templateLabel(item), item.versionId));
  select.value = "";
  showCatalogDetail();
}
function readRecommendationInput() {
  let data;
  try { data = JSON.parse(text("recommend-input")); }
  catch { throw new Error("Geçerli bir JSON beyanı girin."); }
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const allowed = (value, keys) => Object.keys(value).every(key => keys.includes(key));
  const boundedStrings = (value, max, pattern) => Array.isArray(value) && value.length <= max &&
    value.every(item => typeof item === "string" && pattern.test(item));
  if (!object(data) || !allowed(data, ["tools", "resources"]) || !Array.isArray(data.tools) || data.tools.length > 128 ||
      (data.resources !== undefined && !boundedStrings(data.resources, 64, /^[a-z][a-z0-9-]{0,63}$/))) {
    throw new Error("Yalnız tools ve isteğe bağlı resources alanlarını kullanın.");
  }
  const seen = new Set();
  for (const tool of data.tools) {
    if (!object(tool) || !allowed(tool, ["toolId", "capabilities"]) ||
        typeof tool.toolId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/.test(tool.toolId) ||
        seen.has(tool.toolId) || !boundedStrings(tool.capabilities, 32, /^[a-z][a-z0-9-]{0,30}(?:\.[a-z][a-z0-9-]{0,30}){1,3}$/)) {
      throw new Error("Geçersiz veya yinelenen araç kimliği/yetenek etiketi.");
    }
    seen.add(tool.toolId);
  }
  return data;
}
async function showRecommendations() {
  requireCatalogScope();
  $("recommend-output").textContent = "Öneriler bekleniyor…";
  $("recommend-status").textContent = "Beyanlar inceleniyor…";
  try {
    const response = await api("POST", workspacePath() + "/room-template-recommendations", readRecommendationInput());
    if (response.source !== "caller-declared-metadata" || response.verified !== false ||
        !Array.isArray(response.recommendations) || !Array.isArray(response.unmatchedDeclaredCapabilities)) {
      throw new Error("Beklenmeyen öneri yanıtı.");
    }
    const lines = response.recommendations.map(item => [
      (templateTitles.get(item.templateId) || item.templateName) + " · " + item.templateVersionId,
      "Eşleşen benzersiz ipucu: " + item.matchedCapabilityCount + "/" + item.totalCapabilityHints,
      "Beyan edilen araçlar: " + item.matches.map(match => match.capability + " → " + match.declaredToolIds.join(", ")).join("; "),
      "Eksik yetenek ipuçları: " + (item.missingCapabilityHints.join(", ") || "yok"),
      "Eksik kaynak beyanları: " + (item.missingDeclaredResources.join(", ") || "yok"),
      ...item.rooms.map(room => "Oda " + room.roomKey + " · eşleşen: " +
        (room.matches.map(match => match.capability).join(", ") || "yok") + " · eksik: " + (room.missingCapabilityHints.join(", ") || "yok")),
    ].join("\n"));
    $("recommend-output").textContent = [
      "Doğrulanmamış beyanlara dayalıdır; güven puanı değildir.",
      ...lines,
      ...(lines.length ? [] : ["Eşleşen şablon yok."]),
      "Bilinmeyen yetenekler: " + (response.unmatchedDeclaredCapabilities.join(", ") || "yok"),
      "Bu önerilerden sonra oda oluşturmak istiyorsanız kataloğu getirip ilgili tam sürümü seçin ve ayrıca oluşturma düğmesine basın.",
    ].join("\n\n");
    $("recommend-status").textContent = lines.length + " öneri. Hiçbir otomatik oda veya izin oluşturulmadı.";
  } catch (error) {
    if (error === STALE) throw error;
    $("recommend-output").textContent = "Öneri alınamadı.";
    $("recommend-status").textContent = error.message;
    throw error;
  }
}
function clearMcpResult() {
  ++mcpRevision;
  $("mcp-catalog-status").textContent = "Henüz MCP önerisi alınmadı.";
  $("mcp-catalog-output").textContent = "MCP önerileri burada gösterilecek.";
}
function clearMcpPanel() {
  clearMcpResult();
  mcpCatalogServers = [];
  fill("mcp-catalog-server", [], "serverId", item => item.name, "Önce sunucuları getirin");
  $("mcp-catalog-input").value = "";
}
function clearContextResult() {
  ++contextRevision;
  $("context-status").textContent = "Henüz yapısal gözlem alınmadı.";
  $("context-output").textContent = "Farklar ve tanılar burada gösterilecek.";
}
function clearScopePanels() {
  clearMcpPanel(); clearContextResult();
  $("context-adapter").value = ""; $("context-environment").value = ""; $("context-elements").value = "";
}
function requireMcpScope() {
  requireCatalogScope();
  if (!rooms.some(item => item.roomId === $("room").value)) throw new Error("Güncel oda seçilmedi.");
}
function requirePanelStamp(stamp, revision, kind) {
  if (stamp !== scopeStamp() || revision !== (kind === "mcp" ? mcpRevision : contextRevision) || dirtyIdentity()) throw STALE;
}
async function loadMcpCatalog() {
  requireMcpScope(); clearMcpPanel();
  const stamp = scopeStamp(), revision = mcpRevision;
  const data = await api("GET", roomPath() + "/mcp/servers");
  requirePanelStamp(stamp, revision, "mcp");
  if (!Array.isArray(data.servers) || data.servers.length > 12) throw new Error("Geçersiz MCP sunucu listesi.");
  const ids = new Set();
  mcpCatalogServers = data.servers.filter(item => item?.state === "connected").map(item => {
    if (item.roomId !== $("room").value || typeof item.serverId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(item.serverId) ||
        typeof item.name !== "string" || item.name.length > 80 || ids.has(item.serverId)) {
      throw new Error("Geçersiz MCP sunucu kaydı.");
    }
    ids.add(item.serverId);
    // Retain only selection fields; never expose command/args/env/workdir.
    return {serverId: item.serverId, name: item.name};
  });
  const select = $("mcp-catalog-server");
  select.replaceChildren();
  select.add(new Option(mcpCatalogServers.length ? "Bir bağlı sunucu seçin" : "Bağlı sunucu bulunamadı", ""));
  for (const item of mcpCatalogServers) select.add(new Option(item.name + " · " + item.serverId, item.serverId));
  select.value = "";
  $("mcp-catalog-status").textContent = mcpCatalogServers.length + " bağlı sunucu. Öneri için birini seçin.";
}
function readMcpDeclaration() {
  const raw = $("mcp-catalog-input").value.trim();
  if (!raw) return {};
  if (raw.length > 131072) throw new Error("Beyan çok uzun.");
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error("Geçerli JSON girin."); }
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const allowed = (value, keys) => Object.keys(value).every(key => keys.includes(key));
  const strings = (value, max, pattern) => Array.isArray(value) && value.length <= max && value.every(item => typeof item === "string" && pattern.test(item));
  if (!object(data) || !allowed(data, ["declarations","resources"]) ||
      (data.declarations !== undefined && (!Array.isArray(data.declarations) || data.declarations.length > 200)) ||
      (data.resources !== undefined && !strings(data.resources,64,/^[a-z][a-z0-9-]{0,63}$/))) throw new Error("Geçersiz beyan alanları.");
  const seen = new Set();
  for (const item of data.declarations || []) {
    if (!object(item) || !allowed(item,["toolName","capabilities"]) || typeof item.toolName !== "string" ||
        !item.toolName || item.toolName.length > 128 || item.toolName.trim() !== item.toolName ||
        /[\u0000-\u001f\u007f]/u.test(item.toolName) || seen.has(item.toolName) ||
        !strings(item.capabilities,32,/^[a-z][a-z0-9-]{0,30}(?:\.[a-z][a-z0-9-]{0,30}){1,3}$/)) throw new Error("Geçersiz veya yinelenen araç beyanı.");
    seen.add(item.toolName);
  }
  return data;
}
async function mcpRoomRecommendations() {
  requireMcpScope(); const chosen = mcpChoice();
  if (!chosen) throw new Error("Önce bağlı bir MCP sunucusu seçin.");
  const stamp = scopeStamp(), revision = mcpRevision;
  $("mcp-catalog-status").textContent = "MCP kataloğu inceleniyor…";
  $("mcp-catalog-output").textContent = "Öneriler bekleniyor…";
  try {
    const data = await api("POST", roomPath() + "/mcp/servers/" + path(chosen.serverId) + "/room-template-recommendations", readMcpDeclaration());
    requirePanelStamp(stamp, revision, "mcp");
    if (data.source !== "mcp-tools-list-metadata" || data.verified !== false ||
        !Array.isArray(data.recommendations) || !Array.isArray(data.candidates) ||
        !Array.isArray(data.unknownDeclaredCapabilities) || !Number.isSafeInteger(data.unclassifiedToolCount) ||
        ["toolsExecuted","permissionsGranted","roomsCreated","resourcesBound","agentSessionsCreated"].some(key => data[key] !== false)) {
      throw new Error("Beklenmeyen MCP öneri yanıtı.");
    }
    const evidence = data.candidates.map(item => item.capability + " · " + item.source + " · " + item.toolId);
    const lines = data.recommendations.map(item => [
      (templateTitles.get(item.templateId) || item.templateName) + " · " + item.templateVersionId,
      "Eşleşen ipucu: " + item.matchedCapabilityCount + "/" + item.totalCapabilityHints,
      "Eksik yetenekler: " + (item.missingCapabilityHints.join(", ") || "yok"),
      "Eksik kaynak beyanları: " + (item.missingDeclaredResources.join(", ") || "yok"),
    ].join("\n"));
    $("mcp-catalog-output").textContent = [
      "Doğrulanmamış katalog adayları; güven puanı veya erişim izni değildir.",
      ...lines, ...(lines.length ? [] : ["Eşleşen şablon yok."]),
      "Kanıt adayları:\n" + (evidence.join("\n") || "yok"),
      "Sınıflandırılmamış araç sayısı: " + data.unclassifiedToolCount,
      "Bilinmeyen beyanlar: " + (data.unknownDeclaredCapabilities.join(", ") || "yok"),
    ].join("\n\n");
    $("mcp-catalog-status").textContent = lines.length + " öneri; araç çalıştırılmadı, oda veya izin oluşturulmadı.";
  } catch (error) {
    requirePanelStamp(stamp, revision, "mcp");
    $("mcp-catalog-output").textContent = "MCP önerisi alınamadı.";
    $("mcp-catalog-status").textContent = error.message;
    throw error;
  }
}
function boundedContextId(value) {
  return typeof value === "string" && value && value.length <= 512 && value.trim() === value &&
    !/[\u0000-\u001f\u007f]/u.test(value);
}
function contextBody(observe) {
  if (pending || dirtyIdentity()) throw new Error("Önce güncel kimliği yükleyin.");
  const adapterId = $("context-adapter").value, environmentId = $("context-environment").value;
  if (!contextAdapters.has(adapterId) || !boundedContextId(environmentId)) throw new Error("Geçerli adaptör ve opak ortam kimliği seçin.");
  const body = {adapterId, environmentId};
  if (observe) {
    const raw = $("context-elements").value;
    if (raw.length > 32832) throw new Error("Eleman kimlikleri çok uzun.");
    const ids = raw.split(/\r?\n/).filter(Boolean);
    if (ids.length > 64 || ids.some(id => !boundedContextId(id)) || new Set(ids).size !== ids.length) {
      throw new Error("En fazla 64 benzersiz, geçerli opak eleman kimliği girin.");
    }
    body.diagnoseElementIds = ids;
  }
  return body;
}
const changeKinds = new Set(["first_observed","no_longer_observed","changed"]);
const changeFields = new Set(["space","width","height","unit","origin","xAxis","yAxis","scaleFactor","screenOffsetX","screenOffsetY","role","frameId","bounds","visible","enabled"]);
const diagnosticCodes = new Set(["not_observed","observation_bounded_or_unknown","visibility_reported_hidden","enabled_reported_false","outside_frame","partly_outside_frame","inside_frame","zero_area","geometry_unavailable","visibility_unreported","window_reported_hidden","window_reported_inactive"]);
function safeContextOutput(context) {
  if (!context || context.schemaVersion !== 1 || !Array.isArray(context.diagnoses) || context.diagnoses.length > 64) throw new Error("Geçersiz yapısal bağlam yanıtı.");
  const lines = [];
  if (context.delta === null) lines.push("İlk örnek: karşılaştırma tabanı oluşturuldu.");
  else {
    const delta = context.delta;
    if (!delta || !Array.isArray(delta.changes) || delta.changes.length > 1000 || !Array.isArray(delta.windowStateChanged)) throw new Error("Geçersiz yapısal fark.");
    lines.push("Yapısal farklar: " + delta.changes.length, "Kapsam: " + (delta.coverage === "adapter_reports_not_truncated" ? "adaptör kesilme bildirmedi" : "sınırlı veya bilinmiyor"));
    if (delta.outputTruncated === true) lines.push("Fark çıktısı sınırlandı.");
    if (delta.pageOriginChanged === true) lines.push("Sayfa kökeni değişti; eleman kimlikleri eşleştirilmedi.");
    if (delta.worldBoundaryChanged === true) lines.push("Oyun dünyası değişti veya kimliği belirsiz; nesne kimlikleri eşleştirilmedi.");
    if (delta.documentBoundaryChanged === true) lines.push("Belge değişti veya kimliği belirsiz; eleman kimlikleri eşleştirilmedi.");
    lines.push("Pencere durumu değişimleri: " + (delta.windowStateChanged.filter(field => ["windowActive","windowVisible"].includes(field)).join(", ") || "yok"));
    for (const item of delta.changes) {
      if (!item || !["frame","element"].includes(item.subject) || !boundedContextId(item.id) || !changeKinds.has(item.kind) || !Array.isArray(item.fields)) throw new Error("Geçersiz yapısal fark kaydı.");
      lines.push(item.subject + " · " + item.id + " · " + item.kind + " · " + item.fields.filter(field => changeFields.has(field)).join(", "));
    }
  }
  if (context.eventSummary !== undefined) {
    const e = context.eventSummary, kinds = new Set(["viewport_resized","page_loaded","document_updated","accessibility_updated","window_activated","window_visibility_changed","entity_moved","game_paused","game_resumed","collision_reported"]);
    if (!e || !["sample_only","unknown"].includes(e.coverage) || !Array.isArray(e.counts) || e.counts.length > 6 || !Number.isSafeInteger(context.sampleSequence) || context.sampleSequence < 1) throw new Error("Geçersiz olay özeti.");
    lines.push("Örnek sıra: " + context.sampleSequence + "; olay kapsamı: " + (e.coverage === "sample_only" ? "yalnız gözlem aralığı" : "bilinmiyor"));
    for (const row of e.counts) {
      if (!row || !kinds.has(row.kind) || !Number.isSafeInteger(row.count) || row.count < 1 || row.count > 256) throw new Error("Geçersiz olay sayısı.");
      lines.push("Olay · " + row.kind + " · " + row.count);
    }
    if (e.truncated === true) lines.push("Olay özeti sınırlandı.");
    lines.push("Olay görülmemesi, değişiklik olmadığını kanıtlamaz.");
  }
  for (const diagnosis of context.diagnoses) {
    if (!diagnosis || !boundedContextId(diagnosis.elementId) || !Array.isArray(diagnosis.findings) || diagnosis.findings.length > 20) throw new Error("Geçersiz tanı kaydı.");
    lines.push("Eleman: " + diagnosis.elementId);
    for (const finding of diagnosis.findings) {
      if (!finding || !diagnosticCodes.has(finding.code) || !["reported","derived","unknown"].includes(finding.basis)) throw new Error("Geçersiz tanı bulgusu.");
      // Codes and basis only; do not render raw evidence strings or properties.
      lines.push(finding.code + " · " + finding.basis);
    }
  }
  lines.push("Görülmeme silinmeyi; çerçeve içinde olma görünürlüğü veya tıklanabilirliği kanıtlamaz.");
  return lines.join("\n");
}
async function performContext(observe) {
  const stamp = scopeStamp(), revision = contextRevision;
  $("context-status").textContent = observe ? "Tek gözlem bekleniyor…" : "Taban sıfırlanıyor…";
  $("context-output").textContent = "Önceki sonuç temizlendi.";
  try {
    const data = await api("POST", "/api/environment/context/" + (observe ? "observe" : "reset"), contextBody(observe));
    requirePanelStamp(stamp, revision, "context");
    if (observe) {
      $("context-output").textContent = safeContextOutput(data.context);
      $("context-status").textContent = "Tek gözlem tamamlandı; yalnız yapısal fark ve tanılar gösteriliyor.";
    } else {
      if (data.reset !== true) throw new Error("Beklenmeyen sıfırlama yanıtı.");
      $("context-output").textContent = "Gözlem tabanı sıfırlandı." + (data.pendingObservation === true ? " Bekleyen gözlem geçersiz kılındı." : "");
      $("context-status").textContent = "Taban sıfırlandı.";
    }
  } catch (error) {
    requirePanelStamp(stamp, revision, "context");
    $("context-output").textContent = "Yapısal işlem tamamlanamadı.";
    $("context-status").textContent = error.message;
    throw error;
  }
}
function clearHandoffs() {
  $("handoff-list").replaceChildren();
  $("handoff-status").textContent = "Görev listesi yüklenmedi.";
}
async function loadHandoffs() {
  const endpoint = sessionPath() + "/handoffs";
  const { tasks } = await api("GET", endpoint);
  const labels = { offered: "Kabul bekliyor", accepted: "Kabul edildi", completed: "Sonuç bildirildi",
    declined: "Reddedildi", withdrawn: "Geri çekildi" };
  $("handoff-list").replaceChildren();
  $("handoff-status").textContent = tasks.length ? tasks.length + " görev." : "Bu oturumda görev yok.";
  const sessionId = selected().sessionId;
  for (const task of tasks) {
    const row = document.createElement("li");
    const description = document.createElement("p");
    description.textContent = labels[task.state] + " · " + task.body;
    row.append(description);
    if (task.result) {
      const result = document.createElement("p");
      result.textContent = "Sonuç: " + task.result;
      row.append(result);
    }
    const received = task.recipientSessionId === sessionId;
    const buttons = [];
    let resultInput;
    if (received && task.state === "offered") buttons.push(["accept", "Görevi kabul et"], ["decline", "Görevi reddet"]);
    if (received && task.state === "accepted") {
      resultInput = document.createElement("textarea");
      resultInput.maxLength = 4000;
      resultInput.rows = 2;
      const label = document.createElement("label");
      label.textContent = "Görev sonucu";
      label.append(resultInput);
      row.append(label);
      buttons.push(["complete", "Sonucu bildir"]);
    }
    if (!received && ["offered", "accepted"].includes(task.state)) buttons.push(["withdraw", "Görevi geri çek"]);
    for (const [decision, label] of buttons) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", () => run(async () => {
        requireWriteScope(roomRole());
        if (selected()?.sessionId !== sessionId) throw new Error("Oturum değişti.");
        const body = decision === "complete" ? { decision, result: resultInput.value.trim() } : { decision };
        await api("POST", endpoint + "/" + path(task.taskId) + "/decision", body);
        await loadHandoffs();
      }));
      row.append(button);
    }
    $("handoff-list").append(row);
  }
}
function clearPrivate() {
  pendingPrompt = null;
  $("cancel-status").textContent = "Bu panelden gönderilen etkin istem iptal edilebilir.";
  $("response").textContent = "Yanıt burada görünecek.";
  $("prompt-status").textContent = "Henüz istem gönderilmedi.";
  $("prompt").value = "";
  $("message").value = "";
  $("permission-list").replaceChildren();
  clearHandoffs();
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
async function loadRooms(preferred, preferredSession) {
  clearScopePanels(); sessions = []; rooms = [];
  fill("room", [], "roomId", r => r.name, "Oda yok");
  fill("session", [], "sessionId", s => s.label, "Oturum yok");
  syncRecipients();
  rooms = $("workspace").value ? (await api("GET", workspacePath() + "/rooms")).rooms : [];
  fill("room", rooms, "roomId", r => r.name, "Oda yok");
  if (preferred && rooms.some(r => r.roomId === preferred)) $("room").value = preferred;
  await loadSessions(preferredSession);
}
async function loadWorkspaces(preferred, preferredRoom, preferredSession) {
  workspaces = (await api("GET", "/api/workspaces")).workspaces;
  fill("workspace", workspaces, "workspaceId", w => w.name, "Çalışma alanı yok");
  if (preferred && workspaces.some(w => w.workspaceId === preferred)) $("workspace").value = preferred;
  await loadRooms(preferredRoom, preferredSession);
}
async function run(action, message = "İşlem tamamlandı.") {
  if (busy) return;
  const started = generation;
  busy = true; controls(); status("İşlem sürüyor…");
  try { await action(); if (started === generation) status(message); }
  catch (error) { if (started === generation && error !== STALE) status("İşlem başarısız: " + error.message); }
  finally { if (started === generation) { busy = false; controls(); } }
}
function on(id, handler) { $(id).addEventListener("click", handler); }
function resetIdentity() {
  ++generation;
  actor = ""; token = ""; $("token").value = "";
  busy = false; pending = false;
  clearPrivate(); clearCatalog(); clearRecommendation(); clearScopePanels(); workspaces = []; rooms = []; sessions = [];
  fill("workspace", [], "workspaceId", w => w.name, "Alan yok");
  fill("room", [], "roomId", r => r.name, "Oda yok");
  fill("session", [], "sessionId", s => s.label, "Oturum yok");
  $("workspace-name").value = ""; $("room-name").value = ""; $("session-label").value = "";
  syncRecipients(); controls();
}
on("connect", () => {
  if (busy || pending) return;
  const chosenMode = mode();
  let input = chosenMode === "bearer" ? $("token").value : $("actor").value.trim();
  resetIdentity();
  return run(async () => {
    const started = generation;
    try {
      if (chosenMode === "bearer") {
        if (!/^[A-Za-z0-9_-]{43}$/.test(input)) throw new Error("Geçerli 43 karakterlik yerel token girin.");
        token = input; input = "";
      } else {
        if (!input) throw new Error("Lütfen geliştirme kullanıcı kimliğini girin.");
        actor = input;
      }
      const identity = await api("GET", "/api/identity");
      if (identity.mode !== (chosenMode === "bearer" ? "local-bearer" : "development-header") ||
          typeof identity.actorId !== "string" || !identity.actorId ||
          (chosenMode === "dev" && identity.actorId !== input)) {
        throw new Error("Kimlik modu sunucuda doğrulanamadı.");
      }
      actor = identity.actorId;
      await loadWorkspaces();
    } catch (error) {
      if (started === generation) {
        resetIdentity();
        status("Bağlantı başarısız. Kimliği ve sunucu modunu kontrol edin.");
      }
      throw error;
    }
  }, "Çalışma alanları yüklendi.");
});
function disconnectIdentity(message) { resetIdentity(); status(message); }
on("disconnect", () => disconnectIdentity("Bağlantı kesildi. Kimlik ve önceki sonuçlar temizlendi."));
$("auth-mode").addEventListener("change", () => disconnectIdentity("Kimlik modu değişti. Alanları yeniden yükleyin."));
$("actor").addEventListener("input", () => {
  if (mode() === "dev" && $("actor").value.trim() !== actor) {
    disconnectIdentity("Kimlik değişti. Alanları yeniden yükleyin.");
  }
  controls();
});
$("workspace").addEventListener("change", () => { clearScopePanels(); return run(async () => { clearPrivate(); clearRecommendation(); await loadRooms(); }); });
$("room").addEventListener("change", () => { clearScopePanels(); return run(async () => { clearPrivate(); await loadSessions(); }); });
$("session").addEventListener("change", () => { clearPrivate(); syncRecipients(); controls(); });
$("recipient").addEventListener("change", controls);
on("create-workspace", () => run(async () => {
  const data = await api("POST", "/api/workspaces", { name: text("workspace-name") });
  clearPrivate(); clearRecommendation(); await loadWorkspaces(data.workspace.workspaceId); $("workspace-name").value = ""; output(data);
}));
on("refresh-scope", () => run(async () => {
  const [ws,room,session] = [$("workspace").value,$("room").value,$("session").value];
  clearPrivate(); clearRecommendation();
  workspaces = []; rooms = []; sessions = [];
  await loadWorkspaces(ws,room,session);
}, "Alan ve oda yetkileri yenilendi."));
on("create-room", () => run(async () => {
  requireWriteScope(workspaceRole());
  const data = await api("POST", workspacePath() + "/rooms", { name: text("room-name") });
  clearPrivate(); await loadRooms(data.room.roomId); $("room-name").value = ""; output(data);
}));
on("template", () => run(async () => {
  requireWriteScope(workspaceRole());
  const data = await api("POST", workspacePath() + "/room-templates/software-development/instantiate", {});
  clearPrivate(); await loadRooms(data.rooms[0]?.roomId); output(data);
}));
on("catalog-load", () => run(loadCatalog, "Sürümlü oda kataloğu yüklendi."));
$("catalog-template").addEventListener("change", () => { showCatalogDetail(); controls(); });
on("catalog-create", () => run(async () => {
  requireCatalogScope();
  requireWriteScope(workspaceRole());
  const choice = catalogChoice();
  if (!choice) throw new Error("Katalogdan geçerli bir sürüm seçin.");
  const data = await api("POST", workspacePath() + "/room-templates/" + path(choice.versionId) + "/instantiate", {});
  clearPrivate(); await loadRooms(data.rooms[0]?.roomId); output(data);
}, "Seçili sürümün hazır odaları oluşturuldu; izin verilmedi."));
$("recommend-input").addEventListener("input", clearRecommendationResult);
on("catalog-recommend", () => run(showRecommendations, "Oda önerileri hazır."));
on("mcp-catalog-load", () => run(loadMcpCatalog, "Kayıtlı MCP sunucuları listelendi."));
$("mcp-catalog-server").addEventListener("change", () => { clearMcpResult(); controls(); });
$("mcp-catalog-input").addEventListener("input", clearMcpResult);
on("mcp-catalog-recommend", () => run(mcpRoomRecommendations, "MCP oda önerileri hazır."));
for (const [id,event] of [["context-adapter","change"],["context-environment","input"],["context-elements","input"]]) {
  $(id).addEventListener(event, () => { clearContextResult(); controls(); });
}
on("context-observe", () => run(() => performContext(true), "Yapısal gözlem tamamlandı."));
on("context-reset", () => run(() => performContext(false), "Gözlem tabanı sıfırlandı."));

on("refresh-sessions", () => run(async () => {
  clearPrivate(); await loadSessions();
}));
on("start", () => run(async () => {
  requireWriteScope(roomRole());
  const data = await api("POST", "/api/acp/sessions", { roomId: $("room").value, provider: $("provider").value, label: text("session-label") });
  clearPrivate(); await loadSessions(data.session.sessionId); output(data);
}));
on("resume", () => run(async () => {
  requireWriteScope(roomRole());
  const session = selected();
  if (session?.ownerUserId !== actor || session.canResume !== true) throw new Error("Oturum sürdürülemiyor.");
  const data = await api("POST", "/api/acp/sessions", {
    roomId: session.roomId, provider: session.provider, label: session.label, resumeFromSessionId: session.sessionId,
  });
  clearPrivate(); await loadSessions(data.session.sessionId); output(data);
}, "Sağlayıcı oturumu sürdürüldü."));
on("stop", () => run(async () => {
  const data = await api("PATCH", sessionPath() + "/status", { status: "stopped" });
  $("permission-list").replaceChildren(); clearHandoffs(); await loadSessions(data.session.sessionId); output(data);
}));
on("consent", () => run(async () => {
  requireWriteScope(roomRole());
  const data = await api("PATCH", sessionPath() + "/messaging", { enabled: !selected().messagingEnabled });
  clearHandoffs(); await loadSessions(data.session.sessionId); output(data);
}));
on("send", () => run(async () => {
  requireWriteScope(roomRole());
  output(await api("POST", "/api/messages", { senderSessionId: $("session").value, recipientSessionId: $("recipient").value, body: text("message") }));
  $("message").value = "";
}));
on("handoff-refresh", () => run(loadHandoffs));
on("handoff-offer", () => run(async () => {
  requireWriteScope(roomRole());
  await api("POST", sessionPath() + "/handoffs", { recipientSessionId: $("recipient").value, body: text("message") });
  $("message").value = "";
  await loadHandoffs();
}, "Görev önerisi kaydedildi."));
on("events", () => run(async () => output(await api("GET", acpPath() + "/events"))));
on("history", () => run(async () => output(await api("GET", sessionPath() + "/messages"))));
on("ask", async () => {
  if (pending || busy || dirtyIdentity() || !mayWrite(roomRole()) || selected()?.ownerUserId !== actor || selected()?.status !== "ready") return;
  const started = generation;
  let prompt;
  try { prompt = text("prompt"); } catch (error) { $("prompt-status").textContent = error.message; return; }
  const submission = { generation: started, sessionId: $("session").value, requestId: crypto.randomUUID(), cancelState: "idle" };
  const endpoint = acpPath();
  pendingPrompt = submission;
  $("cancel-status").textContent = "İptal, sağlayıcıya bir istek yollar; sonuç ayrıca doğrulanır.";
  pending = true; controls(); $("prompt-status").textContent = "İstem çalışıyor. Gerekirse bekleyen izinleri kontrol edin.";
  $("response").textContent = "";
  try {
    const result = await api("POST", endpoint + "/prompt", { text: prompt, clientRequestId: submission.requestId });
    $("response").textContent = result.response;
    $("prompt-status").textContent = "İstem tamamlandı: " + result.stopReason;
    $("cancel-status").textContent = result.cancelRequested ?
      (result.stopReason === "cancelled" ? "Sağlayıcı istem iptalini bildirdi." : "İptal istendi; sağlayıcı iptali doğrulamadı. Sonuç: " + result.stopReason) :
      "Etkin istem yok.";
  } catch (error) { if (started === generation && error !== STALE) $("prompt-status").textContent = "İstem başarısız: " + error.message; }
  finally {
    if (pendingPrompt === submission) pendingPrompt = null;
    // Never refresh or display a stale prompt under a new identity.
    if (started === generation) {
      try { await loadSessions(); } catch (error) { if (started === generation && error !== STALE) status(error.message); }
      if (started === generation) { $("permission-list").replaceChildren(); pending = false; controls(); }
    }
  }
});
on("cancel-prompt", async () => {
  const submission = pendingPrompt;
  if (!submission || submission.cancelState !== "idle" || busy || dirtyIdentity() ||
      selected()?.ownerUserId !== actor || !mayWrite(roomRole())) return;
  const endpoint = acpPath();
  const stillCurrent = () => pendingPrompt === submission && generation === submission.generation &&
    $("session").value === submission.sessionId && selected()?.ownerUserId === actor && !dirtyIdentity() && mayWrite(roomRole());
  if (!stillCurrent()) return;
  submission.cancelState = "sending"; controls();
  $("cancel-status").textContent = "Etkin istem doğrulanıyor…";
  try {
    const { activePrompt } = await api("GET", endpoint + "/active-prompt");
    if (!stillCurrent()) return;
    if (!activePrompt || activePrompt.clientRequestId !== submission.requestId ||
        typeof activePrompt.promptRunId !== "string" || !activePrompt.promptRunId) {
      $("cancel-status").textContent = "Bu panelin etkin istemi henüz doğrulanamadı; yeniden deneyin.";
      return;
    }
    const response = await api("POST", endpoint + "/cancel-prompt", { promptRunId: activePrompt.promptRunId });
    if (!stillCurrent()) return;
    if (response.promptRunId !== activePrompt.promptRunId || response.cancelRequested !== true || response.verifiedCancelled !== false)
      throw new Error("Beklenmeyen iptal yanıtı.");
    submission.cancelState = "requested";
    $("permission-list").replaceChildren();
    $("cancel-status").textContent = "İptal istendi; sağlayıcı sonucu henüz doğrulanmadı.";
  } catch (error) {
    if (stillCurrent() && error !== STALE) $("cancel-status").textContent = "İptal isteği gönderilemedi: " + error.message;
  } finally {
    if (stillCurrent()) {
      if (submission.cancelState === "sending") submission.cancelState = "idle";
      controls();
    }
  }
});
async function permissions() {
  requireWriteScope(roomRole());
  const scopedSession = $("session").value, scopedGeneration = generation;
  const permissionPath = acpPath() + "/permissions";
  const { requests } = await api("GET", permissionPath);
  if (scopedGeneration !== generation || scopedSession !== $("session").value || !mayWrite(roomRole())) return;
  const list = $("permission-list"); list.replaceChildren();
  if (!requests.length) { list.textContent = "Bekleyen izin yok."; return; }
  for (const request of requests) {
    const card = document.createElement("div"); card.className = "permission";
    const detail = document.createElement("pre"); detail.textContent = JSON.stringify(request.toolCall, null, 2);
    card.append(detail);
    for (const option of [...request.options.filter(o => ["allow_once", "reject_once"].includes(o.kind)), { optionId: null, name: "İptal" }]) {
      const button = document.createElement("button"); button.type = "button"; button.textContent = option.name;
      button.addEventListener("click", () => run(async () => {
        if (scopedGeneration !== generation || scopedSession !== $("session").value || !mayWrite(roomRole())) throw new Error("İzin isteğinin kapsamı değişti.");
        await api("POST", permissionPath + "/" + path(request.permissionId), { optionId: option.optionId });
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
