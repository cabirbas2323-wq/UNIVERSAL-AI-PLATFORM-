"use strict";
const $ = id => document.getElementById(id);
let token = "", generation = 0;
const mode = () => $("auth-mode").value === "bearer" ? "bearer" : "dev";
const dirtyIdentity = () => !actor || (mode() === "bearer" ? !token : Boolean(token) || $("actor").value.trim() !== actor);
const STALE = Symbol("stale identity scope");
let actor = "", workspaces = [], rooms = [], sessions = [], catalog = [], busy = false, pending = false;
let sessionsLoadState = "idle";
let workRecordKnown = false, workRecordLoading = false;
let lastControlsRenderKey = null;
const OVERVIEW_PAGE_SIZE = 20, OVERVIEW_MAX_PAGES = 100, OVERVIEW_MAX_ROOMS = OVERVIEW_PAGE_SIZE * OVERVIEW_MAX_PAGES;
const OVERVIEW_MAX_SESSIONS = 10_000, OVERVIEW_MAX_DECLARED_SESSIONS = 100_000;
let scopeRefreshRevision = 0;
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
const isPlatformOwner = () => !dirtyIdentity() &&
  workspaces.some(item => item.workspaceId === "ws_default" && item.selfRole === "owner");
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
  ["testing", "Test"], ["administration", "Yönetim"], ["game-development", "Oyun geliştirme"],
]);
const templateSummaries = new Map([
  ["software-development", "Geliştirme, inceleme ve hata düzeltme"],
  ["troubleshooting", "Tanı, düzeltme planı ve doğrulama"],
  ["research", "Kaynak toplama, doğrulama ve sentez"],
  ["video-editing", "Medya hazırlama, düzenleme ve inceleme"],
  ["design", "Tasarım üretimi ve erişilebilirlik incelemesi"],
  ["testing", "Test planı, yürütme ve raporlama"],
  ["administration", "Görev planı ve durum incelemesi"],
  ["game-development", "Oyun tasarımı, test ve hata incelemesi"],
]);
const templateDescriptions = new Map([
  ["software-development", "Geliştirme, test ve inceleme ile hata düzeltmeyi ayrı çalışma alanlarında düzenler. Hangi ajanların çalışacağını ve koordinasyonu bağlı AI belirler."],
  ["troubleshooting", "Tanı, düzeltme planı ve doğrulamayı ayırır. Şablon tek başına değişiklik yapmaz."],
  ["research", "Kaynak toplama, kaynak doğrulama ve kanıt sentezini ayrı odalarda düzenler."],
  ["video-editing", "Özgün veya kullanımına izin verilen medyayı hazırlama, ayrı kopyada düzenleme ve dışa aktarımları inceleme akışıdır."],
  ["design", "Brief üzerinden tasarım fikirleri üretme ve erişilebilirlik ile kaliteyi inceleme akışıdır."],
  ["testing", "Kontrolleri planlama, yalnız onaylanmış testleri çalıştırma ve sonuçları kaydetme akışıdır."],
  ["administration", "Özel hesapları paylaşmadan veya otomatik mesaj göndermeden görevleri planlama ve durumu inceleme akışıdır."],
  ["game-development", "Oyun mekaniği, tasarım, test ve hata düzeltme için dört alt oda oluşturur. Yalnız oda ve rol önerileri eklenir."],
]);
const templateRoomCopy = new Map([
  ["software-development:development", ["Geliştirme", "Onaylanmış değişiklikleri uygula ve işi atanmış kod deposuyla sınırla.", "Uygulayıcı"]],
  ["software-development:test-review", ["Test ve inceleme", "Kontrolleri çalıştır, değişiklikleri incele ve bağımsız gözden geçir.", "İnceleyici"]],
  ["software-development:bug-fix", ["Hata düzeltme", "Sorunu yeniden üret, nedenini ayır ve odaklı düzeltme hazırla.", "Hata ayıklayıcı"]],
  ["troubleshooting:diagnosis", ["Tanı", "Onaylanmış kanıtları incele ve sorunu yeniden üret.", "Tanı uzmanı"]],
  ["troubleshooting:remediation", ["Düzeltme planı", "Odaklı düzeltmeler öner ve yalnız onaylanmış değişiklikleri doğrula.", "Hata ayıklayıcı"]],
  ["research:research", ["Kaynak araştırması", "Onaylanmış erişim sınırları içinde ilgili kaynakları topla.", "Araştırmacı"]],
  ["research:synthesis", ["Kanıt incelemesi", "Kaynakları denetle ve kesin olmayan bilgileri kesinmiş gibi sunmadan sentezle.", "İnceleyici"]],
  ["video-editing:assets", ["Medya varlıkları", "Onaylanmış medya varlıklarını incele ve düzenle.", "Medya inceleyicisi"]],
  ["video-editing:editing", ["Video düzenleme", "Yalnız verilen izinler kapsamında düzenleme hazırla ve dışa aktarımı önizle.", "Düzenleyici"]],
  ["video-editing:review", ["Dışa aktarım incelemesi", "Zamanlamayı, kadrajı ve dışa aktarım kalitesini doğrula.", "İnceleyici"]],
  ["design:design", ["Tasarım stüdyosu", "Brief’e göre fikir ve tasarım üret.", "Tasarımcı"]],
  ["design:review", ["Tasarım incelemesi", "Tasarım ve erişilebilirlik kanıtlarını değerlendir.", "İnceleyici"]],
  ["testing:test-planning", ["Test planı", "Bağımsız kabul kontrolleri ve test düzenekleri tanımla.", "Test planlayıcı"]],
  ["testing:execution", ["Test yürütme", "Yalnız açıkça izin verilmiş test işlemlerini çalıştır.", "Test uzmanı"]],
  ["administration:planning", ["Planlama", "Atanmış işleri düzenle; koordinasyonu bağlı AI yürütür.", "Koordinatör"]],
  ["administration:review", ["Durum incelemesi", "İzin verilen durumu gözden geçir ve rapor hazırla.", "Raporlayıcı"]],
  ["game-development:gameplay", ["Yazılım odası", "Oyun döngüsü ve hareket kurallarını tanımla; onaylı değişiklikler için kabul ölçütleri yaz.", "Oynanış geliştiricisi"]],
  ["game-development:game-design", ["Tasarım odası", "Özgün bölüm yapısını, kontrolleri ve erişilebilir arayüz akışını tasarla.", "Oyun tasarımcısı"]],
  ["game-development:playtest", ["Test odası", "Tekrarlanabilir oynanış senaryoları hazırla; beklenen ve gözlenen sonuçları ayrı kaydet.", "Oyun testçisi"]],
  ["game-development:game-debug", ["Hata düzeltme odası", "Bildirilmiş hataları yeniden üretme adımlarını yaz ve düzeltme sonrası denetimleri belirle.", "Oyun hata ayıklayıcısı"]],
]);
const resourceLabels = new Map([
  ["repository", "Kod deposu"], ["problem-report", "Sorun bildirimi"], ["diagnostic-evidence", "Tanı kanıtları"],
  ["research-question", "Araştırma sorusu"], ["media-files", "Medya dosyaları"], ["editing-brief", "Düzenleme brief’i"],
  ["design-brief", "Tasarım brief’i"], ["test-target", "Test hedefi"], ["acceptance-criteria", "Kabul ölçütleri"],
  ["work-brief", "İş brief’i"],
]);
const capabilityLabels = new Map([
  ["repository.read", "Depo okuma"], ["repository.write", "Depo değişikliği önerisi"], ["test.run", "Test çalıştırma"],
  ["diff.review", "Değişiklik inceleme"], ["issue.read", "Sorun kaydı okuma"], ["diagnostics.read", "Tanı bilgisi okuma"],
  ["logs.read", "Günlük okuma"], ["web.search", "Web’de arama"], ["document.read", "Belge okuma"],
  ["citation.verify", "Kaynak doğrulama"], ["media.read", "Medya okuma"], ["media.inspect", "Medya inceleme"],
  ["video.edit", "Video düzenleme"], ["video.render", "Video dışa aktarımı hazırlama"], ["audio.edit", "Ses düzenleme"],
  ["video.preview", "Video önizleme"], ["design.create", "Tasarım üretme"], ["image.edit", "Görsel düzenleme"],
  ["design.inspect", "Tasarım inceleme"], ["accessibility.review", "Erişilebilirlik inceleme"], ["test.plan", "Test planlama"],
  ["test.report", "Test raporlama"], ["task.read", "Görev okuma"], ["task.plan", "Görev planlama"],
  ["report.prepare", "Rapor hazırlama"], ["gameplay.design", "Oynanış tasarlama"], ["gameplay.implement", "Oynanış uygulama önerisi"],
  ["level.design", "Bölüm tasarlama"], ["gameplay.balance", "Oynanış dengesi"], ["gameplay.test", "Oynanış testi"],
  ["gameplay.inspect", "Oynanış inceleme"], ["gameplay.debug", "Oynanış hata ayıklama"], ["gameplay.replay", "Hata tekrarını inceleme"],
]);
const templateDescription = item => templateDescriptions.get(item.templateId) || item.description;
const templateRoomDetails = (templateId, room) => templateRoomCopy.get(templateId + ":" + room.key) || [room.name, room.purpose, room.recommendedAgentRole];
const resourceLabel = value => (resourceLabels.get(value) || value) + " (" + value + ")";
const capabilityLabel = value => (capabilityLabels.get(value) || value) + " (" + value + ")";
const templateLabel = item => (templateTitles.get(item.templateId) || item.name) + " · " + item.versionId;


async function api(method, url, body, options = {}) {
  if (!url.startsWith("/api/")) throw new Error("Sadece yerel API kullanılabilir.");
  const started = generation;
  const auth = token ? { Authorization: "Bearer " + token } : actor ? { "x-actor-user-id": actor } : {};
  try {
    const response = await fetch(url, {
      method, headers: { "content-type": "application/json", ...auth,
        ...(options.expectedActorId === undefined ? {} : {"x-uap-expected-actor": options.expectedActorId}) },
      redirect: "error", credentials: "omit", cache: "no-store",
      ...(options.signal ? { signal: options.signal } : {}),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (started !== generation) throw STALE;
    const data = response.status === 204 ? null : await response.json();
    if (started !== generation) throw STALE;
    if (!response.ok) throw new Error(response.status + ": " + (data?.error || response.statusText));
    if (options.expectedStatus !== undefined && response.status !== options.expectedStatus)
      throw new Error("Beklenen yerel yanıt doğrulanamadı.");
    return data;
  } catch (error) {
    if (started !== generation) throw STALE;
    throw error;
  }
}
function output(data) { $("output").textContent = JSON.stringify(data, null, 2); }
function syncShellStatus() {
  const live = $("shell-live-status"), consolePanel = $("console-panel");
  // The visible shell has its own persistent live region. Do not duplicate
  // announcements in settings or announce behind an open modal.
  if (!live || !consolePanel?.hidden ||
    (typeof document.querySelector === "function" && document.querySelector("dialog[open]"))) return;
  const text = $("status").textContent;
  if (live.textContent !== text) live.textContent = text;
}
function status(text, isError = /başarısız|doğrulanamadı|geçersiz/i.test(text)) { $("status").textContent = text; $("status").setAttribute?.("data-error", String(isError)); syncShellStatus(); }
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
function hasGameBatch(choice) {
  return choice?.versionId === "game-development@1" &&
    rooms.filter(room => room.templateId === choice.versionId && room.ownerUserId === actor).length >= choice.rooms.length;
}
function controls() {
  const dirty = dirtyIdentity();
  const prefEligible = !dirty && isPlatformOwner() && !busy && !pending && !workRecordLoading;
  if ($("work-record-enabled")) {
    $("work-record-enabled").disabled = !prefEligible || !workRecordKnown;
    $("work-record-refresh").disabled = !prefEligible;
  }
  const session = selected(), workspaceValue = $("workspace").value, roomValue = $("room").value;
  const selectedWorkspace = workspaces.find(item => item.workspaceId === workspaceValue);
  const selectedRoom = rooms.find(item => item.roomId === roomValue);
  const renderKey = JSON.stringify([
    actor, dirty, mode(), Boolean(token), busy, pending,
    workspaceValue, selectedWorkspace?.name, selectedWorkspace?.selfRole,
    roomValue, selectedRoom?.name, selectedRoom?.selfRole, selectedRoom?.description, selectedRoom?.templateId,
    $("session").value, session?.label, session?.status, session?.ownerUserId, session?.messagingEnabled, session?.canResume,
    $("recipient").value, workspaces.length, rooms.length, sessions.length,
    pendingPrompt ? [pendingPrompt.sessionId, pendingPrompt.clientRequestId, pendingPrompt.cancelState] : null,
    pendingHandoff ? [pendingHandoff.state, pendingHandoff.task?.taskId, pendingHandoff.notice] : null,
    [...handoffAttempts].map(([key, attempt]) => [key, attempt.state, attempt.cancelState, attempt.notice]),
  ]);
  $("actor-input").hidden = mode() === "bearer";
  $("token-input").hidden = mode() !== "bearer";
  $("actor").disabled = busy || pending || mode() === "bearer";
  $("token").disabled = busy || pending || mode() !== "bearer" || Boolean(token);
  $("connect").disabled = busy || pending || (mode() === "bearer" && Boolean(token));
  $("disconnect").disabled = !actor && !token && !busy && !pending;
  const identityDetail = $("identity-detail");
  const identityText = !dirty ? "Bağlı yerel kimlik: " + actor : "Bağlı kimlik yok.";
  if (identityDetail.textContent !== identityText || lastControlsRenderKey !== renderKey) {
    identityDetail.textContent = identityText;
    lastControlsRenderKey = renderKey;
  }
  const s = session, own = !dirty && s?.ownerUserId === actor;
  const roomOwner = !dirty && roomRole() === "owner";
  const roomWrite = !dirty && mayWrite(roomRole());
  const workspaceWrite = !dirty && mayWrite(workspaceRole());
  const active = s && ["ready", "busy"].includes(s.status);
  $("navigation").disabled = busy || pending;
  $("session-controls").disabled = busy || dirty || !$("room").value;
  $("workspace").disabled = dirty || !actor || Boolean(pendingHandoff);
  $("room").disabled = dirty || !actor || Boolean(pendingHandoff);
  $("create-workspace").disabled = dirty || !actor;
  $("refresh-scope").disabled = busy || pending || dirty;
  $("scope-role").textContent = dirty ? "Alan veya oda seçilmedi." : "Alan: " + roleLabel(workspaceRole()) + " · Oda: " + roleLabel(roomRole()) + " (son okunan yetkiler)";
  $("create-room").disabled = !workspaceWrite;
  $("template").disabled = !workspaceWrite;
  const workspaceReady = !busy && !pending && !dirty && Boolean(actor && $("workspace").value);
  $("catalog-load").disabled = !workspaceReady;
  $("catalog-template").disabled = !workspaceReady || !catalog.length;
  $("catalog-create").disabled = !workspaceReady || !workspaceWrite || !catalogChoice() || hasGameBatch(catalogChoice());
  $("recommend-input").disabled = !workspaceReady;
  $("catalog-recommend").disabled = !workspaceReady;
  const roomReady = workspaceReady && rooms.some(item => item.roomId === $("room").value);
  $("mcp-catalog-load").disabled = !roomReady;
  $("mcp-catalog-server").disabled = !roomReady || !mcpCatalogServers.length;
  $("mcp-catalog-input").disabled = !roomReady;
  $("mcp-catalog-recommend").disabled = !roomReady || !mcpChoice();
  const contextReady = !busy && !pending && !dirty && isPlatformOwner();
  $("context-observe").disabled = !contextReady || !contextAdapters.has($("context-adapter").value) || !$("context-environment").value.trim();
  $("context-reset").disabled = $("context-observe").disabled;
  $("context-controls").disabled = !contextReady;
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
  $("permissions").disabled = busy || !own || !roomWrite || Boolean(pendingPrompt && pendingPrompt.cancelState !== "idle") || handoffCancellationBusy();
  for (const id of ["audit", "grants", "mcp"]) $(id).disabled = busy || dirty || !$("room").value;
  $("adapters").disabled = busy || !isPlatformOwner();
  $("health").disabled = busy;
  for (const button of $("permission-list").querySelectorAll("button")) button.disabled = busy || dirty || !roomWrite || Boolean(pendingPrompt && pendingPrompt.cancelState !== "idle") || handoffCancellationBusy();
  for (const control of $("handoff-list").querySelectorAll("button, textarea")) control.disabled = busy || (pending && control.dataset.handoffActive!=="true") || control.dataset.handoffAllowed!=="true" || !currentHandoffIdentity(handoffContext());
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
    templateLabel(choice), templateDescription(choice),
    ...(hasGameBatch(choice) ? ["Bu alanda oyun geliştirme odalarınız zaten var. Odalar sayfasından açabilirsiniz."] : []),
    "Gerekli kaynak türleri (bu seçimde bağlı değil): " + (choice.requiredResources.map(resourceLabel).join(", ") || "tanımlı kaynak gereksinimi yok; bu, kaynakların bağlı olduğu anlamına gelmez"),
    "Bu şablon kaynakların varlığını denetlemez. Oda düzenini oluşturur; rol ve yetenekler öneridir, erişim izni değildir.",
    ...choice.rooms.map(room => {
      const [name, purpose, role] = templateRoomDetails(choice.templateId, room);
      return name + "\n" + purpose + "\nÖnerilen rol: " + role + "\nYetenek önerileri (doğrulanmadı): " + room.capabilityHints.map(capabilityLabel).join(", ");
    }),
  ].join("\n\n") : "Şablon seçilmedi.";
}
function clearCatalog() {
  catalog = [];
  fill("catalog-template", [], "versionId", templateLabel, "Önce kataloğu getirin");
  showCatalogDetail();
  $("catalog-load-status").textContent = "Henüz şablon kataloğu alınmadı.";
}
function requireCatalogScope() {
  if (pending || dirtyIdentity() ||
      !workspaces.some(item => item.workspaceId === $("workspace").value)) {
    throw new Error("Önce güncel kimliği ve çalışma alanını seçin.");
  }
}
async function loadCatalog(options = {}) {
  requireCatalogScope();
  clearCatalog();
  $("catalog-load-status").textContent = "Sürümlü hazır oda kataloğu okunuyor…";
  try {
    const data = await api("GET", "/api/room-templates", undefined, options);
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
    $("catalog-load-status").textContent = catalog.length
      ? catalog.length + " hazır şablon sürümü listelendi; bunlar henüz oluşturulmuş oda değildir."
      : "Katalog okundu; kullanılabilir hazır şablon yok.";
  } catch (error) {
    $("catalog-load-status").textContent = "Hazır oda kataloğu okunamadı; yeniden deneyin.";
    throw error;
  }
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
  $("mcp-catalog-load-status").textContent = "Henüz bağlı MCP sunucuları alınmadı.";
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
  $("mcp-catalog-load-status").textContent = "Seçili odanın bağlı MCP sunucuları okunuyor…";
  try {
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
    $("mcp-catalog-load-status").textContent = mcpCatalogServers.length
      ? mcpCatalogServers.length + " kayıtlı ve bağlı sunucu listelendi; araçlar çalıştırılmadı."
      : "Oda kataloğu okundu; şu anda bağlı kayıtlı MCP sunucusu yok.";
  } catch (error) {
    requirePanelStamp(stamp, revision, "mcp");
    $("mcp-catalog-load-status").textContent = "Bağlı MCP sunucuları okunamadı; yeniden deneyin.";
    throw error;
  }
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
    const data = await api("POST", roomPath() + "/mcp/servers/" + path(chosen.serverId) + "/room-template-recommendations", { ...readMcpDeclaration(), rulesetVersion: 2 });
    requirePanelStamp(stamp, revision, "mcp");
    if (data.source !== "mcp-tools-list-metadata" || data.rulesetVersion !== 2 || data.verified !== false ||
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
const contextTermsTr = new Map(Object.entries({
  frame:"Çerçeve",element:"Eleman",first_observed:"ilk kez gözlendi",no_longer_observed:"artık gözlenmedi",changed:"değişti",
  space:"koordinat alanı",width:"genişlik",height:"yükseklik",unit:"birim",origin:"başlangıç noktası",xAxis:"X ekseni",yAxis:"Y ekseni",scaleFactor:"ölçek",
  screenOffsetX:"ekran X ofseti",screenOffsetY:"ekran Y ofseti",role:"rol",frameId:"çerçeve",bounds:"konum/boyut",visible:"görünürlük",enabled:"etkinlik",
  windowActive:"pencere etkinliği",windowVisible:"pencere görünürlüğü",viewport_resized:"görünüm boyutu değişti",page_loaded:"sayfa yüklendi",
  document_updated:"belge güncellendi",accessibility_updated:"erişilebilirlik ağacı güncellendi",window_activated:"pencere etkinleşti",
  window_visibility_changed:"pencere görünürlüğü değişti",entity_moved:"nesne hareketi bildirildi",game_paused:"oyun durakladı",game_resumed:"oyun devam etti",collision_reported:"çarpışma bildirildi",
  not_observed:"eleman gözlenmedi",observation_bounded_or_unknown:"gözlem kapsamı sınırlı veya bilinmiyor",visibility_reported_hidden:"gizli olarak bildirildi",
  enabled_reported_false:"etkin değil olarak bildirildi",outside_frame:"çerçeve dışında",partly_outside_frame:"kısmen çerçeve dışında",inside_frame:"çerçeve içinde",
  zero_area:"sıfır alan",geometry_unavailable:"geometri bilinmiyor",visibility_unreported:"görünürlük bildirilmedi",window_reported_hidden:"pencere gizli olarak bildirildi",
  window_reported_inactive:"pencere etkin değil olarak bildirildi",reported:"bildirilen",derived:"türetilen",unknown:"bilinmiyor",
}));
function safeContextOutput(context, localized = false) {
  const term = value => localized ? contextTermsTr.get(value) || value : value;
  const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === [...keys].sort().join(",");
  const observation = context?.observation;
  if (!context || context.schemaVersion !== 1 || !exact(observation, ["observationId", "capturedAt"]) ||
      !boundedContextId(observation.observationId) || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(observation.observationId) ||
      (token && observation.observationId.toLowerCase().includes(token.toLowerCase())) ||
      typeof observation.capturedAt !== "string" || !Number.isFinite(Date.parse(observation.capturedAt)) ||
      new Date(observation.capturedAt).toISOString() !== observation.capturedAt ||
      !Number.isSafeInteger(context.sampleSequence) || context.sampleSequence < 1 ||
      (context.geometry !== undefined && (!Array.isArray(context.geometry) || context.geometry.length !== 0)) ||
      !Array.isArray(context.diagnoses) || context.diagnoses.length > 64) throw new Error("Geçersiz yapısal bağlam yanıtı.");
  const lines = [];
  lines.push("Gözlem kaydı: " + observation.observationId + " · " + observation.capturedAt + " · sıra " + context.sampleSequence + ". Bu yalnızca örnek referansıdır; bağımsız kanıt veya başarı doğrulaması değildir.");
  lines.push("Seçili öğe koordinatı/çerçevesi: bu yanıtta geometri yok; bilinmiyor.");
  if (context.delta === null) lines.push("İlk örnek: karşılaştırma tabanı oluşturuldu.");
  else {
    const delta = context.delta;
    if (!delta || !Array.isArray(delta.changes) || delta.changes.length > 1000 || !Array.isArray(delta.windowStateChanged)) throw new Error("Geçersiz yapısal fark.");
    lines.push("Yapısal farklar: " + delta.changes.length, "Kapsam: " + (delta.coverage === "adapter_reports_not_truncated" ? "adaptör kesilme bildirmedi" : "sınırlı veya bilinmiyor"));
    if (delta.outputTruncated === true) lines.push("Fark çıktısı sınırlandı.");
    if (delta.pageOriginChanged === true) lines.push("Sayfa kökeni değişti; eleman kimlikleri eşleştirilmedi.");
    if (delta.worldBoundaryChanged === true) lines.push("Oyun dünyası değişti veya kimliği belirsiz; nesne kimlikleri eşleştirilmedi.");
    if (delta.documentBoundaryChanged === true) lines.push("Belge değişti veya kimliği belirsiz; eleman kimlikleri eşleştirilmedi.");
    lines.push("Pencere durumu değişimleri: " + (delta.windowStateChanged.filter(field => ["windowActive","windowVisible"].includes(field)).map(term).join(", ") || "yok"));
    for (const item of delta.changes) {
      if (!item || !["frame","element"].includes(item.subject) || !boundedContextId(item.id) || !changeKinds.has(item.kind) || !Array.isArray(item.fields)) throw new Error("Geçersiz yapısal fark kaydı.");
      lines.push(term(item.subject) + " · " + item.id + " · " + term(item.kind) + " · " + item.fields.filter(field => changeFields.has(field)).map(term).join(", "));
    }
  }
  if (context.eventSummary !== undefined) {
    const e = context.eventSummary, kinds = new Set(["viewport_resized","page_loaded","document_updated","accessibility_updated","window_activated","window_visibility_changed","entity_moved","game_paused","game_resumed","collision_reported"]);
    if (!e || !["sample_only","unknown"].includes(e.coverage) || !Array.isArray(e.counts) || e.counts.length > 6 || !Number.isSafeInteger(context.sampleSequence) || context.sampleSequence < 1) throw new Error("Geçersiz olay özeti.");
    lines.push("Örnek sıra: " + context.sampleSequence + "; olay kapsamı: " + (e.coverage === "sample_only" ? "yalnız gözlem aralığı" : "bilinmiyor"));
    for (const row of e.counts) {
      if (!row || !kinds.has(row.kind) || !Number.isSafeInteger(row.count) || row.count < 1 || row.count > 256) throw new Error("Geçersiz olay sayısı.");
      lines.push("Olay · " + term(row.kind) + " · " + row.count);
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
      lines.push(term(finding.code) + " · " + term(finding.basis));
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
let handoffSnapshot = null, handoffScopeEpoch = 0, handoffReadRevision = 0, pendingHandoff = null;
// Per-page opaque attempt guards. Never store task text, provider results or
// identity credentials here, and never send a second execute after ambiguity.
const handoffAttempts = new Map();
const handoffUuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const handoffStopLabels = {end_turn:"Tur sona erdi",max_tokens:"Token sınırı",max_turn_requests:"İstek sınırı",refusal:"Sağlayıcı reddetti",cancelled:"Sağlayıcı iptali bildirdi"};
const handoffStates = {offered:"Kabul bekliyor",accepted:"Kabul edildi",completed:"Sonuç bildirildi",declined:"Reddedildi",withdrawn:"Geri çekildi",cancelled:"İptal edildi",unverified:"Doğrulanamadı"};
function clearHandoffs() {
  ++handoffReadRevision;
  handoffSnapshot = null;
  $("handoff-list").replaceChildren();
  $("handoff-status").textContent = "Görev listesi yüklenmedi.";
}
function handoffContext() {
  return { generation, epoch:handoffScopeEpoch, scope:scopeStamp(), sessionId:selected()?.sessionId, roomId:selected()?.roomId };
}
function currentHandoffIdentity(ctx) {
  const session=selected();
  return Boolean(ctx && ctx.generation===generation && ctx.epoch===handoffScopeEpoch && ctx.scope===scopeStamp() &&
    !dirtyIdentity() && session && session.sessionId===ctx.sessionId && session.roomId===ctx.roomId && ctx.roomId===$("room").value &&
    session.ownerUserId===actor && mayWrite(roomRole()));
}
function currentHandoffScope(sessionId,scope) {
  const session=selected();
  return currentHandoffIdentity({...handoffContext(),sessionId,scope}) && session.messagingEnabled===true && ["ready","busy"].includes(session.status);
}
const handoffEndpoint=ctx=>"/api/sessions/"+path(ctx.sessionId)+"/handoffs";
const taskEndpoint=(ctx,id)=>handoffEndpoint(ctx)+"/"+path(id);
const handoffActiveScope=ctx=>currentHandoffIdentity(ctx)&&currentHandoffScope(ctx.sessionId,ctx.scope);
const handoffAttempt=(ctx,id)=>{
  const found=handoffAttempts.get(id);
  return found?.generation===ctx.generation&&found.sessionId===ctx.sessionId&&found.roomId===ctx.roomId?found:null;
};
const handoffCancellationBusy=()=>[...handoffAttempts.values()].some(item=>item.generation===generation&&item.sessionId===selected()?.sessionId&&
  ["submitted","running"].includes(item.state)&&item.cancelState!=="idle");
function validHandoffTask(task,ctx) {
  const e=task?.execution;
  return Boolean(task&&handoffUuid(task.taskId)&&task.roomId===ctx.roomId&&typeof task.senderSessionId==="string"&&
    typeof task.recipientSessionId==="string"&&task.senderSessionId!==task.recipientSessionId&&
    (task.senderSessionId===ctx.sessionId||task.recipientSessionId===ctx.sessionId)&&typeof task.body==="string"&&
    task.body.length>0&&task.body.length<=4000&&Object.hasOwn(handoffStates,task.state)&&Number.isSafeInteger(task.expiresAt)&&
    (task.result===undefined||(task.state==="completed"&&typeof task.result==="string"&&task.result.length<=4000))&&
    (e===undefined||(e&&handoffUuid(e.clientRequestId)&&["running","completed","cancelled","unverified"].includes(e.status)&&
      (e.promptRunId===undefined||handoffUuid(e.promptRunId))&&(e.cancelRequested===undefined||typeof e.cancelRequested==="boolean")&&
      (e.stopReason===undefined||Object.hasOwn(handoffStopLabels,e.stopReason))&&(e.resultTruncated===undefined||e.resultTruncated===true)&&
      (e.status==="running"?task.state==="accepted":task.state===e.status)&&
      (e.status==="completed"||e.status==="cancelled"?handoffUuid(e.promptRunId)&&Object.hasOwn(handoffStopLabels,e.stopReason)&&
        (e.status==="cancelled")===(e.stopReason==="cancelled"):true))));
}
function sameTask(a,b) {
  return Boolean(a&&b&&a.taskId===b.taskId&&a.roomId===b.roomId&&a.senderSessionId===b.senderSessionId&&
    a.recipientSessionId===b.recipientSessionId&&a.body===b.body);
}
async function readHandoffList(ctx,options={signal:AbortSignal.timeout(15_000)}) {
  if(!handoffActiveScope(ctx))throw STALE;
  const {tasks}=await api("GET",handoffEndpoint(ctx),undefined,options);
  if(!handoffActiveScope(ctx))throw STALE;
  if(!Array.isArray(tasks)||tasks.length>256||tasks.some(task=>!validHandoffTask(task,ctx))||new Set(tasks.map(t=>t.taskId)).size!==tasks.length)
    throw new Error("Görev listesi doğrulanamadı.");
  return tasks;
}
function observeHandoffExecution(attempt,execution) {
  if(!execution||execution.clientRequestId!==attempt.requestId) {attempt.state="unknown";return false;}
  if(attempt.runId&&execution.promptRunId&&attempt.runId!==execution.promptRunId){attempt.state="unknown";return false;}
  if(handoffUuid(execution.promptRunId))attempt.runId=execution.promptRunId;
  attempt.state=execution.status==="running"&& !attempt.runId?"submitted":execution.status;
  attempt.stopReason=Object.hasOwn(handoffStopLabels,execution.stopReason)?execution.stopReason:null;
  if(execution.cancelRequested===true)attempt.cancelState="requested";
  return true;
}
function rememberHandoffAttempt(ctx,task,requestId) {
  if(handoffAttempts.has(task.taskId)||handoffAttempts.size>=256)return null;
  const attempt={generation:ctx.generation,sessionId:ctx.sessionId,roomId:ctx.roomId,taskId:task.taskId,requestId,
    state:"submitted",runId:null,stopReason:null,cancelState:"idle",notice:"",checking:false};
  handoffAttempts.set(task.taskId,attempt);return attempt;
}
function drawHandoffPanel() {
  $("handoff-list").replaceChildren();
  renderHandoffs($("handoff-list"),handoffSnapshot);
  controls();
}
function currentHandoffCard(ctx,task,snapshot) {
  return handoffActiveScope(ctx)&&handoffSnapshot===snapshot&&snapshot?.epoch===ctx.epoch&&
    snapshot.tasks.some(item=>sameTask(item,task));
}
function localHandoffLabel(attempt) {
  const status={submitted:"AI isteği gönderildi; etkin tur henüz doğrulanmadı.",running:"AI turu çalışıyor.",completed:"Sağlayıcı turu sona erdi; görev başarısı ayrıca değerlendirilir.",cancelled:"Sağlayıcı iptali bildirdi.",unverified:"AI sonucu doğrulanamadı; yeniden çalıştırmayın.",unknown:"AI sonucu bilinmiyor; yeniden çalıştırmayın."}[attempt.state]||"AI durumu bilinmiyor.";
  return status+(attempt.stopReason&&attempt.state!=="cancelled"?" · "+handoffStopLabels[attempt.stopReason]:"")+
    (attempt.cancelState==="requested"&&attempt.state!=="cancelled"?" · İptal istendi; iptal doğrulanmadı.":attempt.cancelState==="unknown"?" · İptal isteği doğrulanamadı.":"");
}
function handoffButton(row,label,enabled,handler,activeControl=false) {
  const button=document.createElement("button");button.type="button";button.textContent=label;button.disabled=!enabled||busy||(pending&&!activeControl);
  button.dataset.handoffAllowed=String(enabled);if(activeControl)button.dataset.handoffActive="true";
  button.addEventListener("click",handler);row.append(button);return button;
}
function permissionPanelForHandoff(ctx) {
  if(!handoffActiveScope(ctx)||$("permissions").disabled)return;
  $("settings").click();
  $("permissions").focus({preventScroll:true});$("permissions").scrollIntoView({block:"center"});
}
function renderHandoffAttemptControls(row,ctx,attempt,task,snapshot) {
  const info=document.createElement("p");info.className="handoff-run-status";info.setAttribute("role","status");
  info.textContent=localHandoffLabel(attempt)+(attempt.notice?" · "+attempt.notice:"");row.append(info);
  const owned=ctx.sessionId===attempt.sessionId&&currentHandoffIdentity(ctx);
  handoffButton(row,"AI durumunu sorgula",owned&&!attempt.checking&&attempt.cancelState!=="checking",()=>checkHandoffReceipt(ctx,attempt),true);
  if(task&&owned&&(!task.execution||task.execution.clientRequestId===attempt.requestId)&&["submitted","running","unknown"].includes(attempt.state)&&["idle","checking"].includes(attempt.cancelState)){
    handoffButton(row,"Görev iptalini iste",!attempt.checking&&attempt.cancelState==="idle"&&currentHandoffCard(ctx,task,snapshot),()=>cancelHandoff(ctx,task,snapshot,attempt),true);
  }
  if(task&&owned&&["submitted","running"].includes(attempt.state)&&attempt.cancelState==="idle") {
    handoffButton(row,"Bekleyen izinler",handoffActiveScope(ctx),()=>permissionPanelForHandoff(ctx),true);
  }
}
function renderHandoffs(target,snapshot) {
  const ctx=handoffContext();if(!currentHandoffIdentity(ctx))return;
  const tasks=snapshot?.epoch===ctx.epoch&&snapshot.sessionId===ctx.sessionId&&snapshot.scope===ctx.scope&&handoffActiveScope(ctx)?snapshot.tasks:[];
  const seen=new Set();
  for(const task of tasks){
    seen.add(task.taskId);
    const row=document.createElement("li");row.className="handoff-row";
    const description=document.createElement("p");description.textContent=handoffStates[task.state]+" · "+task.body;row.append(description);
    const received=task.recipientSessionId===ctx.sessionId;
    const attempt=received?handoffAttempt(ctx,task.taskId):null;
    const matched=!attempt||(task.execution?.clientRequestId===attempt.requestId&&(!attempt.runId||task.execution.promptRunId===attempt.runId));
    if(task.result&&matched){const result=document.createElement("p");result.textContent="Sonuç: "+task.result+(task.execution?.resultTruncated?" (kısaltıldı)":"");row.append(result);}
    if(task.result&&!matched){const notice=document.createElement("p");notice.textContent="Bu istekle eşleşen sonuç doğrulanamadı.";row.append(notice);}
    if(attempt)renderHandoffAttemptControls(row,ctx,attempt,task,snapshot);
    else if(task.execution){
      const e=task.execution,display={state:e.status,stopReason:e.stopReason,cancelState:e.cancelRequested?"requested":"idle"};
      const execution=document.createElement("p");execution.textContent=localHandoffLabel(display);row.append(execution);
      if(received&&handoffUuid(e.clientRequestId)){
        const take=()=>{if(!currentHandoffCard(ctx,task,snapshot)||busy||pending)return null;
          const rec=rememberHandoffAttempt(ctx,task,e.clientRequestId);if(rec)observeHandoffExecution(rec,e);return rec;};
        handoffButton(row,"AI durumunu sorgula",handoffAttempts.size<256,()=>{const rec=take();if(rec)void checkHandoffReceipt(ctx,rec);});
        if(e.status==="running"&&!e.cancelRequested&&handoffUuid(e.promptRunId))handoffButton(row,"Görev iptalini iste",handoffAttempts.size<256,()=>{const rec=take();if(rec)void cancelHandoff(ctx,task,snapshot,rec);});
      }
    }
    const buttons=[];let resultInput;
    if(received&&task.state==="offered")buttons.push(["accept","Görevi kabul et"],["decline","Görevi reddet"]);
    if(received&&task.state==="accepted"&&!task.execution&&!attempt){
      handoffButton(row,"AI ile çalıştır",selected()?.status==="ready"&&handoffAttempts.size<256,()=>startHandoff(ctx,task,snapshot));
      resultInput=document.createElement("textarea");resultInput.maxLength=4000;resultInput.rows=2;resultInput.disabled=busy||pending;resultInput.dataset.handoffAllowed="true";
      const label=document.createElement("label");label.textContent="Görev sonucu";label.append(resultInput);row.append(label);buttons.push(["complete","Sonucu bildir"]);
    }
    if(!received&&["offered","accepted"].includes(task.state)&&!task.execution)buttons.push(["withdraw","Görevi geri çek"]);
    for(const [decision,label] of buttons)handoffButton(row,label,true,()=>run(async()=>{
      if(!currentHandoffCard(ctx,task,snapshot))throw new Error("Görev kapsamı değişti.");
      const body=decision==="complete"?{decision,result:resultInput.value.trim()}:{decision};if(decision==="complete"&&!body.result)throw new Error("Görev sonucunu girin.");
      const options={signal:AbortSignal.timeout(15_000)};
      try{const {task:updated}=await api("POST",taskEndpoint(ctx,task.taskId)+"/decision",body,options);
        const expected={accept:"accepted",decline:"declined",complete:"completed",withdraw:"withdrawn"}[decision];
        if(!currentHandoffIdentity(ctx)||!validHandoffTask(updated,ctx)||!sameTask(updated,task)||updated.state!==expected)throw new Error("Sonuç doğrulanamadı.");
        await loadHandoffs(options);
        if(!handoffSnapshot?.tasks.some(item=>item.taskId===task.taskId&&item.state===expected))throw new Error("Güncel görev durumu doğrulanamadı.");
      }catch{if(currentHandoffIdentity(ctx))clearHandoffs();throw new Error("Görev işlemi doğrulanamadı. Tekrarlamadan önce listeyi yenileyin.");}
    },"Görev durumu doğrulandı."));
    target.append(row);
  }
  // A local ambiguous attempt may outlive a list entry (or active consent).
  // Only display generic receipt status, never its old body or result.
  for(const attempt of handoffAttempts.values())if(handoffAttempt(ctx,attempt.taskId)===attempt&&!seen.has(attempt.taskId)){
    const row=document.createElement("li");row.className="handoff-row";const p=document.createElement("p");p.textContent="Önceki AI isteği · yalnız durum kaydı";row.append(p);
    renderHandoffAttemptControls(row,ctx,attempt,null,null);target.append(row);
  }
}
async function loadHandoffs(options={signal:AbortSignal.timeout(15_000)}) {
  const ctx=handoffContext();if(!handoffActiveScope(ctx))throw new Error("AI oturumu ve mesajlaşma onayını kontrol edin.");
  clearHandoffs();const read=handoffReadRevision;
  const tasks=await readHandoffList(ctx,options);
  if(read!==handoffReadRevision||!handoffActiveScope(ctx))throw STALE;
  for(const task of tasks){const attempt=handoffAttempt(ctx,task.taskId);if(attempt&&task.execution)observeHandoffExecution(attempt,task.execution);}
  handoffSnapshot={...ctx,tasks,endpoint:handoffEndpoint(ctx)};
  $("handoff-status").textContent=tasks.length?tasks.length+" görev.":"Bu oturumda görev yok.";
  drawHandoffPanel();
}
async function readHandoffReceipt(ctx,attempt,checkVersion) {
  if(!currentHandoffIdentity(ctx)||handoffAttempt(ctx,attempt.taskId)!==attempt)throw STALE;
  const {execution}=await api("GET",taskEndpoint(ctx,attempt.taskId)+"/execution",undefined,{signal:AbortSignal.timeout(15_000)});
  if(!currentHandoffIdentity(ctx)||handoffAttempt(ctx,attempt.taskId)!==attempt||attempt.checkVersion!==checkVersion)throw STALE;
  if(!execution||execution.taskId!==attempt.taskId||execution.clientRequestId!==attempt.requestId||
      !["running","completed","cancelled","unverified"].includes(execution.status)||typeof execution.cancelRequested!=="boolean"||
      (execution.promptRunId!==undefined&&!handoffUuid(execution.promptRunId))||
      (execution.stopReason!==undefined&&!Object.hasOwn(handoffStopLabels,execution.stopReason))||
      (attempt.runId&&execution.promptRunId&&attempt.runId!==execution.promptRunId)||
      (["completed","cancelled"].includes(execution.status)&&(!handoffUuid(execution.promptRunId)||
        !Object.hasOwn(handoffStopLabels,execution.stopReason)||(execution.status==="cancelled")!==(execution.stopReason==="cancelled"))))throw Error("Makbuz doğrulanamadı.");
  return observeHandoffExecution(attempt,execution);
}
async function checkHandoffReceipt(ctx,attempt,force=false) {
  if(!currentHandoffIdentity(ctx)||handoffAttempt(ctx,attempt.taskId)!==attempt||(!force&&(attempt.checking||busy||attempt.cancelState==="checking")))return;
  const checkVersion=(attempt.checkVersion||0)+1;attempt.checkVersion=checkVersion;
  attempt.checking=true;attempt.notice="Durum okunuyor…";drawHandoffPanel();
  let listProof=false,receiptProof=false;
  try{
    if(handoffActiveScope(ctx)){try{await loadHandoffs();listProof=Boolean(handoffSnapshot?.tasks.some(task=>task.taskId===attempt.taskId&&task.execution?.clientRequestId===attempt.requestId));}catch{}}
    if(currentHandoffIdentity(ctx)&&attempt.checkVersion===checkVersion){try{receiptProof=await readHandoffReceipt(ctx,attempt,checkVersion);}catch{}}
  }finally{
    if(attempt.checkVersion!==checkVersion)return;
    attempt.checking=false;if(!currentHandoffIdentity(ctx))return;
    if(!listProof&&!receiptProof){attempt.state="unknown";attempt.notice="Yetkili güncel kayıt bulunamadı; yeniden çalıştırmayın.";}
    else attempt.notice="Durum salt okunur kayıttan kontrol edildi.";
    drawHandoffPanel();
  }
}
async function startHandoff(ctx,task,snapshot) {
  const can=()=>currentHandoffCard(ctx,task,snapshot)&&task.recipientSessionId===ctx.sessionId&&task.state==="accepted"&&!task.execution&&
    !handoffAttempts.has(task.taskId)&&handoffAttempts.size<256&&!busy&&!pending&&selected()?.status==="ready";
  if(!can())return;
  if(!window.confirm("Bu kabul edilmiş görev, seçili kendi AI oturumunuza aynen gönderilsin mi?\n\n"+task.body+"\n\nİzin isteklerini ayrıca siz değerlendirirsiniz."))return;
  if(!can())return;
  const requestId=crypto.randomUUID(),attempt=rememberHandoffAttempt(ctx,task,requestId);if(!attempt)return;
  const controller=new AbortController();pendingHandoff=attempt;attempt.controller=controller;pending=true;$("permission-list").replaceChildren();drawHandoffPanel();
  let responseMatched=false;
  try{
    const response=await api("POST",taskEndpoint(ctx,task.taskId)+"/execute",{expectedBody:task.body,clientRequestId:requestId},
      {signal:AbortSignal.any([controller.signal,AbortSignal.timeout(11*60_000)])});
    if(!currentHandoffIdentity(ctx)||pendingHandoff!==attempt)return;
    responseMatched=Boolean(typeof response?.started==="boolean"&&validHandoffTask(response.task,ctx)&&sameTask(response.task,task)&&response.task.execution?.clientRequestId===requestId);
  }catch{}finally{
    // Never show a provider response directly, and never dispatch a retry.
    if(pendingHandoff===attempt&&currentHandoffIdentity(ctx)){
      attempt.state="unknown";
      attempt.notice=responseMatched?"Güncel görev kaydı kontrol ediliyor…":"İstek yanıtı doğrulanamadı; yeniden çalıştırmayın.";
      // Completion can arrive while a manual permission response is still in
      // flight. It must still read back the terminal task under this scope.
      await checkHandoffReceipt(ctx,attempt,true);
      if(pendingHandoff===attempt&&currentHandoffIdentity(ctx)){
        // Refresh only this exact room/session. A scope change during the read
        // cannot repopulate a different identity's or room's control list.
        try{const {sessions:records}=await api("GET","/api/rooms/"+path(ctx.roomId)+"/sessions",undefined,{signal:AbortSignal.timeout(15_000)});
          if(currentHandoffIdentity(ctx)&&Array.isArray(records)&&records.every(item=>item.roomId===ctx.roomId&&typeof item.sessionId==="string")){
            sessions=records;fill("session",sessions,"sessionId",s=>s.label+" · "+s.provider+" · "+s.status,"Oturum yok");
            if(sessions.some(s=>s.sessionId===ctx.sessionId))$("session").value=ctx.sessionId;syncRecipients();
            if(!handoffActiveScope(ctx))clearHandoffs();
          }
        }catch{}
        $("permission-list").replaceChildren();
      }
    }
    if(pendingHandoff===attempt){pendingHandoff=null;pending=false;if(currentHandoffIdentity(ctx))drawHandoffPanel();else controls();}
    delete attempt.controller;
  }
}
async function cancelHandoff(ctx,task,snapshot,attempt) {
  if(!currentHandoffCard(ctx,task,snapshot)||task.recipientSessionId!==ctx.sessionId||handoffAttempt(ctx,task.taskId)!==attempt||
      attempt.cancelState!=="idle"||attempt.checking||busy||pendingPrompt)return;
  const current=()=>handoffActiveScope(ctx)&&handoffAttempt(ctx,task.taskId)===attempt&&["submitted","running","unknown"].includes(attempt.state);
  attempt.cancelState="checking";attempt.notice="Etkin görev turu doğrulanıyor…";drawHandoffPanel();
  let dispatched=false;
  try{
    const list=await readHandoffList(ctx),fresh=list.find(item=>sameTask(item,task));
    if(!current())return;
    if(fresh?.execution?.status!=="running"||fresh.execution.clientRequestId!==attempt.requestId||!handoffUuid(fresh.execution.promptRunId)||
        (attempt.runId&&attempt.runId!==fresh.execution.promptRunId))throw Error("Henüz eşleşmedi.");
    const runId=fresh.execution.promptRunId;attempt.runId=runId;
    const {activePrompt}=await api("GET","/api/acp/sessions/"+path(ctx.sessionId)+"/active-prompt",undefined,{signal:AbortSignal.timeout(15_000)});
    if(!current())return;
    if(activePrompt?.promptRunId!==runId||activePrompt.clientRequestId!==attempt.requestId)throw Error("Henüz eşleşmedi.");
    if(activePrompt.cancelRequested===true||fresh.execution.cancelRequested===true){attempt.cancelState="requested";attempt.notice="İptal zaten istendi; sonucu bekliyoruz.";return;}
    dispatched=true;attempt.cancelState="sent";
    const result=await api("POST",taskEndpoint(ctx,task.taskId)+"/cancel-execution",{}, {signal:AbortSignal.timeout(15_000)});
    if(!current())return;
    if(result?.taskId!==task.taskId||result.promptRunId!==runId||result.cancelRequested!==true||result.verifiedCancelled!==false)throw Error("İptal yanıtı doğrulanamadı.");
    attempt.cancelState="requested";attempt.notice="İptal isteği gönderildi; sağlayıcı sonucu henüz doğrulanmadı.";$("permission-list").replaceChildren();
  }catch{if(current()){attempt.cancelState=dispatched?"unknown":"idle";attempt.notice=dispatched?"İptal yanıtı doğrulanamadı; tekrar göndermeyin, durumu sorgulayın.":"Eşleşen etkin görev henüz doğrulanamadı; iptal gönderilmedi.";}}
  finally{if(current()){if(attempt.cancelState==="checking")attempt.cancelState="idle";drawHandoffPanel();}}
}
function clearPrivate() {
  ++handoffScopeEpoch;
  if(pendingHandoff){pendingHandoff.state="unknown";pendingHandoff.controller?.abort();pendingHandoff=null;pending=false;}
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
async function loadSessions(preferred = $("session").value, options = {}) {
  sessions = [];
  sessionsLoadState = $("room").value ? "loading" : "idle";
  fill("session", [], "sessionId", s => s.label, sessionsLoadState === "loading" ? "Oturumlar yükleniyor…" : "Oturum yok");
  syncRecipients();
  try {
    sessions = $("room").value ? (await api("GET", roomPath() + "/sessions", undefined, options)).sessions : [];
    sessionsLoadState = $("room").value ? "ready" : "idle";
  } catch (error) {
    sessionsLoadState = "failed";
    fill("session", [], "sessionId", s => s.label, "Oturum bilgisi alınamadı; Yenileyin");
    throw error;
  }
  fill("session", sessions, "sessionId", s => s.label + " · " + s.provider + " · " + s.status, "Oturum yok");
  if (preferred && sessions.some(s => s.sessionId === preferred)) $("session").value = preferred;
  syncRecipients();
}
async function loadRooms(preferred, preferredSession, options = {}) {
  clearScopePanels(); sessions = []; sessionsLoadState = "idle"; rooms = [];
  fill("room", [], "roomId", r => r.name, "Oda yok");
  fill("session", [], "sessionId", s => s.label, "Oturum yok");
  syncRecipients();
  rooms = $("workspace").value ? (await api("GET", workspacePath() + "/rooms", undefined, options)).rooms : [];
  fill("room", rooms, "roomId", r => r.name, "Oda yok");
  if (preferred && rooms.some(r => r.roomId === preferred)) $("room").value = preferred;
  await loadSessions(preferredSession, options);
}
async function loadWorkspaces(preferred, preferredRoom, preferredSession, options = {}) {
  workspaces = (await api("GET", "/api/workspaces", undefined, options)).workspaces;
  fill("workspace", workspaces, "workspaceId", w => w.name, "Çalışma alanı yok");
  if (preferred && workspaces.some(w => w.workspaceId === preferred)) $("workspace").value = preferred;
  await loadRooms(preferredRoom, preferredSession, options);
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
// A local user explicitly pastes the doctor CLI's canonical metadata-only
// JSON. This UI never reads PATH/files, invokes a process, sends a request,
// persists the input, or treats candidate presence as authentication.
function clearProviderDoctorReport(){
  const input=$("provider-doctor-report"),list=$("provider-doctor-results"),feedback=$("provider-doctor-status");
  if(!input||!list||!feedback)return;
  input.value="";list.replaceChildren();feedback.textContent="Henüz rapor alınmadı.";
}
function setupProviderDoctorReport(){
  const input=$("provider-doctor-report"),list=$("provider-doctor-results"),feedback=$("provider-doctor-status");
  if(!input||!list||!feedback)return;
  const profiles=[["codex","codex-acp","Codex"],["claude","claude-agent-acp","Claude"],["gemini","gemini","Gemini"],["antigravity","agy","Antigravity"]];
  const messages={
    candidate_present:"Komut adayı bulundu; başlatma ve giriş doğrulanmadı.",
    ambiguous:"Birden fazla/çelişkili aday; doğru komutu terminalde kontrol edin.",
    indeterminate:"Kontrol sınırlı; komutun yokluğu doğrulanmadı.",
    invalid_candidate:"Uygun olmayan aday; kurulum/dosya çalıştırma iznini kontrol edin.",
    not_found:"İncelenen PATH'te aday yok; kendi sağlayıcınızın kurulumunu kontrol edin."
  };
  const exact=(v,keys)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===keys;
  function readReport(raw){
    if(typeof raw!=="string"||raw.length>4096)throw Error("report");
    const trimmed=raw.trim(),data=JSON.parse(trimmed);
    // The actual CLI prints JSON.stringify once. Enforcing that exact form
    // rejects duplicate decoded keys and arbitrary encoded/pretty inputs.
    if(JSON.stringify(data)!==trimmed||
      !exact(data,"acpReadinessChecked,authenticationChecked,launchChecked,results,source,verified")||
      data.source!=="explicit-local-path-metadata"||data.verified!==false||data.launchChecked!==false||
      data.authenticationChecked!==false||data.acpReadinessChecked!==false||
      !Array.isArray(data.results)||data.results.length!==profiles.length)throw Error("report");
    return data.results.map((row,i)=>{
      const [id,basename,name]=profiles[i];
      if(!exact(row,"basename,candidates,invalidCandidateSeen,providerId,searchLimited,status")||
        row.providerId!==id||row.basename!==basename||!["none","one","multiple"].includes(row.candidates)||
        typeof row.invalidCandidateSeen!=="boolean"||typeof row.searchLimited!=="boolean")throw Error("report");
      const expected=row.candidates==="multiple"||(row.candidates==="one"&&row.invalidCandidateSeen)?"ambiguous":
        row.searchLimited?"indeterminate":row.candidates==="one"?"candidate_present":row.invalidCandidateSeen?"invalid_candidate":"not_found";
      if(row.status!==expected)throw Error("report");
      return name+" · "+messages[expected];
    });
  }
  $("provider-doctor-select")?.addEventListener("click",async()=>{
    const command=$("provider-doctor-command");
    try{
      if(!navigator.clipboard?.writeText)throw Error("clipboard-unavailable");
      await navigator.clipboard.writeText(command.value);
      feedback.textContent="Komut panoya kopyalandı. UAP klasöründeki terminalde çalıştırın; sağlayıcı hesabı veya anahtar gerekmez.";
    }catch{
      command.focus();command.select();
      feedback.textContent="Panoya kopyalanamadı. Komut seçildi; Ctrl+C ile kopyalayıp UAP klasöründeki terminalde çalıştırın.";
    }
  });
  $("provider-doctor-clear")?.addEventListener("click",clearProviderDoctorReport);
  input.addEventListener("input",()=>{list.replaceChildren();feedback.textContent="Rapor henüz incelenmedi.";});
  $("provider-doctor-check")?.addEventListener("click",()=>{
    const raw=input.value;input.value="";list.replaceChildren();
    try{
      const rows=readReport(raw);
      for(const text of rows){const li=document.createElement("li");li.textContent=text;list.append(li);}
      feedback.textContent="Rapor biçimi doğrulandı. Bu kullanıcının yerelde ürettiğini belirttiği aday metadata'sıdır; hesap, sürüm veya çalışabilirlik doğrulanmadı.";
    }catch{feedback.textContent="Rapor biçimi doğrulanamadı; giriş temizlendi. Yalnız komutun tek satırlık JSON çıktısını kullanın.";}
  });
  $("provider-doctor-ui")?.addEventListener("toggle",event=>{if(!event.currentTarget.open)clearProviderDoctorReport();});
}
setupProviderDoctorReport();

function resetWorkRecordPreference() {
  workRecordKnown = false; workRecordLoading = false;
  $("work-record-enabled").checked = false;
  $("work-record-enabled").indeterminate = false;
  $("work-record-status").textContent = "Önce yerel platform sahibi olarak bağlanın.";
}
async function refreshWorkRecordPreference() {
  if (dirtyIdentity() || !isPlatformOwner() || workRecordLoading) return;
  const started = generation;
  workRecordKnown = false; workRecordLoading = true;
  $("work-record-enabled").indeterminate = true;
  $("work-record-status").textContent = "Tercih okunuyor…";
  controls();
  try {
    const result = await api("GET", "/api/settings/work-record-instruction", undefined, {signal: AbortSignal.timeout(10000)});
    if (typeof result?.enabled !== "boolean" || Object.keys(result).length !== 1) throw new Error();
    $("work-record-enabled").checked = result.enabled;
    $("work-record-enabled").indeterminate = false;
    workRecordKnown = true;
    $("work-record-status").textContent = result.enabled ? "Açık · Sonraki ACP görevlerinde geçerli." : "Kapalı · Otomatik not talimatı gönderilmez.";
  } catch {
    if (started === generation) $("work-record-status").textContent = "Tercih okunamadı. Yeniden oku ile kontrol edin.";
  } finally {
    if (started === generation) { workRecordLoading = false; controls(); }
  }
}
on("work-record-refresh", refreshWorkRecordPreference);
$("work-record-enabled").addEventListener("change", async () => {
  if (dirtyIdentity() || !isPlatformOwner() || !workRecordKnown || workRecordLoading || busy || pending) return;
  const started = generation, enabled = $("work-record-enabled").checked;
  workRecordKnown = false; workRecordLoading = true;
  $("work-record-enabled").indeterminate = true;
  $("work-record-status").textContent = "Tercih kaydediliyor…"; controls();
  try {
    const result = await api("PUT", "/api/settings/work-record-instruction", { enabled }, {signal: AbortSignal.timeout(10000)});
    const readback = await api("GET", "/api/settings/work-record-instruction", undefined, {signal: AbortSignal.timeout(10000)});
    if (result?.enabled !== enabled || Object.keys(result).length !== 1 ||
        readback?.enabled !== enabled || Object.keys(readback).length !== 1) throw new Error();
    $("work-record-enabled").checked = readback.enabled;
    $("work-record-enabled").indeterminate = false;
    workRecordKnown = true;
    $("work-record-status").textContent = enabled ? "Açık · Tercih kaydedildi ve doğrulandı." :
      "Kapalı · Sonraki istemde otomatik kayıt durdurulur; mevcut notlar korunur.";
  } catch {
    if (started === generation) {
      $("work-record-enabled").indeterminate = true;
      $("work-record-status").textContent = "Tercihin açık mı kapalı mı olduğu doğrulanamadı. Tekrar yazılmadı; yeniden okuyun.";
    }
  } finally {
    if (started === generation) { workRecordLoading = false; controls(); }
  }
});

function resetIdentity() {
  resetWorkRecordPreference();
  clearProviderDoctorReport();
  ++generation;
  actor = ""; token = ""; $("token").value = "";
  busy = false; pending = false;
  clearPrivate(); handoffAttempts.clear(); clearCatalog(); clearRecommendation(); clearScopePanels(); workspaces = []; rooms = []; sessions = []; sessionsLoadState = "idle";
  fill("workspace", [], "workspaceId", w => w.name, "Alan yok");
  fill("room", [], "roomId", r => r.name, "Oda yok");
  fill("session", [], "sessionId", s => s.label, "Oturum yok");
  $("workspace-name").value = ""; $("room-name").value = ""; $("session-label").value = "";
  syncRecipients(); controls();
}
on("connect", async () => {
  if (busy || pending) return;
  // The native button becomes disabled while connecting (and remains so for
  // a connected Bearer identity). Keep keyboard focus on a stable heading
  // until the result, without stealing focus from a user who navigates away.
  const focusHeading = $("identity-title");
  const restoreFocus = !$("console-panel").hidden && document.activeElement === $("connect");
  if (restoreFocus) focusHeading.focus({preventScroll:true});
  const chosenMode = mode();
  let input = chosenMode === "bearer" ? $("token").value : $("actor").value.trim();
  resetIdentity();
  const connectionGeneration = generation;
  await run(async () => {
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
      if (isPlatformOwner()) void refreshWorkRecordPreference();
    } catch (error) {
      if (started === generation) {
        resetIdentity();
        const detail = error instanceof Error && error.message.includes("Development identity mode is disabled.")
          ? "Sunucu güvensiz geliştirme kimliğini kapatmış. Yerel Bearer anahtarı kullanın veya yalnızca yalıtılmış geliştirme ortamında bu modu açın."
          : error instanceof Error && error.message.trim()
            ? error.message
            : "Sunucudan okunabilir bir hata açıklaması alınamadı.";
        status("Bağlantı kurulamadı: " + detail, true);
      }
      throw error;
    }
  }, "Çalışma alanları yüklendi.");
  if (restoreFocus && connectionGeneration === generation && !$("console-panel").hidden &&
      document.activeElement === focusHeading && !$("disconnect").disabled) {
    $("disconnect").focus();
  }
});
function disconnectIdentity(message) { resetIdentity(); status(message); }
on("disconnect", () => {
  const restoreFocus = !$("console-panel").hidden && document.activeElement === $("disconnect");
  disconnectIdentity("Bağlantı kesildi. Kimlik ve önceki sonuçlar temizlendi.");
  if (restoreFocus && !$("console-panel").hidden) $("connect").focus();
});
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
  await loadWorkspaces(ws,room,session,{signal:AbortSignal.timeout(15_000)});
  scopeRefreshRevision++;
}, "Alan, oda, oturum ve yetkiler yenilendi."));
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
  if (hasGameBatch(choice)) throw new Error("Oyun geliştirme odaları zaten oluşturuldu.");
  // The API scopes receipts to actor and workspace. A lost response and a
  // second tab therefore retry the same explicit game-template action.
  const body = choice.versionId === "game-development@1" ? { idempotencyKey: "dashboard.game-development.v1" } : {};
  const data = await api("POST", workspacePath() + "/room-templates/" + path(choice.versionId) + "/instantiate", body);
  clearPrivate(); await loadRooms(data.rooms[0]?.roomId); showCatalogDetail(); output(data);
}, "Seçili sürümün hazır odaları oluşturuldu; izin verilmedi."));
$("recommend-input").addEventListener("input", clearRecommendationResult);
on("catalog-recommend", () => run(showRecommendations, "Oda önerileri hazır."));
on("mcp-catalog-load", () => run(loadMcpCatalog, "Bağlı MCP sunucuları listelendi."));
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
  const source=selected(), desired=!source.messagingEnabled, scope=scopeStamp();
  const options={signal:AbortSignal.timeout(15_000)};
  clearHandoffs();
  try {
    const data=await api("PATCH", "/api/sessions/"+path(source.sessionId)+"/messaging", {enabled:desired}, options);
    if(data.session?.sessionId!==source.sessionId||data.session.messagingEnabled!==desired||scope!==scopeStamp())
      throw new Error("Onay yanıtı doğrulanamadı.");
    await loadSessions(source.sessionId,options);
    if(selected()?.sessionId!==source.sessionId||selected()?.messagingEnabled!==desired||scope!==scopeStamp())
      throw new Error("Güncel onay doğrulanamadı.");
    output(data);
  } catch {
    clearHandoffs();
    throw new Error("Mesajlaşma onayı doğrulanamadı. Yenile ile kontrol edin; kapatma başarısızsa açıkça tekrar kapatın.");
  }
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
  } catch (error) {
    if (started === generation && error !== STALE) {
      const resultUnverified = error instanceof TypeError || error instanceof SyntaxError || error?.name === "AbortError";
      $("prompt-status").textContent = resultUnverified
        ? "İstem yanıtı alınamadı; sağlayıcı işlemi tamamlamış olabilir, sonuç doğrulanmadı. Oturumları yenileyin; kontrol etmeden aynı istemi tekrar göndermeyin."
        : "İstem başarısız: " + error.message;
    }
  }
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
  const scopedSession = $("session").value, scopedGeneration = generation, ctx=handoffContext(), taskAttempt=pendingHandoff;
  const permissionPath = acpPath() + "/permissions";
  const scopeCurrent=()=>scopedGeneration===generation&&scopedSession===$("session").value&&!dirtyIdentity()&&mayWrite(roomRole())&&
    (!taskAttempt||(pendingHandoff===taskAttempt&&handoffActiveScope(ctx)&&taskAttempt.cancelState==="idle"));
  const list = $("permission-list"); list.replaceChildren();
  const exactHandoffPrompt=async()=>{
    if(!scopeCurrent())return false;
    if(!taskAttempt)return true;
    const {activePrompt}=await api("GET","/api/acp/sessions/"+path(scopedSession)+"/active-prompt",undefined,{signal:AbortSignal.timeout(15_000)});
    if(!scopeCurrent())return false;
    if(activePrompt?.clientRequestId!==taskAttempt.requestId||!handoffUuid(activePrompt.promptRunId)||
        (taskAttempt.runId&&taskAttempt.runId!==activePrompt.promptRunId)||activePrompt.cancelRequested===true)return false;
    taskAttempt.runId=activePrompt.promptRunId;return true;
  };
  if(!await exactHandoffPrompt()){if(scopeCurrent())list.textContent="Bu görevin etkin AI turu henüz doğrulanamadı.";return;}
  const { requests } = await api("GET", permissionPath);
  if(!scopeCurrent())return;
  if (!requests.length) { list.textContent = "Bekleyen izin yok."; return; }
  for (const request of requests) {
    const card = document.createElement("div"); card.className = "permission";
    const detail = document.createElement("pre"); detail.textContent = JSON.stringify(request.toolCall, null, 2);
    card.append(detail);
    for (const option of [...request.options.filter(o => ["allow_once", "reject_once"].includes(o.kind)), { optionId: null, name: "İptal" }]) {
      const button = document.createElement("button"); button.type = "button"; button.textContent = option.name;
      button.addEventListener("click", () => run(async () => {
        if (!await exactHandoffPrompt() || !scopeCurrent()) throw new Error("İzin isteğinin kapsamı değişti.");
        await api("POST", permissionPath + "/" + path(request.permissionId), { optionId: option.optionId });
        await permissions();
      }));
      card.append(button);
    }
    list.append(card);
  }
}
on("permissions", () => run(permissions));
async function readDiagnostic(endpoint, label) {
  const target = $("output");
  target.textContent = label + " okunuyor… Önceki JSON temizlendi.";
  try {
    const reply = await api("GET", endpoint);
    output(reply);
  } catch {
    target.textContent = label + " yanıtı alınamadı. Önceki JSON temizlendi.";
    throw new Error(label + " okunamadı.");
  }
}
on("health", () => run(() => readDiagnostic("/api/health", "API durumu"), "API durumu yanıtı alındı; JSON son API yanıtıdır."));
on("adapters", () => run(() => readDiagnostic("/api/adapters", "Ortam adaptörleri"), "Ortam adaptörleri yanıtı alındı; JSON son API yanıtıdır."));
for (const [id, endpoint] of [["audit", "/audit"], ["grants", "/grants"], ["mcp", "/mcp/servers"]]) {
  const labels = {audit:"Oda denetim kayıtları",grants:"Oda izinleri",mcp:"MCP sunucuları"};
  on(id, () => run(() => readDiagnostic(roomPath() + endpoint, labels[id]), labels[id] + " yanıtı alındı; JSON son API yanıtıdır."));
}
controls();

// Keep the original controller as the sole authority for identity and actions.
if (typeof document.querySelector === "function" && document.body && $("astra")) {
  const make = (tag, cls, ...content) => {
    const el = document.createElement(tag);
    el.className = cls;
    el.append(...content);
    return el;
  };
  const box = (cls, ...parts) => make("div", cls, ...parts);
  // Original UAP paths on a 24-unit grid. Only internal names reach this map.
  const paths = {
    chat: "M5 4h14q3 0 3 3v9q0 3-3 3h-8l-5 4v-4H5q-3 0-3-3V7q0-3 3-3Z",
    home: "M2 11 12 2l10 9m-3-2v12h-5v-7h-4v7H5V9",
    rooms: "m2 8 10-6 10 6-10 5zM2 12l10 5 10-5M2 16l10 6 10-6",
    settings:
      "M10 2h4l1 3 2 1 3-.5 2 4-2 2v2l2 2-2 4-3-.5-2 1-1 3h-4l-1-3-2-1-3 .5-2-4 2-2v-2l-2-2 2-4L7 6l2-1z M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
    bot: "M12 3v4M9 3h6M5 7h14q2 0 2 3v8q0 2-2 2H5q-2 0-2-2v-8q0-3 2-3M1 12v4m22-4v4M8 12v2m8-2v2m-6 3h4",
    users: "M14 21H2v-3q0-5 6-5t6 5zM12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M16 3q7 4 0 8m1 3q5 0 5 6h-5",
    screen: "M2 4h20v13H2zM12 17v4m-5 0h10",
    shield: "M12 2l9 3v6q0 7-9 11-9-4-9-11V5zM8 12l3 3 5-6",
    task: "M20 11v10H3V4h12M8 11l4 4L22 3",
    bolt: "M14 2 3 14h7L9 22l12-13h-8z",
    info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6m0-10v.5",
    clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2",
    add: "M12 4v16M4 12h16",
    minus: "M4 12h16",
    stop: "M5 5h14v14H5z",
    refresh: "M20 8a9 9 0 1 0 0 8M20 3v6h-6",
    edit: "M3 21l1-5L17 3l4 4L8 20zM14 6l4 4",
    fork: "M6 9a3 3 0 1 1 0-6 3 3 0 1 1 0 6v6m0 6a3 3 0 1 1 0-6 3 3 0 1 1 0 6M18 9a3 3 0 1 1 0-6 3 3 0 1 1 0 6q0 5-6 5H6",
    folder: "M3 10V5h7l2 2h9v3M2 10h20l-2 10H4z",
    trash: "M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15m-9 4v7m4-7v7",
    copy: "M8 8h13v13H8zM4 15H3V3h12v1",
    pulse: "M2 12h5l3-9 4 18 3-9h5",
    plugin: "M3 4h6a3 3 0 1 1 6 0h5v6a3 3 0 1 1 0 6v5h-6a3 3 0 1 0-6 0H3v-6a3 3 0 1 0 0-6z",
    code: "M3 4h18v14H3zM1 21h22M9 8l-3 3 3 3m6-6 3 3-3 3m-2-7-2 8",
    bug: "M6 10q0-5 6-5t6 5v5a6 6 0 0 1-12 0zM7 10h10m-5 0v10M9 5 6 2m9 3 3-3M6 10 2 7m4 7H2m4 3-4 3m16-10 4-3m-4 7h4m-4 3 4 3",
    search: "M16 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M14 15l7 7M6 8h6m-6 4h4",
    video: "M2 8h20v13H2zM2 8l-1-4 20-3 1 4zM6 4l3 3m4-4 3 3m-6 6 5 3-5 3z",
    design: "M12 3C0 2-3 20 11 21c6 0-1-6 6-5 5 1 6-5 4-7M5 13h1m1-5h1m3-2h1m0 8 6-11 3 2z",
    game: "M6 5h12q3 0 4 10t-6 0H8q-7 10-6 0T6 5M5 10h5m-2.5-2.5v5M16 11h.5m2-3h.5",
    flask: "M8 3h8m-6 0v7L3 20q0 1 2 1h14q2 0 2-1l-7-10V3M7 15h10m-6 3h1",
    plan: "M8 5H4v17h16V5h-4M8 2h8v5H8zM7 11l2 2 3-3m2 2h3m-10 5h10",
    codex: "M10 3 2 8v8l8 5M14 3l8 5v8l-8 5M9 9l-3 3 3 3m6-6 3 3-3 3m-2-7-2 8",
    claude: "M12 2v20M2 12h20M5 5l14 14M5 19 19 5M8 3l8 18M3 8l18 8M3 16l18-8M8 21l8-18",
    gemini: "M12 1Q13 11 23 12 13 13 12 23 11 13 1 12 11 11 12 1Z",
    other: "M12 12C0-5-3 29 12 12S26 29 12 12Z",
    dots: "M4 12h.3m7.6 0h.3m7.6 0h.3",
    arrow: "M4 12h16m-7-7 7 7-7 7",
    send: "M2 3l20 9-20 9 3-9zM5 12h16",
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
  function marked(name, label) {
    return make("span", "marked", symbol(name), label);
  }
  const providerName = (p) => ({ codex: "Codex", claude: "Claude", gemini: "Gemini", antigravity: "Antigravity" })[p] || p;
  const providerTag = (p) =>
    marked(["codex", "gemini", "claude"].includes(p) ? p : "other", providerName(p));
  const auditLabels = new Map([
    ["permission.granted", "İzin kuralı oluşturuldu"],
    ["permission.revoked", "İzin kuralı geri alındı"],
    ["room.member_removed", "Üye odadan çıkarıldı"],
    ["action.started", "İşlem başladı"],
    ["action.denied", "İşlem reddedildi"],
    ["action.failed", "İşlem başarısız oldu"],
    ["action.completed", "İşlem tamamlandı"],
    ["action.succeeded", "İşlem başarılı"],
  ]);
  const sessionState = (status) =>
    ({
      created: "Kayıtlı",
      ready: "Hazır",
      busy: "Çalışıyor",
      connecting: "Bağlanıyor",
      failed: "Hata",
      stopped: "Durduruldu",
    })[status] || status;
  function art(name) {
    return box("art visual-" + name, symbol(name));
  }
  for (const [id, key] of [
    ["home", "home"],
    ["rooms-page", "rooms"],
    ["messages-link", "chat"],
    ["settings", "settings"],
  ])
    $(id).prepend(symbol(key));
  const title = (label) => make("h2", "", label);
  const line = (...parts) =>
    box("line", ...parts.map((part) => (typeof part === "string" ? make("span", "", part) : part)));
  const panel = (name, ...parts) => box("panel", title(name), ...parts);
  const btn = (label, fn, cls = "") => {
    const b = make("button", cls, label);
    b.type = "button";
    if (fn) b.addEventListener("click", fn);
    else {
      b.disabled = true;
      b.title = "Bu kapsamda kullanılamıyor";
    }
    return b;
  };
  // Explain deliberately unavailable room operations in visible text and
  // associate the explanation with the actual disabled control. No fake
  // action, permission grant, DOM-only deletion or destructive fallback.
  const blockedRoomControl = (label, reason, id, cls = "") => {
    const control=btn(label,null,cls);
    control.title=reason;
    const note=box("small blocked-action-reason",reason);
    note.id=id;
    control.setAttribute("aria-describedby",id);
    return box("blocked-room-control",control,note);
  };
  // Preserve keyboard orientation when native dialogs close after the shell
  // has replaced an opener. Never move focus out of another open dialog or
  // away from an already-focused, visible control.
  function restoreRoomFocus(candidate) {
    if (document.querySelector("dialog[open]")) return;
    const current = document.activeElement;
    if (current && current !== document.body && current !== document.documentElement &&
        current !== $("screen") && current.isConnected && current.getClientRects().length) return;
    const target = candidate?.isConnected && candidate.getClientRects().length &&
      !candidate.matches(":disabled") ? candidate : $("screen");
    target.focus({ preventScroll: true });
    if (target !== $("screen")) {
      const bounds = target.getBoundingClientRect();
      if (bounds.top < 0 || bounds.bottom > window.innerHeight) target.scrollIntoView({ block: "nearest" });
    }
  }
  // The browser's modal boundary makes the dashboard inert until this scope closes.
  const canMove = () =>
    selected()?.ownerUserId === actor &&
    selected().status === "created" && selected().messagingEnabled === false &&
    selected().roomId === $("room").value && mayWrite(roomRole()) &&
    rooms.some((r) => r.roomId !== $("room").value && r.workspaceId === $("workspace").value && mayWrite(r.selfRole));
  const canEditRoomProfile = () => roomRole() === "owner" && mayWrite(workspaceRole()) &&
    rooms.find(item => item.roomId === $("room").value)?.ownerUserId === actor;
  function adminButton(mode, label, iconKey) {
    const permitted =
      mode === "workspace"
        ? workspaceRole() === "owner"
        : mode === "move"
          ? canMove()
          : mode === "edit" ? canEditRoomProfile() : roomRole() === "owner";
    return btn(
      marked(iconKey, label),
      !busy && !pending && !dirtyIdentity() && permitted ? () => admin(mode) : null,
      "access-" + mode,
    );
  }
  function admin(mode) {
    const scope = scopeStamp(),
      source = selected(),
      workspace = mode === "workspace";
    const editOpener = mode === "edit" ? document.activeElement : null;
    const moveOpener = mode === "move" ? document.activeElement : null;
    const moveMenuTrigger = moveOpener?.closest("details.menu")?.querySelector("summary");
    const editMenuTrigger = editOpener?.closest("details.menu")?.querySelector("summary");
    const directEdit = editOpener?.classList.contains("room-settings-edit");
    const openedView = view;
    const root = workspace ? workspacePath() : roomPath();
    const subject = workspace ? $("workspace") : $("room");
    const caption = subject.selectedOptions[0].textContent;
    const heading = {
      workspace: "Ana oda üyeleri",
      members: "Alt oda üyeleri",
      grants: "İzinler ve erişim",
      move: "AI yapılandırmasını taşı",
      edit: "Odayı düzenle",
    }[mode];
    const feedback = box("notice");
    feedback.setAttribute("role", "status");
    const body = make("fieldset", "stack");
    const modal = make(
      "dialog",
      mode === "edit" ? "admin room-edit-admin" : "admin",
      line(
        title(heading),
        btn("Kapat", () => modal.close(), "dismiss"),
      ),
      box("small", caption),
      feedback,
      body,
    );
    modal.setAttribute("aria-label", heading);
    let writing = false,
      changed = false,
      uncertain = false,
      requestOptions;
    modal.addEventListener("cancel", (e) => {
      if (writing) e.preventDefault();
    });
    modal.addEventListener("close", () => {
      modal.remove();
      if (changed && scope === scopeStamp() && !dirtyIdentity()) {
        $("refresh-scope").click();
        $("screen").focus({ preventScroll: true });
      } else if (mode === "edit" && view === openedView && scope === scopeStamp() && !dirtyIdentity()) {
        const fallback = directEdit ? $("screen").querySelector(".room-settings-edit") : $("screen").querySelector("details.menu summary");
        const opener = editMenuTrigger || editOpener;
        restoreRoomFocus(opener?.isConnected ? opener : fallback);
      } else if (mode === "move" && view === openedView && scope === scopeStamp() && !dirtyIdentity()) {
        restoreRoomFocus(moveMenuTrigger?.isConnected ? moveMenuTrigger : $("screen").querySelector("details.menu summary"));
      }
      syncShellStatus();
    });
    document.body.append(modal);
    modal.showModal();
    const current = () =>
      modal.open &&
      !dirtyIdentity() &&
      !busy &&
      !pending &&
      scope === scopeStamp() &&
      (workspace
        ? workspaceRole() === "owner"
        : mode === "move"
          ? source === selected() && canMove()
          : mode === "edit" ? canEditRoomProfile() : roomRole() === "owner");
    // Bounded administrative metadata operations; ACP prompt lifecycles are separate.
    const adminApi = (method, url, data) => api(method, url, data, requestOptions || roomDialogDeadline());
    const field = (label, id, choices) => {
      const input = make(choices ? "select" : "input", "");
      input.id = "admin-" + id;
      input.autocomplete = "off";
      if (choices) for (const [v, n] of choices) input.add(new Option(n, v));
      else input.maxLength = 128;
      body.append(make("label", "", label, input));
      return input;
    };
    function problem(error) {
      if (modal.open)
        feedback.textContent =
          error === STALE
            ? "Kapsam değişti. Pencereyi kapatın."
            : mode === "move" ? "Taşıma doğrulanamadı. Güncel kayıtları kontrol edin; bu pencereden yeniden gönderim yapılmayacak."
              : mode === "edit" ? "Oda bilgileri doğrulanamadı. Pencereyi kapatıp yeniden açın."
              : "İşlem doğrulanamadı. " + error.message;
    }
    async function submit(description, mutate) {
      if (writing || uncertain || !current() || !window.confirm(caption + "\n" + description)) return;
      writing = true;
      changed = true;
      requestOptions = roomDialogDeadline();
      body.disabled = true;
      modal.querySelector(".dismiss").disabled = true;
      feedback.textContent = "Sunucuda doğrulanıyor…";
      try {
        await mutate();
        if (mode === "move" || mode === "edit") {
          modal.close();
          return;
        }
        if (!current()) throw STALE;
        await load(0);
        if (current()) feedback.textContent = "Değişiklik doğrulandı.";
      } catch (error) {
        // A failed transport/read-back does not prove that a mutation failed.
        // Freeze this form instead of replaying a write with an unknown outcome.
        uncertain = true;
        if (modal.open) feedback.textContent = mode === "move"
          ? "Taşıma doğrulanamadı. Güncel kayıtları kontrol edin; bu pencereden yeniden gönderim yapılmayacak."
          : "İşlem doğrulanamadı. Tekrar denemeden önce pencereyi kapatıp güncel kapsamı ve kayıtları kontrol edin.";
      } finally {
        requestOptions = undefined;
        writing = false;
        body.disabled = uncertain;
        modal.querySelector(".dismiss").disabled = false;
      }
    }
    const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
    const validRoomProfile = (profile, id) => profile && typeof profile === "object" && !Array.isArray(profile) &&
      Object.keys(profile).length === 4 && ["roomId","name","description","revision"].every(k=>Object.hasOwn(profile,k)) &&
      profile.roomId === id && typeof profile.name === "string" && profile.name.trim() === profile.name &&
      profile.name.length > 0 && profile.name.length <= 120 && typeof profile.description === "string" &&
      profile.description.length <= 1000 && Number.isSafeInteger(profile.revision) && profile.revision >= 0;
    async function load(offset) {
      if (!current() || uncertain) throw STALE;
      body.replaceChildren();
      if (mode === "edit") {
        const profile = await adminApi("GET", root + "/profile");
        if (!current()) throw STALE;
        if (!validRoomProfile(profile, $("room").value)) throw new Error("Oda bilgileri doğrulanamadı.");
        const name = field("Oda adı", "name");
        name.maxLength = 120;
        name.required = true;
        name.value = profile.name;
        const description = make("textarea", "");
        description.id = "admin-description";
        description.rows = 5;
        description.maxLength = 1000;
        description.value = profile.description;
        const save = btn("Değişiklikleri kaydet", () => {
          validate();
          if (save.disabled) return;
          const change = { name: name.value.trim(), description: description.value.trim(), expectedRevision: profile.revision };
          return submit("Oda bilgileri güncellensin mi? Yeni ad: " + change.name, async () => {
            const updated = await adminApi("PATCH", root + "/profile", change);
            if (!current() || !validRoomProfile(updated, profile.roomId) || updated.name !== change.name ||
                updated.description !== change.description || updated.revision !== profile.revision + 1)
              throw new Error("Sunucudan gelen kayıt sürümü doğrulanamadı.");
            const observed = await adminApi("GET", root + "/profile");
            if (!current() || !validRoomProfile(observed, profile.roomId) || observed.name !== change.name ||
                observed.description !== change.description || observed.revision !== updated.revision)
              throw new Error("Güncel oda bilgileri doğrulanamadı.");
          });
        }, "primary");
        const validate = () => {
          const newName = name.value.trim(), newDescription = description.value.trim();
          save.disabled = !current() || profile.revision >= Number.MAX_SAFE_INTEGER || !newName ||
            newName.length > 120 || newDescription.length > 1000 ||
            /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(newName) ||
            /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(newName + " " + newDescription.replace(/[\r\n\t]/g,"")) ||
            (name.value.trim() === profile.name && description.value.trim() === profile.description);
        };
        name.addEventListener("input", validate);
        description.addEventListener("input", validate);
        validate();
        body.append(make("label", "", "Açıklama", description),
          box("small", "Oda üyeleri bu metni görebilir. Hesap bilgisi veya anahtar eklemeyin. En fazla 1000 karakter."),
          save);
        name.focus();
        return;
      }
      if (mode === "move") {
        const sourceRoomId = source.roomId;
        const workspaceId = $("workspace").value;
        const targets = rooms.filter((r) => r.roomId !== sourceRoomId && r.workspaceId === workspaceId && mayWrite(r.selfRole));
        const destination = field(
          "Hedef alt oda",
          "target",
          [["", "Hedef oda seçin"], ...targets.map((r) => [r.roomId, r.name])],
        );
        destination.focus();
        const moveButton = btn(
            "Taşı",
            () => {
              if (!targets.some(item => item.roomId === destination.value) || !current()) return;
              return submit(
                source.label +
                  " → " +
                  destination.selectedOptions[0].textContent +
                  " yapılandırması taşınsın mı?",
                async () => {
                  const sourceId = source.sessionId;
                  const targetId = destination.value;
                  const targetAtOpen = targets.find(item => item.roomId === targetId);
                  const sameRecord = (record, expectedRoom, status, messagingEnabled) =>
                    record && record.roomId === expectedRoom && record.ownerUserId === actor &&
                    record.provider === source.provider && record.label === source.label &&
                    record.status === status && record.messagingEnabled === messagingEnabled;
                  const validSessions = (records, roomId) => Array.isArray(records) && records.every(item =>
                    item && typeof item.sessionId === "string" && idPattern.test(item.sessionId) && item.roomId === roomId) &&
                    new Set(records.map(item => item.sessionId)).size === records.length;
                  const validateSnapshot = (records, expectedRoom, status) =>
                    validSessions(records, expectedRoom) && records.filter(item => item.sessionId === sourceId).length === 1 &&
                    sameRecord(records.find(item => item.sessionId === sourceId), expectedRoom, status, false);
                  const sourceBefore = await adminApi("GET", "/api/rooms/" + path(sourceRoomId) + "/sessions");
                  if (!current() || destination.value !== targetId || !targetAtOpen ||
                      !validateSnapshot(sourceBefore.sessions, sourceRoomId, "created"))
                    throw new Error("Kayıt veya kapsam güncel değil.");
                  const roomsNow = await adminApi("GET", "/api/workspaces/" + path(workspaceId) + "/rooms");
                  const exactRoom = id => {
                    const matches = Array.isArray(roomsNow?.rooms) ? roomsNow.rooms.filter(item => item?.roomId === id) : [];
                    return matches.length === 1 && matches[0].workspaceId === workspaceId ? matches[0] : null;
                  };
                  const targetNow = exactRoom(targetId), sourceNow = exactRoom(sourceRoomId);
                  if (!current() || destination.value !== targetId || !sourceNow || !targetNow ||
                      !mayWrite(sourceNow.selfRole) || !mayWrite(targetNow.selfRole))
                    throw new Error("Oda erişimi güncel değil.");
                  const targetBefore = await adminApi("GET", "/api/rooms/" + path(targetId) + "/sessions");
                  if (!current() || !validSessions(targetBefore?.sessions, targetId) ||
                      targetBefore.sessions.some(item => item.sessionId === sourceId))
                    throw new Error("Hedef kayıtları doğrulanamadı.");
                  const existingTargetIds = new Set(targetBefore.sessions.map(item => item.sessionId));
                  const validGrants = value => value && Array.isArray(value.grants) && value.grants.every(grant =>
                    grant && typeof grant.grantId === "string" && typeof grant.principalId === "string" &&
                    typeof grant.principalType === "string");
                  const canReadGrants = sourceNow.selfRole === "owner" && targetNow.selfRole === "owner";
                  const sourceGrantsBefore = canReadGrants
                    ? await adminApi("GET", "/api/rooms/" + path(sourceRoomId) + "/grants") : null;
                  const targetGrantsBefore = canReadGrants
                    ? await adminApi("GET", "/api/rooms/" + path(targetId) + "/grants") : null;
                  if (!current() || destination.value !== targetId || (canReadGrants &&
                      (!validGrants(sourceGrantsBefore) || !validGrants(targetGrantsBefore))))
                    throw new Error("İzin kayıtları doğrulanamadı.");
                  const result = await adminApi("POST", "/api/sessions/" + path(sourceId) + "/move", { destinationRoomId: targetId });
                  const moved = result?.session, stopped = result?.sourceSession;
                  if (!current() || destination.value !== targetId || !moved || !stopped ||
                      typeof moved.sessionId !== "string" || !idPattern.test(moved.sessionId) || moved.sessionId === sourceId ||
                      existingTargetIds.has(moved.sessionId) ||
                      moved.roomId !== targetId || moved.ownerUserId !== actor || moved.provider !== source.provider ||
                      moved.label !== source.label || moved.status !== "created" || moved.messagingEnabled !== false ||
                      stopped.sessionId !== sourceId || stopped.roomId !== sourceRoomId || stopped.ownerUserId !== actor ||
                      stopped.provider !== source.provider || stopped.label !== source.label || stopped.status !== "stopped" ||
                      stopped.messagingEnabled !== false)
                    throw new Error("Taşıma yanıtı doğrulanamadı.");
                  const sourceAfter = await adminApi("GET", "/api/rooms/" + path(sourceRoomId) + "/sessions");
                  const targetAfter = await adminApi("GET", "/api/rooms/" + path(targetId) + "/sessions");
                  const sourceGrantsAfter = canReadGrants
                    ? await adminApi("GET", "/api/rooms/" + path(sourceRoomId) + "/grants") : null;
                  const targetGrantsAfter = canReadGrants
                    ? await adminApi("GET", "/api/rooms/" + path(targetId) + "/grants") : null;
                  const sameGrants = (a, b) => JSON.stringify(a.grants) === JSON.stringify(b.grants);
                  const destinationRecord = validSessions(targetAfter?.sessions, targetId)
                    ? targetAfter.sessions.filter(item => item.sessionId === moved.sessionId) : [];
                  if (!current() || destination.value !== targetId ||
                      !validateSnapshot(sourceAfter?.sessions, sourceRoomId, "stopped") ||
                      sourceAfter.sessions.some(item => item.sessionId === moved.sessionId) ||
                      !Array.isArray(targetAfter?.sessions) || destinationRecord.length !== 1 ||
                      !sameRecord(destinationRecord[0], targetId, "created", false) ||
                      targetAfter.sessions.some(item => item.sessionId === sourceId) ||
                      (canReadGrants && (!validGrants(sourceGrantsAfter) || !validGrants(targetGrantsAfter) ||
                        !sameGrants(sourceGrantsBefore, sourceGrantsAfter) ||
                        !sameGrants(targetGrantsBefore, targetGrantsAfter) ||
                        targetGrantsAfter.grants.some(grant => grant.principalId === moved.sessionId))))
                    throw new Error("Bağımsız kayıt doğrulaması başarısız oldu.");
                },
              );
            },
            "primary",
          );
        const validateTarget = () => { moveButton.disabled = !current() || !targets.some(item => item.roomId === destination.value); };
        destination.addEventListener("change", validateTarget);
        body.append(
          box("", source.label + " · " + providerName(source.provider)),
          box("small", "Kaynak yapılandırma durdurulur; yeni kimlik oluşturulur. İzinler ve mesajlaşma onayı taşınmaz. İzin listesini bağımsız okumak için iki odada da sahip yetkisi gerekir."),
          moveButton,
        );
        validateTarget();
        return;
      }
      if (mode === "grants") {
        const { grants } = await adminApi("GET", root + "/grants");
        if (!current()) throw STALE;
        const rules = grants.filter(
          (g) => !g.revokedAt && (!g.expiresAt || Date.parse(g.expiresAt) > Date.now()),
        );
        body.append(title("Geçerli kurallar (" + rules.length + ")"));
        for (const g of rules) {
          const desc = [
            g.principalType,
            g.principalId,
            g.resourceType,
            g.resourceId,
            g.operation,
            g.effect === "allow" ? "İzin" : "Engel",
            g.expiresAt || "Süresiz",
          ].join(" · ");
          body.append(
            line(
              box("small", desc),
              btn("Geri al", () =>
                submit(
                  desc + "\nKural kaldırılsın mı? Engel kaldırma başka izinleri etkinleştirebilir.",
                  async () => {
                    const result = await adminApi("DELETE", "/api/grants/" + path(g.grantId));
                    if (!result.revoked) throw new Error("Kural kaldırılamadı.");
                    const { grants: observed } = await adminApi("GET", root + "/grants");
                    if (!observed.some(item => item.grantId === g.grantId && item.roomId === g.roomId && item.revokedAt))
                      throw new Error("Kuralın geri alındığı doğrulanamadı.");
                  },
                ),
              ),
            ),
          );
        }
        if (!sessions.length) {
          body.append("Kural eklemek için bir oturum seçin.");
          return;
        }
        body.append(title("Tek oturum için 15 dakikalık kural"));
        const principal = field(
          "Oturum",
          "principal",
          sessions.map((s) => [s.sessionId, s.label + " · " + s.sessionId]),
        );
        principal.value = source?.sessionId || sessions[0].sessionId;
        const resource = field("Kaynak türü", "resource");
        const resourceId = field("Kaynak kimliği", "resource-id");
        const op = field("İşlem", "operation");
        const effect = field("Etki", "effect", [
          ["deny", "Engelle"],
          ["allow", "İzin ver"],
        ]);
        body.append(
          btn(
            "Kural ekle",
            () => {
              const rule = {
                principalType: "session",
                principalId: principal.value,
                resourceType: resource.value.trim(),
                resourceId: resourceId.value.trim(),
                operation: op.value.trim(),
                effect: effect.value,
                expiresAt: new Date(Date.now() + 900000).toISOString(),
              };
              if (
                [rule.resourceType, rule.resourceId, rule.operation].some((v) => !v || v.includes("*"))
              ) {
                feedback.textContent =
                  "Tüm alanları açık bir değerle doldurun. Joker karakter kullanılamaz.";
                return;
              }
              submit(
                [
                  rule.principalId,
                  rule.resourceType,
                  rule.resourceId,
                  rule.operation,
                  effect.selectedOptions[0].textContent,
                  "15 dakika",
                ].join(" · "),
                async () => {
                  const { grant } = await adminApi("POST", root + "/grants", rule);
                  const matches = item => item.grantId === grant.grantId &&
                    item.roomId === $("room").value && !item.revokedAt &&
                    item.principalType === rule.principalType && item.principalId === rule.principalId &&
                    item.resourceType === rule.resourceType && item.resourceId === rule.resourceId &&
                    item.operation === rule.operation && item.effect === rule.effect && item.expiresAt === rule.expiresAt;
                  if (!grant.grantId || !matches(grant)) throw new Error("Kural doğrulanamadı.");
                  const { grants: observed } = await adminApi("GET", root + "/grants");
                  if (!observed.some(matches)) throw new Error("Güncel kural doğrulanamadı.");
                },
              );
            },
            "primary",
          ),
        );
        return;
      }
      const page = await adminApi("GET", root + "/members?limit=10&offset=" + offset);
      if (!current()) throw STALE;
      body.append(
        box(
          "small",
          workspace
            ? "Ana oda üyeliği alt oda erişimi vermez."
            : "Önce ana oda üyeliği gerekir. Görüntüleyiciye düşürmek veya üyeyi çıkarmak oturumları durdurabilir.",
        ),
      );
      const member = field("Yerel kullanıcı kimliği", "member");
      const role = field("Rol", "role", [
        ["viewer", "Görüntüleyici"],
        ["editor", "Düzenleyici"],
      ]);
      function change(remove) {
        const id = member.value.trim(),
          requested = role.value;
        if (!idPattern.test(id) || id === actor) {
          feedback.textContent = "Başka bir geçerli yerel kimlik girin.";
          return;
        }
        const warning = remove
          ? "Üyelik kaldırılıp oturumlar durdurulsun mu?"
          : roleLabel(requested) +
            " rolü verilsin mi?" +
            (!workspace && requested === "viewer" ? " Oturumlar durdurulabilir." : "");
        submit(id + " · " + warning, async () => {
          if (remove) await adminApi("DELETE", root + "/members/" + path(id));
          else await adminApi("POST", root + "/members", { memberUserId: id, role: requested });
          const readback = await adminApi("GET", root + "/members?actorId=" + path(id));
          const observed = readback.members.find((m) => m.actorId === id)?.role;
          if (observed !== (remove ? undefined : requested))
            throw new Error("Üyelik değişikliği doğrulanamadı.");
        });
      }
      body.append(
        line(
          btn("Rolü kaydet", () => change(false), "primary"),
          ...(workspace ? [] : [btn("Üyeyi çıkar", () => change(true), "danger")]),
        ),
      );
      for (const m of page.members)
        body.append(
          line(
            m.actorId,
            roleLabel(m.role),
            btn(
              "Seç",
              m.role === "owner"
                ? null
                : () => {
                    member.value = m.actorId;
                    role.value = m.role;
                    role.focus();
                  },
            ),
          ),
        );
      body.append(
        line(
          btn("Önceki", offset ? () => load(offset - 10).catch(problem) : null),
          btn("Sonraki", page.nextOffset !== null ? () => load(page.nextOffset).catch(problem) : null),
        ),
      );
    }
    load(0).catch(problem);
  }
  let view = "home",
    theme = "system",
    revision = 0;
  let overviewController = null;
  const active = (s) => ["ready", "busy"].includes(s.status);
  const templates = [
    ["code", "Yazılım Geliştirme", "software-development"],
    ["bug", "Hata Düzeltme", "troubleshooting"],
    ["search", "Araştırma", "research"],
    ["video", "Video Düzenleme", "video-editing"],
    ["design", "Tasarım", "design"],
    ["game", "Oyun Geliştirme", "game-development"],
    ["flask", "Test", "testing"],
    ["plan", "Proje Yönetimi", "administration"],
  ];
  // Decorative hints for the default game room titles. A custom title retains
  // the generic game icon, with no effect on template identity or permissions.
  const gameArt = new Map([
    ["Yazılım Odası", "code"], ["Tasarım Odası", "design"],
    ["Test Odası", "flask"], ["Hata Düzeltme Odası", "bug"],
  ]);
  const kind = (r) => {
    if (r.templateId === "game-development@1") return [gameArt.get(r.name) || "game", "Oyun Geliştirme"];
    return templates.find((t) => t[2] === r.templateId?.split("@")[0]) || ["rooms", "Özel oda"];
  };
  const embeddedDashboard = location.pathname === "/ui/dashboard-frame" && window.parent !== window;
  let parentSelectedRoute = false;
  const notifyMessagingShell = (type, fields = {}) => {
    if (embeddedDashboard) window.parent.postMessage({ type, ...fields }, location.origin);
  };
  const go = (next, id) => {
    if (next === "home" || next === "rooms" || next === "settings")
      window.history.replaceState(window.history.state, "", "#" + next);
    if (!parentSelectedRoute && ["home", "rooms", "settings"].includes(next))
      notifyMessagingShell("uap-local-dashboard-route", { view: next });
    view = next;
    render();
    const target = $(id || (next === "settings" ? "main-content" : "screen"));
    if (next === "settings") {
      search.value = "";
      chapter = id === "theme-choice" ? id : id && $(id)?.closest("section[aria-labelledby]")?.getAttribute("aria-labelledby") || "identity-title";
      findSettings();
      if(id)showSettingsChapter(chapter);else showAllSettings();
    }
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: id ? "center" : "start" });
    if (!id) window.scrollTo(0, 0);
  };
  const open = (id) => () => go("settings", id);
  // A local target is discovered only on explicit user action. The same
  // platform-owner endpoints enforce authorization; room ownership alone
  // does not grant permission to inspect the host environment.
  const contextTargetTypes = new Map([
    ["chromium-cdp-browser", {label:"Tarayıcı · Chromium",path:"/api/browser/targets"}],
    ["touchpoint-native-desktop", {label:"Masaüstü · Touchpoint",path:"/api/desktop/targets"}],
  ]);
  const contextScope = () => isPlatformOwner() && !pending && !busy
    ? scopeStamp() + "\u0000" + scopeRefreshRevision + "\u0000" + actor : null;
  function readContextTargets(reply, adapterId) {
    if (!reply || !Array.isArray(reply.targets) || reply.targets.length > 512) throw new Error("invalid_target_list");
    const seen = new Set(), browser = adapterId === "chromium-cdp-browser";
    const containsCredential = value => Boolean(token && value.toLowerCase().includes(token.toLowerCase()));
    return reply.targets.map(item => {
      const id = item?.environmentId;
      if (!item || typeof item!=="object" || Array.isArray(item) ||
          Object.keys(item).length!==(browser?2:1) ||
          !boundedContextId(id) || /[\p{Cc}\p{Cf}]/u.test(id) || seen.has(id) || containsCredential(id) ||
          (browser && !/^[A-Za-z0-9_-]{1,128}$/.test(id))) throw new Error("invalid_target_list");
      let origin = "";
      if (browser) {
        if (typeof item.pageOrigin !== "string" || item.pageOrigin.length > 512 || containsCredential(item.pageOrigin))
          throw new Error("invalid_target_list");
        const url = new URL(item.pageOrigin);
        if (!["http:","https:"].includes(url.protocol) || url.origin !== item.pageOrigin) throw new Error("invalid_target_list");
        origin = url.origin;
      }
      seen.add(id);
      return {id,origin};
    });
  }
  const contextCatalogRoles = new Set(["button","link","textbox","searchbox","checkbox","radio","combobox","list","listbox","listitem","option","menu","menuitem","menuitemcheckbox","menuitemradio","tab","panel","slider","spinbutton","switch","treeitem","table","status","player","npc","obstacle","object","zone","other"]);
  const contextCatalogLabels = {button:"Düğme",link:"Bağlantı",textbox:"Metin alanı",searchbox:"Arama alanı",checkbox:"Onay kutusu",radio:"Tekli seçim",combobox:"Seçim listesi",list:"Liste",listbox:"Liste kutusu",listitem:"Liste öğesi",option:"Seçenek",menu:"Menü",menuitem:"Menü öğesi",menuitemcheckbox:"Menü onayı",menuitemradio:"Menü seçimi",tab:"Sekme",panel:"Panel",slider:"Kaydırıcı",spinbutton:"Sayı girişi",switch:"Anahtar",treeitem:"Ağaç öğesi",table:"Tablo",status:"Durum",player:"Oyuncu",npc:"Karakter",obstacle:"Engel",object:"Nesne",zone:"Bölge",other:"Diğer"};
  function safeContextCatalog(context,adapterId,environmentId,limit) {
    const catalog=context?.elementCatalog,ref=context?.observation;
    const exact=(obj,keys)=>obj&&typeof obj==="object"&&!Array.isArray(obj)&&Object.keys(obj).sort().join(",")===keys;
    const idSafe=id=>boundedContextId(id)&&!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(id)&&(!token||!id.toLowerCase().includes(token.toLowerCase()));
    if(!exact(catalog,"adapterId,coverage,entries,environmentId,observation,observedCount,outputTruncated")||
      catalog.adapterId!==adapterId||catalog.environmentId!==environmentId||
      !exact(ref,"capturedAt,observationId")||!exact(catalog.observation,"capturedAt,observationId")||
      !idSafe(ref.observationId)||typeof ref.capturedAt!=="string"||!Number.isFinite(Date.parse(ref.capturedAt))||
      catalog.observation.observationId!==ref.observationId||catalog.observation.capturedAt!==ref.capturedAt||
      !Number.isSafeInteger(catalog.observedCount)||catalog.observedCount<0||catalog.observedCount>5000||
      !["bounded_or_unknown","adapter_reports_not_truncated"].includes(catalog.coverage)||
      catalog.outputTruncated!==(catalog.observedCount>limit)||!Array.isArray(catalog.entries)||
      catalog.entries.length!==Math.min(catalog.observedCount,limit))throw Error("invalid_catalog");
    if(!catalog.entries.every((entry,index)=>exact(entry,"elementId,enabled,role,visible")&&idSafe(entry.elementId)&&
      contextCatalogRoles.has(entry.role)&&[true,false,null].includes(entry.visible)&&[true,false,null].includes(entry.enabled)&&
      (!index||catalog.entries[index-1].elementId<entry.elementId)))throw Error("invalid_catalog");
    return catalog;
  }
  function safeDirectTargetState(context,adapter,environmentId){
    if(!context||!Object.hasOwn(context,"targetState")||!Array.isArray(context.diagnoses)||context.diagnoses.length!==0||
      (context.geometry!==undefined&&(!Array.isArray(context.geometry)||context.geometry.length!==0))||
      (context.delta!==null&&(!Array.isArray(context.delta?.changes)||context.delta.changes.length!==0)))throw Error("invalid_target_state");
    const state=context.targetState;
    if(state===null)return "Hedef boyutu veya pencere durumu bu örnekte doğrulanamadı.";
    const exact=(value,keys)=>value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===[...keys].sort().join(",");
    const browser=adapter==="chromium-cdp-browser",base=["environmentId","observation","frameId","width","height","kind","adapterId","unit"];
    if(!exact(state,browser?[...base,"visualScale"]:[...base,"screenOffsetX","screenOffsetY","windowActive","windowVisible"])||
      state.adapterId!==adapter||state.environmentId!==environmentId||state.frameId!==(browser?"viewport:":"window:")+environmentId||
      !exact(state.observation,["observationId","capturedAt"])||!boundedContextId(state.observation.observationId)||
      state.observation.observationId!==context.observation?.observationId||state.observation.capturedAt!==context.observation?.capturedAt||
      typeof state.observation.capturedAt!=="string"||!Number.isFinite(Date.parse(state.observation.capturedAt))||
      new Date(state.observation.capturedAt).toISOString()!==state.observation.capturedAt||
      ![state.width,state.height].every(v=>typeof v==="number"&&Number.isFinite(v)&&v>0&&v<=100000))throw Error("invalid_target_state");
    const size=state.width+" × "+state.height;
    if(browser){
      if(state.kind!=="browser_visual_viewport"||state.unit!=="css_pixel"||
        typeof state.visualScale!=="number"||!Number.isFinite(state.visualScale)||state.visualScale<=0||state.visualScale>100)throw Error("invalid_target_state");
      return "Görsel tarayıcı alanı: "+size+" CSS piksel · ölçek "+state.visualScale+". Fiziksel ekran boyutu değildir.";
    }
    if(adapter!=="touchpoint-native-desktop"||state.kind!=="desktop_window"||state.unit!=="backend_window_unit"||
      ![state.screenOffsetX,state.screenOffsetY].every(v=>typeof v==="number"&&Number.isFinite(v)&&Math.abs(v)<=1e9)||
      typeof state.windowActive!=="boolean"||state.windowVisible!==true)throw Error("invalid_target_state");
    return "Yerel pencere: "+size+" (adaptör birimi) · ekran ofseti ("+state.screenOffsetX+", "+state.screenOffsetY+") · "+(state.windowActive?"etkin":"etkin değil")+" · görünür. Fiziksel DPI doğrulanmadı.";
  }
  function safeDirectControlStates(context,adapter,environmentId,ids){
    const data=context?.controlStates,ref=context?.observation;
    const exact=(v,keys)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===keys;
    if(!exact(data,"adapterId,entries,environmentId,observation")||data.adapterId!==adapter||data.environmentId!==environmentId||
      !exact(data.observation,"capturedAt,observationId")||!exact(ref,"capturedAt,observationId")||
      data.observation.observationId!==ref.observationId||data.observation.capturedAt!==ref.capturedAt||
      !boundedContextId(ref.observationId)||typeof ref.capturedAt!=="string"||!Number.isFinite(Date.parse(ref.capturedAt))||
      new Date(ref.capturedAt).toISOString()!==ref.capturedAt||
      !Array.isArray(data.entries)||data.entries.length!==ids.length)throw Error("invalid_control_states");
    const names={checkbox:"Onay kutusu",radio:"Tekli seçim",switch:"Anahtar"};
    return data.entries.map((row,index)=>{
      if(!exact(row,"checked,elementId,presence,role")||row.elementId!==ids[index]||
        !["observed","not_observed"].includes(row.presence)||
        ![null,"checkbox","radio","switch"].includes(row.role)||
        ![null,true,false,"mixed"].includes(row.checked)||
        (row.presence==="not_observed"&&(row.role!==null||row.checked!==null))||
        (row.role===null&&row.checked!==null)||(row.checked==="mixed"&&row.role!=="checkbox")||
        (row.role!==null&&(adapter!=="chromium-cdp-browser"||!/^cdp:[a-f0-9]{64}$/.test(row.elementId))))throw Error("invalid_control_states");
      const state=row.presence==="not_observed"?"gözlenmedi":row.checked===null?"durum bilinmiyor":row.checked==="mixed"?"kısmi işaretli":row.checked?"işaretli/açık":"işaretsiz/kapalı";
      return "Öğe "+(index+1)+" · "+(names[row.role]||"desteklenmeyen/bilinmeyen kontrol")+" · "+state;
    }).join("\n");
  }
  function directContextDialog() {
    const openedScope = contextScope();
    if (!openedScope || document.querySelector("dialog[open]")) return;
    const opener = document.activeElement;
    const dialog = make("dialog","admin direct-context-dialog");
    dialog.setAttribute("aria-label","Yerel ortam gözlemi");
    const adapter = make("select","");
    adapter.id = "direct-context-adapter";
    adapter.add(new Option("Ortam türünü seçin",""));
    for(const [id,info] of contextTargetTypes) adapter.add(new Option(info.label,id));
    const target = make("select","");
    target.id = "direct-context-target";
    const elements = make("textarea","");
    elements.id = "direct-context-elements";
    elements.rows = 2; elements.maxLength = 32832; elements.autocomplete = "off"; elements.spellcheck = false;
    const subset = make("input",""); subset.type = "checkbox";
    subset.id = "direct-context-subset";
    const targetOnly=make("input","");targetOnly.type="checkbox";targetOnly.id="direct-context-target-only";
    const controlStates=make("input","");controlStates.type="checkbox";controlStates.id="direct-context-control-states";
    const status = make("p","direct-context-status","Önce ortam türünü seçip yerel hedefleri listeleyin.");
    status.setAttribute("role","status"); status.setAttribute("aria-live","polite");
    const result = make("pre","direct-context-result","Henüz gözlem alınmadı.");
    result.setAttribute("aria-label","Yerel yapısal gözlem sonucu");result.tabIndex=0;
    let targets = [], catalogEntries=[], controller, running = false, closed = false, invalidated = false;
    const catalogSelect=make("select","");catalogSelect.id="direct-context-catalog";
    const catalogHint=make("p","small","Öğe kataloğu yalnız açık bir örnek isteğiyle oluşturulur.");
    const catalogAdd=btn("Tanıya ekle",()=>{
      const id=catalogSelect.value,entry=catalogEntries.find(item=>item.elementId===id);
      if(!entry||running||!current())return;
      const ids=elements.value.split(/\r?\n/).filter(Boolean);
      if(ids.includes(id)){status.textContent="Bu öğe zaten seçili.";return;}
      if(ids.length>=64){status.textContent="En fazla 64 öğe seçilebilir.";return;}
      elements.value=[...ids,id].join("\n");advanced.open=true;subset.checked=true;
      result.textContent="Öğe seçildi; henüz yeni gözlem alınmadı.";
      status.textContent="Tanı için seçildi. Tek gözlem al düğmesine ayrıca basın.";
    });
    const clearCatalog=()=>{
      catalogEntries=[];catalogSelect.replaceChildren(new Option("Önce yapısal öğeleri keşfedin",""));
      catalogHint.textContent="Öğe kataloğu yalnız açık bir örnek isteğiyle oluşturulur.";
    };
    function setCatalog(catalog) {
      catalogEntries=catalog.entries;
      catalogSelect.replaceChildren(new Option("Bir öğe seçin",""));
      for(const [i,item] of catalogEntries.entries()){
        const visible=item.visible===null?"görünürlük bilinmiyor":item.visible?"görünür bildirildi":"gizli bildirildi";
        const enabled=item.enabled===null?"etkinlik bilinmiyor":item.enabled?"etkin bildirildi":"devre dışı bildirildi";
        catalogSelect.add(new Option((i+1)+". "+contextCatalogLabels[item.role]+" · "+visible+" · "+enabled,item.elementId));
      }
      catalogHint.textContent=catalog.entries.length+" / "+catalog.observedCount+" gözlenen öğe; "+
        (catalog.outputTruncated?"liste sınırlandı, ":"")+ (catalog.coverage==="bounded_or_unknown"?"örnek kapsamı sınırlı/bilinmiyor.":"adaptör kesilme bildirmedi; tüm ortam anlamına gelmez.");
    }
    const current = () => !closed && !invalidated && contextScope() === openedScope;
    const field = (label,control) => { const l=make("label","",label,control); l.htmlFor=control.id;return l; };
    const clearTargets = () => {
      targets = [];target.replaceChildren(new Option("Önce hedefleri listeleyin",""));target.value="";clearCatalog();
      elements.value="";subset.checked=false;targetOnly.checked=false;controlStates.checked=false;result.textContent="Henüz gözlem alınmadı.";
    };
    const list = btn("Yerel hedefleri listele",listTargets);
    const observe = btn("Tek gözlem al",()=>operate(true),"primary");
    const discover=btn("Yapısal öğeleri keşfet",()=>operate(true,true));
    const reset = btn("Karşılaştırma tabanını sıfırla",()=>operate(false));
    const close = btn("Kapat",()=>dialog.close());
    const update = () => {
      const disabled = running || !current(), chosen = targets.some(item=>item.id===target.value);
      adapter.disabled = disabled;
      list.disabled = disabled || !contextTargetTypes.has(adapter.value);
      target.disabled = disabled || !targets.length;
      targetOnly.disabled=disabled||!chosen;
      elements.disabled = subset.disabled = controlStates.disabled = disabled || !chosen || targetOnly.checked;
      observe.disabled = reset.disabled = disabled || !chosen;
      discover.disabled=disabled||!chosen||targetOnly.checked;
      catalogSelect.disabled=disabled||!chosen||targetOnly.checked||!catalogEntries.length;
      catalogAdd.disabled=catalogSelect.disabled||!catalogEntries.some(item=>item.elementId===catalogSelect.value);
    };
    const stale = () => {
      if (closed || invalidated) return;
      invalidated=true;controller?.abort();clearTargets();
      status.textContent="Yerel kimlik veya oda kapsamı değişti. Bu pencereyi kapatıp yeniden açın.";
      update();
    };
    const check = () => { if(current())return true;stale();return false; };
    const errorNotice = error => {
      if (/^(401|403):/.test(error?.message||"")) return "Bu cihazdaki ortamı yalnız platform sahibi listeleyebilir veya gözleyebilir.";
      if (/^503:/.test(error?.message||"")) return "Yerel adaptör hazır değil. Ayrı Chromium profilini veya etkin Touchpoint kurulumunu kontrol edin.";
      if (/^(409|429|504):/.test(error?.message||"")) return "Ortam değişti, meşgul veya zaman aşımına uğradı. Hedefi yeniden listeleyip seçin.";
      return "Yerel istek doğrulanamadı. Hedefi yeniden listeleyin.";
    };
    const requestOptions = (timeout=15000) => ({signal:AbortSignal.any([controller.signal,AbortSignal.timeout(timeout)])});
    async function fetchTargets(id) {
      const info=contextTargetTypes.get(id);
      if(!info)throw new Error("invalid_target_list");
      return readContextTargets(await api("GET",info.path,undefined,requestOptions()),id);
    }
    async function listTargets() {
      if(!check()||running||!contextTargetTypes.has(adapter.value))return;
      const chosenAdapter=adapter.value;running=true;controller=new AbortController();clearTargets();
      status.textContent="Yerel hedefler listeleniyor…";update();
      try {
        const available=await fetchTargets(chosenAdapter);
        if(!check())return;
        targets=available;
        target.replaceChildren(new Option("Bir hedef seçin",""));
        for(const [i,item] of targets.entries()) {
          const label=(item.origin||"Pencere")+" · "+(i+1)+" · "+item.id.slice(-10);
          target.add(new Option(label,item.id));
        }
        target.value="";
        status.textContent=targets.length?targets.length+" yerel hedef listelendi. Gözlem için birini açıkça seçin.":"Görünen uygun yerel hedef bulunamadı.";
      }catch(error){if(check()){clearTargets();status.textContent=errorNotice(error);}}
      finally{running=false;controller=undefined;if(!closed)update();}
    }
    async function operate(observing,cataloging=false) {
      if(!check()||running)return;
      const chosenAdapter=adapter.value, chosen=targets.find(item=>item.id===target.value);
      if(!chosen)return;
      const raw=elements.value, ids=raw.split(/\r?\n/).filter(Boolean);
      if(observing&&!cataloging&&!targetOnly.checked&&(raw.length>32832||ids.length>64||ids.some(id=>!boundedContextId(id)||(token&&id.toLowerCase().includes(token.toLowerCase())))||new Set(ids).size!==ids.length||
          ((subset.checked||controlStates.checked)&&!ids.length))) {
        status.textContent="En fazla 64 benzersiz opak eleman kimliği girin; seçili fark için en az bir kimlik gerekir.";return;
      }
      const targetStateRequested=observing&&!cataloging&&targetOnly.checked;
      const controlsRequested=observing&&!cataloging&&!targetOnly.checked&&controlStates.checked;
      const body={adapterId:chosenAdapter,environmentId:chosen.id};
      if(targetStateRequested){body.includeTargetState=true;body.deltaElementIds=[];body.diagnoseElementIds=[];clearCatalog();}
      else if(cataloging){
        body.elementCatalogLimit=64;body.deltaElementIds=[];clearCatalog();elements.value="";subset.checked=false;
      }else if(observing){body.diagnoseElementIds=ids;if(subset.checked)body.deltaElementIds=ids;if(controlsRequested)body.controlStateElementIds=ids;}
      else clearCatalog();
      running=true;controller=new AbortController();result.textContent="Önceki sonuç temizlendi.";
      status.textContent="Seçili yerel hedef tekrar kontrol ediliyor…";update();
      let dispatched=false;
      try{
        // Re-check exact opaque ID and listed origin, without automatically
        // substituting another tab/window. The target may still change
        // after this read; the observer's own document/geometry fences apply.
        const fresh=await fetchTargets(chosenAdapter);
        if(!check())return;
        if(!fresh.some(item=>item.id===chosen.id&&item.origin===chosen.origin)) {
          clearTargets();status.textContent="Seçili hedef veya sayfa kökeni değişti. Yeniden listeleyip açıkça seçin; gözlem gönderilmedi.";return;
        }
        status.textContent=cataloging?"Tek sınırlandırılmış öğe örneği isteniyor…":observing?"Tek yapısal gözlem alınıyor…":"Karşılaştırma tabanı sıfırlanıyor…";
        dispatched=true;
        const reply=await api("POST","/api/environment/context/"+(observing?"observe":"reset"),body,requestOptions(35000));
        if(!check())return;
        if(observing){
          if(cataloging)setCatalog(safeContextCatalog(reply?.context,chosenAdapter,chosen.id,64));
          else if(reply?.context?.elementCatalog!==undefined)throw Error("unexpected_catalog");
          if(!targetStateRequested&&reply?.context&&Object.hasOwn(reply.context,"targetState"))throw Error("unexpected_target_state");
          if(!controlsRequested&&reply?.context&&Object.hasOwn(reply.context,"controlStates"))throw Error("unexpected_control_states");
          const summary=safeContextOutput(reply?.context,true)+(targetStateRequested?"\n"+safeDirectTargetState(reply.context,chosenAdapter,chosen.id):"")+(controlsRequested?"\nİşaret durumu (yapısal örnek):\n"+safeDirectControlStates(reply.context,chosenAdapter,chosen.id,ids):"");
          if(token&&summary.toLowerCase().includes(token.toLowerCase()))throw new Error("invalid_context");
          result.textContent=summary;
          status.textContent=cataloging?"Öğe kataloğu doğrulandı. Bir öğeyi seçip tanı listesine ekleyebilirsiniz; eylem veya yeni gözlem gönderilmedi.":targetStateRequested?"Tek hedef durumu gözlemi tamamlandı; belirsiz sonuçlar ayrıca belirtilir.":"Tek gözlem tamamlandı. Yalnız yapısal farklar ve tanılar; görüntü, etiket veya eylem yok.";
        }else{
          if(reply?.reset!==true)throw new Error("invalid_context");
          result.textContent="Karşılaştırma tabanı sıfırlandı.";
          status.textContent="Yeni gözlem yeni bir karşılaştırma tabanı oluşturacak.";
        }
      }catch(error){if(check()){clearTargets();status.textContent=errorNotice(error)+(dispatched?" İşlemin sonucu kesin değilse otomatik tekrar yapılmaz.":" Gözlem gönderilmedi.");}}
      finally{running=false;controller=undefined;if(!closed)update();}
    }
    adapter.addEventListener("change",()=>{clearTargets();status.textContent="Seçili ortam türü için yerel hedefleri listeleyin.";update();});
    catalogSelect.addEventListener("change",update);
    target.addEventListener("change",()=>{clearCatalog();elements.value="";subset.checked=false;targetOnly.checked=false;controlStates.checked=false;result.textContent="Henüz gözlem alınmadı.";status.textContent=target.value?"Hedef seçildi. Tek gözlem açık onayla başlar.":"Bir yerel hedef seçin.";update();});
    targetOnly.addEventListener("change",()=>{clearCatalog();result.textContent="Gözlem kapsamı değişti. Yeni gözlem alın.";status.textContent="Hedef durumu seçimi değişti; otomatik gözlem yapılmaz.";update();});
    for(const control of [elements,subset,controlStates])control.addEventListener("input",()=>{
      result.textContent="Seçili tanı kapsamı değişti. Yeni gözlem alın.";
      status.textContent="Tanı kapsamı değişti; otomatik gözlem yapılmaz.";
    });
    const advanced=make("details","direct-context-advanced",make("summary","","İsteğe bağlı eleman tanısı"),
      field("Opak eleman kimlikleri (her satırda bir)",elements),
      make("label","direct-context-check",subset," Yalnız seçili elemanların farklarını göster"),
      make("label","direct-context-check",controlStates," Seçili kontrollerin işaret durumunu da göster"));
    dialog.append(box("direct-context-header",make("h2","","Yerel ortam gözlemi"),close),
      make("p","small","Yalnız bu bilgisayardaki yetkili platform sahibi. Ekran görüntüsü, metin/etiket, AI'ya veya başka kullanıcıya otomatik gönderim yok."),
      field("Ortam türü",adapter),list,field("Listelenen yerel hedef",target),
      make("p","small","Tarayıcı kökeni anlık bilgidir. Başlık, URL yolu veya masaüstü uygulama adı gösterilmez. İlk gözlem karşılaştırma tabanıdır; sonraki gözlemler fark üretir."),
      make("label","direct-context-check",targetOnly," Yalnız hedef boyutu ve pencere durumu"),
      discover,catalogHint,field("Gözlenen yapısal öğe",catalogSelect),catalogAdd,
      advanced,box("direct-context-actions",observe,reset),status,result,
      make("p","small","Gözlemler otomatik izleme veya eylem yürütme değildir. Chromium ayrı, loopback debug profili; masaüstü etkin yerel Touchpoint gerektirir."));
    const monitor=new MutationObserver(()=>{if(!current())stale();});
    monitor.observe($("identity-detail"),{childList:true,subtree:true});
    dialog.addEventListener("close",()=>{closed=true;controller?.abort();monitor.disconnect();clearTargets();dialog.remove();restoreRoomFocus(opener);},{once:true});
    clearTargets();document.body.append(dialog);dialog.showModal();adapter.focus();update();
  }
  const contextAction = label => btn(label,contextScope()?directContextDialog:null);
  // Local-only code/text preview. File bytes never enter API, AI prompts,
  // browser persistence, room metadata or signaling. This is not a resource binding.
  const localTextExtensions = new Set(["txt","md","json","js","jsx","ts","tsx","css","html","xml","yaml","yml","toml","ini","py","lua","gd","go","rs","java","kt","c","cpp","h","hpp","cs","sql","sh","ps1","bat","cmd","log","csv"]);
  const localPreviewMaxBytes = 128 * 1024;
  const localPreviewScope = () => {
    const room = rooms.find(item=>item.roomId===$("room").value), role=roomRole();
    return !dirtyIdentity()&&!pending&&!busy&&room&&role
      ? {stamp:scopeStamp()+"\u0000"+scopeRefreshRevision+"\u0000"+actor+"\u0000"+role, room}
      : null;
  };
  function localFilePreviewDialog() {
    const scope=localPreviewScope();
    if(!scope||document.querySelector("dialog[open]"))return;
    const opener=document.activeElement;
    const dialog=make("dialog","admin local-file-preview-dialog");
    dialog.setAttribute("aria-label","Yerel kod ve dosya önizlemesi");
    const input=make("input","");input.type="file";input.id="local-code-file";input.hidden=true;
    input.setAttribute("aria-label","Yerel metin veya kod dosyası");
    input.accept=Array.from(localTextExtensions,ext=>"."+ext).join(",");
    const info=make("p","local-file-metadata","Dosya seçilmedi.");
    const feedback=make("p","local-file-status","Dosyayı seçin; içeriği okumak için ayrıca Önizle düğmesine basın.");
    feedback.setAttribute("role","status");feedback.setAttribute("aria-live","polite");
    const output=make("pre","local-file-output","Henüz dosya okunmadı.");
    output.setAttribute("aria-label","Yerel metin veya kod");output.tabIndex=0;output.dir="ltr";
    let file=null,revision=0,reading=false,closed=false,invalidated=false;
    const current=()=>!closed&&!invalidated&&localPreviewScope()?.stamp===scope.stamp;
    const close=btn("Kapat",()=>dialog.close());
    const chooseFile=btn("Dosya seç",()=>{if(check())input.click();},"local-file-choose");
    chooseFile.setAttribute("aria-label","Yerel metin veya kod dosyası seç");
    const preview=btn("Önizle",read,"primary");
    const clear=btn("Seçimi temizle",()=>{
      removeSelection();feedback.textContent="Yerel seçim ve önizleme temizlendi.";
      chooseFile.focus();update();
    });
    const update=()=>{
      const valid=current();
      input.disabled=chooseFile.disabled=!valid;
      preview.disabled=!valid||!file||reading;
      clear.disabled=!valid||!file;
    };
    const removeSelection=()=>{
      ++revision;reading=false;file=null;input.value="";
      info.textContent="Dosya seçilmedi.";output.textContent="Henüz dosya okunmadı.";
    };
    const stale=()=>{
      if(closed||invalidated)return;
      invalidated=true;removeSelection();feedback.textContent="Oda veya kimlik değişti. Dosya seçimi ve içerik temizlendi; pencereyi yeniden açın.";update();
    };
    const check=()=>{if(current())return true;stale();return false;};
    const safeName=name=>String(name).slice(0,160).replace(/[\p{Cc}\p{Cf}]/gu,"�");
    const chosenFile=()=>{
      const item=input.files?.length===1?input.files[0]:null;
      if(!item||!Number.isSafeInteger(item.size)||item.size<0||item.size>localPreviewMaxBytes)return null;
      const ext=item.name.split(".").at(-1)?.toLowerCase();
      return item.name.includes(".")&&localTextExtensions.has(ext)?item:null;
    };
    input.addEventListener("change",()=>{
      if(!check())return;
      ++revision;reading=false;file=null;output.textContent="Henüz dosya okunmadı.";
      const candidate=chosenFile();
      if(!candidate){
        removeSelection();
        feedback.textContent="Yalnız desteklenen metin/kod dosyaları (en fazla 128 KiB) seçilebilir. İçerik okunmadı.";
      }else{
        file=candidate;info.textContent=safeName(file.name)+" · "+file.size+" bayt";
        feedback.textContent="Dosya seçildi. İçeriği yalnız açık Önizle düğmesiyle okunur.";
      }
      update();
    });
    async function read(){
      if(!check()||reading||!file)return;
      const chosen=file,stamp=++revision;reading=true;
      output.textContent="Önceki önizleme temizlendi.";feedback.textContent="Seçilen dosya bu sekmede okunuyor…";update();
      try{
        const bytes=await chosen.arrayBuffer();
        if(!check()||stamp!==revision||file!==chosen)return;
        if(bytes.byteLength!==chosen.size||bytes.byteLength>localPreviewMaxBytes)throw Error("invalid_file");
        const content=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
        // Reject binary/control data; show bidi/format controls visibly rather
        // than letting them rearrange code in the preview. Never HTML-render.
        if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(content))throw Error("invalid_file");
        let escaped=false;
        const visible=content.replace(/\p{Cf}/gu,control=>{
          escaped=true;return "\\u{"+control.codePointAt(0).toString(16).toUpperCase()+"}";
        });
        output.textContent=visible;
        info.textContent=safeName(chosen.name)+" · "+chosen.size+" bayt · "+(content?content.split(/\r\n|\r|\n/).length:0)+" satır";
        feedback.textContent="Yerel önizleme hazır. Hiçbir dosya yüklenmedi, AI'ya gönderilmedi veya oda kaydına eklenmedi."+
          (escaped?" Yönlendirme/biçim kontrol karakterleri görünür kaçış olarak gösterildi.":"");
      }catch{
        if(check()&&stamp===revision){
          output.textContent="Dosya önizlenemedi.";
          feedback.textContent="Geçerli UTF-8 metin bekleniyor. İkili, geçersiz veya kontrol karakterli içerik gösterilmedi.";
        }
      }finally{if(!closed&&stamp===revision){reading=false;update();}}
    }
    const roomName=safeName(scope.room.name);
    const picker=box("local-file-picker",make("strong","","Yerel metin veya kod dosyası"),chooseFile,input);
    dialog.append(box("local-file-header",make("h2","","Yerel kod ve dosyalar"),close),
      make("p","small","Oda: "+roomName+". Bu önizleme yalnız bu tarayıcı sekmesinde kalır; sunucuya, diğer üyelere veya AI oturumuna göndermez."),
      picker,make("p","small","UTF-8 metin/kod · en fazla 128 KiB. Yol, klasör ve ikili dosya işlenmez."),
      info,box("local-file-actions",preview,clear),feedback,output,
      make("p","small","Bu bir dosya bağlama, paylaşılan kaynak veya AI erişim izni değildir. Pencere kapanınca içerik temizlenir."));
    const monitor=new MutationObserver(()=>{if(!current())stale();});
    monitor.observe($("identity-detail"),{childList:true,subtree:true});
    dialog.addEventListener("close",()=>{closed=true;monitor.disconnect();removeSelection();dialog.remove();restoreRoomFocus(opener);},{once:true});
    document.body.append(dialog);dialog.showModal();chooseFile.focus();update();
  }
  const localFileAction = label => btn(label,localPreviewScope()?localFilePreviewDialog:null);
  const action = (label, id) =>
    btn(label, $(id).matches(":disabled") ? null : open(id === "start" ? "provider" : id));
  // Only the direct room MCP link uses the standalone catalog dialog; hidden
  // technical settings/legacy MCP API controls remain compatible.
  const mcpScope = () => {
    const room = rooms.find(r => r.roomId === $("room").value);
    const session = selected();
    if (dirtyIdentity() || busy || pending || !room || !roomRole()) return null;
    return {
      stamp: scopeStamp() + "\u0000" + scopeRefreshRevision,
      roomId: room.roomId, roomName: room.name, actorId: actor, role: roomRole(),
      sessionId: session?.sessionId || "", ownedBySelf: session?.ownerUserId === actor,
    };
  };
  const mcpAction = label => btn(label, mcpScope() && globalThis.UapMcpRoomAdmin
    ? () => globalThis.UapMcpRoomAdmin.open({ api, scope: mcpScope }) : null);
  const mcpRegistrationScope = () => {
    const current = mcpScope(), access = workspaceRole();
    return current && current.role === "owner" && mayWrite(access) ? { ...current, workspaceRole: access } : null;
  };
  const mcpRegistrationAction = label => btn(label, mcpRegistrationScope() && globalThis.UapMcpRoomRegister
    ? () => globalThis.UapMcpRoomRegister.open({ api, scope: mcpRegistrationScope,
        containsCredential:value=>Boolean(token&&value.toLowerCase().includes(token.toLowerCase())) }) : null);
  const pluginPreviewScope = () => {
    const current = mcpScope(), access = workspaceRole();
    return current && mayWrite(current.role) && mayWrite(access) ? { ...current, workspaceRole: access } : null;
  };
  const pluginPreviewAction = label => btn(label, pluginPreviewScope() && globalThis.UapRoomPluginPreview
    ? () => globalThis.UapRoomPluginPreview.open({ api, scope: pluginPreviewScope }) : null);
  const repositoryScope = () => {
    const selectedScope=mcpScope(), workspaceAccess=workspaceRole();
    const workspaceId=$("workspace").value;
    return selectedScope && workspaceAccess && workspaceId ? {...selectedScope,workspaceId,workspaceRole:workspaceAccess} : null;
  };
  const repositoryAction = (label,initialKind="repo",ownerOnly=false) => {
    const current=repositoryScope(), canManage=current?.role==="owner"&&mayWrite(current.workspaceRole);
    return btn(label, current && (!ownerOnly||canManage) && globalThis.UapRoomRepositories
      ? () => globalThis.UapRoomRepositories.open({api,scope:repositoryScope,initialKind,
          containsCredential:value=>Boolean(token&&value.toLowerCase().includes(token.toLowerCase()))}) : null);
  };

  const referenceAction = label => btn(label, repositoryScope() && globalThis.UapRoomReferences
    ? () => globalThis.UapRoomReferences.open({api,scope:repositoryScope,
        containsCredential:value=>Boolean(token&&value.toLowerCase().includes(token.toLowerCase()))}) : null);
  const defaultRoomFolderScope=()=>{
    const scope=repositoryScope();
    return scope&&mode()==="bearer"&&scope.role==="owner"&&mayWrite(scope.workspaceRole)&&
      workspaces.some(item=>item.workspaceId==="ws_default"&&item.selfRole==="owner")?scope:null;
  };
  // Private fixed-path metadata only. Never share with a room or invoke the OS.
  function defaultRoomFolderDialog(){
    const captured=defaultRoomFolderScope();
    if(!captured||document.querySelector("dialog[open]"))return;
    const opener=document.activeElement,dialog=make("dialog","admin room-local-folder");
    dialog.setAttribute("aria-label","Yerel çalışma klasörü");
    const feedback=make("p","notice","Klasör henüz kontrol edilmedi.");
    feedback.setAttribute("role","status");feedback.setAttribute("aria-live","polite");
    const relative=make("p","small"),field=make("input","");field.type="text";field.readOnly=true;field.autocomplete="off";field.spellcheck=false;
    field.setAttribute("aria-label","Beklenen yerel klasör yolu");field.hidden=true;
    let reading=false,retired=false,closed=false,controller=null,loaded=null;
    const current=()=>{
      const next=defaultRoomFolderScope();
      return !retired&&!closed&&next&&next.stamp===captured.stamp&&next.actorId===captured.actorId&&
        next.workspaceId===captured.workspaceId&&next.roomId===captured.roomId&&next.sessionId===captured.sessionId&&
        next.role===captured.role&&next.workspaceRole===captured.workspaceRole;
    };
    const clear=()=>{loaded=null;field.value="";field.hidden=true;relative.textContent="";};
    const update=()=>{checkBtn.disabled=!current()||reading;copyBtn.disabled=!current()||reading||!loaded?.absolutePath;};
    function retire(){
      if(retired||closed)return;
      retired=true;controller?.abort();clear();
      feedback.textContent="Oda, oturum, kimlik veya yetki değişti. Yerel yol temizlendi; yeniden açın.";
      update();
    }
    const valid=()=>{if(current())return true;retire();return false;};
    function decode(value){
      const keys=["roomId","relativeDirectory","status","absolutePath"];
      if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==keys.length||
         !keys.every(key=>Object.hasOwn(value,key))||value.roomId!==captured.roomId||
         typeof value.relativeDirectory!=="string"||!/^room-[a-f0-9]{24}(?![\s\S])/.test(value.relativeDirectory)||
         !["directory_present","directory_missing","unverified"].includes(value.status))throw Error("invalid");
      if(value.status==="unverified"){if(value.absolutePath!==null)throw Error("invalid");}
      else{
        const pathname=value.absolutePath;
        const windows=typeof pathname==="string"&&/^[A-Za-z]:\\/.test(pathname);
        const posix=typeof pathname==="string"&&/^\/[^/]/.test(pathname);
        if((!windows&&!posix)||pathname.length>4096||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(pathname)||
          !pathname.endsWith((windows?"\\":"/")+value.relativeDirectory)||
          (token&&pathname.toLowerCase().includes(token.toLowerCase())))throw Error("invalid");
        const components=(windows?pathname.slice(3):pathname.slice(1)).split(windows?"\\":"/");
        if(components.some(part=>!part||part==="."||part===".."||
          (windows?/[<>:"/\\|?*]|[ .]$/.test(part):part.includes("\\")||part.includes(":"))))throw Error("invalid");
      }
      return value;
    }
    function show(value){
      loaded=value;relative.textContent="Varsayılan klasör adı: "+value.relativeDirectory;
      field.value=value.absolutePath??"";field.hidden=!value.absolutePath;
      feedback.textContent=value.status==="directory_present"?"Beklenen klasör şu anda mevcut. Dosya içeriği kontrol edilmedi.":
        value.status==="directory_missing"?"Beklenen klasör henüz mevcut değil. Bu kontrol klasör oluşturmadı.":
        "Güvenli yerel yol doğrulanamadı. Özel yol gösterilmedi. Seçtiğiniz yerel profilin workspaces klasörünü kendi dosya yöneticinizden kontrol edin.";
    }
    async function read(copy=false){
      if(!valid()||reading)return;
      const prior=loaded;clear();reading=true;feedback.textContent="Yerel klasör bilgisi kontrol ediliyor…";update();
      const c=new AbortController();controller=c;const timer=setTimeout(()=>c.abort(),8000);
      try{
        const value=decode(await api("GET","/api/rooms/"+path(captured.roomId)+"/local-work-folder",undefined,
          {signal:c.signal,expectedStatus:200,expectedActorId:captured.actorId}));
        if(!valid())return;
        show(value);
        if(copy&&value.absolutePath){
          if(!prior||prior.absolutePath!==value.absolutePath||prior.status!==value.status){
            feedback.textContent="Klasör bilgisi değişti. Yeni yolu inceleyin; otomatik kopyalanmadı.";
          }else{
            try{
              if(!navigator.clipboard?.writeText)throw Error("clipboard unavailable");
              await navigator.clipboard.writeText(value.absolutePath);
              if(valid())feedback.textContent="Yerel yol panoya kopyalandı.";
            }catch{
              if(valid()){field.focus();field.select();feedback.textContent="Yol seçildi. Ctrl+C ile kopyalayabilirsiniz.";}
            }
          }
        }
      }catch{
        if(valid()){clear();feedback.textContent="Güncel yerel klasör veya yetki doğrulanamadı. Özel yol gösterilmedi.";}
      }finally{clearTimeout(timer);if(controller===c)controller=null;reading=false;if(valid())update();}
    }
    const checkBtn=btn("Klasörü kontrol et",()=>void read()),copyBtn=btn("Yolu kopyala",()=>void read(true));
    const close=btn("Kapat",()=>dialog.close(),"dismiss");
    dialog.append(title("Yerel çalışma klasörü"),make("p","small",
      "Yalnız bu cihazdaki doğrulanmış yerel oda sahibi için. Bu, yeni varsayılan AI oturumunun beklenen yolu; mevcut/özel veya devam eden oturumun gerçek çalışma dizini ve oda izolasyonu kanıtı değildir."),
      make("p","small","Repo / Fork yalnızca bağlantı kaydıdır; kod indirmez. Kontrol dosya okumaz veya klasör oluşturmaz."),
      feedback,relative,field,box("line",checkBtn,copyBtn,close),make("p","small",
        "Yol doğrulanırsa kendi dosya yöneticinizde açın. Klasör yoksa kendiniz oluşturup izinli repo dosyalarını elle yerleştirebilirsiniz. Başka üyelerin veya AI hesaplarının dosyaları paylaşılmaz."));
    const monitor=new MutationObserver(()=>{if(!current())retire();});
    for(const node of [$("identity-detail"),$("screen")])monitor.observe(node,{childList:true,subtree:true});
    const selectors=[$("workspace"),$("room"),$("session"),$("auth-mode")];
    const scopeChanged=()=>{if(!current())retire();};
    selectors.forEach(node=>node.addEventListener("change",scopeChanged));
    dialog.addEventListener("close",()=>{
      closed=true;controller?.abort();clear();monitor.disconnect();
      selectors.forEach(node=>node.removeEventListener("change",scopeChanged));
      dialog.remove();restoreRoomFocus(opener);
    },{once:true});
    document.body.append(dialog);dialog.showModal();update();checkBtn.focus();
  }
  // One resource navigation entry instead of two competing toolbar tabs.
  // Each underlying feature retains its own explicit action and permission checks.
  function roomResourcesDialog(){
    const captured=repositoryScope();
    if(!captured||document.querySelector("dialog[open]"))return;
    const current=()=>{
      const now=repositoryScope();
      return now&&now.stamp===captured.stamp&&now.roomId===captured.roomId&&now.workspaceId===captured.workspaceId&&
        now.actorId===captured.actorId&&now.role===captured.role&&now.workspaceRole===captured.workspaceRole;
    };
    const opener=document.activeElement,dialog=make("dialog","admin room-resources-hub");
    dialog.setAttribute("aria-label","Oda kaynakları");
    let next=null;
    const close=btn("Kapat",()=>dialog.close(),"dismiss");
    const item=(icon,heading,description,available,openFeature)=>{
      const choice=btn(marked(icon,heading),available?()=>{
        if(!current())return;
        next=openFeature;dialog.close();
      }:null,"resource-hub-choice");
      return box("resource-hub-row",choice,box("small",description));
    };
    dialog.append(title("Oda kaynakları"),box("small",captured.roomName+" · Kaynak işlemleri birbirinden ayrıdır; otomatik erişim izni verilmez."),
      item("fork","Repo / Fork","Odaya ait GitHub bağlantı kayıtlarını görüntüleyin veya yetkiniz varsa yönetin.",
        Boolean(globalThis.UapRoomRepositories),()=>globalThis.UapRoomRepositories.open({api,scope:repositoryScope,initialKind:"repo",
          containsCredential:value=>Boolean(token&&value.toLowerCase().includes(token.toLowerCase()))})),
      item("folder","Kaynak bağlantıları","Herkese açık olması amaçlanan adresleri odaya ekleyin veya kopyalayın; içerik indirilmez.",
        Boolean(globalThis.UapRoomReferences),()=>globalThis.UapRoomReferences.open({api,scope:repositoryScope,
          containsCredential:value=>Boolean(token&&value.toLowerCase().includes(token.toLowerCase()))})),
      item("folder","Yerel çalışma klasörü","Yeni varsayılan AI oturumunun beklenen yerel klasörünü özel olarak kontrol edin (yalnız doğrulanmış yerel oda sahibi).",
        Boolean(defaultRoomFolderScope()),()=>defaultRoomFolderDialog()),
      item("code","Yerel dosya önizleme","Yalnız açıkça seçtiğiniz bu cihazdaki metin/kod dosyasını görüntüleyin; paylaşılmaz.",
        Boolean(localPreviewScope()),()=>localFilePreviewDialog()),
      close);
    const monitor=new MutationObserver(()=>{
      if(!current()){next=null;dialog.close();}
    });
    monitor.observe($("identity-detail"),{childList:true,subtree:true});
    monitor.observe($("screen"),{childList:true,subtree:true});
    dialog.addEventListener("close",()=>{
      monitor.disconnect();dialog.remove();
      restoreRoomFocus(opener);
      if(next&&current())next();
    },{once:true});
    document.body.append(dialog);dialog.showModal();close.focus();
  }
  const resourcesHubAction=label=>btn(label,repositoryScope()?roomResourcesDialog:null);
  const choose = (id, value, next) => {
    if (pending || busy || dirtyIdentity()) return;
    $(id).value = value;
    $(id).dispatchEvent(new Event("change"));
    go(next);
  };
  // The Home provider manager is read-only until the user explicitly opens
  // a room or their own selected configuration. Never starts a provider.
  function providerSessionsDialog(initialProvider = "") {
    if (busy || pending || dirtyIdentity() || !$("workspace").value || document.querySelector("dialog[open]")) return;
    const owner=actor, startGeneration=generation, workspaceId=$("workspace").value;
    const opener=document.activeElement, openerKey=opener?.dataset?.providerManager;
    const initialRooms=rooms.filter(room=>room.workspaceId===workspaceId);
    const idOk=value=>typeof value==="string" && value.length>0 && value.length<=128 &&
      value===value.trim() && !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value) &&
      (!token || !value.toLowerCase().includes(token.toLowerCase()));
    const safeText=(value,max)=>typeof value==="string" && value===value.trim() && value.length>0 && value.length<=max &&
      !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value) &&
      (!token || !value.toLowerCase().includes(token.toLowerCase()));
    const statuses=new Set(["created","connecting","ready","busy","failed","stopped"]);
    const selector=make("select","");selector.id="provider-manager-room";
    selector.add(new Option("Alt oda seçin",""));
    for(const item of initialRooms)if(idOk(item.roomId)&&safeText(item.name,120))selector.add(new Option(item.name,item.roomId));
    const provider=make("select","");provider.id="provider-manager-filter";
    for(const [id,name] of [["","Tüm sağlayıcılar"],["codex","Codex"],["claude","Claude"],["gemini","Gemini"],["antigravity","Antigravity"],["__other__","Diğer AI"]])
      provider.add(new Option(name,id));
    if(/^[a-z][a-z0-9_-]{0,63}$/.test(initialProvider)&&!["codex","claude","gemini","antigravity"].includes(initialProvider))
      provider.add(new Option(providerName(initialProvider),initialProvider));
    if([...provider.options].some(item=>item.value===initialProvider))provider.value=initialProvider;
    const statusFilter=make("select","");statusFilter.id="provider-manager-status";
    statusFilter.add(new Option("Tüm durumlar",""));
    for(const item of statuses)statusFilter.add(new Option(sessionState(item),item));
    const feedback=box("notice","Önce alt oda seçip Oturumları getir'e basın.");feedback.setAttribute("role","status");
    const resultList=make("ul","provider-session-list");
    const count=box("small","");
    const capacityStatus=box("small","Kapasite henüz okunmadı.");capacityStatus.id="provider-manager-capacity-status";
    capacityStatus.setAttribute("role","status");
    let closed=false,epoch=0,controller=null,loading=false,rows=[],loadedId="",page=0;
    const modal=make("dialog","admin provider-session-dialog",title("AI oturumlarını yönet"));
    modal.setAttribute("aria-label","AI oturumlarını yönet");
    const current=()=>modal.open && !closed && startGeneration===generation && actor===owner &&
      !dirtyIdentity() && !busy && !pending && $("workspace").value===workspaceId;
    const clear=()=>{++epoch;controller?.abort();controller=null;loading=false;rows=[];loadedId="";page=0;resultList.replaceChildren();count.textContent="";capacityStatus.textContent="Kapasite henüz okunmadı.";};
    const close=btn("Kapat",()=>modal.close(),"dismiss");
    const load=btn("Oturumları getir",()=>read(),"primary");
    const roomOpen=btn("Odayı aç",()=>openSelected(null),"");
    const capacity=btn("Yerel kapasiteyi kontrol et",()=>void readCapacity());
    const prev=btn("Önceki",()=>{if(page>0){page--;renderRows();}}),
      next=btn("Sonraki",()=>{page++;renderRows();});
    const validSummaries=(data,roomId)=>Array.isArray(data?.sessions) && data.sessions.length<=1000 &&
      data.sessions.every(row=>row && idOk(row.sessionId) && row.roomId===roomId &&
        /^[a-z][a-z0-9_-]{0,63}$/.test(row.provider) && statuses.has(row.status) &&
        typeof row.ownedBySelf==="boolean" &&
        Object.keys(row).sort().join(",")===(row.ownedBySelf?"label,ownedBySelf,provider,roomId,sessionId,status":"ownedBySelf,provider,roomId,sessionId,status") &&
        (row.ownedBySelf ? safeText(row.label,120) : !Object.hasOwn(row,"label"))) &&
      new Set(data.sessions.map(row=>row.sessionId)).size===data.sessions.length;
    const validRoom=(data,id)=>Array.isArray(data?.rooms) && data.rooms.filter(row=>row?.roomId===id).length===1 &&
      data.rooms.some(row=>row.roomId===id && row.workspaceId===workspaceId && ["owner","editor","viewer"].includes(row.selfRole));
    function renderRows(){
      if(!current()){clear();load.disabled=roomOpen.disabled=capacity.disabled=true;feedback.textContent="Kimlik veya alan değişti. Sonuçlar temizlendi.";return;}
      const filtered=rows.filter(row=>(!provider.value || (provider.value==="__other__"?!["codex","claude","gemini","antigravity"].includes(row.provider):row.provider===provider.value)) &&
        (!statusFilter.value || statusFilter.value===row.status));
      page=Math.max(0,Math.min(page,Math.ceil(filtered.length/25)-1));
      resultList.replaceChildren(...filtered.slice(page*25,page*25+25).map(row=>{
        const caption=row.ownedBySelf?row.label:"Diğer üyenin oturumu";
        const content=box("stack",make("strong","",caption),line(providerTag(row.provider),sessionState(row.status),row.ownedBySelf?"Size ait":"Üye kaydı"));
        const item=make("li","provider-session-row",content);
        if(row.ownedBySelf)item.append(btn("Oturumu aç",loading?null:()=>openSelected(row),"provider-open-session"));
        return item;
      }));
      if(loadedId && !filtered.length)resultList.append(make("li","small","Bu filtrede oturum yok."));
      count.textContent=loadedId?filtered.length+" / "+rows.length+" yerel oturum · "+(filtered.length?Math.floor(page*25)+1:0)+"–"+Math.min((page+1)*25,filtered.length):"";
      load.disabled=capacity.disabled=loading||!selector.value;
      roomOpen.disabled=loading||!loadedId||loadedId!==selector.value;
      prev.disabled=loading||page===0;next.disabled=loading||(page+1)*25>=filtered.length;
    }
    async function lookup(id,signal){
      const scope=await api("GET","/api/workspaces/"+path(workspaceId)+"/rooms",undefined,{signal,expectedStatus:200});
      if(!validRoom(scope,id))throw Error("scope");
      const listed=await api("GET","/api/rooms/"+path(id)+"/session-summaries",undefined,{signal,expectedStatus:200});
      if(!validSummaries(listed,id))throw Error("scope");
      return listed.sessions;
    }
    async function read(){
      if(!current()||loading||!selector.value)return;
      clear();const id=selector.value,stamp=epoch;
      controller=new AbortController();const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
      loading=true;feedback.textContent="Seçilen odanın yerel kayıtları okunuyor…";renderRows();
      try{
        const data=await lookup(id,signal);
        if(!current()||stamp!==epoch||selector.value!==id)return;
        rows=data;loadedId=id;feedback.textContent="Yerel oturum kayıtları; sağlayıcı hesabı veya kurulum doğrulaması değildir.";
      }catch{if(current()&&stamp===epoch)feedback.textContent="Oturum kayıtları doğrulanamadı. Odayı yeniden seçip kontrol edin.";}
      finally{if(stamp===epoch&&current()){loading=false;controller=null;renderRows();}}
    }
    async function readCapacity(){
      if(!current()||loading||!selector.value)return;
      const id=selector.value,stamp=++epoch;
      controller=new AbortController();const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
      loading=true;capacityStatus.textContent="Yerel rezervasyonlar okunuyor…";renderRows();
      try{
        const data=await api("GET","/api/rooms/"+path(id)+"/acp-capacity",undefined,{signal,expectedStatus:200});
        if(!current()||stamp!==epoch||selector.value!==id)return;
        const keys="availableForRoom,maxPerRoom,maxTotal,occupiedRoom,occupiedTotal,roomId,shuttingDown,source";
        if(!data||Object.keys(data).sort().join(",")!==keys||data.roomId!==id||data.source!=="local-acp-reservations"||
          ![data.maxTotal,data.maxPerRoom,data.occupiedTotal,data.occupiedRoom,data.availableForRoom].every(v=>Number.isSafeInteger(v)&&v>=0&&v<=50)||
          data.maxTotal<1||data.maxPerRoom<1||data.maxPerRoom>data.maxTotal||data.occupiedTotal>data.maxTotal||
          data.occupiedRoom>data.maxPerRoom||data.occupiedRoom>data.occupiedTotal||typeof data.shuttingDown!=="boolean"||
          data.availableForRoom!==(data.shuttingDown?0:Math.min(data.maxTotal-data.occupiedTotal,data.maxPerRoom-data.occupiedRoom)))throw Error("capacity");
        capacityStatus.textContent="Yerel işlem yuvası: "+data.occupiedTotal+" / "+data.maxTotal+
          " · Seçili oda: "+data.occupiedRoom+" / "+data.maxPerRoom+" · Kullanılabilir: "+data.availableForRoom+
          (data.shuttingDown?" · Sistem kapanıyor.":". Başlatılan, başlatılmakta veya kapanmakta olan rezervasyonlar; gerçek AI hesabı veya model kotası değildir.");
      }catch(error){
        if(current()&&stamp===epoch)capacityStatus.textContent=/^(401|403):/.test(error?.message||"")
          ?"Toplam yerel kapasiteyi yalnız platform sahibi görebilir.":"Yerel kapasite doğrulanamadı; değer gösterilmedi.";
      }finally{if(current()&&stamp===epoch){loading=false;controller=null;renderRows();}}
    }
    async function openSelected(row){
      if(!current()||loading||!loadedId||selector.value!==loadedId)return;
      const id=loadedId,stamp=++epoch;
      controller=new AbortController();const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
      loading=true;feedback.textContent="Güncel kapsam ve kayıt kontrol ediliyor…";renderRows();
      try{
        const latest=await lookup(id,signal);
        if(!current()||stamp!==epoch||selector.value!==id)return;
        const match=row&&latest.find(item=>item.sessionId===row.sessionId&&item.ownedBySelf&&
          item.provider===row.provider&&item.label===row.label);
        if(row&&!match)throw Error("stale");
        // Existing room view opens only after exact selected room and session
        // recheck. Full legacy room list is fetched solely for that navigation.
        if(!rooms.some(item=>item.roomId===id&&item.workspaceId===workspaceId))throw Error("stale");
        const full=await api("GET","/api/rooms/"+path(id)+"/sessions",undefined,{signal,expectedStatus:200});
        if(!current()||stamp!==epoch||selector.value!==id)return;
        if(!Array.isArray(full?.sessions)||full.sessions.length>1000||!full.sessions.every(item=>item&&item.roomId===id&&idOk(item.sessionId)&&
           safeText(item.label,120)&&idOk(item.ownerUserId)&&/^[a-z][a-z0-9_-]{0,63}$/.test(item.provider)&&statuses.has(item.status)&&typeof item.messagingEnabled==="boolean")||
           new Set(full.sessions.map(item=>item.sessionId)).size!==full.sessions.length)throw Error("stale");
        if(row&&!full.sessions.some(item=>item.sessionId===row.sessionId&&item.ownerUserId===owner&&
           item.provider===row.provider&&item.label===row.label))throw Error("stale");
        modal.close();
        $("room").value=id;clearScopePanels();clearPrivate();sessions=full.sessions;
        fill("session",sessions,"sessionId",item=>item.label+" · "+item.provider+" · "+item.status,"Oturum yok");
        // No automatic session selection when opening only a room.
        $("session").value=row?.sessionId||"";syncRecipients();controls();go("detail");
      }catch{if(current()&&stamp===epoch){rows=[];loadedId="";feedback.textContent="Oda veya oturum artık doğrulanamadı. Yeniden listeleyin.";}}
      finally{if(current()&&stamp===epoch){loading=false;controller=null;renderRows();}}
    }
    selector.addEventListener("change",()=>{clear();feedback.textContent="Oda seçildi. Oturumları getirin.";renderRows();});
    for(const filter of [provider,statusFilter])filter.addEventListener("change",()=>{page=0;renderRows();});
    const monitor=new MutationObserver(()=>{if(!current()&&!closed)renderRows();});
    monitor.observe($("identity-detail"),{childList:true,subtree:true});
    modal.append(line(box("small","Çalışma alanı: "+(workspaces.find(item=>item.workspaceId===workspaceId)?.name||"—")),close),
      make("p","small","Kendi bilgisayarınızdaki oturum kayıtlarını seçin. Hiçbir sağlayıcı başlatılmaz; diğer üyelerin oturum etiketleri gösterilmez."),
      box("stack",make("label","","Alt oda",selector),line(load,roomOpen),capacity,capacityStatus,make("label","","Sağlayıcı",provider),
        make("label","","Durum",statusFilter)),feedback,count,resultList,line(prev,next));
    modal.addEventListener("close",()=>{closed=true;monitor.disconnect();clear();modal.remove();
      if(view==="home"&&currentGenerationMatches())restoreRoomFocus(opener?.isConnected?opener:
        [...$("screen").querySelectorAll("[data-provider-manager]")].find(button=>button.dataset.providerManager===openerKey));},{once:true});
    const currentGenerationMatches=()=>startGeneration===generation&&actor===owner&&!dirtyIdentity()&&$("workspace").value===workspaceId;
    document.body.append(modal);modal.showModal();selector.focus();renderRows();
  }
  const providerManagerAction=(label,key="")=>{
    const button=btn(label,!busy&&!pending&&!dirtyIdentity()&&$("workspace").value?()=>providerSessionsDialog(key):null);
    button.dataset.providerManager=key||"all";
    // Repeated card labels alone are indistinguishable in screen-reader
    // button navigation. Preserve the visible text and name each filter.
    if(key){
      const name=(key==="__other__"?"Diğer AI":providerName(key))+" · "+label;
      button.setAttribute("aria-label",name);
      if(!button.disabled)button.title=name;
    }
    return button;
  };

  // Normal room creation stays in the room view instead of sending the user
  // through the technical settings panel. Each dialog captures its scope;
  // creation and a subsequent read-back are explicitly distinguished.
  // Bound these short metadata/write/read-back operations only. ACP prompts
  // have a different lifecycle and are deliberately not given this deadline.
  const roomDialogDeadline = () => ({ signal: AbortSignal.timeout(15_000) });
  // Human-edited room checklist. This is independent from AI handoff
  // execution, consent and provider sessions. No operation invokes an AI.
  const uncertainRoomTaskWrites=new Map();
  function roomTasksDialog() {
    const roomId=$("room").value, workspaceId=$("workspace").value, openedActor=actor,
      openedGeneration=generation, openedRoomRole=roomRole(), openedWorkspaceRole=workspaceRole();
    const canRead=()=>!dirtyIdentity()&&Boolean(roomId&&workspaceId)&&
      ["owner","editor","viewer"].includes(roomRole())&&["owner","editor","viewer"].includes(workspaceRole());
    if(busy||pending||!canRead()||document.querySelector("dialog[open]"))return;
    const opener=document.activeElement, scope=[generation,openedActor,workspaceId,roomId].join("\u0000");
    const current=()=>modal.open&&openedGeneration===generation&&openedActor===actor&&
      $("workspace").value===workspaceId&&$("room").value===roomId&&
      openedRoomRole===roomRole()&&openedWorkspaceRole===workspaceRole()&&canRead();
    const canWrite=()=>current()&&mayWrite(roomRole())&&mayWrite(workspaceRole());
    const pathBase="/api/rooms/"+path(roomId)+"/tasks";
    const modal=make("dialog","admin room-tasks-dialog"), controller=new AbortController();
    const heading=title("Oda görevleri");heading.id="room-task-dialog-title";
    modal.setAttribute("aria-labelledby",heading.id);
    const feedback=box("small","Oda görevleri yükleniyor…");feedback.id="room-task-feedback";
    feedback.setAttribute("role","status");feedback.setAttribute("aria-live","polite");
    const list=box("stack");list.setAttribute("aria-label","Manuel oda görevleri");
    const summary=box("small","Görevler henüz doğrulanmadı.");
    const search=make("input","");search.id="room-task-search";search.type="search";search.maxLength=200;search.autocomplete="off";
    search.placeholder="Görev ara";
    const filter=make("select","");filter.id="room-task-filter";
    for(const [id,name] of [["all","Tümü"],["open","Açık"],["completed","Tamamlandı"]])filter.add(new Option(name,id));
    const pageInfo=box("small",""),pagePrev=btn("Önceki görevler",()=>{if(pageIndex>0){pageIndex--;render();}}),
      pageNext=btn("Sonraki görevler",()=>{pageIndex++;render();});
    const taskFilters=box("room-task-filters",make("label","","Görev ara",search),make("label","","Durum",filter));
    const pageNav=line(pagePrev,pageInfo,pageNext);pageNav.classList.add("room-task-page-nav");
    let pageIndex=0;
    search.addEventListener("input",()=>{pageIndex=0;render();});
    filter.addEventListener("change",()=>{pageIndex=0;render();});
    const close=btn("Kapat",()=>modal.close()), refresh=btn("Listeyi yenile",()=>void load());
    const abandon=btn("Yeni işleme geç",()=>{
      if(loading||!canWrite()||!rowsVerified||!uncertainRoomTaskWrites.has(scope))return;
      if(!confirm("Önceki işlemin sonucunu listeden kontrol ettiğinizi onaylıyor musunuz? Eski istek yeniden gönderilmeyecek."))return;
      uncertainRoomTaskWrites.delete(scope);feedback.textContent="Yeni bağımsız işlem yapabilirsiniz. Eski istek tekrarlanmadı.";render();
    });
    const field=make("input","");field.id="room-task-create-title";field.maxLength=200;field.required=true;
    const create=make("button","primary","Görev oluştur");create.type="submit";
    const form=make("form","stack",make("label","", "Yeni görev adı",field),box("small","1–200 karakter; kullanıcı veya AI hesabı bilgisi eklemeyin."),create);
    form.addEventListener("submit",event=>{
      event.preventDefault();
      if(!writeAllowed()||!validTitle(field.value))return;
      void write("POST",pathBase,{title:field.value},null);
    });
    const safeText=(value,cap)=>typeof value==="string"&&value.length>0&&value.length<=cap&&
      value.trim()===value&&!/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value)&&
      (!token||!value.toLowerCase().includes(token.toLowerCase()));
    const validTitle=value=>safeText(value,200);
    const iso=value=>typeof value==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
      Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
    const validRow=row=>row&&typeof row==="object"&&!Array.isArray(row)&&
      Object.keys(row).sort().join(",")==="completed,createdAt,revision,roomId,taskId,title,updatedAt"&&
      row.roomId===roomId&&safeText(row.taskId,128)&&validTitle(row.title)&&typeof row.completed==="boolean"&&
      Number.isSafeInteger(row.revision)&&row.revision>=1&&iso(row.createdAt)&&iso(row.updatedAt)&&row.updatedAt>=row.createdAt;
    const readRows=reply=>reply&&typeof reply==="object"&&!Array.isArray(reply)&&
      Object.keys(reply).sort().join(",")==="roomId,tasks"&&reply.roomId===roomId&&Array.isArray(reply.tasks)&&
      reply.tasks.length<=100&&reply.tasks.every(validRow)&&new Set(reply.tasks.map(row=>row.taskId)).size===reply.tasks.length
      ? reply.tasks : null;
    const same=(a,b)=>!!a&&validRow(a)&&validRow(b)&&["taskId","roomId","title","completed","revision","createdAt","updatedAt"].every(k=>a[k]===b[k]);
    const options=status=>({expectedStatus:status,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});
    let rows=[],rowsVerified=false,loading=false;
    const writeAllowed=()=>canWrite()&&!loading&&rowsVerified&&!uncertainRoomTaskWrites.has(scope)&&uncertainRoomTaskWrites.size<32;
    function render() {
      if(!current()){
        rows=[];rowsVerified=false;list.replaceChildren();summary.textContent="Oda veya yetki değişti.";
        form.hidden=true;refresh.disabled=true;abandon.hidden=true;taskFilters.hidden=pageNav.hidden=true;
        feedback.textContent="Görev kapsamı artık doğrulanamıyor; pencereyi kapatın.";return;
      }
      refresh.disabled=loading;form.hidden=!canWrite();field.disabled=!writeAllowed()||rows.length>=100;
      create.disabled=field.disabled||!validTitle(field.value);
      abandon.hidden=!uncertainRoomTaskWrites.has(scope)||!rowsVerified||!canWrite();
      abandon.disabled=loading;
      taskFilters.hidden=!rowsVerified;pageNav.hidden=!rowsVerified;
      search.disabled=filter.disabled=loading;
      if(!rowsVerified){list.replaceChildren();summary.textContent="Görev listesi doğrulanmadı.";return;}
      const query=search.value.trim().toLocaleLowerCase("tr");
      const displayed=rows.filter(row=>(filter.value==="all"||(filter.value==="completed"&&row.completed)||(filter.value==="open"&&!row.completed))&&
        (!query||row.title.toLocaleLowerCase("tr").includes(query)));
      const pageSize=12;
      pageIndex=Math.max(0,Math.min(pageIndex,Math.ceil(displayed.length/pageSize)-1));
      const shown=displayed.slice(pageIndex*pageSize,(pageIndex+1)*pageSize);
      summary.textContent=rows.filter(row=>row.completed).length+" / "+rows.length+" tamamlandı";
      pageInfo.textContent=displayed.length ? (pageIndex*pageSize+1)+"–"+Math.min((pageIndex+1)*pageSize,displayed.length)+" / "+displayed.length+" görünen" : "0 görünen";
      pagePrev.disabled=loading||pageIndex===0;pageNext.disabled=loading||(pageIndex+1)*pageSize>=displayed.length;
      list.replaceChildren(...(shown.length?shown.map(row=>{
        const name=make("input","");name.value=row.title;name.maxLength=200;
        name.setAttribute("aria-label","Görev adını düzenle: "+row.title);
        const save=btn("Adı kaydet",()=>void write("PATCH",pathBase+"/"+path(row.taskId),{expectedRevision:row.revision,title:name.value},row));
        const toggle=btn(row.completed?"Yeniden aç":"Tamamla",()=>void write("PATCH",pathBase+"/"+path(row.taskId),{expectedRevision:row.revision,completed:!row.completed},row));
        toggle.setAttribute("aria-label",(row.completed?"Yeniden aç: ":"Tamamla: ")+row.title);
        const editable=writeAllowed();name.disabled=!editable;save.disabled=true;toggle.disabled=!editable;
        name.addEventListener("input",()=>{save.disabled=!writeAllowed()||!validTitle(name.value)||name.value===row.title;});
        const label=box("small room-task-state"+(row.completed?" completed":""),row.completed?"Tamamlandı":"Açık");
        const edit=btn("Düzenle",()=>{
          editFields.hidden=false;edit.hidden=true;name.focus();name.select();
        });
        edit.setAttribute("aria-label","Düzenle: "+row.title);edit.disabled=!editable;
        const cancelEdit=btn("Vazgeç",()=>{
          name.value=row.title;save.disabled=true;editFields.hidden=true;edit.hidden=false;edit.focus();
        });
        const editFields=box("stack room-task-edit",name,line(save,cancelEdit));editFields.hidden=true;
        return box("room-task-row",box("room-task-header",box("room-task-info",make("strong","",row.title),label),
          ...(canWrite()?[box("room-task-actions",edit,toggle)]:[])),...(canWrite()?[editFields]:[]));
      }):[box("small",rows.length?"Seçili filtrede görev yok.":"Henüz oda görevi yok. AI başlatmadan manuel görev oluşturabilirsiniz.")]));
    }
    field.addEventListener("input",()=>{create.disabled=!writeAllowed()||rows.length>=100||!validTitle(field.value);});
    async function readCurrent(){
      const result=readRows(await api("GET",pathBase,undefined,options(200)));
      if(!current()||!result)throw new Error("unverified");
      rows=result;rowsVerified=true;return rows;
    }
    async function load(){
      if(!current()||loading)return;
      loading=true;rowsVerified=false;feedback.textContent="Oda görevleri okunuyor…";render();
      try{await readCurrent();feedback.textContent=uncertainRoomTaskWrites.has(scope)
        ?"Önceki yazma sonucu belirsiz. Listeyi inceleyip yalnız açık onayla yeni işleme geçin."
        : uncertainRoomTaskWrites.size>=32 ? "Önceki belirsiz işlemleri önce doğrulayın; yeni yazma geçici olarak kapalı." : "Oda görevleri doğrulandı.";}
      catch{rows=[];rowsVerified=false;if(current())feedback.textContent="Oda görevleri doğrulanamadı. Yenileyin veya pencereyi kapatın.";}
      finally{loading=false;if(current())render();}
    }
    async function write(method,url,body,previous){
      if(!writeAllowed()||uncertainRoomTaskWrites.size>=32)return;
      if(method==="POST"&&(!validTitle(body.title)||rows.length>=100))return;
      if(method==="PATCH"&&(!previous||!rows.some(row=>same(row,previous))))return;
      const oldIds=new Set(rows.map(row=>row.taskId));
      // A POST without a client-generated ID must never be replayed when
      // its outcome is ambiguous. A later authoritative list is not proof
      // which concurrent request created a similarly named task.
      uncertainRoomTaskWrites.set(scope,true);
      loading=true;feedback.textContent="İşlem ve güncel liste doğrulanıyor…";render();
      try{
        const reply=await api(method,url,body,options(method==="POST"?201:200));
        if(!current()||!reply||Object.keys(reply).join(",")!=="task"||!validRow(reply.task))throw Error("unverified");
        const task=reply.task;
        if(method==="POST"?(oldIds.has(task.taskId)||task.revision!==1||task.title!==body.title||task.completed!==false):
          task.taskId!==previous.taskId||task.revision!==previous.revision+1||task.createdAt!==previous.createdAt||
            task.title!==(body.title??previous.title)||task.completed!==(body.completed??previous.completed))throw Error("unverified");
        await readCurrent();
        if(!rows.some(row=>same(row,task)))throw Error("unverified");
        uncertainRoomTaskWrites.delete(scope);if(method==="POST")field.value="";
        feedback.textContent="Görev değişikliği güncel odada doğrulandı.";
      }catch(error){
        rowsVerified=false;rows=[];
        if(current()&&method==="PATCH"&&/^409:/.test(error?.message||"")){
          // A revision conflict is a definite rejection, unlike a lost
          // response. Do not leave the scope in the ambiguous-write lock.
          uncertainRoomTaskWrites.delete(scope);
          feedback.textContent="Görev başka bir düzenleyici tarafından değiştirildi. Bu değişiklik uygulanmadı; güncel listeyi yenileyin.";
        }else if(current())feedback.textContent="İşlem sonucu doğrulanamadı; tekrar gönderilmedi. Listeyi yenileyip kontrol edin.";
      }finally{loading=false;if(current())render();}
    }
    const monitor=new MutationObserver(()=>{if(modal.open&&!current()){controller.abort();render();}});
    monitor.observe($("identity-detail"),{childList:true,subtree:true});
    modal.append(line(heading,close),box("small","Bu listeyi insanlar düzenler. AI başlatmaz, başka cihaz veya oda ile otomatik paylaşım yapmaz."),
      line(refresh,abandon),feedback,summary,form,taskFilters,list,pageNav);
    modal.addEventListener("close",()=>{controller.abort();monitor.disconnect();rows=[];modal.remove();restoreRoomFocus(opener);},{once:true});
    document.body.append(modal);modal.showModal();render();close.focus({preventScroll:true});void load();
  }
  const roomTasksAction=label=>btn(label,!busy&&!pending&&!dirtyIdentity()&&Boolean($("room").value)&&
    ["owner","editor","viewer"].includes(roomRole())?roomTasksDialog:null);
  function createRoomDialog(kind, firstTemplateId = null) {
    const isWorkspace = kind === "workspace";
    // A first-use template shortcut creates only an explicitly named empty
    // workspace. Its separate versioned template dialog is the next consent.
    const firstTemplate = firstTemplateId === null ? null : templates.find(item => item[2] === firstTemplateId);
    if (firstTemplateId !== null && (!isWorkspace || !firstTemplate || view !== "rooms" || $("workspace").value)) return;
    const canCreate = () => !busy && !pending && !dirtyIdentity() &&
      (firstTemplate ? !$("workspace").value : isWorkspace || (Boolean($("workspace").value) && mayWrite(workspaceRole())));
    if (!canCreate() || document.querySelector("dialog[open]")) return;
    const scope = scopeStamp(), startedGeneration = generation, startedView = view, startedActor = actor;
    const workspaceId = $("workspace").value;
    const workspaceName = workspaces.find(item => item.workspaceId === workspaceId)?.name;
    const heading = firstTemplate ? "Önce çalışma odası oluştur" : isWorkspace ? "Yeni çalışma odası" : "Yeni alt oda";
    const labelText = isWorkspace ? "Çalışma odasının adı" : "Alt odanın adı";
    const input = make("input", "");
    input.id = "room-create-name";
    input.maxLength = 120;
    input.required = true;
    input.autocomplete = "off";
    input.placeholder = isWorkspace ? "Örn. Oyun geliştirme" : "Örn. Test odası";
    const hint = box("small", firstTemplate
      ? firstTemplate[1] + " hazır odaları için önce boş bir yerel çalışma odası oluşturun. Sonraki adımda şablonun alt odalarını ayrıca seçip onaylayacaksınız. AI veya araç yetkisi verilmez."
      : isWorkspace
        ? "Bu işlem boş bir yerel çalışma odası oluşturur. AI başlatmaz, eklenti bağlamaz veya P2P erişimi açmaz."
        : "Alt oda yalnız seçili çalışma alanında oluşturulur. AI ve araç izinleri otomatik verilmez.");
    hint.id = "room-create-hint";
    const feedback = box("notice");
    feedback.id = "room-create-feedback";
    feedback.setAttribute("role", "status");
    feedback.setAttribute("aria-live", "polite");
    input.setAttribute("aria-describedby", hint.id + " " + feedback.id);
    const form = make("form", "stack");
    const submit = make("button", "primary", firstTemplate ? "Çalışma odası oluştur ve devam et" : isWorkspace ? "Oda oluştur" : "Alt oda ekle");
    submit.type = "submit";
    const close = btn("Vazgeç", () => modal.close(), "dismiss");
    const modal = make("dialog", "admin room-create",
      title(heading),
      ...(isWorkspace ? [] : [box("small", "Çalışma odası: " + (workspaceName || "—"))]),
      form,
    );
    modal.setAttribute("aria-label", heading);
    modal.setAttribute("aria-describedby", hint.id);
    form.append(make("label", "", labelText, input), hint, feedback, line(close, submit));
    let submitted = false, writing = false, navigating = false;
    const canSubmit = () => scope === scopeStamp() && canCreate() && modal.open && startedView === view && startedGeneration === generation && startedActor === actor;
    const validate = () => {
      const name = input.value.trim();
      const whitespaceOnly = input.value.length > 0 && !name;
      if (whitespaceOnly) {
        input.setAttribute("aria-invalid", "true");
        feedback.textContent = "Oda adı yalnız boşluk içeremez. Anlamlı bir ad yazın.";
      } else if (name.length > 120) {
        input.setAttribute("aria-invalid", "true");
        feedback.textContent = "Oda adı en fazla 120 karakter olabilir.";
      } else {
        input.removeAttribute("aria-invalid");
        if (feedback.textContent.startsWith("Oda adı ")) feedback.textContent = "";
      }
      submit.disabled = submitted || !name || name.length > 120 || !canSubmit();
    };
    input.addEventListener("input", validate);
    modal.addEventListener("cancel", event => { if (writing) event.preventDefault(); });
    modal.addEventListener("close", () => {
      modal.remove();
      if (firstTemplate && !navigating && scope === scopeStamp() && startedView === view) {
        const opener = Array.from($("screen").querySelectorAll("[data-room-template-id]")).find(button => button.dataset.roomTemplateId === firstTemplateId);
        restoreRoomFocus(opener);
      }
      syncShellStatus();
    });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const name = input.value.trim();
      if (submitted || writing) return;
      if (!name) {
        input.setAttribute("aria-invalid", "true");
        feedback.textContent = "Oda adı boş olamaz. Anlamlı bir ad yazın.";
        input.focus(); return;
      }
      if (name.length > 120) {
        input.setAttribute("aria-invalid", "true");
        feedback.textContent = "Oda adı en fazla 120 karakter olabilir.";
        input.focus(); return;
      }
      if (!canSubmit()) {
        feedback.textContent = "Kapsam değişmiş olabilir. Pencereyi kapatıp çalışma odasını yenileyin.";
        validate(); return;
      }
      submitted = true;
      writing = true;
      input.disabled = true; submit.disabled = true; close.disabled = true;
      feedback.textContent = "Oda oluşturuluyor…";
      let createdId = "", verified = false;
      await run(async () => {
        // Do not read a changed selection after the request begins.
        const options = roomDialogDeadline();
        const response = isWorkspace
          ? await api("POST", "/api/workspaces", { name }, options)
          : await api("POST", "/api/workspaces/" + path(workspaceId) + "/rooms", { name }, options);
        const record = isWorkspace ? response.workspace : response.room;
        createdId = isWorkspace ? record?.workspaceId : record?.roomId;
        if (typeof createdId !== "string" || !createdId || record.name !== name) {
          throw new Error("Oluşturma yanıtı doğrulanamadı. Tekrar denemeden önce listeyi yenileyin.");
        }
        clearPrivate(); clearRecommendation();
        if (isWorkspace) {
          await loadWorkspaces(createdId, undefined, undefined, options);
          verified = $("workspace").value === createdId &&
            workspaces.some(item => item.workspaceId === createdId && item.name === name);
        } else {
          await loadRooms(createdId, undefined, options);
          verified = $("workspace").value === workspaceId && $("room").value === createdId &&
            rooms.some(item => item.roomId === createdId && item.name === name);
        }
        if (!verified) throw new Error("Oda oluşturuldu ancak güncel listede doğrulanamadı.");
        output(response);
      }, "Oda oluşturuldu ve listede doğrulandı.");
      writing = false;
      if (!modal.open) return;
      if (verified && !dirtyIdentity() && startedGeneration === generation && startedActor === actor && startedView === view) {
        navigating = true;
        modal.close(); go(isWorkspace ? "rooms" : "detail");
        // The selected workspace must be the exact verified new one and still
        // writable. No template POST is issued here; the dialog asks separately.
        if (firstTemplate && $("workspace").value === createdId && mayWrite(workspaceRole()) && !busy && !pending) void templateDialog(firstTemplateId);
      } else {
        // Creation can have succeeded even if transport or read-back failed.
        // Do not replay a non-idempotent POST or label an unknown outcome a failure.
        feedback.textContent = createdId
          ? "Oda oluşturma yanıtı alındı ancak güncel liste doğrulanamadı. Kapatıp Yenile'ye basın."
          : "Oluşturma isteği doğrulanamadı. Tekrar denemeden önce kapatıp Yenile'ye basın.";
        if (startedGeneration === generation) status(feedback.textContent);
        close.textContent = "Kapat"; close.disabled = false; close.focus();
      }
    });
    document.body.append(modal);
    modal.showModal();
    input.focus(); validate();
  }
  function cloneRoomDialog(sourceRoom) {
    const workspaceId = $("workspace").value, sourceRoomId = sourceRoom?.roomId;
    const actorAtOpen = actor, generationAtOpen = generation, scope = scopeStamp(), roleAtOpen = workspaceRole();
    const permitted = () => !busy && !pending && !dirtyIdentity() && sourceRoom &&
      sourceRoom.ownerUserId === actorAtOpen && sourceRoomId === $("room").value &&
      roomRole() === "owner" && mayWrite(workspaceRole());
    if (!permitted() || document.querySelector("dialog.room-clone[open]")) return;

    const input = make("input", "");
    input.id = "room-clone-name"; input.maxLength = 120; input.required = true;
    input.autocomplete = "off"; input.placeholder = "Örn. Yeni test odası";
    input.setAttribute("aria-describedby", "room-clone-scope");
    const consent = make("input", ""); consent.type = "checkbox"; consent.id = "room-clone-consent";
    const hint = box("small", "Yalnızca bilinen sürümlü oda türü korunur. Yeni odada sadece siz sahip olursunuz; AI oturumları ve hesapları, talimatlar/açıklama, kaynaklar ve repo URL’leri, eklentiler, izinler, üyeler, mesajlar, görevler, günlükler ve süreç durumu kopyalanmaz.");
    hint.id = "room-clone-scope";
    const feedback = box("notice", "Yeni oda adı girin ve boş kapsamı onaylayın.");
    feedback.setAttribute("role", "status"); feedback.setAttribute("aria-live", "polite");
    const form = make("form", "stack");
    const submit = make("button", "primary", "Boş şablon olarak oluştur"); submit.type = "submit";
    const close = btn("Vazgeç", () => modal.close(), "dismiss");
    const modal = make("dialog", "admin room-clone",
      title("Boş oda şablonu olarak kopyala"),
      box("small", "Kaynak oda: " + sourceRoom.name),
      form);
    modal.setAttribute("aria-label", "Boş oda şablonu olarak kopyala");
    form.append(make("label", "", "Yeni oda adı", input), hint,
      make("label", "clone-consent", consent, make("span", "", "Yalnızca oda türünü kopyalayıp boş ve bağımsız oda oluşturacağımı onaylıyorum.")),
      feedback, line(close, submit));

    let writing = false, submitted = false, postSent = false, invalidated = false, closed = false, controller = null;
    const sameScope = () => modal.open && !closed && !invalidated && generation === generationAtOpen &&
      actor === actorAtOpen && !dirtyIdentity() && scope === scopeStamp() &&
      $("workspace").value === workspaceId && $("room").value === sourceRoomId &&
      sourceRoom.ownerUserId === actorAtOpen && roomRole() === "owner" && workspaceRole() === roleAtOpen && mayWrite(workspaceRole());
    const clearSensitive = () => { input.value = ""; consent.checked = false; };
    const stale = () => {
      if (invalidated || closed) return;
      invalidated = true; controller?.abort(); clearSensitive(); input.disabled = consent.disabled = submit.disabled = true;
      feedback.textContent = postSent ? "Kimlik, oda veya yetki kapsamı değişti. İşlem sonucu doğrulanamadı; oda listesini yetkili kimlikle Yenile üzerinden kontrol edin." : "Kimlik, oda veya yetki kapsamı değişti. Kopyalama isteği gönderilmedi.";
    };
    const check = () => { if (sameScope()) return true; stale(); return false; };
    const cleanName = () => input.value.trim();
    const validName = () => {
      const value = cleanName();
      return value.length > 0 && value.length <= 120 && !/[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value);
    };
    const validate = () => { submit.disabled = submitted || !check() || !validName() || !consent.checked; };
    const closeInvalid = () => {
      if (closed) return; closed = true; controller?.abort(); observer.disconnect();
      document.removeEventListener("change", guard); document.removeEventListener("input", guard);
      modal.remove(); syncShellStatus();
      const target = menuTrigger?.isConnected && menuTrigger.getClientRects().length ? menuTrigger : $("screen");
      if (!document.querySelector("dialog[open]") && target?.isConnected) target.focus({ preventScroll: true });
    };
    const menuTrigger = document.activeElement?.closest?.("details.menu")?.querySelector("summary");
    const guard = () => { if (!sameScope()) stale(); else validate(); };
    const observer = new MutationObserver(guard);
    for (const id of ["identity-detail", "workspace", "room", "screen"]) {
      const node = $(id); if (node) observer.observe(node, { childList: true, subtree: id === "screen", attributes: id !== "screen" });
    }
    input.addEventListener("input", validate); consent.addEventListener("change", validate);
    modal.addEventListener("cancel", event => { if (writing && !invalidated) event.preventDefault(); });
    modal.addEventListener("close", closeInvalid);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const name = cleanName();
      if (writing || submitted || !validName() || !consent.checked || !check()) { validate(); return; }
      const operationId = "room_" + crypto.randomUUID().replaceAll("-", "");
      submitted = true; writing = true; input.disabled = consent.disabled = submit.disabled = close.disabled = true;
      feedback.textContent = "Kopyalama isteği gönderiliyor…";
      controller = new AbortController();
      const timer = setTimeout(() => controller?.abort(), 15_000);
      const options = { signal: controller.signal };
      let returnedRoom = null;
      try {
      try {
        // Fresh authority and absence read. The generated room ID is also the
        // one-shot operation ID; a POST is never retried after any outcome.
        const authority = await api("GET", "/api/workspaces", undefined, options);
        if (!check()) return;
        const workspacesNow = authority?.workspaces;
        if (!Array.isArray(workspacesNow) || workspacesNow.filter(item => item?.workspaceId === workspaceId).length !== 1 ||
            workspacesNow.find(item => item?.workspaceId === workspaceId)?.selfRole !== roleAtOpen) {
          feedback.textContent = "Güncel çalışma alanı yetkisi değişti. Kopyalama gönderilmedi; Yenile ile tekrar kontrol edin.";
          return;
        }
        const before = await api("GET", "/api/workspaces/" + path(workspaceId) + "/rooms", undefined, options);
        if (!check()) return;
        if (!Array.isArray(before?.rooms) || before.rooms.some(item => item?.roomId === operationId)) {
          feedback.textContent = "İşlem kimliği kullanılamıyor. Kopyalama gönderilmedi.";
          return;
        }
        postSent = true;
        const result = await api("POST", "/api/rooms/" + path(sourceRoomId) + "/clone-empty", { operationId, name }, options);
        if (!check()) return;
        if (result?.operationId === operationId && result?.room?.roomId === operationId &&
            result.room.workspaceId === workspaceId && result.room.ownerUserId === actorAtOpen &&
            result.room.name === name && (result.room.templateId === null || typeof result.room.templateId === "string")) {
          returnedRoom = result.room;
        }
      } catch {
        if (!check()) return;
        // The POST may have committed. Re-read the exact operation ID only;
        // never submit it a second time.
      } finally { clearTimeout(timer); controller = null; }

      if (!check()) return;
      let currentWorkspaceReply, currentRoomReply;
      try {
        currentWorkspaceReply = await api("GET", "/api/workspaces", undefined, roomDialogDeadline());
        if (!check()) return;
        currentRoomReply = await api("GET", "/api/workspaces/" + path(workspaceId) + "/rooms", undefined, roomDialogDeadline());
        if (!check()) return;
      } catch {
        if (check()) feedback.textContent = "Sonuç doğrulanamadı. Tekrar gönderilmeyecek; oda listesini Yenile ile kontrol edin.";
        return;
      }
      const workspaceRows = currentWorkspaceReply?.workspaces;
      const matchedWorkspaces = Array.isArray(workspaceRows) ? workspaceRows.filter(item => item?.workspaceId === workspaceId) : [];
      const workspaceRow = matchedWorkspaces.length === 1 ? matchedWorkspaces[0] : null;
      const roomRows = currentRoomReply?.rooms;
      const matches = Array.isArray(roomRows) ? roomRows.filter(item => item?.roomId === operationId) : [];
      const clone = matches.length === 1 ? matches[0] : null;
      const exact = clone && clone.workspaceId === workspaceId && clone.ownerUserId === actorAtOpen &&
        clone.name === name && clone.selfRole === "owner" &&
        (clone.templateId === null || typeof clone.templateId === "string") &&
        (!returnedRoom || returnedRoom.templateId === clone.templateId);
      if (!exact) {
        feedback.textContent = "Kopyalama sonucu doğrulanamadı. Tekrar gönderilmeyecek; oda listesini Yenile ile kontrol edin.";
        return;
      }
      if (!workspaceRow) { feedback.textContent = "Güncel çalışma alanı doğrulanamadı. Yeni oda otomatik seçilmedi."; return; }
      if (workspaceRow.selfRole !== roleAtOpen || !mayWrite(workspaceRow.selfRole)) {
        // The create may have committed just before a downgrade. Refresh the
        // source scope, but do not silently select the new room.
        workspaces = workspaceRows;
        rooms = roomRows;
        fill("workspace", workspaces, "workspaceId", item => item.name, "Çalışma alanı yok");
        fill("room", rooms, "roomId", item => item.name, "Oda yok");
        clearPrivate(); clearRecommendation();
        modal.close(); render(); status("Oda oluşturuldu; yetki değişti. Kaynak oda seçili kaldı ve yeni oda otomatik seçilmedi.");
        return;
      }
      if (!Array.isArray(roomRows) || !roomRows.some(item => item?.roomId === sourceRoomId && item.selfRole === "owner" && item.ownerUserId === actorAtOpen)) {
        feedback.textContent = "Kaynak oda yetkisi değişti. Sonuç kaydedildi ancak yeni oda seçilmedi; Yenile ile kontrol edin.";
        return;
      }
      workspaces = workspaceRows; rooms = roomRows;
      clearPrivate(); clearRecommendation(); clearScopePanels(); sessions = [];
      fill("workspace", workspaces, "workspaceId", item => item.name, "Çalışma alanı yok"); $("workspace").value = workspaceId;
      fill("room", rooms, "roomId", item => item.name, "Oda yok"); $("room").value = operationId;
      fill("session", [], "sessionId", item => item.label, "Oturum yok");
      modal.close(); go("detail"); status("Boş oda şablonu oluşturuldu ve oda listesinde doğrulandı.");
      } finally { writing = false; if (!closed) close.disabled = false; }
    });
    document.body.append(modal); modal.showModal(); input.focus(); validate();
  }
  async function templateDialog(templateId) {
    const canCreate = () => !busy && !pending && !dirtyIdentity() &&
      Boolean($("workspace").value) && mayWrite(workspaceRole());
    if (!canCreate() || document.querySelector("dialog.room-template-create[open]")) return;
    const scope = scopeStamp(), startedGeneration = generation, workspaceId = $("workspace").value;
    const openedView = view;
    const workspaceName = workspaces.find(item => item.workspaceId === workspaceId)?.name;
    const heading = "Hazır oda şablonu";
    const feedback = box("notice", "Sürümlü katalog yükleniyor…");
    feedback.setAttribute("role", "status");
    const body = box("stack"), close = btn("Vazgeç", () => modal.close(), "dismiss");
    const create = btn("Seçilen odaları oluştur", null, "primary");
    create.removeAttribute("title");
    const modal = make("dialog", "admin room-template-create", title(heading),
      box("small", "Çalışma odası: " + (workspaceName || "—")), body, feedback, line(close, create));
    modal.setAttribute("aria-label", heading);
    let writing = false, submitted = false, attemptKey, navigating = false;
    modal.addEventListener("cancel", event => { if (writing) event.preventDefault(); });
    modal.addEventListener("close", () => {
      modal.remove();
      if (!navigating && view === openedView && scope === scopeStamp() && !dirtyIdentity()) {
        const opener = Array.from($("screen").querySelectorAll("[data-room-template-id]"))
          .find(button => button.dataset.roomTemplateId === templateId);
        restoreRoomFocus(opener);
      }
      syncShellStatus();
    });
    document.body.append(modal); modal.showModal(); close.focus();
    let loaded = false;
    await run(async () => { await loadCatalog(roomDialogDeadline()); loaded = true; }, "Şablon kataloğu yüklendi.");
    if (!modal.open) return;
    if (!loaded || scope !== scopeStamp() || !canCreate()) {
      feedback.textContent = "Şablon doğrulanamadı veya çalışma alanı değişti. Kapatıp yeniden yükleyin."; return;
    }
    const choices = catalog.filter(item => item.templateId === templateId).sort((a,b) => b.version-a.version);
    if (!choices.length) { feedback.textContent = "Bu şablon güncel katalogda bulunamadı."; return; }
    const versions = make("select", ""); versions.id = "room-template-version";
    for (const item of choices) versions.add(new Option(templateLabel(item), item.versionId));
    const preview = box("stack");
    body.append(make("label", "", "Şablon sürümü", versions), preview,
      box("small", "Yalnız onayladığınız alt odalar oluşturulur. Henüz ajan çalıştırılmaz, kaynak bağlanmaz, AI hesabı paylaşılmaz veya izin verilmez."));
    const selected = () => choices.find(v => v.versionId === versions.value);
    const selectedKeys = () => Array.from(preview.querySelectorAll('input[type="checkbox"]:checked'), el => el.value);
    const ready = () => {
      const choice = selected();
      return modal.open && !submitted && scope === scopeStamp() && canCreate() && choice &&
        selectedKeys().length > 0 && !hasGameBatch(choice);
    };
    function renderChoice() {
      const choice = selected();
      preview.replaceChildren();
      feedback.textContent = "";
      if (!choice || !choice.rooms.length || !choice.rooms.every(r => typeof r.key === "string" && /^[a-z0-9][a-z0-9-]*$/.test(r.key)) ||
          new Set(choice.rooms.map(r => r.key)).size !== choice.rooms.length) {
        feedback.textContent = "Şablonun oda kimlikleri doğrulanamadı."; create.disabled = true; return;
      }
      preview.append(
        box("small", templateDescription(choice)),
        box("small", "Gerekli kaynak türleri (bu seçimde bağlı değil): " +
          (choice.requiredResources.map(resourceLabel).join(", ") || "tanımlı kaynak gereksinimi yok; bu, kaynakların bağlı olduğu anlamına gelmez")),
        box("small", "Bu seçim kaynakların varlığını denetlemez. Oda düzeni kurulur; aşağıdaki rol ve yetenekler yalnız öneridir, erişim izni değildir."),
      );
      for (const room of choice.rooms) {
        const check = make("input", ""); check.type = "checkbox"; check.value = room.key; check.checked = true;
        // Existing game preset uses a fixed idempotency receipt for the full
        // batch; keep that compatibility rather than changing the key's scope.
        check.disabled = choice.versionId === "game-development@1";
        check.addEventListener("change", () => { create.disabled = !ready(); });
        const [roomName, purpose, role] = templateRoomDetails(choice.templateId, room);
        preview.append(make("label", "template-room-choice", check,
          box("", make("strong", "", roomName),
            box("small", purpose),
            box("small", "Önerilen rol: " + role),
            box("small", "Yetenek önerileri (erişim sağlamaz): " + room.capabilityHints.map(capabilityLabel).join(", ")))));
      }
      if (hasGameBatch(choice)) feedback.textContent = "Oyun geliştirme odaları zaten var. Mevcut odaları kullanın.";
      create.disabled = !ready();
    }
    versions.addEventListener("change", renderChoice); renderChoice();
    versions.focus();
    create.addEventListener("click", async () => {
      if (!ready()) return;
      const choice = selected(), keys = selectedKeys();
      submitted = true; writing = true;
      create.disabled = true; close.disabled = true; versions.disabled = true;
      preview.querySelectorAll("input").forEach(input => { input.disabled = true; });
      feedback.textContent = "Seçilen odalar sunucuda oluşturuluyor…";
      let verified = false, createdIds = [];
      // A distinct explicit action receives its own receipt. The game preset's
      // historical one-click full batch retains its original stable key.
      attemptKey = choice.versionId === "game-development@1" ? "dashboard.game-development.v1" : "dashboard.template." + crypto.randomUUID();
      await run(async () => {
        const options = roomDialogDeadline();
        const data = await api("POST", "/api/workspaces/" + path(workspaceId) + "/room-templates/" + path(choice.versionId) + "/instantiate",
          choice.versionId === "game-development@1" ? { idempotencyKey: attemptKey } : { idempotencyKey: attemptKey, roomKeys: keys }, options);
        if (data.templateId !== choice.versionId || !Array.isArray(data.rooms) || data.rooms.length !== keys.length ||
            data.resourcesBound !== false || data.agentSessionsCreated !== false || data.permissionsGranted !== false ||
            data.rooms.some(r => typeof r.roomId !== "string" || !r.roomId)) throw new Error("Şablon yanıtı doğrulanamadı.");
        createdIds = data.rooms.map(r => r.roomId);
        if (new Set(createdIds).size !== keys.length) throw new Error("Şablon yanıtında yinelenen oda var.");
        clearPrivate(); clearRecommendation(); await loadRooms(createdIds[0], undefined, options);
        verified = $("workspace").value === workspaceId && createdIds.every(id => rooms.some(r => r.roomId === id));
        if (!verified) throw new Error("Oluşturulan odalar güncel listede doğrulanamadı.");
        output(data);
      }, "Hazır odalar oluşturuldu; ajan veya izin eklenmedi.");
      writing = false;
      if (!modal.open) return;
      if (verified && !dirtyIdentity()) { navigating = true; modal.close(); go("rooms"); }
      else {
        feedback.textContent = "Oluşturma sonucu doğrulanamadı. Kapatıp Yenile'ye basın; tekrar oluşturma yapmayın.";
        if (startedGeneration === generation) status(feedback.textContent);
        close.textContent = "Kapat"; close.disabled = false; close.focus();
      }
    });
  }
  const setupProviders = new Set(["codex", "claude", "gemini", "antigravity"]);
  const providerSetupHints = new Map([
    ["codex", "Gerekli yerel komut: codex-acp. Resmî ACP köprüsünü kurup kendi Codex hesabınızı yapılandırın."],
    ["claude", "Gerekli yerel komut: claude-agent-acp. Resmî ACP köprüsünü kurup kendi Claude hesabınızı yapılandırın."],
    ["gemini", "Gerekli yerel komut: gemini --acp. Gemini CLI bireysel ücretsiz, Pro ve Ultra hesaplarına artık hizmet vermiyor; desteklenen kurumsal veya API anahtarlı hesabı kendi CLI'ınızda yapılandırın."],
    ["antigravity", "İsteğe bağlı yerel komut: agy acp. Google Antigravity CLI'ı kendiniz kurun; hesabınızın ve kullanım koşullarının bu entegrasyona izin verdiğini sağlayıcıdan doğrulayın. UAP gerçek hesabı veya plan uygunluğunu doğrulamadı."],
  ]);
  // Only fixed, sanitized startup categories from our local server may survive
  // the unknown-outcome fence. Never display arbitrary provider text here.
  function safeConfiguredStartHint(provider, error) {
    if (!setupProviders.has(provider) || !(error instanceof Error)) return "";
    const name = providerName(provider);
    const known = new Map([
      ["429: The local ACP session limit has been reached.","Yerel ACP toplam işlem kapasitesi doldu. Önce mevcut oturumları kontrol edin."],
      ["429: The room ACP session limit has been reached.","Bu odanın ACP işlem kapasitesi doldu. Önce mevcut oturumları kontrol edin."],
      [`503: ${name} ACP komutu bulunamadı. Sağlayıcı CLI/ACP köprüsünün kurulu olduğunu ve uygulama ortamında PATH üzerinden erişildiğini kontrol edin.`, `${name}: Yerel CLI/ACP komutu bulunamadı. Kurulumunu ve PATH ayarını kontrol edin.`],
      [`503: ${name} ACP komutu için yerel çalıştırma izni yok. Sağlayıcı kurulumunu ve işletim sistemi izinlerini kontrol edin.`, `${name}: Yerel çalıştırma izni yok. Sağlayıcı kurulumunu ve işletim sistemi izinlerini kontrol edin.`],
      [`503: ${name} sağlayıcısı yerel oturum açma veya erişim yetkisini doğrulamadı. Sağlayıcının kendi CLI'sinde oturum açıp gerekli yetkiyi kontrol edin; UAP bu bağlantıyı hazır olarak işaretlemedi.`, `${name}: Sağlayıcı yerel oturum açma veya erişim yetkisini doğrulamadı. Kendi CLI'ınızda giriş ve yetkiyi kontrol edin.`],
      [`503: ${name} ACP protokolü doğrulanmadı. CLI/ACP köprüsünün sürüm 1 uyumunu kontrol edin; bağlantı hazır olarak işaretlenmedi.`, `${name}: ACP protokolü doğrulanmadı. CLI/ACP köprüsünün sürüm 1 uyumunu kontrol edin.`],
      [`503: ${name} ACP başlatma yanıtı zamanında alınamadı. Yerel sağlayıcının durumunu ve sürümünü kontrol edin; bağlantı hazır olarak işaretlenmedi.`, `${name}: Başlatma yanıtı zamanında alınamadı. Yerel sağlayıcının durumunu ve sürümünü kontrol edin.`],
      [`503: ${name} ACP ilk bağlantı isteğini reddetti. CLI/ACP köprüsünün kurulumunu ve yerel sağlayıcı durumunu kontrol edin; ret nedeni doğrulanmadı.`, `${name}: Sağlayıcı ilk bağlantı isteğini reddetti. Köprü ve yerel sağlayıcı durumunu kontrol edin; ret nedeni doğrulanmadı.`],
      [`503: ${name} ACP işlemi bağlantı kurulmadan kapandı. CLI/ACP köprüsünü ve yerel hesap durumunu kendi terminalinizde kontrol edin; kapanma nedeni doğrulanmadı.`, `${name}: Sağlayıcı bağlantı kurulmadan kapandı. Kendi terminalinizde köprü ve hesap durumunu kontrol edin; neden doğrulanmadı.`],
    ]);
    return known.get(error.message) || "";
  }
  const uncertainStarts = new Map();
  // At most one unresolved create per selected room in this page/identity.
  // This is not a durable retry ledger; never replay a POST on readback.
  const uncertainAgentCreates = new Map();
  const mayRegisterAgent = () => !busy && !pending && !dirtyIdentity() &&
    Boolean($("room").value) && mayWrite(roomRole());
  function mayStartConfiguredAgent() {
    const candidate = selected();
    return mayRegisterAgent() && candidate?.ownerUserId === actor &&
      candidate.status === "created" && candidate.messagingEnabled === false &&
      setupProviders.has(candidate.provider) &&
      (uncertainStarts.get(candidate.sessionId) ?? -1) < scopeRefreshRevision;
  }
  function agentSetupDialog() {
    if (!mayRegisterAgent() || document.querySelector("dialog.agent-setup[open]")) return;
    const scope = scopeStamp(), initialGeneration = generation;
    const roomId = $("room").value, owner = actor;
    const roomName = rooms.find(r => r.roomId === roomId)?.name || "—";
    const provider = make("select", "");
    provider.id = "agent-setup-provider";
    for (const id of setupProviders) provider.add(new Option(providerName(id), id));
    const label = make("input", "");
    label.id = "agent-setup-label"; label.maxLength = 120; label.required = true;
    label.autocomplete = "off"; label.placeholder = "Örn. Kod inceleme ajanı";
    const hint = box("small", "Yalnız yerel AI yapılandırması eklenir. Süreç, hesap bağlantısı, araç izni veya ajanlar arası mesajlaşma başlatılmaz. Başlatmak için kayıtlı AI'yı ayrıca seçin.");
    hint.id = "agent-setup-hint";
    label.setAttribute("aria-describedby", hint.id);
    const providerHint = box("small");
    providerHint.id = "agent-provider-setup-hint";
    providerHint.setAttribute("aria-live", "polite");
    provider.setAttribute("aria-describedby", providerHint.id);
    const updateProviderHint = () => { providerHint.textContent = (providerSetupHints.get(provider.value) || "") + " UAP bu adımda kurulum veya hesap doğrulaması yapmaz; gizli anahtarınızı buraya girmeyin."; };
    provider.addEventListener("change", updateProviderHint); updateProviderHint();
    const feedback = box("notice"); feedback.setAttribute("role", "status");
    feedback.setAttribute("aria-live", "polite");
    const form = make("form", "stack");
    const save = make("button", "primary", "Yapılandırmayı ekle"); save.type="submit";
    const close = btn("Vazgeç", () => modal.close(), "dismiss");
    const modal = make("dialog", "admin agent-setup", title("AI ekle"),
      box("small", "Alt oda: " + roomName), form);
    modal.setAttribute("aria-label", "AI ekle");
    modal.setAttribute("aria-describedby", hint.id);
    form.append(make("label", "", "AI sağlayıcısı", provider), providerHint, make("label", "", "Oturum etiketi", label),
      hint, feedback, line(close, save));
    let writing = false, submitted = false;
    const scopeCurrent = () => modal.open && scope === scopeStamp() && owner === actor &&
      !dirtyIdentity() && mayWrite(roomRole()) && $("room").value === roomId;
    const current = () => scopeCurrent() && mayRegisterAgent();
    const safeLabel = value => typeof value === "string" && value.trim() && value.trim().length <= 120 &&
      !/[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value) &&
      (!token || !value.toLowerCase().includes(token.toLowerCase()));
    const matches = (record, attempt) => record && record.sessionId === attempt.sessionId &&
      record.roomId === roomId && record.ownerUserId === owner && record.provider === attempt.provider &&
      record.label === attempt.label;
    const isCreated = record => record.status === "created" && record.messagingEnabled === false;
    const validList = value => Array.isArray(value) && value.every(record => record &&
      typeof record.sessionId === "string" && record.sessionId.length > 0 && record.sessionId.length <= 128 &&
      record.roomId === roomId && typeof record.ownerUserId === "string" &&
      typeof record.label === "string" && typeof record.provider === "string" && typeof record.status === "string" &&
      typeof record.messagingEnabled === "boolean") &&
      new Set(value.map(record => record.sessionId)).size === value.length;
    function applyReadback(records, attempt) {
      if (!scopeCurrent()) throw STALE;
      clearPrivate();
      sessions = records;
      fill("session", sessions, "sessionId", s => s.label + " · " + s.provider + " · " + s.status, "Oturum yok");
      $("session").value = attempt.sessionId;
      if ($("session").value !== attempt.sessionId) throw new Error("Kayıt doğrulanamadı.");
      syncRecipients();
    }
    const check = btn("Kaydı kontrol et", () => recover(), "primary");
    const abandon = btn("Bu denemeyi bırak", () => {
      if (!current() || writing || !missingObserved) return;
      if (!window.confirm("Seçilen kayıt son okumada bulunmadı; gecikmiş kayıt ihtimali dışlanmadı. Bu denemeyi bırakıp ayrı bir kayıt oluşturmayı açıkça seçiyorsunuz. Devam edilsin mi?")) return;
      uncertainAgentCreates.delete(scope);
      submitted = false; missingObserved = false; label.value = "";
      feedback.textContent = "Eski deneme yeniden gönderilmedi. Yeni kayıt ayrı kimlik alacaktır.";
      renderAttempt();
    }, "dismiss");
    let missingObserved = false;
    form.append(line(check, abandon));
    function renderAttempt() {
      const previous = uncertainAgentCreates.get(scope);
      provider.disabled = label.disabled = Boolean(previous) || writing;
      save.hidden = Boolean(previous);
      check.hidden = abandon.hidden = !previous;
      check.disabled = writing || !current();
      abandon.disabled = writing || !missingObserved || !current();
      if (previous) {
        provider.value = previous.provider; label.value = previous.label; updateProviderHint();
        close.textContent = "Kapat";
      }
      validate();
    }
    const validate = () => { save.disabled = submitted || Boolean(uncertainAgentCreates.get(scope)) ||
      !current() || !setupProviders.has(provider.value) || !safeLabel(label.value); };
    label.addEventListener("input", validate); provider.addEventListener("change", validate);
    modal.addEventListener("cancel", event => { if (writing) event.preventDefault(); });
    modal.addEventListener("close", () => modal.remove());
    async function recover() {
      const attempt = uncertainAgentCreates.get(scope);
      if (!attempt || writing || !current()) return;
      writing = true; missingObserved = false; close.disabled = true; renderAttempt();
      feedback.textContent = "Önceki kaydın kimliği yeniden okunuyor…";
      let found = false, created = false;
      await run(async () => {
        try {
          const data = await api("GET", "/api/rooms/" + path(roomId) + "/sessions", undefined, {...roomDialogDeadline(), expectedStatus:200});
          if (!scopeCurrent() || !validList(data?.sessions)) throw new Error("Kayıt doğrulanamadı.");
          const observed = data.sessions.find(record => record.sessionId === attempt.sessionId);
          if (!observed) { missingObserved = true; throw new Error("Kayıt doğrulanamadı."); }
          if (!matches(observed, attempt)) throw new Error("Kayıt doğrulanamadı.");
          applyReadback(data.sessions, attempt);
          found = true; created = isCreated(observed);
          uncertainAgentCreates.delete(scope);
        } catch { throw new Error("Önceki kayıt doğrulanamadı; yeniden gönderilmedi."); }
      }, "Önceki kayıt bulundu; yeni kayıt oluşturulmadı.");
      writing = false; if (!modal.open) return;
      close.disabled = false;
      if (found && scopeCurrent()) { modal.close(); go("detail"); if (!created) status("Önceki kayıt bulundu; durumu değişmiş. Güncel oturumu inceleyin."); return; }
      feedback.textContent = missingObserved
        ? "Kayıt son okumada bulunmadı. Gecikmiş işlem olasılığı dışlanamaz. Tekrar gönderilmedi."
        : "Önceki kayıt doğrulanamadı. Tekrar gönderilmedi.";
      renderAttempt(); check.focus();
    }
    if (uncertainAgentCreates.has(scope)) {
      submitted = true;
      feedback.textContent = "Bu odada önceki kayıt sonucu belirsiz. Yeni kayıt eklemeden önce kayıt kimliğini kontrol edin.";
    }
    form.addEventListener("submit", async event => {
      event.preventDefault(); if (submitted || writing || !current() || uncertainAgentCreates.has(scope)) return;
      const name = label.value.trim(), selectedProvider = provider.value;
      if (!safeLabel(label.value) || !setupProviders.has(selectedProvider)) { validate(); return; }
      if (uncertainAgentCreates.size >= 32) { feedback.textContent = "Belirsiz kayıt sınırına ulaşıldı. Önce önceki kayıtları kontrol edin."; return; }
      const attempt = Object.freeze({sessionId:"session_"+crypto.randomUUID().replaceAll("-",""), provider:selectedProvider, label:name});
      writing = true; submitted = true; save.disabled = true; close.disabled = true;
      label.disabled = true; provider.disabled = true;
      feedback.textContent = "AI yapılandırması kaydediliyor…";
      let verified = false;
      await run(async () => {
        try {
          const options = roomDialogDeadline();
          // Install the fence before dispatch; the same attempt is never posted twice.
          uncertainAgentCreates.set(scope, attempt);
          const data = await api("POST", "/api/rooms/" + path(roomId) + "/sessions", {
            provider: selectedProvider, label: name, sessionId: attempt.sessionId,
          }, {...options,expectedStatus:201});
          const session = data?.session;
          if (!scopeCurrent() || !matches(session, attempt) || !isCreated(session)) throw new Error("Kayıt doğrulanamadı.");
          const readback = await api("GET", "/api/rooms/" + path(roomId) + "/sessions", undefined, {...options,expectedStatus:200});
          if (!scopeCurrent() || !validList(readback?.sessions)) throw new Error("Kayıt doğrulanamadı.");
          const observed = readback.sessions.find(record => record.sessionId === attempt.sessionId);
          if (!matches(observed, attempt) || !isCreated(observed)) throw new Error("Kayıt doğrulanamadı.");
          applyReadback(readback.sessions, attempt);
          verified = true; uncertainAgentCreates.delete(scope);
        } catch { throw new Error("AI yapılandırması doğrulanamadı; tekrar gönderilmedi."); }
      }, "AI yapılandırması eklendi; süreç başlatılmadı.");
      writing = false;
      if (!modal.open) return;
      if (verified && scopeCurrent()) { modal.close(); go("detail"); }
      else {
        feedback.textContent = "Kayıt sonucu doğrulanamadı. Bu kimliği kontrol edin; yeniden gönderilmedi.";
        if (generation === initialGeneration) status(feedback.textContent);
        close.textContent = "Kapat"; close.disabled = false; renderAttempt(); check.focus();
      }
    });
    document.body.append(modal); modal.showModal(); renderAttempt(); (uncertainAgentCreates.has(scope) ? check : provider).focus();
  }
  async function startConfiguredAgent() {
    if (!mayStartConfiguredAgent()) return;
    const candidate = selected(), before = scopeStamp();
    if (!window.confirm(candidate.label + " · " + providerName(candidate.provider) +
        "\nKendi bilgisayarınızdaki yerel sağlayıcı süreci başlatılsın mı? Sunucu operatör yetkisini ayrıca kontrol eder.")) return;
    let verified = false, startHint = "";
    await run(async () => {
      // Provider negotiation is not a short metadata request; use a distinct bound.
      let reply;
      try {
        reply = await api("POST", "/api/acp/sessions/" + path(candidate.sessionId) + "/start", {},
          { signal: AbortSignal.timeout(120_000) });
      } catch (error) {
        if (error === STALE) throw error;
        startHint = safeConfiguredStartHint(candidate.provider, error);
        throw new Error(startHint || "Yerel sağlayıcı başlatma sonucu doğrulanamadı.");
      }
      const { session } = reply;
      const same = record => record?.sessionId === candidate.sessionId && record.roomId === candidate.roomId &&
        record.ownerUserId === candidate.ownerUserId && record.provider === candidate.provider &&
        record.status === "ready" && record.messagingEnabled === false;
      if (!same(session) || scopeStamp() !== before) throw new Error("Başlatma yanıtı doğrulanamadı.");
      clearPrivate(); await loadSessions(candidate.sessionId, roomDialogDeadline());
      verified = scopeStamp() === before && same(selected());
      if (!verified) throw new Error("AI oturumunun hazır durumu doğrulanamadı.");
    }, "Kayıtlı AI hazır; aynı oturum kimliği doğrulandı.");
    if (!verified && scopeStamp() === before && !dirtyIdentity()) {
      uncertainStarts.set(candidate.sessionId, scopeRefreshRevision);
      status("İşlem doğrulanamadı: " + (startHint ? startHint + " " : "") + "Yerel sağlayıcı durumunu ve kayıtları Yenile ile kontrol edin; yeniden başlatmayın.");
      controls();
    }
  }
  // Explicit private model-selector observation. No provider command or
  // shared workspace/member label; a fresh read is always user-initiated.
  const mayReadAgentModel=()=>{
    const record=selected();
    return !busy&&!pending&&!dirtyIdentity()&&mode()==="bearer"&&workspaceRole()==="owner"&&mayWrite(roomRole())&&
      record?.ownerUserId===actor&&record.roomId===$("room").value&&["ready","busy"].includes(record.status);
  };
  function agentModelDialog(){
    if(!mayReadAgentModel()||document.querySelector("dialog[open]"))return;
    const owner=actor,stamp=scopeStamp(),id=selected().sessionId,roomId=selected().roomId,opener=document.activeElement;
    let closed=false,reading=false,controller=null;
    const output=box("notice","Model seçeneği henüz okunmadı.");output.id="agent-model-status";output.setAttribute("role","status");
    const read=btn("Model seçeneğini oku",()=>void observe());read.id="agent-model-read";
    const close=btn("Kapat",()=>modal.close(),"dismiss");
    const modal=make("dialog","admin agent-model-dialog",title("Sağlayıcının bildirdiği model seçeneği"),
      make("p","small","Yalnız kendi yerel AI oturumunuzun ACP sağlayıcısının son bildirdiği seçenek. Gerçek çıkarım modelinin, hesabın veya model kotasının doğrulaması değildir. Bu işlem sağlayıcıya istek göndermez."),
      output,line(read,close));
    modal.setAttribute("aria-label","Sağlayıcının bildirdiği model seçeneği");
    const current=()=>modal.open&&!closed&&scopeStamp()===stamp&&owner===actor&&mayReadAgentModel()&&
      selected()?.sessionId===id&&selected()?.roomId===roomId;
    const safeId=value=>typeof value==="string"&&value.length<=96&&/^[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*$/.test(value)&&
      !/^(?:sk[-_]|pk[-_]|api[-_]?key|bearer|token[-_]|secret[-_]|password[-_]|uapg1_|uapd1_|AIza|gh[pousr]_|github_pat_|xox[baprs]-|eyJ|AKIA|ASIA|ya29)/i.test(value)&&
      !/^[A-Za-z0-9_-]{43}$/.test(value)&&!/[A-Za-z0-9]{24,}/.test(value)&&(!token||!value.toLowerCase().includes(token.toLowerCase()));
    const retire=()=>{controller?.abort();output.textContent="Kapsam değişti; özel gözlem temizlendi.";read.disabled=true;if(modal.open)modal.close();};
    async function observe(){
      if(reading||!current())return;
      reading=true;read.disabled=true;output.textContent="Yerel bildirim okunuyor…";controller=new AbortController();
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
      try{
        const data=await api("GET","/api/acp/sessions/"+path(id)+"/model",undefined,{signal,expectedStatus:200,expectedActorId:owner});
        if(!current())return;
        if(!data||Object.keys(data).sort().join(",")!=="modelId,roomId,sessionId,source"||
          data.source!=="provider-reported-session-selector"||data.roomId!==roomId||data.sessionId!==id||
          (data.modelId!==null&&!safeId(data.modelId)))throw Error("invalid");
        output.textContent=data.modelId===null?"Sağlayıcının bildirdiği model seçeneği bilinmiyor.":"Son bildirilen model seçeneği: "+data.modelId+" (anlık yerel okuma).";
      }catch{if(current())output.textContent="Model seçeneği doğrulanamadı; değer gösterilmedi.";}
      finally{reading=false;controller=null;if(current())read.disabled=false;}
    }
    const monitor=new MutationObserver(()=>{if(!current())retire();});
    const selectors=[$("workspace"),$("room"),$("session"),$("auth-mode")];
    const scopeChanged=()=>{if(!current())retire();};
    for(const node of [ $("identity-detail"),$("screen") ])monitor.observe(node,{childList:true,subtree:true});
    selectors.forEach(node=>node.addEventListener("change",scopeChanged));
    modal.addEventListener("close",()=>{closed=true;controller?.abort();output.textContent="";monitor.disconnect();
      selectors.forEach(node=>node.removeEventListener("change",scopeChanged));modal.remove();restoreRoomFocus(opener);},{once:true});
    document.body.append(modal);modal.showModal();read.focus();
  }

  // Explicit read of a provider's session-scoped checklist, only while
  // this panel owns the outstanding prompt. No changes to prompt controls,
  // cancellation, background refresh, provider RPCs or shared summaries.
  function agentPlanReadControl(){
    const submission=pendingPrompt,record=selected(),owner=actor,stamp=scopeStamp(),revision=scopeRefreshRevision;
    const role=roomRole(),workspaceAuthority=workspaceRole();
    const allowed=()=>!busy&&pending&&submission&&pendingPrompt===submission&&submission.cancelState==="idle"&&
      submission.generation===generation&&owner===actor&&scopeStamp()===stamp&&scopeRefreshRevision===revision&&
      !dirtyIdentity()&&mode()==="bearer"&&workspaceRole()==="owner"&&workspaceRole()===workspaceAuthority&&
      mayWrite(roomRole())&&roomRole()===role&&record?.ownerUserId===owner&&record.roomId===$("room").value&&
      submission.sessionId===record.sessionId&&selected()?.sessionId===record.sessionId&&selected()?.roomId===record.roomId&&selected()?.ownerUserId===owner&&
      ["ready","busy"].includes(selected()?.status);
    if(!allowed())return null;
    let controller=null,monitor=null,retired=false;
    const output=box("small","");output.id="agent-plan-counts-status";output.setAttribute("role","status");
    const read=btn("Oturum kontrol listesini oku",()=>void observe());read.id="agent-plan-counts-read";
    const element=box("stack",read,box("small","Sağlayıcının son bildirdiği oturum listesi; bu istemle eşleşmesi doğrulanmadı. Proje ilerlemesi değildir."),output);
    const current=()=>!retired&&element.isConnected&&allowed();
    const guard=()=>{if(!current())retire();};
    function retire(){
      if(retired)return;retired=true;controller?.abort();monitor?.disconnect();
      document.removeEventListener("change",guard);document.removeEventListener("input",guard);
      output.textContent="";read.disabled=true;
    }
    async function observe(){
      if(controller||!current())return;
      if(!monitor){
        monitor=new MutationObserver(guard);
        for(const id of ["screen","identity-detail","prompt-status","cancel-status"])
          monitor.observe($(id),{childList:true,subtree:true});
        document.addEventListener("change",guard);document.addEventListener("input",guard);
      }
      controller=new AbortController();read.disabled=true;output.textContent="Yerel bildirim okunuyor…";
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
      try{
        const data=await api("GET","/api/acp/sessions/"+path(record.sessionId)+"/plan-counts",undefined,
          {signal,expectedStatus:200,expectedActorId:owner});
        if(!current())return retire();
        if(!data||Object.keys(data).sort().join(",")!=="counts,roomId,sessionId,source"||
           data.source!=="provider-reported-session-checklist"||data.sessionId!==record.sessionId||data.roomId!==record.roomId)
          throw Error("invalid");
        const c=data.counts;
        if(c===null)output.textContent="Sağlayıcının oturum listesi bilinmiyor.";
        else{
          if(!c||Object.keys(c).sort().join(",")!=="completed,inProgress,pending,total"||
             ![c.total,c.pending,c.inProgress,c.completed].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=256)||
             c.total!==c.pending+c.inProgress+c.completed)throw Error("invalid");
          output.textContent="Son anlık okuma: Toplam "+c.total+" · Tamamlanan "+c.completed+
            " · Devam eden "+c.inProgress+" · Bekleyen "+c.pending+".";
        }
      }catch{
        if(current())output.textContent="Oturum listesi doğrulanamadı; değer gösterilmedi.";
      }finally{
        controller=null;
        if(current())read.disabled=false;else retire();
      }
    }
    return element;
  }

  // Rename only a selected, own, never-started local AI configuration.
  // No provider lifecycle action, grant or message is performed here.
  const uncertainAgentLabels = new Map();
  const mayRenameAgent = () => {
    const record=selected();
    return !busy&&!pending&&!dirtyIdentity()&&mayWrite(workspaceRole())&&mayWrite(roomRole())&&
      record?.ownerUserId===actor&&record.roomId===$("room").value&&record.status==="created";
  };
  function agentLabelDialog(){
    if(!mayRenameAgent()||document.querySelector("dialog[open]"))return;
    const candidate=selected(),owner=actor,stamp=scopeStamp(),id=candidate.sessionId,roomId=candidate.roomId;
    const scopeKey=stamp+"\u0000"+id;
    const endpoint="/api/rooms/"+path(roomId)+"/sessions/"+path(id)+"/label";
    const field=make("input","");field.id="agent-label-new";field.maxLength=120;field.required=true;
    field.autocomplete="off";field.disabled=true;
    const hint=box("small","Yalnız kendi başlatılmamış AI kaydınızın görünen adını değiştirir. Sağlayıcı hesabı, süreç, geçmiş, izin ve görevler değişmez.");
    const feedback=box("notice","Önce güncel kayıt doğrulanacak.");feedback.setAttribute("role","status");feedback.id="agent-label-status";
    field.setAttribute("aria-describedby",feedback.id);
    const form=make("form","stack"),save=make("button","primary","Etiketi kaydet");save.type="submit";save.disabled=true;
    const refresh=btn("Güncel etiketi oku",()=>void read());
    refresh.id="agent-label-refresh";
    const close=btn("Kapat",()=>modal.close(),"dismiss");
    form.append(hint,make("label","","Yeni AI oturum etiketi",field),feedback,line(refresh,close,save));
    const modal=make("dialog","admin agent-label-dialog",title("AI oturum etiketini düzenle"),form);
    modal.setAttribute("aria-label","AI oturum etiketini düzenle");
    const safeLabel=v=>typeof v==="string"&&v===v.trim()&&v.length>0&&v.length<=120&&
      !/[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(v)&&(!token||!v.toLowerCase().includes(token.toLowerCase()));
    const validTime=v=>typeof v==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
    const exact=v=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")==="label,roomId,sessionId,updatedAt"&&
      v.roomId===roomId&&v.sessionId===id&&safeLabel(v.label)&&validTime(v.updatedAt);
    let observed=null,writing=false;
    const current=()=>modal.open&&scopeStamp()===stamp&&owner===actor&&!dirtyIdentity()&&
      mayWrite(workspaceRole())&&mayWrite(roomRole())&&selected()?.sessionId===id;
    const renderForm=()=>{
      const allowed=current()&&!writing&&!uncertainAgentLabels.has(scopeKey)&&Boolean(observed);
      field.disabled=!allowed;save.disabled=!allowed||!safeLabel(field.value)||field.value===observed?.label;
      refresh.disabled=!current()||writing;close.disabled=writing;
    };
    const readExact=async()=>{
      const data=await api("GET",endpoint,undefined,{...roomDialogDeadline(),expectedStatus:200});
      if(!current()||!exact(data))throw Error("scope");
      return data;
    };
    function apply(data){
      if(!current())throw Error("scope");
      const index=sessions.findIndex(r=>r.sessionId===id&&r.roomId===roomId&&r.ownerUserId===owner&&r.status==="created");
      if(index<0)throw Error("scope");
      sessions=sessions.map((row,i)=>i===index?{...row,label:data.label,updatedAt:data.updatedAt}:row);
      fill("session",sessions,"sessionId",row=>row.label+" · "+row.provider+" · "+row.status,"Oturum yok");
      $("session").value=id;syncRecipients();controls();
    }
    async function read(){
      if(writing||!current())return;
      writing=true;observed=null;renderForm();
      try{
        const data=await readExact(),uncertain=uncertainAgentLabels.get(scopeKey);
        apply(data);observed=data;field.value=data.label;
        if(uncertain&&data.updatedAt===uncertain.before.updatedAt&&data.label===uncertain.before.label){
          feedback.textContent="Önceki işlemin sonucu hâlâ belirsiz; eski istek tekrar gönderilmez. Daha sonra güncel kaydı okuyun.";
        }else{
          uncertainAgentLabels.delete(scopeKey);
          feedback.textContent=uncertain?"Güncel etiket okundu; önceki işlemin nedeni doğrulanmadı.":"Güncel kayıt doğrulandı.";
        }
      }catch{feedback.textContent="Kayıt okunamadı veya artık düzenlenebilir değil. Etiket gönderilmedi.";}
      finally{writing=false;renderForm();}
    }
    field.addEventListener("input",renderForm);
    form.addEventListener("submit",async event=>{
      event.preventDefault();
      if(save.disabled||writing||!current()||!observed||!safeLabel(field.value)||uncertainAgentLabels.has(scopeKey))return;
      if(uncertainAgentLabels.size>=32){feedback.textContent="Belirsiz işlem sınırı; önce mevcut kayıtları kontrol edin.";return;}
      const before=observed,label=field.value;
      writing=true;uncertainAgentLabels.set(scopeKey,{before});renderForm();
      feedback.textContent="Etiket kaydediliyor; güncel kayıt ayrıca okunacak…";
      try{
        const reply=await api("PATCH",endpoint,{expectedLabel:before.label,expectedUpdatedAt:before.updatedAt,label},{...roomDialogDeadline(),expectedStatus:200});
        if(!current()||!exact(reply)||reply.label!==label||Date.parse(reply.updatedAt)<=Date.parse(before.updatedAt))throw Error("receipt");
        const seen=await readExact();
        if(seen.label!==reply.label||seen.updatedAt!==reply.updatedAt)throw Error("readback");
        apply(seen);observed=seen;uncertainAgentLabels.delete(scopeKey);field.value=seen.label;
        feedback.textContent="Etiket kaydedildi ve güncel kayıt doğrulandı.";
      }catch{observed=null;feedback.textContent="Etiket değişikliği doğrulanamadı; tekrar gönderilmedi. Güncel etiketi oku ile kontrol edin.";}
      finally{writing=false;renderForm();}
    });
    modal.addEventListener("cancel",e=>{if(writing)e.preventDefault();});
    modal.addEventListener("close",()=>modal.remove());
    document.body.append(modal);modal.showModal();refresh.focus();void read();
  }
  const renameAgentButton=()=>{
    const control=btn("AI etiketini düzenle",mayRenameAgent()?agentLabelDialog:null);
    if(control.disabled)control.title="Yalnız size ait başlatılmamış AI kaydı ve oda/alan yazma izni ile düzenlenebilir.";
    return control;
  };
  const addAgent = () => btn(marked("bot","AI Ekle"), mayRegisterAgent() ? agentSetupDialog : null);
  const startConfiguredButton = () => btn("Kayıtlı AI'yı başlat", mayStartConfiguredAgent() ? startConfiguredAgent : null);
  // Selected-room permanent stop is a separate explicit action. Never infer
  // selected IDs from the room, auto-select all, resume, or replay a request.
  const bulkStopStatuses = new Set(["created","connecting","ready","busy","failed","stopped"]);
  const bulkStopOutcomes = new Set(["stopped","already_stopped","unverified","denied"]);
  const bulkStopUncertain = new Map();
  let activeBulkStop = null;
  const bulkRoomAccess = () => ["owner","editor","viewer"].includes(roomRole());
  const bulkCandidate = row => row.roomId === $("room").value &&
    (roomRole()==="owner" || row.ownerUserId === actor) && bulkStopStatuses.has(row.status);
  const bulkNeedsRefresh = () => (bulkStopUncertain.get(scopeStamp()) ?? -1) >= scopeRefreshRevision;
  const mayBulkStop = () => !dirtyIdentity() && !busy && !pending && bulkRoomAccess() &&
    sessions.some(bulkCandidate) && !bulkNeedsRefresh();
  const bulkStopButton = () => {
    const button=btn(marked("stop","Seçili AI'ları durdur"),mayBulkStop()?bulkStopDialog:null,"room-bulk-stop-open");
    if(bulkNeedsRefresh())button.title="Önce Yenile ile oda ve oturum durumunu doğrulayın.";
    return button;
  };
  const bulkRecord = (value,keys) => value && typeof value==="object"&&!Array.isArray(value)&&
    Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
  const bulkId = value => typeof value==="string"&&value.length>0&&value.trim()===value&&
    new TextEncoder().encode(value).length<=128&&!/[\/\\\u0000-\u001f\u007f]/.test(value)&&value!=="."&&value!==".."&&
    !/[\uD800-\uDFFF]/u.test(value);
  const bulkText = (value,max) => typeof value==="string"&&value.length>0&&value.length<=max&&
    value.trim()===value&&!/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value)&&
    !(token&&value.toLowerCase().includes(token.toLowerCase()));
  const bulkProvider = value => typeof value==="string"&&value.trim()===value&&/^[a-z][a-z0-9_-]{0,63}$/.test(value)&&
    !(token&&value.toLowerCase().includes(token.toLowerCase()));
  function bulkStopDialog() {
    if(!mayBulkStop()||activeBulkStop||document.querySelector("dialog[open]"))return;
    const captured={stamp:scopeStamp(),epoch:handoffScopeEpoch,generation,scopeRefreshRevision,
      roomId:$("room").value,workspaceId:$("workspace").value,actor,role:roomRole(),mode:mode(),view};
    const scopeCurrent=()=>captured.generation===generation&&captured.stamp===scopeStamp()&&
      captured.epoch===handoffScopeEpoch&&captured.scopeRefreshRevision===scopeRefreshRevision&&
      captured.actor===actor&&captured.role===roomRole()&&captured.mode===mode()&&captured.view===view&&
      !dirtyIdentity()&&!busy&&!pending;
    const controller=new AbortController();
    const deadline=(ms=15000)=>({signal:AbortSignal.any([controller.signal,AbortSignal.timeout(ms)])});
    const heading="Seçili AI'ları kalıcı durdur";
    const hint=box("small","Yalnız işaretlediğiniz oturumlar bu odada kalıcı olarak durdurulur. Etkin işler kesilebilir; varsa yeniden sürdürme izinleri kaldırılır. Yeni AI başlatılmaz.");
    hint.id="room-bulk-stop-hint";
    const feedback=box("notice","Güncel oda ve oturumlar doğrulanıyor…");
    feedback.setAttribute("role","status");feedback.setAttribute("aria-live","polite");
    const picks=make("fieldset","stack room-bulk-stop-choices",make("legend","","Durdurulacak oturumlar (en fazla 50)"));
    const count=box("small","0 / 50 seçili");count.id="room-bulk-stop-count";
    const confirm=make("input","");confirm.type="checkbox";confirm.id="room-bulk-stop-confirm";confirm.disabled=true;
    const confirmation=make("label","bulk-stop-confirm",confirm,box("","Seçtiğim oturumların kalıcı olarak durdurulmasını onaylıyorum."));
    const submit=make("button","bulk-stop-danger","Seçilenleri kalıcı durdur");submit.type="submit";submit.disabled=true;
    const close=btn("Vazgeç",()=>modal.close(),"dismiss");
    const outcomes=box("stack room-bulk-stop-results");
    const form=make("form","stack",picks,count,confirmation,feedback,outcomes,line(close,submit));
    const modal=make("dialog","admin room-bulk-stop",title(heading),hint,form);
    modal.setAttribute("aria-label",heading);modal.setAttribute("aria-describedby",hint.id);
    let loaded=false,writing=false,submitted=false,retired=false,allVerified=false;
    const choices=[]; // No foreign labels, owner IDs or session IDs in DOM values.
    const current=()=>modal.open&&!retired&&scopeCurrent();
    const ensure=()=>{if(!current())throw STALE;};
    const selectedRows=()=>choices.filter(choice=>choice.checkbox.checked);
    function labelOf(row,index) {
      const name=row.ownedBySelf?row.label:"Diğer üyeye ait AI "+(index+1);
      const provider=["codex","claude","gemini","antigravity"].includes(row.provider)?providerName(row.provider):"Diğer AI";
      return name+" · "+provider+" · "+sessionState(row.status)+(row.status==="stopped"?" · varsa yeniden sürdürme iznini kaldır":"");
    }
    function validate() {
      const n=selectedRows().length;
      count.textContent=n+" / 50 seçili";
      for(const choice of choices)choice.checkbox.disabled=submitted||!loaded||!current()||(!choice.checkbox.checked&&n>=50);
      confirm.disabled=submitted||!loaded||!current()||n<1||n>50;
      submit.disabled=confirm.disabled||!confirm.checked;
    }
    function forgetRows() {choices.length=0;picks.replaceChildren(make("legend","","Durdurulacak oturumlar"));count.textContent="";confirm.checked=false;confirm.disabled=true;submit.disabled=true;}
    function retire() {
      retired=true;controller.abort();forgetRows();outcomes.replaceChildren();feedback.textContent="";
      if(modal.open)modal.close();
    }
    activeBulkStop={current:scopeCurrent,retire};
    const readAuthority=async()=>{
      ensure();
      const identity=await api("GET","/api/identity",undefined,deadline());ensure();
      if(!bulkRecord(identity,["actorId","mode"])||identity.actorId!==captured.actor||
        identity.mode!==(captured.mode==="bearer"?"local-bearer":"development-header"))throw STALE;
      const listing=await api("GET","/api/workspaces/"+path(captured.workspaceId)+"/rooms",undefined,deadline());ensure();
      if(!bulkRecord(listing,["rooms"])||!Array.isArray(listing.rooms)||listing.rooms.length>1000)throw STALE;
      const match=listing.rooms.filter(room=>room?.roomId===captured.roomId);
      if(match.length!==1||match[0].workspaceId!==captured.workspaceId||match[0].selfRole!==captured.role||
        (captured.role==="owner"&&match[0].ownerUserId!==captured.actor))throw STALE;
    };
    const readCurrent=async()=>{
      await readAuthority();ensure();
      const value=await api("GET","/api/rooms/"+path(captured.roomId)+"/session-summaries",undefined,deadline());ensure();
      if(!bulkRecord(value,["sessions"])||!Array.isArray(value.sessions)||value.sessions.length>1000)throw STALE;
      const seen=new Set();
      for(const row of value.sessions) {
        const fields=["sessionId","roomId","provider","status","ownedBySelf"];
        if(row?.ownedBySelf===true)fields.push("label");
        if(!bulkRecord(row,fields)||!bulkId(row.sessionId)||row.roomId!==captured.roomId||seen.has(row.sessionId)||
          !bulkProvider(row.provider)||!bulkStopStatuses.has(row.status)||typeof row.ownedBySelf!=="boolean"||
          (row.ownedBySelf&&!bulkText(row.label,120))||(token&&row.sessionId.toLowerCase().includes(token.toLowerCase())))throw STALE;
        seen.add(row.sessionId);
      }
      await readAuthority();ensure();
      return value.sessions.filter(row=>captured.role==="owner"||row.ownedBySelf);
    };
    modal.addEventListener("cancel",event=>{if(writing)event.preventDefault();});
    modal.addEventListener("close",()=>{
      controller.abort();forgetRows();outcomes.replaceChildren();modal.remove();
      if(activeBulkStop?.retire===retire)activeBulkStop=null;
      if(!retired&&scopeCurrent()){
        if(allVerified) $("refresh-scope").click();
        else {
          if(bulkNeedsRefresh())status("İşlem doğrulanamadı: kalıcı durdurma durumunu Yenile ile kontrol edin; yeniden göndermeyin.");
          render();
        }
        restoreRoomFocus($("screen").querySelector(".room-bulk-stop-open"));
      }
      syncShellStatus();
    });
    confirm.addEventListener("change",validate);
    const finish=message=>{
      writing=false;feedback.textContent=message;close.textContent="Kapat";close.disabled=false;validate();close.focus();
    };
    form.addEventListener("submit",async event=>{
      event.preventDefault();validate();
      if(submit.disabled||submitted||writing||!current())return;
      const chosen=selectedRows().map(choice=>({row:choice.row,label:choice.label}));
      const ids=chosen.map(choice=>choice.row.sessionId);
      if(ids.length<1||ids.length>50||new Set(ids).size!==ids.length)return;
      submitted=true;writing=true;validate();close.disabled=true;feedback.textContent="Seçim ve yetki tekrar doğrulanıyor…";
      const same=(a,b)=>a&&b&&a.sessionId===b.sessionId&&a.roomId===b.roomId&&a.provider===b.provider&&
        a.status===b.status&&a.ownedBySelf===b.ownedBySelf&&a.label===b.label;
      try {
        const latest=await readCurrent();ensure();
        if(chosen.some(choice=>!same(choice.row,latest.find(row=>row.sessionId===choice.row.sessionId))))throw STALE;
      }catch {
        if(current()){forgetRows();finish("Seçim veya yetki değişti ya da doğrulanamadı. Durdurma isteği gönderilmedi; kapatıp Yenile'ye basın.");}
        return;
      }
      // A lost POST can have stopped sessions. Mark the exact scope before
      // dispatch; only a fresh explicit refresh enables another operation.
      bulkStopUncertain.set(captured.stamp,scopeRefreshRevision);
      feedback.textContent="Kalıcı durdurma isteği gönderildi. Sonuç doğrulanıyor…";
      let reply;
      try {
        const value=await api("POST","/api/rooms/"+path(captured.roomId)+"/acp/stop-selected",
          {permission:"stop-selected-sessions",confirm:true,sessionIds:ids},deadline(120000));ensure();
        if(bulkRecord(value,["roomId","results"])&&value.roomId===captured.roomId&&Array.isArray(value.results)&&
          value.results.length===ids.length&&value.results.every((row,index)=>bulkRecord(row,["sessionId","outcome"])&&
            row.sessionId===ids[index]&&bulkStopOutcomes.has(row.outcome)))reply=value.results;
      }catch {/* A transport/error response never means the stop did not occur. */}
      if(!current())return;
      let fresh;
      try{fresh=await readCurrent();ensure();}catch {
        if(current()){forgetRows();outcomes.replaceChildren();finish("İşlem sonucu doğrulanamadı. Güncel oda yetkisi veya durum okunamadı. İsteği yeniden göndermeyin; kapatıp Yenile'ye basın.");}
        return;
      }
      const verified=[];
      for(let i=0;i<chosen.length;i++) {
        const original=chosen[i].row, latest=fresh.find(row=>row.sessionId===original.sessionId);
        const unchangedOwner=latest&&latest.ownedBySelf===original.ownedBySelf&&latest.provider===original.provider&&latest.roomId===captured.roomId&&latest.label===original.label;
        const outcome=reply?.[i].outcome;
        const stopped=unchangedOwner&&latest.status==="stopped"&&(outcome==="stopped"||outcome==="already_stopped");
        verified.push(stopped);
        const description=stopped?(outcome==="already_stopped"?"Zaten durdurulmuş · kalıcı durdurma doğrulandı":"Kalıcı durdurma doğrulandı"):
          outcome==="denied"?"Yetki reddedildi · durdurma doğrulanmadı":"Durdurma doğrulanamadı · yeniden göndermeyin";
        outcomes.append(box("bulk-stop-result",box("",unchangedOwner?chosen[i].label:"Seçili oturum "+(i+1)),box("small",description)));
      }
      allVerified=verified.every(Boolean);
      forgetRows();
      if(allVerified){bulkStopUncertain.delete(captured.stamp);finish("Seçilen "+ids.length+" oturumun kalıcı durdurması güncel durumda doğrulandı.");}
      else finish("İşlem kısmen veya tamamen doğrulanamadı. Sonuçları inceleyin; otomatik yeniden gönderim yapılmadı. Kapatıp Yenile'ye basın.");
    });
    document.body.append(modal);modal.showModal();close.focus();
    (async()=>{
      try{
        const rows=await readCurrent();ensure();
        rows.forEach((row,index)=>{
          const checkbox=make("input","");checkbox.type="checkbox";checkbox.checked=false;
          const label=labelOf(row,index);
          checkbox.addEventListener("change",()=>{confirm.checked=false;validate();});
          // Closure holds opaque ID, DOM only contains permitted display text.
          choices.push({row,label,checkbox});
          picks.append(make("label","bulk-stop-choice",checkbox,box("",label)));
        });
        loaded=true;feedback.textContent=rows.length?"Oturumları tek tek seçin.":"Bu odada durdurabileceğiniz oturum bulunamadı.";
        validate();
      }catch {
        if(current()){forgetRows();feedback.textContent="Oda yetkisi veya oturum listesi doğrulanamadı. Kapatıp Yenile'ye basın.";}
      }
    })();
  }

  const eligibleTaskTargets = () => sessions.filter(item => item.sessionId!==selected()?.sessionId &&
    item.roomId===$("room").value && item.messagingEnabled===true && ["ready","busy"].includes(item.status));
  const canOfferTask = () => !busy && !pending && selected() &&
    currentHandoffScope(selected().sessionId,scopeStamp()) && eligibleTaskTargets().length>0;
  function taskOfferDialog() {
    if(!canOfferTask()||document.querySelector("dialog.task-offer[open]"))return;
    const source=selected(),scope=scopeStamp(),generationAtOpen=generation;
    const target=make("select","");target.id="task-offer-target";target.required=true;
    target.add(new Option("Alıcı ajanı seçin",""));
    for(const recipient of eligibleTaskTargets())target.add(new Option(recipient.label+" · "+providerName(recipient.provider),recipient.sessionId));
    const note=make("textarea","");note.id="task-offer-body";note.rows=4;note.maxLength=4000;note.required=true;
    const hint=box("small","Bu yalnız görev önerisidir. Alıcının onayı olmadan çalıştırılmaz; kendi kullanıcı hesabı veya başka oda verisi paylaşılmaz.");
    hint.id="task-offer-hint";note.setAttribute("aria-describedby",hint.id);
    const feedback=box("notice");feedback.setAttribute("role","status");feedback.setAttribute("aria-live","polite");
    const form=make("form","stack"),save=make("button","primary","Görev öner");save.type="submit";
    const close=btn("Vazgeç",()=>modal.close(),"dismiss");
    const modal=make("dialog","admin task-offer",title("Görev ekle"),box("small","Gönderen: "+source.label),form);
    modal.setAttribute("aria-label","Görev ekle");modal.setAttribute("aria-describedby",hint.id);
    form.append(make("label","","Alıcı ajan",target),make("label","","Görev açıklaması",note),hint,feedback,line(close,save));
    let writing=false,submitted=false;
    const current=()=>scope===scopeStamp()&&selected()?.sessionId===source.sessionId&&canOfferTask();
    const validate=()=>{save.disabled=submitted||!current()||!eligibleTaskTargets().some(item=>item.sessionId===target.value)||!note.value.trim()||note.value.trim().length>4000;};
    target.addEventListener("change",validate);note.addEventListener("input",validate);
    modal.addEventListener("cancel",event=>{if(writing)event.preventDefault()});
    modal.addEventListener("close",()=>modal.remove());
    form.addEventListener("submit",async event=>{
      event.preventDefault();validate();if(save.disabled||submitted||writing)return;
      const recipientSessionId=target.value,body=note.value.trim(),idempotencyKey="dashboard.task."+crypto.randomUUID();
      submitted=true;writing=true;target.disabled=true;note.disabled=true;save.disabled=true;close.disabled=true;
      feedback.textContent="Görev önerisi kaydediliyor…";let verified=false;
      await run(async()=>{
        const options=roomDialogDeadline();
        const {task}=await api("POST","/api/sessions/"+path(source.sessionId)+"/handoffs",{recipientSessionId,body,idempotencyKey},options);
        const match=item=>item&&typeof item.taskId==="string"&&item.roomId===source.roomId&&
          item.senderSessionId===source.sessionId&&item.recipientSessionId===recipientSessionId&&item.body===body;
        if(!match(task)||scope!==scopeStamp())throw new Error("Görev yanıtı doğrulanamadı.");
        await loadHandoffs(options);
        verified=handoffSnapshot?.tasks.some(item=>item.taskId===task.taskId&&match(item));
        if(!verified)throw new Error("Görev listesinde doğrulanamadı.");
      },"Görev önerisi kaydedildi ve listede doğrulandı.");
      writing=false;if(!modal.open)return;
      if(verified&&!dirtyIdentity()){modal.close();go("detail");}
      else {feedback.textContent="Görev önerisi doğrulanamadı. Tekrar göndermeden önce kapatıp görevleri yenileyin.";
        if(generationAtOpen===generation)status(feedback.textContent);close.textContent="Kapat";close.disabled=false;close.focus();}
    });
    document.body.append(modal);modal.showModal();target.focus();validate();
  }
  // Private local draft cache, cleared on identity change; durable storage
  // is only the explicitly saved exact actor/room note endpoint.
  const notes = new Map(), uncertainRoomNotes = new Map();
  const mayReadPrivateNote=()=>!busy&&!pending&&!dirtyIdentity()&&Boolean($("room").value)&&
    ["owner","editor","viewer"].includes(roomRole())&&["owner","editor","viewer"].includes(workspaceRole());
  const mayWritePrivateNote=()=>mayWrite(roomRole())&&mayWrite(workspaceRole());
  function privateRoomNoteDialog(){
    if(!mayReadPrivateNote()||document.querySelector("dialog[open]"))return;
    const stamp=scopeStamp(),owner=actor,roomId=$("room").value,endpoint="/api/rooms/"+path(roomId)+"/note";
    const field=make("textarea","");field.id="private-room-note-text";field.rows=7;field.maxLength=4000;field.disabled=true;
    field.placeholder="Yalnız bu oda için kendi notunuz…";field.autocomplete="off";field.spellcheck=false;
    const feedback=box("notice","Yerel not okunacak…");feedback.setAttribute("role","status");feedback.id="private-room-note-status";
    const count=box("small","0 / 4000");count.id="private-room-note-count";
    const form=make("form","stack"),save=make("button","primary","Özel notu kaydet");save.type="submit";save.disabled=true;
    const refresh=btn("Güncel notu oku",()=>void read());
    const restore=btn("Geçici taslağı getir",()=>{if(current()&&observed&&!writing&&mayWritePrivateNote()){
      const draft=notes.get(stamp);if(draft&&safe(draft.text)){field.value=draft.text;feedback.textContent="Geçici taslak yüklendi; henüz kaydedilmedi.";renderForm();}
    }});
    const abandon=btn("Belirsiz denemeyi bırak",()=>{
      if(!current()||writing||!observed||!uncertainRoomNotes.has(stamp))return;
      if(!window.confirm("Son okuma eski notu gösteriyor; gecikmiş kayıt ihtimali tamamen dışlanmadı. Önceki denemeyi bırakıp ayrı bir düzenleme yapmak istiyor musunuz?"))return;
      uncertainRoomNotes.delete(stamp);feedback.textContent="Önceki istek tekrar gönderilmedi. Yeni değişikliği açıkça kaydedebilirsiniz.";renderForm();
    });
    const close=btn("Kapat",()=>modal.close(),"dismiss");
    const hint=box("small","Not yalnız kendi yerel oda kimliğinize kaydedilir; diğer üyeler okuyamaz, AI ajanlarına veya uzak mesajlaşma sunucusuna otomatik aktarılmaz. Aynı yerel kimlik yetkisine sahip istemci erişebilir. Yerel veritabanı ve yedeklerde saklanabilir; anahtar/parola yazmayın.");
    field.setAttribute("aria-describedby",feedback.id+" "+count.id);
    form.append(hint,make("label","","Özel oda notu",field),count,feedback,line(refresh,restore,abandon),line(close,save));
    const modal=make("dialog","admin private-room-note-dialog",title("Özel oda notu"),form);
    modal.setAttribute("aria-label","Özel oda notu");
    const safe=v=>typeof v==="string"&&v.length<=4000&&!/[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(v.replace(/[\n\t]/g,""))&&
      (!token||!v.toLowerCase().includes(token.toLowerCase()));
    const iso=v=>typeof v==="string"&&v.length===24&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
    const exact=v=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")==="revision,roomId,text,updatedAt"&&
      v.roomId===roomId&&safe(v.text)&&Number.isSafeInteger(v.revision)&&v.revision>=0&&
      (v.revision===0?v.text===""&&v.updatedAt===null:iso(v.updatedAt));
    let observed=null,writing=false,closed=false,accessLost=false;
    const current=()=>modal.open&&!closed&&!accessLost&&owner===actor&&stamp===scopeStamp()&&mayReadPrivateNote();
    function renderForm(){
      const active=current()&&!writing,uncertain=uncertainRoomNotes.has(stamp),editable=active&&Boolean(observed)&&mayWritePrivateNote()&&!uncertain;
      field.disabled=!editable;save.disabled=!editable||!safe(field.value)||field.value===observed?.text||observed?.revision===Number.MAX_SAFE_INTEGER;
      refresh.disabled=!active;restore.disabled=!editable||!notes.has(stamp);restore.hidden=!notes.has(stamp);
      abandon.hidden=!uncertain||!observed;abandon.disabled=!active||!mayWritePrivateNote();close.disabled=writing;
      count.textContent=field.value.length+" / 4000";
    }
    const readExact=async()=>{
      const note=await api("GET",endpoint,undefined,{...roomDialogDeadline(),expectedStatus:200,expectedActorId:owner});
      if(!current()||!exact(note))throw Error("scope");return note;
    };
    const remember=()=>{
      if(!current()||!observed||!mayWritePrivateNote())return;
      if(field.value===observed.text)notes.delete(stamp);
      else if(safe(field.value)&&(notes.has(stamp)||notes.size<32))notes.set(stamp,{text:field.value,revision:observed.revision});
    };
    const clearPrivateNote=()=>{field.value="";observed=null;feedback.textContent="Kimlik, oda veya erişim değişti; özel not bu ekrandan temizlendi.";renderForm();};
    const denied=error=>/^(401|403|404):/.test(error?.message||"");
    const retireAccess=()=>{accessLost=true;notes.delete(stamp);uncertainRoomNotes.delete(stamp);clearPrivateNote();};
    async function read(){
      if(!current()||writing)return;
      remember();writing=true;observed=null;field.value="";renderForm();
      try{
        const note=await readExact();observed=note;field.value=note.text;
        const old=uncertainRoomNotes.get(stamp);
        if(old&&note.revision===old.expectedRevision){
          feedback.textContent="Önceki kayıt sonucu belirsiz; yeniden gönderilmedi.";
        }else{
          uncertainRoomNotes.delete(stamp);
          if(notes.get(stamp)?.text===note.text)notes.delete(stamp);
          feedback.textContent=old?"Güncel not okundu; önceki işlemin nedeni doğrulanmadı.":mayWritePrivateNote()?
            "Güncel özel not doğrulandı.": "Kendi özel notunuz okunabilir; bu oda kapsamında kaydetme yetkiniz yok.";
        }
      }catch(error){if(denied(error))retireAccess();else if(current())feedback.textContent="Özel not okunamadı. Yeni yazma gönderilmedi.";else clearPrivateNote();}
      finally{writing=false;renderForm();}
    }
    field.addEventListener("input",()=>{remember();renderForm();});
    form.addEventListener("submit",async event=>{
      event.preventDefault();if(save.disabled||!current()||writing||!observed||!mayWritePrivateNote()||!safe(field.value))return;
      if(uncertainRoomNotes.size>=32){feedback.textContent="Belirsiz işlem sınırı; önce mevcut kayıtları kontrol edin.";return;}
      const expectedRevision=observed.revision,text=field.value;
      remember();writing=true;uncertainRoomNotes.set(stamp,{expectedRevision});renderForm();
      feedback.textContent="Özel not kaydediliyor; güncel kayıt ayrıca okunacak…";
      try{
        const reply=await api("PATCH",endpoint,{expectedRevision,text},{...roomDialogDeadline(),expectedStatus:200,expectedActorId:owner});
        if(!current()||!exact(reply)||reply.text!==text||reply.revision!==expectedRevision+1)throw Error("receipt");
        const seen=await readExact();
        if(seen.text!==reply.text||seen.revision!==reply.revision||seen.updatedAt!==reply.updatedAt)throw Error("readback");
        observed=seen;field.value=seen.text;uncertainRoomNotes.delete(stamp);notes.delete(stamp);
        feedback.textContent="Özel not kaydedildi ve güncel kayıt doğrulandı.";
      }catch(error){if(denied(error))retireAccess();else if(current()){observed=null;feedback.textContent="Özel not kaydı doğrulanamadı; tekrar gönderilmedi. Güncel notu oku ile kontrol edin.";}else clearPrivateNote();}
      finally{writing=false;renderForm();}
    });
    const monitor=new MutationObserver(()=>{if(!current())clearPrivateNote();});
    monitor.observe($("identity-detail"),{childList:true,subtree:true});
    modal.addEventListener("cancel",e=>{if(writing)e.preventDefault();});
    modal.addEventListener("close",()=>{remember();closed=true;monitor.disconnect();field.value="";observed=null;modal.remove();});
    document.body.append(modal);modal.showModal();refresh.focus();void read();
  }
  const privateNoteAction=()=>btn("Özel oda notunu aç",mayReadPrivateNote()?privateRoomNoteDialog:null);

  const register = btn("Yalnız yapılandırmayı ekle", () =>
    run(async () => {
      requireWriteScope(roomRole());
      const created = await api("POST", roomPath() + "/sessions", {
        provider: $("provider").value,
        label: text("session-label"),
      });
      clearPrivate();
      await loadSessions(created.session.sessionId);
      $("session-label").value = "";
    }, "AI yapılandırması eklendi. Süreç başlatılmadı."),
  );
  register.id = "register-agent";
  $("start").before(
    register,
    box("hint", "Yapılandırma kaydı süreç başlatmaz. Aşağıdaki başlatma işlemi ayrı bir oturum açar."),
  );
  // Keep presentation preferences isolated from identity, API results and room data.
  const palettes = new Map([["system","Sistem"],["light","Açık"],["dark","Koyu"]]);
  let themeVersion = 0;
  const picker = make("select", "");
  picker.id = "theme-choice";
  picker.setAttribute("aria-describedby","theme-help theme-notice");
  for (const [value,label] of palettes) picker.add(new Option(label,value));
  const saved = make("span","pref-save");
  saved.id = "theme-notice";
  saved.setAttribute("role","status");
  function applyPalette(notice) {
    document.body.classList.toggle("light", UapAppearance.isLight(theme));
    picker.value = theme;
    saved.textContent = notice;
  }
  applyPalette("Sistem teması uygulanıyor…");
  UapAppearance.subscribe(() => { if(theme==="system")applyPalette("Sistem teması uygulandı."); });
  UapAppearance.read().then(value => {
    if (!themeVersion && palettes.has(value)) {
      theme = value;
      applyPalette("Bu tarayıcıda kayıtlı");
    }
  }).catch(() => {
    if (!themeVersion) applyPalette("Tema bu sekmede geçerli.");
  });
  picker.onchange = async () => {
    if (!palettes.has(picker.value)) return;
    theme = picker.value;
    const version = ++themeVersion;
    applyPalette("Kaydediliyor…");
    try {
      await UapAppearance.write(theme);
      if (themeVersion === version) applyPalette("Bu tarayıcıda kaydedildi");
    } catch {
      if (themeVersion === version) applyPalette("Kaydedilemedi. Bu sekmede geçerli.");
    }
  };
  const help = make("p","", "Sistem seçeneği bu tarayıcının açık/koyu görünümünü izler. Açık ve koyu tercihler aynı yerel tarayıcı profilinde saklanır; yalnız görünüm ayarı kaydedilir.");
  help.id = "theme-help";
  const preview = box("pref-preview",box(""),box(""),box(""));
  preview.setAttribute("aria-hidden","true");
  const appearance = box("pref-appearance",preview,box("",title("Görünüm"),help,saved),
    make("label","theme","Tema",picker));
  // Keep the appearance panel in the same content column as other selected
  // settings sections, beside the category navigator on wide screens.
  document.querySelector("#console-panel .pref-body").prepend(appearance);
  const chapters = [
    ["theme-choice","Görünüm","design","tema renk açık koyu karanlık ekran"],
    ["identity-title","Yerel bağlantı","users","hesap kullanıcı profil kimlik bearer token anahtar giriş bağlantıyı kes alanları yükle disconnect load fields"],
    ["peer-title","Cihazlar ve paylaşım","chat","ağ p2p dosya konuk mesajlaşma oda kodu"],
    ["workspace-title","Alan ve oda","rooms","çalışma şablon katalog öneri yetki"],
    ["sessions-title","AI oturumları","bot","ajan bağlantı sağlayıcı gemini codex claude antigravity görev mesaj acp"],
    ["prompt-title","İstemler ve izinler","shield","izin onay iptal prompt yanıt güvenlik kayıt çalışma notu hatırlama otomatik"],
    ["inspection-title","Durum ve denetim","pulse","api kayıt yetki mcp sunucu adaptör sağlık kaynak ram rss bellek cpu performans api durumu"],
    ["context-title","Ortam ve gizlilik","screen","yapısal gözlem bağlam veri erişim"],
  ];
  for (const [id,,icon] of chapters.slice(1)) {
    const heading = $(id);
    heading.tabIndex = -1;
    heading.prepend(symbol(icon));
  }
  for (const link of document.querySelectorAll("#console-panel .peer-link")) {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.setAttribute("aria-label", link.textContent.trim());
    link.append(symbol("arrow"));
  }
  const search = $("pref-search");
  const normalize = text => text.toLocaleLowerCase("tr").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replaceAll("ı","i");
  let chapter = "identity-title";
  function highlightChapter(id) {
    chapter = id;
    for (const b of $("pref-results").children) {
      b.setAttribute("aria-current", b.dataset.jump === chapter ? "location" : "false");
    }
  }
  function jump(id) {
    const dest = $(id);
    showSettingsChapter(id);
    highlightChapter(id);
    dest.focus({preventScroll:true});
    dest.scrollIntoView({block:id === "theme-choice" ? "center" : "start"});
  }
  const settingsPanels = [appearance, ...document.querySelectorAll("#console-panel .pref-body > section[aria-labelledby]")];
  const settingsChapterName = id => chapters.find(([chapterId])=>chapterId===id)?.[1];
  function showSettingsChapter(id) {
    const name=settingsChapterName(id);
    if(!name)return;
    const selected=id==="theme-choice"?appearance:document.querySelector(`#console-panel section[aria-labelledby="${id}"]`);
    if(!selected)return;
    for(const panel of settingsPanels)panel.hidden=panel!==selected;
    $("pref-view-status").textContent="Odaklı görünüm: "+name+". Diğer bölümler ve taslakları korunuyor.";
    $("pref-show-all").hidden=false;
  }
  function showAllSettings() {
    const restoreFocus=document.activeElement===$("pref-show-all");
    for(const panel of settingsPanels)panel.hidden=false;
    $("pref-view-status").textContent="Tüm ayar bölümleri görünür.";
    $("pref-show-all").hidden=true;
    if(restoreFocus){const target=chapter==="theme-choice"?$("theme-choice"):$(chapter);target?.focus({preventScroll:true});}
  }
  $("pref-show-all").addEventListener("click",showAllSettings);
  function findSettings() {
    const words = normalize(search.value.trim()).split(/\s+/);
    const items = chapters.filter(([,name,,tags])=>words.every(w=>normalize(name+" "+tags).includes(w)));
    $("pref-results").replaceChildren(...items.map(([id,name,icon])=>{
      const b = btn(marked(icon,name),()=>jump(id));
      b.dataset.jump = id;
      b.setAttribute("aria-current",id === chapter ? "location" : "false");
      return b;
    }));
    $("pref-match").textContent = search.value.trim() ? (items.length ? items.length+" bölüm bulundu." : "Eşleşme yok. Başka bir sözcük deneyin.") : "";
  }
  picker.onfocus = () => highlightChapter("theme-choice");
  search.oninput = findSettings;
  search.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); $("pref-results").firstElementChild?.click(); }
    if (event.key === "Escape") { search.value=""; findSettings(); }
  };
  findSettings();
  if(view==="settings")showAllSettings();
  $("main-content").addEventListener("focusin", event=>{
    const current=event.target.closest("section")?.getAttribute("aria-labelledby");
    if (current && current !== chapter) {
      highlightChapter(current);
    }
  });
  // Private, explicit UAP Node server snapshot. The modal owns its result;
  // no background reading, state cache, other process or room metrics.
  function localProcessScope() {
    return view==="settings"&&mode()==="bearer"&&!dirtyIdentity()&&!busy&&!pending&&
      workspaces.some(item=>item.workspaceId==="ws_default"&&item.selfRole==="owner");
  }
  function showLocalProcessResources() {
    if(!localProcessScope()||document.querySelector("dialog[open]"))return;
    const owner=actor,started=generation,opener=document.activeElement;
    const dialog=make("dialog","admin local-process-resources");
    dialog.setAttribute("aria-label","UAP sunucu süreci kaynak ölçümü");
    const feedback=make("p","notice","Anlık ölçüm okunuyor…");feedback.setAttribute("role","status");
    const fields=make("dl","stack");
    const close=btn("Kapat",()=>dialog.close(),"dismiss");
    dialog.append(title("UAP sunucu süreci"),make("p","small",
      "Yalnız bu Node sunucu sürecinin ölçümüdür; bilgisayar, odalar veya ayrı AI süreçlerinin kullanımı değildir. CPU yüzdesi, disk ve GPU bilinmiyor."),feedback,fields,close);
    const c=new AbortController();let retired=false;
    const current=()=>!retired&&dialog.open&&localProcessScope()&&generation===started&&actor===owner;
    function retire(){
      if(retired)return;
      retired=true;c.abort();fields.replaceChildren();
      feedback.textContent="Kimlik, yetki veya sayfa değişti. Ölçüm temizlendi.";
    }
    const monitor=new MutationObserver(()=>{if(!current())retire();});
    for(const node of [$("identity-detail"),$("scope-role")])monitor.observe(node,{childList:true,subtree:true});
    monitor.observe(document.body,{attributes:true,attributeFilter:["data-view"]});
    dialog.addEventListener("close",()=>{
      retired=true;c.abort();fields.replaceChildren();monitor.disconnect();dialog.remove();
      if(opener?.isConnected&&!opener.disabled&&!$("console-panel").hidden)opener.focus();
    },{once:true});
    document.body.append(dialog);dialog.showModal();close.focus();
    const seconds=n=>typeof n==="number"&&Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER;
    const exact=(v,keys)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
    const options={signal:c.signal,expectedStatus:200,expectedActorId:owner};
    const sameIdentity=async()=>{
      const reply=await api("GET","/api/identity",undefined,options);
      if(!current()||!exact(reply,["mode","actorId"])||reply.mode!=="local-bearer"||reply.actorId!==owner)throw Error("identity");
    };
    const timer=setTimeout(()=>c.abort(),8000);
    void (async()=>{
      try{
        await sameIdentity();
        const v=await api("GET","/api/local-process/resources",undefined,options);
        if(!current()||!exact(v,["source","rssBytes","uptimeSeconds","cpuTotalSeconds"])||
          v.source!=="uap-local-node-process"||!Number.isSafeInteger(v.rssBytes)||v.rssBytes<=0||
          !seconds(v.uptimeSeconds)||!seconds(v.cpuTotalSeconds))throw Error("projection");
        await sameIdentity();if(!current())return;
        const fmt=new Intl.NumberFormat("tr-TR",{maximumFractionDigits:2});
        for(const [label,value] of [["Yerleşik bellek (RSS)",fmt.format(v.rssBytes/1048576)+" MiB"],
          ["Çalışma süresi",fmt.format(v.uptimeSeconds)+" sn"],["Birikimli CPU zamanı",fmt.format(v.cpuTotalSeconds)+" sn"]])
          fields.append(make("dt","",label),make("dd","",value));
        feedback.textContent="Ölçüm okundu. Canlı gösterge değildir; yeniden okumak için kapatıp tekrar açın.";
      }catch{
        fields.replaceChildren();
        if(current())feedback.textContent="Yerel süreç ölçümü veya mevcut yetki doğrulanamadı.";
      }finally{clearTimeout(timer);}
    })();
  }
  on("local-process-read",showLocalProcessResources);
  function syncPreferences(connected,ws,room) {
    $("auth-help").textContent = mode() === "bearer" ?
      "Terminaldeki 43 karakterlik anahtarı kullanın. Anahtar tarayıcıya kaydedilmez." :
      "Yalnızca yerel denemeler içindir. Kullanıcı adı kimliğinizi doğrulamaz. Terminalden anahtar aldıysanız Yerel Bearer seçin.";
    for(const [id,available] of [["navigation",connected],["session-controls",room],["prompt-fields",selected()],["context-controls",connected]]) {
      $(id).hidden=!available;
      $(id).closest("section").querySelector(".pref-need").hidden=Boolean(available);
    }
    $("catalog-title").parentNode.hidden=!ws;
    $("identity-detail").classList.toggle("verified",connected && !busy && mode()==="bearer");
    $("context-controls").disabled=!isPlatformOwner()||busy||pending;
    $("context-privacy-hint").textContent=connected&&!isPlatformOwner()
      ? "Bu kimlik platform sahibi değil. Yerel ortam hedeflerini listeleme ve yapısal gözlem yalnız ws_default platform sahibine açıktır; bu kontroller kapalıdır. Sunucu yetki denetimi ayrıca uygulanır."
      : connected&&mode()!=="bearer"
        ? "Geliştirme modu kullanıcıyı doğrulamaz. Kontroller yalnız ws_default içinde Sahip rolü görülen aktörlere açılır; sunucu yetki denetimi ayrıca uygulanır. Gerçek yerel bağlantı için Bearer kullanın. Her düğme basışı tek gözlemdir; otomatik izleme yoktur."
        : "Yalnız Yerel Bearer ile doğrulanmış ws_default platform sahibi ve etkin bir yerel adaptör kullanabilir. Her düğme basışı tek bir gözlemdir; otomatik izleme yoktur. Etiket, sayfa başlığı, ekran görüntüsü veya ham ortam kaydı gösterilmez.";
    $("disconnect").hidden=$("disconnect").disabled;
    $("local-process-read").disabled=!localProcessScope();

  }
  // Ask before dispatch, leaving the original authorization checks in place.
  for (const [id,question] of [
    ["start","Bu bilgisayarda kendi hesabınızla yeni bir AI süreci başlatılsın mı?"],
    ["resume","Sağlayıcı oturumunuz yeniden başlatılsın mı?"],
    ["stop","Seçili AI durdurulsun mu? Devam eden işlem kesilebilir."],
    ["consent","Seçili oturumun aynı odadaki mesajlaşma izni değiştirilsin mi?"],
  ]) $(id).addEventListener("click",event=>{
    if (view==="settings" && !window.confirm(question)) event.stopImmediatePropagation();
  },true);
  let identity = generation;
  // Search/status are presentation-only filters over the authorized room rows.
  // All room/overview records, selections and aggregate metrics remain intact.
  const roomSearch = { workspace: "", child: "", workspaceId: "", childStatus: "all", roleStamp: "" };
  const roomStatusStates = new Set(["created","connecting","ready","busy","failed","stopped"]);
  const roomActiveRegistryStates = new Set(["connecting","ready","busy"]);
  function clearChildRoomFilters(){
    roomSearch.child="";roomSearch.childStatus="all";
  }
  function childRoomRegistryStatus(room,overviewState){
    if(!["ready","partial"].includes(overviewState)||!Array.isArray(room.sessions)||
       room.sessions.some(s=>!s||!roomStatusStates.has(s.status)))return "unknown";
    if(room.sessions.some(s=>roomActiveRegistryStates.has(s.status)))return "active";
    // An observed active row is positive evidence even in a bounded list.
    // Absence of active rows is meaningful only for a complete verified list.
    return room.sessionsTruncated===false&&Number.isSafeInteger(room.sessionCount)&&
      room.sessionCount===room.sessions.length?"inactive":"unknown";
  }
  const searchableRoomName = value => String(value).toLocaleLowerCase("tr")
    .normalize("NFKD").replace(/\p{M}/gu, "").replace(/ı/g, "i");
  function roomNameFilter(key, label, rows, emptyLabel) {
    const input = make("input", "room-filter-input");
    input.type = "search";
    input.id = "room-filter-" + key;
    input.maxLength = 128;
    input.autocomplete = "off";
    input.placeholder = "Oda adını yazın";
    input.value = roomSearch[key];
    const field = make("label", "room-filter-label", label);
    field.htmlFor = input.id;
    const counter = make("p", "small room-filter-count");
    let clearBoth = null;
    const statusSelect=key==="child"?make("select","room-filter-state"):null;
    const stateLabel=statusSelect?make("label","room-filter-label","Alt oda durumu"):null;
    const stateHelp=statusSelect?make("p","small room-filter-help",
      "Yalnız yerel oturum kayıtları; çalışan süreç, hesap bağlantısı veya oda kapanışı garantisi değildir. Belirsiz kayıtlar etkin olmayan odalar olarak gösterilmez."):null;
    if(statusSelect){
      statusSelect.id="room-filter-child-state";
      stateLabel.htmlFor=statusSelect.id;
      stateHelp.id=statusSelect.id+"-help";
      for(const [value,name] of [["all","Tümü"],["active_or_unknown","Etkin/bağlanıyor veya belirsiz"],["inactive","Etkin kaydı yok"]]){
        const option=make("option","",name);option.value=value;statusSelect.append(option);
      }
      statusSelect.value=roomSearch.childStatus;
      statusSelect.setAttribute("aria-describedby",stateHelp.id+" "+input.id+"-status");
    }
    counter.id = input.id + "-status";
    counter.setAttribute("role", "status");
    counter.setAttribute("aria-atomic", "true");
    input.setAttribute("aria-describedby", counter.id);
    const apply = () => {
      const parts = searchableRoomName(input.value).trim().split(/\s+/u).filter(Boolean);
      const entries = Array.from(rows.querySelectorAll("[data-room-search-name]"));
      let visible = 0;
      for (const entry of entries) {
        const name = searchableRoomName(entry.dataset.roomSearchName);
        const state=statusSelect?.value||"all",observed=entry.dataset.roomRegistryStatus;
        const matchesState=state==="all"||(state==="inactive"&&observed==="inactive")||
          (state==="active_or_unknown"&&observed!=="inactive");
        entry.hidden = !parts.every(part => name.includes(part))||!matchesState;
        if (!entry.hidden) visible++;
      }
      const stateFiltered=Boolean(statusSelect&&statusSelect.value!=="all");
      const message = !entries.length ? (busy ? "Oda listesi yenileniyor…" : emptyLabel)
        : visible === 0 ? (stateFiltered?"Eşleşen oda yok. Filtreleri temizleyin.":"Eşleşen oda yok. Aramayı temizleyin.")
        : visible === entries.length && !parts.length&&!stateFiltered ? entries.length + " oda"
        : visible + " / " + entries.length + " oda gösteriliyor.";
      if (counter.textContent !== message) counter.textContent = message;
      if (clearBoth) clearBoth.hidden = !input.value && statusSelect.value === "all";
    };
    input.addEventListener("input", () => {
      input.value = roomSearch[key] = input.value.slice(0, 128);
      apply();
    });
    const clear = btn("Temizle", () => {
      input.value = roomSearch[key] = "";
      apply();
      input.focus();
    }, "room-filter-clear");
    clear.setAttribute("aria-label", label.replace(/ ara$/, "") + " aramasını temizle");
    input.addEventListener("keydown", event => {
      if (event.key === "Escape" && input.value) {
        event.preventDefault();
        input.value = roomSearch[key] = "";
        apply();
      }
    });
    if(statusSelect){
      statusSelect.addEventListener("change",()=>{
        roomSearch.childStatus=["all","active_or_unknown","inactive"].includes(statusSelect.value)?statusSelect.value:"all";
        statusSelect.value=roomSearch.childStatus;
        apply();
      });
      clearBoth=btn("Filtreleri temizle",()=>{
        clearChildRoomFilters();input.value="";statusSelect.value="all";apply();input.focus();
      },"room-filter-clear");
      clearBoth.setAttribute("aria-label","Alt oda filtrelerini temizle");
      return {input,statusSelect,apply,element:box("room-filter",field,box("room-filter-controls",input,clear),
        stateLabel,statusSelect,stateHelp,clearBoth,counter)};
    }
    return {input, apply, element: box("room-filter", field, box("room-filter-controls", input, clear), counter)};
  }
  function render() {
    const stamp = ++revision;
    overviewController?.abort(); overviewController=null;
    register.disabled = $("start").disabled;
    const activeFilter = document.activeElement;
    const filterFocus = activeFilter?.matches?.(".room-filter-input,.room-filter-state")
      ? {id:activeFilter.id,search:activeFilter.matches(".room-filter-input"),
        start:activeFilter.selectionStart,end:activeFilter.selectionEnd,direction:activeFilter.selectionDirection}
      : null;
    const identityChanged = identity !== generation;
    if (identityChanged) {
      notes.clear(); uncertainRoomNotes.clear(); uncertainStarts.clear(); uncertainAgentCreates.clear(); uncertainAgentLabels.clear(); bulkStopUncertain.clear();
      roomSearch.workspace=roomSearch.workspaceId=roomSearch.roleStamp="";
      clearChildRoomFilters();
      identity = generation;
    }
    if(activeBulkStop&&!activeBulkStop.current())activeBulkStop.retire();
    for(const [key,refresh] of bulkStopUncertain)if(refresh<scopeRefreshRevision)bulkStopUncertain.delete(key);
    const connected = !dirtyIdentity();
    const ws = connected && workspaces.find((w) => w.workspaceId === $("workspace").value);
    const room = connected && rooms.find((r) => r.roomId === $("room").value);
    const locked = busy || pending;
    if (view === "detail" && !room) {
      if (busy && connected) {
        $("bar").replaceChildren();
        $("screen").replaceChildren(box("notice", "Oda yetkileri yenileniyor…"));
        return;
      }
      view = "rooms";
    }
    const detail = view === "detail",
      home = view === "home",
      settings = view === "settings";
    if (!connected) {
      roomSearch.workspace=roomSearch.workspaceId=roomSearch.roleStamp="";
      clearChildRoomFilters();
    }
    const workspaceId = ws?.workspaceId || (connected && busy ? $("workspace").value || roomSearch.workspaceId : "");
    if (workspaceId !== roomSearch.workspaceId) {
      clearChildRoomFilters();roomSearch.roleStamp="";
      roomSearch.workspaceId = workspaceId;
    }
    // During a normal refresh rooms are temporarily cleared. Compare only the
    // settled authorized role scope, so same-scope refresh keeps user filters.
    if(connected&&!busy&&ws){
      const validRoles=rooms.every(r=>r?.workspaceId===workspaceId&&["owner","editor","viewer"].includes(r.selfRole));
      const roleStamp=validRoles?JSON.stringify([ws.selfRole,
        rooms.map(r=>[r.roomId,r.selfRole]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))) ]):"";
      if(!roleStamp||(roomSearch.roleStamp&&roleStamp!==roomSearch.roleStamp))clearChildRoomFilters();
      roomSearch.roleStamp=roleStamp;
    }
    if (view !== "rooms"){roomSearch.workspace="";clearChildRoomFilters();}
    $("astra").hidden = false;
    document.body.dataset.view = view;
    if (settings) syncPreferences(connected,ws,room);
    else { const doctor=$("provider-doctor-ui");if(doctor?.open){doctor.open=false;clearProviderDoctorReport();} }
    document.body.classList.toggle("shell", true);
    document.body.classList.toggle("light", UapAppearance.isLight(theme));
    $("console-panel").hidden = !settings;
    document.querySelector(".skip-link").setAttribute("href", settings ? "#main-content" : "#screen");
    const shellLive = $("shell-live-status"), liveMode = settings ? "off" : "polite";
    if (shellLive.getAttribute("aria-live") !== liveMode) shellLive.setAttribute("aria-live", liveMode);
    if (settings) { if (shellLive.textContent) shellLive.textContent = ""; }
    else syncShellStatus();
    for (const [id, match] of [
      ["home", home],
      ["rooms-page", detail || view === "rooms"],
      ["settings", settings],
    ]) {
      $(id).setAttribute("aria-current", match ? "page" : "false");
    }
    // Development headers identify a claimed local actor, not an authenticated
    // person. Do not advertise the same verified shield as a Bearer session.
    const verifiedLocalKey = connected && !busy && mode() === "bearer";
    const state = busy ? "İşlem sürüyor" : !connected ? "Bağlantı yok" :
      verifiedLocalKey ? "Yerel anahtar doğrulandı" : "Geliştirme modu · güvensiz";
    $("signals").replaceChildren(
      box("", state),
      box("", marked("fork", "P2P · ayrı sayfa")),
      box("", marked("screen", "Yerel ortam")),
      box("", marked("bolt", "BYO AI")),
    );
    const heading = detail
      ? line(
          btn("Odalar", () => go("rooms")),
          "›",
          ws.name,
          "›",
          room.name,
        )
      : box(
          "",
          make(
            "h1",
            "",
            home
              ? marked("home", "Ana Ekran")
              : settings
                ? marked("settings", "Ayarlar")
                : marked("rooms", "Odalar"),
          ),
          home
            ? "Platform genel durumu, AI bağlantıları ve çalışmalar."
            : settings
              ? "Görünüm, yerel bağlantı ve erişim tercihleri"
              : "Çalışma odalarını oluştur, yönet ve takip et.",
        );
    const totals = box("chip", connected ? workspaces.length + " ana oda" : "Yerel");
    $("bar").replaceChildren(
      heading,
      line(
        btn(marked(verifiedLocalKey ? "shield" : "users", state), open("auth-mode"), "chip"),
        totals,
        btn(marked("refresh", "Yenile"), connected && !locked ? () => $("refresh-scope").click() : null),
      ),
    );
    const screen = $("screen");
    screen.setAttribute("role", settings ? "region" : "main");
    screen.setAttribute("aria-label", settings ? "Tema" : home ? "Ana Ekran" : detail ? "Oda yönetimi" : "Odalar");
    if (settings) {
      screen.hidden = true;
      if (!connected) $("bar").lastElementChild.replaceChildren(btn(marked("users","Yerel bağlantı"), open("auth-mode"), "chip"));
      screen.replaceChildren();
      if (room) $("bar").lastElementChild.append(btn(marked("rooms","Seçili odaya dön"),()=>go("detail")));
      return;
    }
    screen.hidden = false;
    screen.replaceChildren();
    if (!connected)
      screen.append(
        box("notice",
          line("Odaları ve AI oturumlarını kullanmak için önce bu bilgisayardaki yerel bağlantıyı kurun.",
            btn("Yerel bağlantıyı kur", open("auth-mode"), "primary")),
          box("small", "Kurulum sihirbazından bir yerel anahtar aldıysanız Ayarlar'da Yerel Bearer yöntemini seçin. Bu adım AI hesabınıza giriş yapmaz."),
        ),
      );
    if (busy || $("status").textContent.startsWith("İşlem başarısız") || $("status").textContent.startsWith("İşlem doğrulanamadı"))
      screen.append(box("notice", $("status").textContent));
    const grid = box("cards");
    const recent = box("stack recent");
    const summary = box("metrics");
    const system = box("system");
    const activity = box("feed", room ? "Denetim kayıtları yükleniyor…" : "Oda seçilmedi");
    const stats = box("stack stats");
    const description = box("room-description small");
    description.hidden = true;
    description.tabIndex = 0;
    const list = box("stack");
    const showRoomFilters = view === "rooms" && connected;
    const workspaceRows = box("stack room-filter-results");
    const workspaceFilter = showRoomFilters ? roomNameFilter("workspace", "Ana oda ara", workspaceRows, "Henüz ana oda yok.") : null;
    const childFilter = showRoomFilters && workspaceId ? roomNameFilter("child", "Alt oda ara", list, "Henüz alt oda yok.") : null;
    const menu = () => {
      const canClone = room && room.ownerUserId === actor && roomRole() === "owner" &&
        mayWrite(workspaceRole()) && !busy && !pending && !dirtyIdentity();
      const d = make(
        "details",
        "menu",
        make("summary", "", symbol("dots")),
        box(
          "popup",
          adminButton("edit", "Odayı düzenle", "edit"),
          addAgent(),
          renameAgentButton(),
          action(marked("stop", "AI Durdur"), "stop"),
          adminButton("move", "AI yapılandırmasını taşı", "arrow"),
          blockedRoomControl(marked("minus", "AI kaydını sil (desteklenmiyor)"),
            "Silme kapalı; oturum geçmişi ve izin kayıtları korunur.", "room-delete-agent-reason"),
          box("small", "AI Durdur işlemi oturum kaydını ve geçmişini korur."),
          mcpAction(marked("plugin", "Eklenti Kataloğu")),
          mcpRegistrationAction(marked("add", "Eklenti Ekle")),
          repositoryAction(marked("fork", "Fork / Repo Bağla"),"repo",true),
          referenceAction(marked("folder", "Kaynak bağlantıları")),
          blockedRoomControl(marked("rooms", "Oda türünü değiştir (desteklenmiyor)"),
            "Mevcut şablon kimliği değiştirilmez; yeni oda oluşturabilirsiniz.", "room-change-type-reason"),
          ...(canClone ? [btn(marked("copy", "Boş oda şablonu olarak kopyala"), () => cloneRoomDialog(room))] : []),
          blockedRoomControl(marked("trash", "Odayı sil (desteklenmiyor)"),
            "Silme kapalı; oda üyeleri, oturumlar ve geçmiş korunur.", "room-delete-reason", "danger"),
          box("small", "Soluk işlemler kullanılamıyor."),
        ),
      );
      d.firstChild.setAttribute("aria-label", "Oda işlemleri");
      d.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          d.open = false;
          d.firstChild.focus();
        }
      });
      d.addEventListener("focusout", (e) => {
        if (!d.contains(e.relatedTarget)) d.open = false;
      });
      return d;
    };
    function populate(data, overviewState = "loading") {
      const activeBefore = document.activeElement;
      const focusedRoom = activeBefore && (list.contains(activeBefore) || recent.contains(activeBefore)) &&
        activeBefore.dataset?.roomFocusId !== undefined
        ? { id: activeBefore.dataset.roomFocusId, action: activeBefore.dataset.roomFocusAction }
        : null;
      const items = (connected ? rooms : []).map((r) => ({
        ...r,
        sessions: null,
        ...data.get(r.roomId),
      }));
      let sessionCount = 0, runningCount = 0, workingCount = 0;
      const providerStats = home ? new Map() : null;
      for (const item of items) for (const session of item.sessions || []) {
        sessionCount++;
        const isActive = active(session);
        if (isActive) runningCount++;
        if (session.status === "busy") workingCount++;
        if (!providerStats) continue;
        let stats = providerStats.get(session.provider);
        if (!stats) providerStats.set(session.provider, stats = { count: 0, active: 0 });
        stats.count++;
        if (isActive) stats.active++;
      }
      const partial = overviewState === "partial" || (overviewState === "ready" && items.some((r) => !r.sessions || r.sessionsTruncated));
      const unavailable = overviewState === "idle" || overviewState === "loading" || overviewState === "failed" || (overviewState === "partial" && data.size === 0);
      const count = (n) => (unavailable ? "—" : partial ? "≥ " + n : String(n));
      // Checklist completeness is independent from session truncation. Only
      // show a ratio after every currently visible room was observed.
      const taskScopeComplete=overviewState==="ready" && data.size===items.length &&
        items.every(r=>Number.isSafeInteger(r.taskCount)&&Number.isSafeInteger(r.completedTaskCount));
      const taskTotal=taskScopeComplete?items.reduce((sum,r)=>sum+r.taskCount,0):0;
      const taskCompleted=taskScopeComplete?items.reduce((sum,r)=>sum+r.completedTaskCount,0):0;
      const taskCountText=taskScopeComplete?String(taskTotal):"—";
      const taskProgressText=taskScopeComplete?(taskTotal
        ?taskCompleted+" / "+taskTotal+" (%"+Math.floor(taskCompleted/taskTotal*100)+")"
        :"Görev yok"):"Doğrulanmadı";

      totals.replaceChildren(marked("bot", unavailable ? (overviewState === "idle" ? "Alan seçilmedi" : overviewState === "loading" ? "Özet yükleniyor…" : overviewState === "partial" ? "Özet kısmi" : "Özet alınamadı") : count(runningCount) + " aktif AI"));
      if (home) {
        const providers = [...new Set(["codex", "claude", "gemini", ...providerStats.keys()])];
        if (providers.length === 3) providers.push("Diğer AI");
        grid.replaceChildren(...(unavailable ? [box("small", overviewState === "loading"
          ? "Oda ve oturum özeti doğrulanıyor…"
          : overviewState === "idle" ? "Önce bir ana oda seçin."
          : overviewState === "partial" ? "Özet sınırına ulaşıldı; sayımlar doğrulanmadı."
          : "Oda özeti doğrulanamadı; sayaçlar gösterilmiyor.")] : []),
          ...(unavailable ? [] : providers.map((p, i) => {
            const stats = providerStats.get(p) || { count: 0, active: 0 };
            return box(
              "tile",
              line(
                box("glyph", symbol(["codex", "claude", "gemini"][i] || "other")),
                box(
                  "",
                  make("strong", "", providerName(p)),
                  box("small", count(stats.count) + " oturum"),
                ),
              ),
              box(stats.active ? "online" : "small", count(stats.active) + " aktif · model bilgisi yok"),
              ...(home?[providerManagerAction("Oturumları gör",p==="Diğer AI"?"__other__":p)]:[]),
            );
          })),
        );
      }
      const targetRows = home ? recent : view === "rooms" ? list : null;
      targetRows?.replaceChildren();
      if (view === "rooms" && !items.length && !childFilter)
        list.append(box("small", ws ? "Henüz alt oda yok." : "Önce bir ana oda seçin."));
      if (home && !items.length) {
        const canAddChild = ws && mayWrite(workspaceRole());
        const first = connected
          ? btn(marked("add", canAddChild ? "İlk alt odanızı oluşturun" : "İlk çalışma odanızı oluşturun"),
              locked ? null : () => createRoomDialog(canAddChild ? "room" : "workspace"))
          : box("small", "Çalışmalarınızı görmek için önce yerel bağlantıyı kurun.");
        if (connected) {
          first.dataset.roomFocusId = ws?.workspaceId || "";
          first.dataset.roomFocusAction = "first";
        }
        recent.append(first);
      }
      const sorted = targetRows ? [...items].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) : [];
      for (const r of home ? sorted.slice(0, 3) : view === "rooms" ? sorted : []) {
        const [icon, type] = kind(r);
        const ai = box(
          "providers",
          ...(r.sessions?.length
            ? [...new Set(r.sessions.map((s) => s.provider))].map(providerTag)
            : [r.sessions ? "Boş" : overviewState === "loading" ? "Yükleniyor…" : "Bilgi alınamadı"]),
        );
        const registryStatus=childFilter?childRoomRegistryStatus(r,overviewState):null;
        const passiveKind=registryStatus==="inactive"&&r.sessions.length&&
          r.sessions.every(s=>s.status===r.sessions[0].status)?r.sessions[0].status:null;
        const passiveLabel={created:"Kayıtlı · etkin yok",stopped:"Durduruldu · etkin yok",failed:"Hata · etkin yok"}[passiveKind]||"Etkin kayıt yok";
        const statuses=[...new Set((r.sessions||[]).map(s=>s.status))];
        const sessionBadgeLabel=!r.sessions?(overviewState==="loading"?"Oturum durumu yükleniyor":"Durum bilinmiyor"):r.sessionsTruncated?"Kısmi durum":!statuses.length?"Oturum yok":statuses.length>1?"Karışık durum":
          ({created:"Kayıtlı",ready:"Hazır",busy:"Çalışıyor",connecting:"Bağlanıyor",stopped:"Durduruldu",failed:"Hata"}[statuses[0]]||"Durum belirsiz");
        const badge = registryStatus?box(registryStatus==="active"?"online badge":"small badge",
          registryStatus==="active"?(r.sessions.some(s=>s.status==="connecting")&&!r.sessions.some(active)?"Bağlanıyor kaydı":"Etkin kayıt"):
          registryStatus==="inactive"?passiveLabel:r.sessionsTruncated?"Kısmi · belirsiz":overviewState==="loading"?"Oturum durumu yükleniyor":"Durum belirsiz"):box(
          r.sessions?.some(active) ? "online badge" : "small badge",
          sessionBadgeLabel,
        );
        const content = line(
          art(icon),
          box(
            "",
            make("strong", "", r.name),
            box("small", type + " · " + roleLabel(r.selfRole), ai, r.sessionsTruncated ? " …" : ""),
          ),
          badge,
        );
        const jump = locked ? null : () => choose("room", r.roomId, "detail");
        const b = btn(content, jump, r.roomId === room?.roomId ? "chosen" : "");
        if (r.roomId === room?.roomId) b.setAttribute("aria-current", "true");
        const dots = btn(symbol("dots"), jump, "dots");
        dots.setAttribute("aria-label", r.name + " yönetimi");
        b.dataset.roomFocusId = dots.dataset.roomFocusId = r.roomId;
        b.dataset.roomFocusAction = "open"; dots.dataset.roomFocusAction = "manage";
        const row = box("roomrow", b, dots);
        if (childFilter){row.dataset.roomSearchName = r.name;row.dataset.roomRegistryStatus=registryStatus;}
        (home ? recent : list).append(row);
      }
      childFilter?.apply();
      if (focusedRoom && !activeBefore.isConnected) {
        const replacement = Array.from(targetRows?.querySelectorAll("[data-room-focus-id]") || [])
          .find(button => button.dataset.roomFocusId === focusedRoom.id &&
            button.dataset.roomFocusAction === focusedRoom.action);
        restoreRoomFocus(replacement?.getClientRects().length?replacement:childFilter?.statusSelect);
      }
      const metrics = [
        ["rooms", "Alt oda", unavailable ? "—" : items.length],
        ["bot", "İşlemdeki AI", count(workingCount)],
        ["screen", "Oturum", count(sessionCount)],
        ["plan", "Manuel görev", taskCountText],
      ];
      if (home) {
        summary.replaceChildren(
          ...metrics.map(([i, k, n]) => line(box("glyph", symbol(i)), box("", title(String(n)), k))),
        );
        const ratioKnown = !unavailable && !partial && sessionCount > 0;
        const ring = box("ring" + (ratioKnown && runningCount > 0 ? "" : " ring-neutral"),
          unavailable || partial ? "— / —" : runningCount + " / " + sessionCount);
        ring.setAttribute("role", "img");
        ring.setAttribute("aria-label", unavailable
          ? "Yerel oturum sayısı doğrulanmadı; etkin oran bilinmiyor."
          : partial
            ? "Kısmi yerel oturum görünümü; genel etkin oran bilinmiyor."
            : sessionCount
              ? `${runningCount} / ${sessionCount} yerel oturum etkin.`
              : "0 / 0 yerel oturum; etkinlik oranı hesaplanamaz.");
        ring.style.setProperty("--ring-fill", ratioKnown ? `${runningCount / sessionCount * 100}%` : "0%");
        system.replaceChildren(
          line(
            ring,
            box("stack", ...metrics.map(([, k, v]) => line(k, String(v))),
              line("Sağlayıcı",count(providerStats.size))),
          ),
          box("small", unavailable ? "Oturum sayıları doğrulanmadı" : partial ? "Görünen oturumlar · alt sınır, eksik veri. Genel oran bilinmiyor." : sessionCount ? "Aktif / toplam yerel oturum" : "Yerel oturum kaydı yok; etkinlik oranı hesaplanamaz."),
          box("checklist-overview",line("Manuel görev tamamlanması",taskProgressText),
            box("small","Görünen odaların kontrol listesi; AI veya proje ilerlemesi değildir.")),
        );
      }
      if (!home) stats.replaceChildren(
        line("Ana oda", ws?.name || "—"),
        line("Rol", roleLabel(workspaceRole())),
        line("Alt odalar", unavailable ? "—" : String(items.length)),
        line("Aktif AI", count(runningCount)),
        line("Seçili oda", room?.name || "—"),
        room ? make("code", "room-id", room.roomId) : "",
        ...(detail ? [] : [box("small", "CPU · RAM · Disk ölçümü yok")]),
      );
    }
    populate(new Map(),ws?"loading":"idle");
    const tasks = box("stack", $("handoff-status").textContent);
    const refreshTasks = btn(
      "Görevleri yenile",
      $("handoff-refresh").matches(":disabled") ? null : () => $("handoff-refresh").click(),
    );
    const taskBlockedReason = $("handoff-refresh").disabled
      ? "Görev aktarımı için kendi etkin ve iletişim izni açık AI oturumunuz ile oda yazma yetkiniz gerekir."
      : !canOfferTask() ? "Görev önermek için aynı odada iletişime izin veren ikinci etkin bir AI gerekir." : "";
    const taskHelp=taskBlockedReason ? box("small blocked-action-reason",taskBlockedReason) : null;
    if(taskHelp){taskHelp.id="room-task-unavailable-reason";if(refreshTasks.disabled)refreshTasks.setAttribute("aria-describedby",taskHelp.id);}
    if (home) {
      screen.append(
        box(
          "layout",
          box(
            "stack",
            box(
              "hero",
              $("crest").content.cloneNode(true),
              box(
                "heroText",
                title("UNIVERSAL AI PLATFORM"),
                "Çoklu AI　·　Oda yönetimi　·　Evrensel ortam farkındalığı",
                line(
                  btn(marked("rooms", "AI Odaları"), () => go("rooms")),
                  contextAction(marked("screen", "Ortam Algısı")),
                  mcpAction(marked("plugin", "Eklentiler")),
                  btn(marked("shield", "Güvenlik"), open("auth-mode")),
                ),
              ),
            ),
            box(
              "panel",
              line(
                title(marked("bot", "Yerel sağlayıcı oturum kayıtları · " + (ws?.name || "Alan seçilmedi"))),
                providerManagerAction("Yönet"),
              ),
              box("small","Yalnız yerel kayıt sayısı; sağlayıcı hesabı bağlantısı veya kurulum durumu değildir."),
              grid,
            ),
            box(
              "panel",
              line(
                title(marked("clock", "Son oluşturulan alt odalar")),
                btn("Tümünü gör", () => go("rooms")),
              ),
              recent,
            ),
          ),
          box(
            "stack",
            panel(marked("info", "Özet"), summary),
            panel(marked("rooms", "Seçili alan özeti"), system),
          ),
        ),
      );
    } else if (!detail) {
      const shelf = box(
        "shelf",
        ...templates.map(([icon, label, key]) => {
          const summary = box("small", templateSummaries.get(key) || "Hazır oda düzeni");
          summary.id = "room-template-summary-" + key;
          const button = btn(
            box("", box("symbol visual-" + icon, symbol(icon)), label, summary),
            locked || !connected || (ws && !mayWrite(workspaceRole()))
              ? null
              : ws ? () => templateDialog(key) : () => createRoomDialog("workspace", key),
          );
          button.setAttribute("aria-label", label);
          button.setAttribute("aria-describedby", summary.id);
          button.dataset.roomTemplateId = key;
          return button;
        }),
      );

      list.classList.add("subrooms");
      for (const w of connected ? workspaces : []) {
        const button = btn(
          line(art(/oyun|game/i.test(w.name) ? "game" : "rooms"),
            box("", w.name, box("small", roleLabel(w.selfRole)))),
          locked ? null : () => choose("workspace", w.workspaceId, "rooms"),
          w === ws ? "chosen" : "",
        );
        if (w === ws) button.setAttribute("aria-current", "true");
        if (workspaceFilter) button.dataset.roomSearchName = w.name;
        workspaceRows.append(button);
      }
      workspaceFilter?.apply();
      screen.append(
        line(
          title(marked("plugin", "Hazır odalar")),
          btn(
            marked("add", "Oda oluştur"),
            connected && !locked ? () => createRoomDialog("workspace") : null,
            "primary",
          ),
        ),
        ...(connected && !mayWrite(workspaceRole()) ? [box("small", ws
          ? "Hazır odalar eklemek için bu çalışma alanında düzenleme yetkisi gerekir. Kendi çalışma odanızı oluşturabilirsiniz."
          : "Hazır oda seçerek önce bir çalışma alanı oluşturabilir, ardından alt odalarını ayrı ayrı onaylayabilirsiniz.")] : []),
        shelf,
        box(
          "roomsLayout",
          panel(
            marked("rooms", "Odalarım (" + (connected ? workspaces.length : 0) + ")"),
            ...(workspaceFilter ? [workspaceFilter.element] : []),
            workspaceRows,
            ...(workspaceFilter ? [box("small", "Arama seçili ana odayı değiştirmez.")] : []),
          ),
          box(
            "stack glow",
            box(
              "banner",
              $("landscape").content.cloneNode(true),
              line(
                art(/oyun|game/i.test(ws?.name) ? "game" : "rooms"),
                box("", title(ws?.name || "Ana oda seçin"), "Yerel çalışma alanı"),
                adminButton("workspace", "Ana oda üyeleri", "users"),
                btn(marked("settings", "Ayarlar"), open("workspace")),
              ),
            ),
            line(
              btn(marked("home", "Genel Bakış"), () => go("home")),
              btn(
                marked("rooms", "Alt Odalar"),
                rooms.length ? () => {
                  const first = list.querySelector(".roomrow:not([hidden]) button:not(:disabled)");
                  (first || childFilter?.input)?.focus();
                } : null,
                "primary",
              ),
              roomTasksAction(marked("task", "Görevler")),
              resourcesHubAction(marked("folder", "Kaynaklar")),
              mcpAction(marked("plugin", "Eklentiler")),
              adminButton("members", "Üyeler", "users"),
              adminButton("grants", "İzinler", "shield"),
            ),
            box(
              "layout",
              box(
                "panel",
                line(
                  title(marked("rooms", "Odanın Alt Odaları")),
                  btn(marked("add", "Alt Oda Ekle"), connected && !locked && mayWrite(workspaceRole()) ? () => createRoomDialog("room") : null),
                ),
                ...(childFilter ? [childFilter.element] : []),
                list,
              ),
              panel(marked("info", "Oda Özeti"), stats),
            ),
            line(
              title(marked("bolt", "Hızlı İşlemler")),
              addAgent(),
              mcpAction(marked("plugin", "Eklentiler")),
              repositoryAction(marked("fork", "Fork Bağla"),"fork",true),
              localFileAction(marked("folder", "Dosya önizle")),
              repositoryAction(marked("fork", "Repo Bağla"),"repo",true),
              referenceAction(marked("folder", "Kaynak bağlantısı")),
            ),
            panel(marked("pulse", "Aktivite · " + (room?.name || "—")), activity),
          ),
        ),
      );
    } else {
      const prompt = make("textarea", "");
      prompt.placeholder = "Kendi AI’nıza bir görev veya değişiklik isteyin…";
      prompt.setAttribute("aria-label", "AI istemi");
      prompt.disabled = $("ask").disabled;
      prompt.value = $("prompt").value;
      prompt.oninput = () => {
        $("prompt").value = prompt.value;
      };
      prompt.maxLength = $("prompt").maxLength;
      const sessionTabs = sessions.map((s) =>
        btn(
          line(providerTag(s.provider), s.label),
          locked ? null : () => choose("session", s.sessionId, "detail"),
          s === selected() ? "chosen" : "",
        ),
      );
      const send = btn(
        marked("send", "Gönder"),
        prompt.disabled ? null : () => $("ask").click(),
        "primary",
      );
      let chatHelp=null;
      if(prompt.disabled){
        const reason=!selected() ? "İstem göndermek için önce bu odaya kendi AI yapılandırmanızı ekleyip başlatın."
          : !["ready","busy"].includes(selected().status) ? "Seçili AI henüz çalışmıyor. Kurulumunu ve oturum durumunu kontrol edin."
          : "İstem göndermek için hazır, size ait AI oturumu ve geçerli oda yazma yetkisi gerekir; devam eden işlem bitebilir.";
        chatHelp=box("small blocked-action-reason",reason);chatHelp.id="room-prompt-unavailable-reason";
        prompt.setAttribute("aria-describedby",chatHelp.id);send.setAttribute("aria-describedby",chatHelp.id);
      }
      const offerTaskButton=btn(marked("add","Ajan görevi öner"),canOfferTask()?taskOfferDialog:null);
      if(taskHelp&&offerTaskButton.disabled)offerTaskButton.setAttribute("aria-describedby",taskHelp.id);
      const planReadControl=agentPlanReadControl();
      const result = make("pre", "", $("response").textContent || "Yanıt beklenmiyor.");
      result.tabIndex = 0;
      const preview = make("pre", "", $("context-output").textContent);
      preview.tabIndex = 0;
      screen.append(
        box(
          "manage",
          box(
            "stack",
            panel(marked("rooms", ws.name), btn(marked("add", "Alt oda"), !locked && mayWrite(workspaceRole()) ? () => createRoomDialog("room") : null), list),
            panel(
              marked("settings", "Oda Yönetimi"),
              action(marked("bot", "AI ve ajan yönetimi"), "session"),
              bulkStopButton(),
              roomTasksAction(marked("task", "Görevler ve plan")),
              resourcesHubAction(marked("folder", "Kaynaklar")),
              mcpAction(marked("plugin", "Eklentiler")),
              mcpRegistrationAction(marked("add", "Yerel MCP ekle / kaldır")),
              adminButton("members", "Üyeler", "users"),
              adminButton("grants", "İzinler ve erişim", "shield"),
              (() => {
                const control = adminButton("edit", "Oda Ayarları", "settings");
                control.classList.add("room-settings-edit");
                if (control.disabled) control.title = "Oda adını ve açıklamasını yalnız yetkili oda sahibi değiştirebilir.";
                return control;
              })(),
              pluginPreviewAction(marked("plugin", "Manifest önizle")),
            ),
          ),
          box(
            "stack",
            box(
              "banner",
              $("landscape").content.cloneNode(true),
              line(
                art(kind(room)[0]),
                box(
                  "",
                  make("h1", "room-detail-title", room.name),
                  sessions.length
                    ? line(...sessions.map((s) => line(providerTag(s.provider), sessionState(s.status))))
                    : sessionsLoadState === "loading"
                      ? "Oturumlar yükleniyor…"
                      : sessionsLoadState === "failed"
                        ? "Oturum bilgisi alınamadı. Yenileyin."
                        : sessionsLoadState === "ready"
                          ? "Oturum yok"
                          : "Oda seçilmedi",
                ),
                menu(),
              ),
            ),
            line(
              btn(marked("screen", "Çalışma Alanı"), () => go("detail"), "primary"),
              roomTasksAction(marked("task", "Görevler")),
              localFileAction(marked("code", "Kod / Dosyalar")),
              repositoryAction(marked("fork", "Git / Fork")),
              mcpAction(marked("plugin", "Eklentiler")),
              action(marked("clock", "Geçmiş"), "audit"),
            ),
            panel(
              marked("screen", "Canlı Çalışma"),
              box(
                "split",
                box("tile", title("AI yanıtı / kod"), result),
                box(
                  "tile",
                  title("Yapısal önizleme"),
                  preview,
                  contextAction("Ortamı incele"),
                ),
              ),
            ),
            box(
              "split",
              panel(marked("clock", "Yapılan İşlemler"), activity),
              panel(
                marked("task", "Görevler"),
                roomTasksAction("Oda görevlerini aç"),
                title("Ajan görev aktarımı"),
                tasks,
                ...(taskHelp ? [taskHelp] : []),
                refreshTasks,
                offerTaskButton,
              ),
            ),
            panel(
              marked("bot", "AI ile Canlı İletişim"),
              line(...sessionTabs),
              box("small", pendingHandoff ? "Görev isteği sürüyor; durum ve iptal Görevler bölümünde." : pending ? "İstem çalışıyor…" : $("prompt-status").textContent),
              ...(chatHelp ? [chatHelp] : []),
              prompt,
              line(
                send,
                action("İzinler", "permissions"),
                action("İptal", "cancel-prompt"),
                btn(selected()?.messagingEnabled ? "Ajan iletişimini kapat" : "Ajan iletişimini aç", !locked && !$("consent").disabled ? () => $("consent").click() : null),
                startConfiguredButton(),
                renameAgentButton(),
                btn("Model seçeneğini oku", !locked&&mayReadAgentModel()?agentModelDialog:null),
                action("AI yönetimi", "provider"),
              ),
              ...(planReadControl?[planReadControl]:[]),
            ),
          ),
          box(
            "stack",
            panel(
              marked("shield", "Oda Özeti"),
              stats,
              description,
              line("Tür", kind(room)[1]),
              line("Oda rolü", roleLabel(roomRole())),
              mcpAction("Bağlantılar · MCP"),
            ),
            panel(
              marked("pulse", "Performans ve kaynaklar"),
              line(...["CPU", "RAM", "Disk", "GPU"].map((k) => box("dial", k + " —"))),
            ),
            panel(marked("folder", "Son Dosya Değişiklikleri"), "Dosya akışı bağlı değil."),
            panel(marked("plan", "Notlar"), box("small","Yalnız size ait, yerel özel oda notu."),privateNoteAction()),
          ),
        ),
      );
      const taskList=make("ul","stack direct-handoffs");
      renderHandoffs(taskList,handoffSnapshot);
      if(taskList.childElementCount)tasks.append(taskList);
    }
    if (filterFocus && !identityChanged && connected && !document.querySelector("dialog[open]")) {
      const replacement = document.getElementById(filterFocus.id);
      if (replacement?.matches(".room-filter-input,.room-filter-state") && replacement.getClientRects().length) {
        replacement.focus({preventScroll:true});
        if(filterFocus.search&&replacement.matches(".room-filter-input"))
          replacement.setSelectionRange(filterFocus.start, filterFocus.end, filterFocus.direction);
      }
    }
    if (!ws || busy) return;
    const overviewRequest=new AbortController();
    overviewController=overviewRequest;
    const overviewSignal=AbortSignal.any([overviewRequest.signal,AbortSignal.timeout(15000)]);
    (async () => {
      const data = new Map();
      const expectedWorkspaceId = ws.workspaceId;
      const expectedActor = actor;
      const expectedWorkspaceRole = ws.selfRole;
      const safeId=value=>typeof value==="string" && value.length>0 && value.length<=128 && value===value.trim() &&
        !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value) && (!token||!value.toLowerCase().includes(token.toLowerCase()));
      const safeName=value=>typeof value==="string" && value.length>0 && value.length<=120 &&
        value===value.trim() && !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value) &&
        (!token||!value.toLowerCase().includes(token.toLowerCase()));
      const expectedRooms = new Map(rooms.map((r) => [r.roomId,{room:r,role:r.selfRole,name:r.name,templateId:r.templateId}]));
      if(rooms.some(r=>r.workspaceId!==expectedWorkspaceId||!safeId(r.roomId)||!safeName(r.name)||
        !["owner","editor","viewer"].includes(r.selfRole)))throw Error("Invalid local room scope");
      if (expectedRooms.size !== rooms.length) throw new Error("Duplicate local room scope");
      const sessionsSeen = new Set();
      let offset = 0;
      let pages = 0, sessionRows = 0, declaredSessions = 0, declaredTasks=0, partial = false;
      while (stamp === revision) {
        if (pages >= OVERVIEW_MAX_PAGES || data.size >= OVERVIEW_MAX_ROOMS) { partial = true; break; }
        if (actor !== expectedActor || ws.workspaceId !== expectedWorkspaceId || ws.selfRole !== expectedWorkspaceRole ||
            $("workspace").value !== expectedWorkspaceId || dirtyIdentity()) return;
        const requestOffset = offset;
        const page = await api("GET", "/api/workspaces/" + path(expectedWorkspaceId) + "/room-overview?offset=" + requestOffset,undefined,{signal:overviewSignal,expectedStatus:200});
        if (stamp !== revision) return;
        if (!page || typeof page !== "object" || Array.isArray(page) ||
            Object.keys(page).sort().join(",") !== "nextOffset,rooms,source,workspaceId" ||
            page.workspaceId !== expectedWorkspaceId || page.source !== "local-platform-registry" ||
            !Array.isArray(page.rooms) || page.rooms.length > OVERVIEW_PAGE_SIZE ||
            !(page.nextOffset === null || Number.isSafeInteger(page.nextOffset)))
          throw new Error("Malformed or out-of-scope overview page");
        if ((requestOffset === 0 && page.rooms.length === 0 && page.nextOffset !== null) ||
            (page.nextOffset !== null && (page.rooms.length !== OVERVIEW_PAGE_SIZE || page.nextOffset !== requestOffset + page.rooms.length || page.nextOffset <= requestOffset)))
          throw new Error("Invalid overview pagination progress");
        const pageRooms = new Set(),pageSessionIds=new Set();
        let pageDeclaredSessions = 0, pageDeclaredTasks=0;
        for (const r of page.rooms) {
          const expected = r && typeof r === "object" && !Array.isArray(r) ? expectedRooms.get(r.roomId) : undefined;
          if (!r || typeof r !== "object" || Array.isArray(r) ||
              Object.keys(r).sort().join(",") !== "completedTaskCount,name,roomId,selfRole,sessionCount,sessions,sessionsTruncated,taskCount,templateId,templateInCatalog" ||
              !safeId(r.roomId) || !safeName(r.name) ||
              !["owner", "editor", "viewer"].includes(r.selfRole) || expected?.role !== r.selfRole ||
              expected?.name!==r.name || expected?.templateId!==r.templateId ||
              pageRooms.has(r.roomId) || data.has(r.roomId) ||
              !(r.templateId === null || safeId(r.templateId)) ||
              (r.templateId===null ? r.templateInCatalog!==null : typeof r.templateInCatalog!=="boolean") ||
              !Number.isSafeInteger(r.taskCount) || r.taskCount < 0 || r.taskCount > 100 ||
              !Number.isSafeInteger(r.completedTaskCount) || r.completedTaskCount < 0 || r.completedTaskCount > r.taskCount ||
              !Number.isSafeInteger(r.sessionCount) || r.sessionCount < 0 || r.sessionCount > OVERVIEW_MAX_DECLARED_SESSIONS ||
              typeof r.sessionsTruncated !== "boolean" || !Array.isArray(r.sessions) || r.sessions.length > 10 ||
              (r.sessionsTruncated ? r.sessions.length !== 10 || r.sessionCount <= r.sessions.length : r.sessionCount !== r.sessions.length))
            throw new Error("Malformed, duplicate, or foreign overview room");
          if (!expected || expected.room.selfRole !== r.selfRole) throw new Error("Room role changed during overview read");
          pageDeclaredSessions += r.sessionCount;
          pageDeclaredTasks+=r.taskCount;
          if(declaredTasks+pageDeclaredTasks>5000)throw Error("Invalid global checklist count");
          if (declaredSessions + pageDeclaredSessions > OVERVIEW_MAX_DECLARED_SESSIONS) { partial = true; break; }
          for (const s of r.sessions) {
            if (!s || typeof s !== "object" || Array.isArray(s) ||
                Object.keys(s).sort().join(",") !== "provider,sessionId,status" ||
                !safeId(s.sessionId) || typeof s.provider!=="string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(s.provider) ||
                (token&&s.provider.toLowerCase().includes(token.toLowerCase())) ||
                !["created", "connecting", "ready", "busy", "failed", "stopped"].includes(s.status) ||
                pageSessionIds.has(s.sessionId) || sessionsSeen.has(s.sessionId))
              throw new Error("Malformed or duplicate overview session");
            pageSessionIds.add(s.sessionId);
          }
          if (sessionRows + pageSessionIds.size > OVERVIEW_MAX_SESSIONS) { partial = true; break; }
          pageRooms.add(r.roomId);
        }
        if (partial) break;
        for (const r of page.rooms) {
          data.set(r.roomId, r);
          for (const s of r.sessions) sessionsSeen.add(s.sessionId);
          sessionRows += r.sessions.length;
        }
        declaredSessions += pageDeclaredSessions;
        declaredTasks += pageDeclaredTasks;
        pages++;
        if (page.nextOffset === null) {
          if (expectedRooms.size <= OVERVIEW_MAX_ROOMS && data.size !== expectedRooms.size)
            throw new Error("Overview omitted rooms from the local scope");
          break;
        }
        if (page.nextOffset <= requestOffset || page.nextOffset !== requestOffset + page.rooms.length)
          throw new Error("Overview offset did not advance monotonically");
        offset = page.nextOffset;
      }
      if (stamp === revision && !overviewSignal.aborted) populate(data, partial ? "partial" : "ready");
    })().catch(() => {
      if (stamp === revision && !overviewRequest.signal.aborted) populate(new Map(), "failed");
    }).finally(()=>{if(overviewController===overviewRequest)overviewController=null;});
    if (detail && room) {
      api("GET", roomPath() + "/profile").then(profile => {
        if (stamp !== revision || room.roomId !== profile.roomId) return;
        description.hidden = !profile.description;
        description.textContent = profile.description;
      }).catch(() => {
        if (stamp === revision) {
          description.hidden = false;
          description.textContent = "Açıklama alınamadı.";
        }
      });
    }
    if (room && !home)
      api("GET", roomPath() + "/audit?limit=4")
        .then(({ events }) => {
          if (stamp === revision)
            activity.replaceChildren(
              ...(events.length
                ? events.map((e) => line(new Date(e.createdAt).toLocaleTimeString("tr"), auditLabels.get(e.eventType) || e.eventType))
                : ["Henüz kayıt yok."]),
            );
        })
        .catch(() => {
          if (stamp === revision) activity.textContent = "Denetim verisi alınamadı.";
        });
  }
  document.querySelector(".skip-link").addEventListener("click", (event) => {
    event.preventDefault();
    (document.body.dataset.view === "settings" ? $("main-content") : $("screen")).focus();
  });
  on("home", () => go("home"));
  on("rooms-page", () => go("rooms"));
  on("settings", () => go("settings"));
  if (location.hash === "#rooms") view = "rooms";
  if (location.hash === "#settings") view = "settings";
/* Explicit local-only declared manifest preview. No install, execution, or persistence. */
(() => {
  "use strict";
  const MAX_BYTES = 192 * 1024 - 128;
  const PLUGIN_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
  const CAPABILITY = /^[a-z][a-z0-9-]{0,30}(?:\.[a-z][a-z0-9-]{0,30}){1,3}$/;
  const RESOURCE = /^[a-z][a-z0-9-]{0,63}$/;
  const toolId = /^[a-z0-9][a-z0-9_-]{0,47}$/;
  const roles = new Set(["owner", "editor"]);
  const only = (value, keys) => value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  const strings = (value, max, pattern) => Array.isArray(value) && value.length <= max &&
    value.every(item => typeof item === "string" && pattern.test(item)) && new Set(value).size === value.length;
  const safeText = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max &&
    !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value);
  function expectedDescriptor(bytes, plugin) {
    try {
      const raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (!only(raw, ["format", "schemaVersion", "descriptor"]) || raw.format !== "uap-plugin-descriptor" || raw.schemaVersion !== 1 ||
          !only(raw.descriptor, raw.descriptor && Object.hasOwn(raw.descriptor, "resources")
            ? ["pluginId", "tools", "resources"] : ["pluginId", "tools"]) || raw.descriptor.pluginId !== plugin ||
          !Array.isArray(raw.descriptor.tools) || raw.descriptor.tools.length > 32) return null;
      const resources = raw.descriptor.resources === undefined ? [] : raw.descriptor.resources;
      if (!strings(resources, 64, RESOURCE)) return null;
      const seen = new Set();
      const tools = [];
      for (const item of raw.descriptor.tools) {
        if (!only(item, ["toolId", "capabilities"]) || !safeText(item.toolId, 48) || !toolId.test(item.toolId) || seen.has(item.toolId) ||
            !strings(item.capabilities, 32, CAPABILITY)) return null;
        seen.add(item.toolId); tools.push({ toolId: item.toolId, capabilities: [...item.capabilities].sort() });
      }
      tools.sort((a, b) => a.toolId < b.toolId ? -1 : a.toolId > b.toolId ? 1 : 0);
      return { pluginId: plugin, tools, resources: [...resources].sort() };
    } catch { return null; }
  }
  const el = (tag, value = "", cls = "") => {
    const node = document.createElement(tag);
    node.textContent = value;
    if (cls) node.className = cls;
    return node;
  };
  const button = (label, action, cls = "") => {
    const node = el("button", label, cls); node.type = "button"; node.addEventListener("click", action); return node;
  };
  const field = (label, control) => { const node = el("label", label); node.append(control); return node; };

  function exactManifest(value, roomId, plugin, size, hash, expected) {
    if (!only(value, ["roomId", "pluginId", "manifest", "recommendations"]) || value.roomId !== roomId || value.pluginId !== plugin) return false;
    const m = value.manifest, r = value.recommendations;
    if (!only(m, ["source", "format", "schemaVersion", "manifestSha256", "manifestSizeBytes", "descriptor",
      "verified", "permissionsGranted", "resourcesBound", "agentSessionsCreated", "roomsCreated", "toolsExecuted"]) ||
        m.source !== "explicit-host-provided-manifest" || m.format !== "uap-plugin-descriptor" || m.schemaVersion !== 1 ||
        m.manifestSha256 !== hash || m.manifestSizeBytes !== size || m.verified !== false || m.permissionsGranted !== false ||
        m.resourcesBound !== false || m.agentSessionsCreated !== false || m.roomsCreated !== false || m.toolsExecuted !== false) return false;
    const d = m.descriptor;
    if (!only(d, ["pluginId", "tools", "resources"]) || d.pluginId !== plugin || !Array.isArray(d.tools) || d.tools.length > 32 ||
        !strings(d.resources, 64, RESOURCE)) return false;
    const tools = new Map();
    for (const item of d.tools) {
      if (!only(item, ["toolId", "capabilities"]) || !safeText(item.toolId, 48) || !toolId.test(item.toolId) || tools.has(item.toolId) ||
          !strings(item.capabilities, 32, CAPABILITY)) return false;
      tools.set(item.toolId, item.capabilities);
    }
    if (d.pluginId !== expected.pluginId || JSON.stringify(d.tools) !== JSON.stringify(expected.tools) ||
        JSON.stringify(d.resources) !== JSON.stringify(expected.resources)) return false;
    if (!only(r, ["source", "catalogRevision", "candidates", "recommendations", "permissionReview", "unknownDeclaredCapabilities",
      "unknownDeclaredResources", "declaredResources", "unclassifiedToolCount", "verified", "permissionsGranted", "resourcesBound",
      "agentSessionsCreated", "roomsCreated", "toolsExecuted"]) || r.source !== "host-declared-plugin-metadata" || r.catalogRevision !== 1 ||
        r.verified !== false || r.permissionsGranted !== false || r.resourcesBound !== false || r.agentSessionsCreated !== false ||
        r.roomsCreated !== false || r.toolsExecuted !== false || !strings(r.unknownDeclaredCapabilities, 1024, CAPABILITY) ||
        !strings(r.unknownDeclaredResources, 64, RESOURCE) || !strings(r.declaredResources, 64, RESOURCE) ||
        r.unknownDeclaredResources.some(x => !r.declaredResources.includes(x)) || !Number.isSafeInteger(r.unclassifiedToolCount) ||
        r.unclassifiedToolCount < 0 || r.unclassifiedToolCount > tools.size || !Array.isArray(r.candidates) || r.candidates.length > 1024 ||
        !Array.isArray(r.permissionReview) || r.permissionReview.length !== tools.size || !Array.isArray(r.recommendations) || r.recommendations.length > 64 ||
        JSON.stringify(r.declaredResources) !== JSON.stringify(d.resources) ||
        r.unclassifiedToolCount !== [...tools.values()].filter(capabilities => capabilities.length === 0).length) return false;
    const declaredCapabilities = new Set([...tools.values()].flat());
    if (r.unknownDeclaredCapabilities.some(capability => !declaredCapabilities.has(capability))) return false;
    const expectedPairs = new Set([...tools].flatMap(([id, capabilities]) => capabilities.map(capability => id + "\u0000" + capability)));
    const seenPairs = new Set();
    for (const candidate of r.candidates) {
      if (!only(candidate, ["pluginId", "toolId", "evidenceToolId", "capability", "source", "supportedByRoomCatalog", "verified"]) ||
          candidate.pluginId !== plugin || !tools.has(candidate.toolId) || candidate.evidenceToolId !== `plugin.${plugin}.${candidate.toolId}` ||
          !tools.get(candidate.toolId).includes(candidate.capability) || seenPairs.has(candidate.toolId + "\u0000" + candidate.capability) || candidate.source !== "host-declaration" ||
          typeof candidate.supportedByRoomCatalog !== "boolean" || candidate.verified !== false) return false;
      seenPairs.add(candidate.toolId + "\u0000" + candidate.capability);
    }
    if (seenPairs.size !== expectedPairs.size || [...expectedPairs].some(pair => !seenPairs.has(pair))) return false;
    const reviewed = new Set();
    for (const review of r.permissionReview) {
      if (!only(review, ["pluginId", "toolId", "evidenceToolId", "capabilities", "effectHint", "requiresSeparateAuthorization", "verified"]) ||
          review.pluginId !== plugin || !tools.has(review.toolId) || reviewed.has(review.toolId) ||
          review.evidenceToolId !== `plugin.${plugin}.${review.toolId}` || JSON.stringify(review.capabilities) !== JSON.stringify(tools.get(review.toolId)) ||
          !["possible_write_or_execution", "read_like_unverified", "unknown"].includes(review.effectHint) ||
          review.requiresSeparateAuthorization !== true || review.verified !== false) return false;
      reviewed.add(review.toolId);
    }
    for (const item of r.recommendations) {
      if (!only(item, ["templateId", "templateVersion", "templateVersionId", "templateName", "matches", "matchedCapabilityCount",
        "totalCapabilityHints", "missingCapabilityHints", "missingDeclaredResources", "rooms"]) ||
          !safeText(item.templateId, 80) || !Number.isSafeInteger(item.templateVersion) || item.templateVersion < 1 ||
          item.templateVersionId !== `${item.templateId}@${item.templateVersion}` || !safeText(item.templateName, 128) ||
          !Number.isSafeInteger(item.matchedCapabilityCount) || item.matchedCapabilityCount < 1 ||
          !Number.isSafeInteger(item.totalCapabilityHints) || item.totalCapabilityHints < item.matchedCapabilityCount ||
          !strings(item.missingCapabilityHints, 1024, CAPABILITY) || !strings(item.missingDeclaredResources, 64, RESOURCE) ||
          !validEvidence(item.matches, tools, plugin) || item.matches.length !== item.matchedCapabilityCount ||
          !Array.isArray(item.rooms) || item.rooms.length > 64) return false;
      for (const room of item.rooms) if (!only(room, ["roomKey", "name", "purpose", "recommendedAgentRole", "matches", "missingCapabilityHints"]) ||
          !safeText(room.roomKey, 64) || !safeText(room.name, 128) || !safeText(room.purpose, 500) || !safeText(room.recommendedAgentRole, 128) ||
          !validEvidence(room.matches, tools, plugin) || !strings(room.missingCapabilityHints, 1024, CAPABILITY)) return false;
    }
    return true;
  }

  function validEvidence(value, tools, plugin) {
    return Array.isArray(value) && value.length <= 1024 && value.every(match => only(match, ["capability", "declaredToolIds"]) &&
      typeof match.capability === "string" && CAPABILITY.test(match.capability) &&
      strings(match.declaredToolIds, 32, /^plugin\.[a-z0-9][a-z0-9_-]{0,47}\.[a-z0-9][a-z0-9_-]{0,47}$/) &&
      match.declaredToolIds.every(id => {
        const suffix = id.slice((`plugin.${plugin}.`).length);
        return id.startsWith(`plugin.${plugin}.`) && tools.has(suffix) && tools.get(suffix).includes(match.capability);
      }));
  }

  function open({ api, scope }) {
    const start = scope();
    if (!start || !roles.has(start.role) || !roles.has(start.workspaceRole) || typeof start.roomId !== "string" ||
        !start.roomId || typeof start.actorId !== "string" || !start.actorId || typeof start.stamp !== "string" ||
        document.querySelector("dialog[open]")) return;
    const opener = document.activeElement;
    const roomId = start.roomId;
    const sameScope = () => {
      const now = scope();
      return !!now && now.stamp === start.stamp && now.roomId === roomId && now.actorId === start.actorId &&
        now.role === start.role && now.workspaceRole === start.workspaceRole;
    };
    const dialog = el("dialog", "", "admin room-plugin-preview");
    dialog.setAttribute("aria-label", "Seçili eklenti manifest önizlemesi");
    const roomName = typeof start.roomName === "string" ? start.roomName.slice(0, 128).replace(/[\p{Cc}\p{Cf}]/gu, "�") : "Seçili oda";
    const notice = el("p", `Oda: ${roomName}. Yalnızca bu pencerede, seçtiğiniz manifestin yerel bildirimi ve oda önerileri gösterilir.`, "small");
    const status = el("p", "Henüz dosya okunmadı veya sunucuya istek gönderilmedi.", "notice");
    status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite"); status.setAttribute("aria-atomic", "true");
    const plugin = document.createElement("input"); plugin.type = "text"; plugin.maxLength = 48; plugin.autocomplete = "off"; plugin.spellcheck = false;
    plugin.pattern = "[a-z0-9][a-z0-9_-]{0,47}";
    const file = document.createElement("input"); file.type = "file"; file.accept = ".json,application/json"; file.className = "plugin-preview-file-input";
    file.setAttribute("aria-label", "Manifest dosyası"); file.tabIndex = -1;
    const choose = button("Manifest dosyası seç", () => file.click());
    const consent = document.createElement("input"); consent.type = "checkbox"; consent.disabled = true;
    const consentLabel = el("label", "Dosyayı yerel olarak okuyup seçili oda için önizleme isteği göndermeyi onaylıyorum.");
    consentLabel.prepend(consent);
    const previewButton = button("Önizleme iste", () => void preview(), "primary"); previewButton.disabled = true;
    const result = el("section", "", "stack plugin-preview-result"); result.setAttribute("aria-label", "Manifest önizleme sonucu");
    const close = button("Kapat", () => dialog.close(), "dismiss");
    const actions = el("div", "", "line"); actions.append(previewButton, close);
    dialog.append(el("h2", "Seçili manifest önizlemesi"), notice,
      field("Seçilen eklenti kimliği", plugin), choose, file, consentLabel, status, result, actions);
    let selectedFile = null, controller = null, invalidated = false, closed = false, running = false;
    const current = () => dialog.open && !closed && !invalidated && sameScope();
    function clearSensitive() { selectedFile = null; file.value = ""; consent.checked = false; result.replaceChildren(); }
    function update() {
      const validPlugin = PLUGIN_ID.test(plugin.value);
      plugin.disabled = invalidated || running;
      choose.disabled = invalidated || running;
      consent.disabled = invalidated || running || !selectedFile || !validPlugin;
      previewButton.disabled = invalidated || running || !selectedFile || !validPlugin || !consent.checked;
      close.disabled = running && !invalidated;
    }
    function stale() {
      if (closed || invalidated) return;
      invalidated = true; controller?.abort(); clearSensitive();
      status.textContent = "Oda veya yerel kimlik değişti. Seçim ve sonuç temizlendi; bu pencereyi kapatıp yeniden açın.";
      update();
    }
    function check() { if (current()) return true; stale(); return false; }
    function render(data) {
      if (!check()) return;
      result.replaceChildren();
      const m = data.manifest, d = m.descriptor, r = data.recommendations;
      const summary = el("dl", "", "plugin-preview-summary");
      const add = (label, value) => { summary.append(el("dt", label), el("dd", value)); };
      add("Eklenti", d.pluginId); add("Biçim", m.format + " · şema " + m.schemaVersion);
      add("Manifest SHA-256", m.manifestSha256); add("Boyut", m.manifestSizeBytes + " bayt · UTF-8");
      add("Durum", "Yalnızca beyan · doğrulanmadı · izin verilmedi · hiçbir araç çalıştırılmadı");
      const tools = el("section", "", "stack"); tools.append(el("h3", "Beyan edilen araçlar"));
      if (!d.tools.length) tools.append(el("p", "Araç beyan edilmedi.", "small"));
      for (const item of d.tools) tools.append(el("p", item.toolId + (item.capabilities.length ? " · " + item.capabilities.join(", ") : " · yetenek belirtilmedi"), "small"));
      const resources = el("p", d.resources.length ? "Beyan edilen kaynaklar: " + d.resources.join(", ") : "Beyan edilen kaynak yok.", "small");
      const recs = el("section", "", "stack"); recs.append(el("h3", "Oda türü önerileri"));
      if (!r.recommendations.length) recs.append(el("p", "Bu beyanla eşleşen oda önerisi yok.", "small"));
      for (const item of r.recommendations) {
        const block = el("article", "", "plugin-preview-recommendation");
        block.append(el("strong", item.templateName + " · " + item.templateVersionId));
        block.append(el("p", `${item.matchedCapabilityCount}/${item.totalCapabilityHints} yetenek ipucu eşleşti.`, "small"));
        for (const room of item.rooms) block.append(el("p", `${room.name} (${room.roomKey}) · önerilen rol: ${room.recommendedAgentRole}`, "small"));
        recs.append(block);
      }
      result.append(summary, tools, resources, recs);
      status.textContent = "Önizleme doğrulandı. Hiçbir eklenti kurulmadı; izin, kaynak bağlama, oda veya AI oluşturulmadı.";
    }
    async function preview() {
      if (running || !check() || !selectedFile || !consent.checked || !PLUGIN_ID.test(plugin.value)) return;
      const chosen = selectedFile, selectedPlugin = plugin.value;
      if (chosen.size < 1 || chosen.size > MAX_BYTES) { clearSensitive(); status.textContent = "Dosya boyutu desteklenen sınırın dışında; önizleme isteği gönderilmedi."; update(); return; }
      running = true; clearSensitive(); update();
      status.textContent = "Açık onayınız alındı. Seçilen dosya okunuyor…";
      try {
        const bytes = new Uint8Array(await chosen.arrayBuffer());
        if (!check()) return;
        if (bytes.byteLength !== chosen.size || bytes.byteLength < 1 || bytes.byteLength > MAX_BYTES) throw new Error("invalid");
        const normalizedDescriptor = expectedDescriptor(bytes, selectedPlugin);
        if (!normalizedDescriptor) throw new Error("invalid-manifest");
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        if (!check()) return;
        const hash = [...digest].map(value => value.toString(16).padStart(2, "0")).join("");
        let binary = "";
        for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
        const manifestBase64url = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/u, "");
        controller = new AbortController();
        const timer = setTimeout(() => controller?.abort(), 10_000);
        let data;
        try { data = await api("POST", "/api/rooms/" + encodeURIComponent(roomId) + "/plugin-manifest-preview",
          { pluginId: selectedPlugin, manifestBase64url }, { signal: controller.signal }); }
        finally { clearTimeout(timer); controller = null; }
        if (!check() || !exactManifest(data, roomId, selectedPlugin, bytes.byteLength, hash, normalizedDescriptor)) throw new Error("invalid-response");
        render(data);
      } catch {
        if (!check()) return;
        result.replaceChildren();
        status.textContent = "Önizleme doğrulanamadı veya erişim reddedildi. Güvenli sonuç gösterilmedi; yeni istek otomatik gönderilmedi.";
      } finally {
        running = false;
        if (current()) { selectedFile = null; file.value = ""; consent.checked = false; update(); close.focus({ preventScroll: true }); }
        else update();
      }
    }
    file.addEventListener("change", () => {
      if (!check()) return;
      const chosen = file.files?.[0] || null;
      result.replaceChildren(); consent.checked = false;
      if (!chosen) { selectedFile = null; status.textContent = "Dosya seçilmedi; istek gönderilmedi."; }
      else if (chosen.size < 1 || chosen.size > MAX_BYTES) { selectedFile = null; file.value = ""; status.textContent = "Dosya boş veya boyut sınırının üzerinde; istek gönderilmedi."; }
      else { selectedFile = chosen; status.textContent = "Dosya seçildi; adı veya yolu uygulamada gösterilmiyor. Henüz okunmadı ve istek gönderilmedi."; }
      update();
    });
    plugin.addEventListener("input", () => { if (result.childNodes.length) result.replaceChildren(); consent.checked = false; update(); });
    consent.addEventListener("change", update);
    const guard = () => { if (!sameScope()) stale(); };
    const observer = new MutationObserver(guard);
    for (const id of ["identity-detail", "workspace", "room", "screen"]) {
      const node = document.getElementById(id); if (node) observer.observe(node, { childList: true, subtree: id === "screen", attributes: id !== "screen" });
    }
    document.addEventListener("change", guard); document.addEventListener("input", guard);
    dialog.addEventListener("cancel", event => { if (running && !invalidated) event.preventDefault(); });
    dialog.addEventListener("close", () => {
      closed = true; controller?.abort(); selectedFile = null; file.value = ""; result.replaceChildren(); observer.disconnect();
      document.removeEventListener("change", guard); document.removeEventListener("input", guard); dialog.remove();
      if (opener?.isConnected && opener.getClientRects().length && !opener.matches(":disabled")) opener.focus({ preventScroll: true });
    });
    document.body.append(dialog); dialog.showModal(); choose.focus();
  }
  globalThis.UapRoomPluginPreview = Object.freeze({ open });
})();

  new MutationObserver(() => render()).observe($("identity-detail"), { childList: true });
  $("messages-link").addEventListener("click", event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (embeddedDashboard) {
      event.preventDefault();
      notifyMessagingShell("uap-local-dashboard-return");
      return;
    }
    const activeSession = sessions.some(item => ["ready", "busy"].includes(item.status));
    if (!(token || actor || busy || pending || pendingPrompt || pendingHandoff || activeSession)) return;
    if (!window.confirm("Bu sayfadan çıkarsanız geçici yerel kimlik ve form alanları silinir. Çalışan AI veya oda süreçleri sunucuda sürebilir. Devam etmek için Tamam, bu sayfada kalmak için İptal'i seçin.")) event.preventDefault();
  });
  render();
  if (embeddedDashboard) {
    const count = document.createElement("span");
    count.className = "uap-message-unread";
    count.hidden = true;
    count.setAttribute("aria-live", "polite");
    $("messages-link").append(count);
    window.addEventListener("message", event => {
      if (event.origin !== location.origin || event.source !== window.parent ||
        !event.data || typeof event.data !== "object") return;
      if (event.data.type === "uap-local-dashboard-select" &&
        ["home", "rooms", "settings"].includes(event.data.view)) {
        parentSelectedRoute = true;
        try { if (view !== event.data.view) go(event.data.view); }
        finally { parentSelectedRoute = false; }
        const version = themeVersion;
        UapAppearance.read().then(value => {
          if (version === themeVersion && palettes.has(value)) {
            theme = value;
            applyPalette("Bu tarayıcıda kayıtlı");
          }
        }).catch(() => {});
      } else if (event.data.type === "uap-local-dashboard-unread" &&
        Number.isSafeInteger(event.data.count) && event.data.count >= 0 && event.data.count <= 999) {
        count.hidden = event.data.count === 0;
        count.textContent = event.data.count ? " · " + event.data.count + " yeni" : "";
      }
    });
    notifyMessagingShell("uap-local-dashboard-ready");
  }
}
