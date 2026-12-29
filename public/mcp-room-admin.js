/* Direct room MCP catalog and bounded explicit permission review.
 * Only metadata and exact session-permission routes are used; no tool call. */
(() => {
  "use strict";
  const TTL = 15 * 60_000, LIMIT = 128;
  // Per-page only, no credentials or persisted data. An unknown write must not
  // be replayed. Resolve it only through an explicit exact readback.
  const uncertain = new Map();
  const roles = new Set(["owner", "editor", "viewer"]);
  const states = new Set(["created", "connecting", "ready", "busy", "failed", "stopped"]);
  const serverId = value => typeof value === "string" && /^mcp_[a-f0-9]{32}$/.test(value);
  const grantId = value => typeof value === "string" && /^grant_[a-f0-9]{32}$/.test(value);
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const only = (value, keys) => object(value) && Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key));
  const text = (value, limit) => typeof value === "string" && value.length > 0 && value.length <= limit;
  const canonicalName = value => text(value, 128) && value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);
  // Tool names are untrusted metadata. Render direction/format/control
  // characters as literal escapes and never grant through ambiguous UI names.
  const visible = value => value.replace(/[\p{Cf}\p{Cc}]/gu, ch=>"\\u{"+ch.codePointAt(0).toString(16)+"}");

  const segment = value => { try { return encodeURIComponent(value); } catch { return null; } };
  const exactTool = value => canonicalName(value) && value !== "." && value !== ".." && !value.includes("*") && !/[\p{Cf}\p{Cc}]/u.test(value) && segment(value) !== null;
  const exactId = value => typeof value === "string" && value.length > 0 &&
    new TextEncoder().encode(value).length <= 128 && value.trim() === value &&
    value !== "." && value !== ".." && !/[*/\\\u0000-\u001f\u007f]/u.test(value) && !/[\p{Cf}\p{Cc}]/u.test(value) && segment(value) !== null;
  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const timestamp = value => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
  const scopeMatches = (value, target) => only(value, ["roomId","serverId","toolName","sessionId"]) &&
    ["roomId","serverId","toolName","sessionId"].every(key => value[key] === target[key]);
  const goodGrant = grant => only(grant, ["grantId","effect","expiresAt","revokedAt"]) &&
    grantId(grant.grantId) && ["allow","deny"].includes(grant.effect) &&
    (grant.expiresAt === null || timestamp(grant.expiresAt)) &&
    (grant.revokedAt === null || timestamp(grant.revokedAt));
  const sameGrant = (a,b) => goodGrant(a) && goodGrant(b) &&
    ["grantId","effect","expiresAt","revokedAt"].every(key => a[key] === b[key]);
  const activeGrant = grant => grant.revokedAt === null &&
    (grant.expiresAt === null || Date.parse(grant.expiresAt) > Date.now());
  const words = effect => effect === "allow" ? "İzin ver" : "Reddet";
  const node = (tag, content="", cls="") => {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    item.textContent = content; return item;
  };
  const button = (label, onClick, cls="") => {
    const item = node("button", label, cls); item.type = "button";
    item.addEventListener("click", onClick); return item;
  };
  const field = (label, item) => { const el=node("label",label);el.append(item);return el; };
  const option = (label,value) => new Option(label,value);

  function open({api,scope}) {
    const start = scope();
    if (!start || !roles.has(start.role) || !exactId(start.roomId) || !text(start.actorId,128) ||
      document.querySelector("dialog.mcp-room-admin[open]")) return;
    const roomBase = "/api/rooms/" + segment(start.roomId);
    const modal=node("dialog","","admin mcp-room-admin");
    modal.setAttribute("aria-label","Bağlı eklentiler · MCP");
    const heading=node("h2","Bağlı eklentiler · MCP");
    const info=node("p","Oda: "+visible(start.roomName)+" · "+({owner:"Sahip",editor:"Düzenleyici",viewer:"Görüntüleyici"}[start.role]),"small");
    const feedback=node("p","Bağlı sunucular yükleniyor…","notice");
    feedback.setAttribute("role","status"); feedback.setAttribute("aria-live","polite");
    const servers=node("select"), tools=node("select");
    servers.id="mcp-direct-server"; tools.id="mcp-direct-tool";
    const revisionLabel=node("p","Katalog sürümü: —","small");
    const permissionPanel=node("section","","stack");
    permissionPanel.setAttribute("aria-label","Kesin araç izinleri");
    const confirmation=node("section","","stack");
    confirmation.hidden=true;
    confirmation.setAttribute("aria-label","İzin kararı onayı");
    const controls=node("div","","line");
    const refresh=button("Kataloğu yenile",()=>void loadServers(true));
    const close=button("Kapat",()=>modal.close(),"dismiss");
    controls.append(refresh,close);
    modal.append(heading,info,feedback,field("Bağlı sunucu",servers),revisionLabel,
      field("Katalogdaki araç",tools),permissionPanel,confirmation,controls);
    let serverList=[], catalog=null, target=null, grantList=null, sessionSummary=null;
    let running=false, writing=false, stale=false, serial=0;
    const sameScope = () => {
      const now=scope();
      return !!now && ["stamp","roomId","actorId","role","sessionId","ownedBySelf"]
        .every(key=>now[key]===start[key]);
    };
    const check = ticket => {
      if (!modal.open || !sameScope() || ticket!==serial) throw new Error("scope");
    };
    const dismissConfirmation = () => { confirmation.replaceChildren(); confirmation.hidden=true; };
    const reset = () => { catalog=null; target=null; grantList=null; sessionSummary=null;
      tools.replaceChildren(option("Önce sunucu seçin",""));revisionLabel.textContent="Katalog sürümü: —";
      permissionPanel.replaceChildren();dismissConfirmation(); };
    const retire = () => {
      stale=true;reset();servers.replaceChildren(option("Kapsam doğrulanamadı",""));
      feedback.textContent="Oda veya kimlik kapsamı değişti. Kapatıp oda yetkilerini yenileyin.";
    };
    const lock = () => {
      servers.disabled=running||stale||!serverList.length;
      tools.disabled=running||stale||!catalog||!catalog.toolNames.length;
      refresh.disabled=running||stale;
      close.disabled=writing;
      for (const item of permissionPanel.querySelectorAll("button")) item.disabled=running||stale||item.dataset.blocked==="true";
      for (const item of confirmation.querySelectorAll("button")) item.disabled=running||stale;
    };
    const request = async (ticket, method, url, body) => {
      check(ticket);
      const data=await api(method,url,body,{signal:AbortSignal.timeout(15_000)});
      check(ticket);return data;
    };
    const work = async (job,{write=false}={}) => {
      if (running||stale||!modal.open) return;
      if (!sameScope()) {retire();lock();return;}
      running=true;writing=write;const ticket=++serial;lock();
      try { await job(ticket); }
      catch {
        if (modal.open) {
          if (!sameScope()) retire();
          else {feedback.textContent="Katalog veya izin kaydı doğrulanamadı. Yenileyip yeniden inceleyin.";grantList=null;renderPermissions();}
        }
      } finally {running=false;writing=false;if(modal.open)lock();}
    };
    modal.addEventListener("cancel",event=>{if(writing)event.preventDefault();});
    modal.addEventListener("close",()=>{++serial;modal.remove();});
    const pathFor = selection => roomBase + "/mcp/servers/" + segment(selection.serverId) + "/tools/" +
      segment(selection.toolName) + "/session-permissions/" + segment(selection.sessionId);
    const catalogPath = id => roomBase+"/mcp/servers/"+segment(id)+"/catalog";
    const keyFor = selection => JSON.stringify([start.actorId,selection.roomId,selection.serverId,selection.toolName,selection.sessionId]);
    const validCatalog = (value,id) => only(value,["roomId","serverId","role","catalogRevision","toolNames","executionRequiresGrant"]) &&
      value.roomId===start.roomId && value.serverId===id && value.role===start.role &&
      integer(value.catalogRevision) && value.executionRequiresGrant===true && Array.isArray(value.toolNames) &&
      value.toolNames.length<=200 && value.toolNames.every(canonicalName) &&
      new Set(value.toolNames).size===value.toolNames.length;
    const ensureCatalog = async (ticket,selection,expected) => {
      const fresh=await request(ticket,"GET",catalogPath(selection.serverId));
      if (!validCatalog(fresh,selection.serverId) || fresh.catalogRevision!==expected ||
        !fresh.toolNames.includes(selection.toolName)) {
        reset();feedback.textContent="Katalog değişti; eski seçim kullanılmadı. Kataloğu yenileyin.";
        throw Error("catalog");
      }
      return fresh;
    };
    const getSession = async (ticket,selection) => {
      const value=await request(ticket,"GET",roomBase+"/session-summaries");
      if (!only(value,["sessions"]) || !Array.isArray(value.sessions) || value.sessions.length>1000) throw Error("sessions");
      const matches=value.sessions.filter(item=>object(item)&&item.sessionId===selection.sessionId);
      if (matches.length!==1) throw Error("session");
      const entry=matches[0];
      if (!only(entry,["sessionId","roomId","provider","status","ownedBySelf","label"]) ||
        entry.roomId!==selection.roomId || entry.ownedBySelf!==true || !text(entry.label,120) || !states.has(entry.status))
        throw Error("session");
      return entry;
    };
    const readGrants = async (ticket,selection) => {
      const value=await request(ticket,"GET",pathFor(selection));
      if (!only(value,["scope","operation","grants","truncated"]) || !scopeMatches(value.scope,selection) ||
        value.operation!=="call" || typeof value.truncated!=="boolean" || !Array.isArray(value.grants) ||
        value.grants.length>100 || !value.grants.every(goodGrant) ||
        new Set(value.grants.map(g=>g.grantId)).size!==value.grants.length) throw Error("grants");
      return value;
    };
    const reconcile = (selection,list) => {
      const key=keyFor(selection), pending=uncertain.get(key);
      if (!pending || list.truncated) return;
      const confirmed=pending.kind==="create"
        ? list.grants.some(g=>g.effect===pending.effect && g.expiresAt===pending.expiresAt && g.revokedAt===null)
        : list.grants.some(g=>g.grantId===pending.grantId && g.revokedAt!==null);
      if (confirmed) {uncertain.delete(key);feedback.textContent="Önceki işlem güncel kesin izin listesinde doğrulandı.";}
    };
    function renderPermissions() {
      permissionPanel.replaceChildren();
      if (!catalog) return;
      permissionPanel.append(node("h3","Oda araç izinleri"));
      if (start.role!=="owner") {
        permissionPanel.append(node("p","Salt okunur katalog. İzinleri yalnız oda sahibi düzenleyebilir.","small"));return;
      }
      if (!start.ownedBySelf || !exactId(start.sessionId)) {
        permissionPanel.append(node("p","İzin incelemek için önce kendi AI oturumunuzu seçin.","small"));return;
      }
      if (tools.value && !exactTool(tools.value)) {
        permissionPanel.append(node("p","Bu araç adı izin ekranında güvenli biçimde seçilemiyor. Salt okunur katalog.","small"));return;
      }
      if (!target || !grantList || !sessionSummary) {
        permissionPanel.append(node("p","Bir araç seçildiğinde kesin oturum izinleri okunur.","small"));return;
      }
      permissionPanel.append(node("p","AI: "+visible(sessionSummary.label)+" · "+visible(target.sessionId),"small"),
        node("p","Araç: "+visible(target.toolName)+" · "+target.serverId,"small"));
      if (grantList.truncated) permissionPanel.append(node("p","İzin listesi eksik; yeni karar veya geri alma kapalı.","small"));
      const waiting=uncertain.has(keyFor(target));
      if (waiting) permissionPanel.append(node("p","Önceki işlem sonucu belirsiz. Yenile ve kayıtları incele; otomatik tekrar veya yeni karar yok.","notice"));
      const canMutate=!grantList.truncated&&!waiting&&uncertain.size<LIMIT;
      const active=grantList.grants.filter(activeGrant);
      if (!active.length) permissionPanel.append(node("p","Bu kesin kapsamda etkin kayıt yok.","small"));
      for (const grant of grantList.grants) {
        const row=node("div","","stack");
        row.dataset.grantId=grant.grantId;
        row.append(node("div",words(grant.effect)+" · "+(grant.revokedAt?"Geri alınmış":activeGrant(grant)?"Etkin":"Süresi dolmuş")),
          node("div",(grant.expiresAt||"Süresiz eski kayıt")+" · "+grant.grantId,"small"));
        if (grant.revokedAt===null) {
          const revoke=button("İzni geri al",()=>confirm("revoke",grant.grantId),"danger");
          revoke.dataset.blocked=String(!canMutate);row.append(revoke);
        }
        permissionPanel.append(row);
      }
      const decisions=node("div","","line");
      for (const effect of ["allow","deny"]) {
        const choose=button(effect==="allow"?"15 dk izin ver":"15 dk reddet",()=>confirm("create",effect),effect==="allow"?"primary":"");
        choose.dataset.blocked=String(!canMutate || ["failed","stopped"].includes(sessionSummary.status) ||
          active.some(grant=>grant.effect===effect));
        decisions.append(choose);
      }
      permissionPanel.append(decisions,node("p","Bu karar aracı çalıştırmaz. İzin ver, kendi AI oturumunuzun daha sonra çağrı yapabilmesini sağlayabilir; başka kurallar geçerliliğini korur. Reddet kaydını geri almak başka bir izni yeniden etkin kılabilir.","small"));
      lock();
    }
    async function loadPermission(ticket) {
      target=null;grantList=null;sessionSummary=null;dismissConfirmation();renderPermissions();
      const name=tools.value;
      if (start.role!=="owner" || !start.ownedBySelf || !exactId(start.sessionId) || !catalog ||
          !catalog.toolNames.includes(name) || !exactTool(name)) return;
      const selected={roomId:start.roomId,serverId:catalog.serverId,toolName:name,sessionId:start.sessionId};
      sessionSummary=await getSession(ticket,selected);
      const list=await readGrants(ticket,selected);
      check(ticket);if (tools.value!==name||servers.value!==selected.serverId) throw Error("selection");
      target=selected;grantList=list;
      reconcile(selected,list);
      renderPermissions();
    }
    async function loadCatalog(ticket,id,preferred) {
      reset();
      if (!serverList.some(server=>server.serverId===id)) return;
      feedback.textContent="Araç adları okunuyor…";
      const value=await request(ticket,"GET",catalogPath(id));
      if (!validCatalog(value,id) || servers.value!==id) throw Error("catalog");
      catalog=value;
      revisionLabel.textContent="Katalog sürümü: "+value.catalogRevision+" · "+value.toolNames.length+" araç";
      tools.replaceChildren(option("Bir araç seçin",""),...value.toolNames.map(name=>option(visible(name),name)));
      if (value.toolNames.includes(preferred)) tools.value=preferred;
      feedback.textContent="Araçlar yalnızca katalogdan okunur, çalıştırılmaz.";
      renderPermissions();if(tools.value)await loadPermission(ticket);
    }
    async function loadServers(keep) {
      await work(async ticket=>{
        const chosen=keep?servers.value:"", preferred=keep?tools.value:"";
        reset();serverList=[];servers.replaceChildren(option("Sunucular yükleniyor…",""));
        const value=await request(ticket,"GET",roomBase+"/mcp/catalog");
        if (!only(value,["roomId","role","servers"])||value.roomId!==start.roomId||value.role!==start.role||
          !Array.isArray(value.servers)||value.servers.length>12||value.servers.some(s=>!only(s,["serverId","name"])||!serverId(s.serverId)||!text(s.name,80))||
          new Set(value.servers.map(s=>s.serverId)).size!==value.servers.length) throw Error("servers");
        serverList=value.servers;
        servers.replaceChildren(option(serverList.length?"Bir sunucu seçin":"Bağlı sunucu yok",""),
          ...serverList.map(s=>option(visible(s.name),s.serverId)));
        feedback.textContent=serverList.length+" bağlı MCP sunucusu. Kurulum veya çalıştırma yapılmaz.";
        if (serverList.some(s=>s.serverId===chosen)) {
          servers.value=chosen;await loadCatalog(ticket,chosen,preferred);
        }
      });
    }
    function confirm(kind,value) {
      if (running||stale||!sameScope()||!target||!catalog||!grantList||grantList.truncated||
        uncertain.has(keyFor(target))||uncertain.size>=LIMIT) return;
      const selection={...target}, expected=catalog.catalogRevision;
      if (kind==="create" && (!["allow","deny"].includes(value)||["failed","stopped"].includes(sessionSummary.status)||
        grantList.grants.some(g=>g.effect===value&&activeGrant(g)))) return;
      if (kind==="revoke" && !grantList.grants.some(g=>g.grantId===value&&g.revokedAt===null)) return;
      const pending=kind==="create"?{kind,effect:value,expiresAt:new Date(Date.now()+TTL).toISOString()}:{kind,grantId:value};
      const server=serverList.find(item=>item.serverId===selection.serverId);
      confirmation.replaceChildren(node("h3","Kesin kapsamı onaylayın"),
        node("p","Oda: "+visible(start.roomName)+" · AI: "+visible(sessionSummary.label)),
        node("p",selection.roomId+" · "+selection.sessionId,"small"),
        node("p","Sunucu: "+visible(server?.name||selection.serverId)+" · Araç: "+visible(selection.toolName)),
        node("p","Sunucu ID: "+selection.serverId+" · Katalog: "+expected,"small"),
        node("p",kind==="create"?words(value)+" · "+new Date(pending.expiresAt).toLocaleString("tr-TR"):"Geri al: "+value),
        ...(kind==="create"?[node("p","Tam bitiş (UTC): "+pending.expiresAt,"small")]:[]),
        node("p","Bu kayıt yalnız bu AI ve bu araç içindir. Araç çalıştırılmayacak.","small"));
      const accept=button("Onayla",()=>void commit(selection,expected,pending),"primary");
      confirmation.append(accept,button("Vazgeç",dismissConfirmation));
      confirmation.hidden=false;accept.focus();
    }
    async function commit(selection,expected,pending) {
      if (!target||!scopeMatches(target,selection)||!catalog||catalog.catalogRevision!==expected||
        tools.value!==selection.toolName||servers.value!==selection.serverId||confirmation.hidden) return;
      dismissConfirmation();
      await work(async ticket=>{
        let dispatched=false, verified=false;
        const key=keyFor(selection);
        try {
          if (uncertain.has(key)||uncertain.size>=LIMIT) throw Error("unknown");
          feedback.textContent="Kapsam ve katalog yeniden doğrulanıyor…";
          await ensureCatalog(ticket,selection,expected);
          const freshSession=await getSession(ticket,selection);
          const before=await readGrants(ticket,selection);
          if (before.truncated || (pending.kind==="create" &&
              (["failed","stopped"].includes(freshSession.status) || Date.parse(pending.expiresAt)<=Date.now() ||
                before.grants.some(g=>g.effect===pending.effect&&activeGrant(g)))) ||
              (pending.kind==="revoke"&&!before.grants.some(g=>g.grantId===pending.grantId&&g.revokedAt===null)))
            throw Error("stale");
          check(ticket);
          if (!target||!scopeMatches(target,selection)||tools.value!==selection.toolName||servers.value!==selection.serverId) throw Error("selection");
          if (pending.kind==="create") {
            const remaining=Date.parse(pending.expiresAt)-Date.now();
            if (!Number.isFinite(remaining)||remaining<=0||remaining>TTL) throw Error("expiry");
          }
          feedback.textContent="Kesin izin kaydı gönderiliyor…";
          dispatched=true;
          const receipt=pending.kind==="create"
            ? await request(ticket,"POST",pathFor(selection),{effect:pending.effect,expiresAt:pending.expiresAt,expectedCatalogRevision:expected})
            : await request(ticket,"DELETE",pathFor(selection)+"/"+pending.grantId);
          if (pending.kind==="create") {
            if (!only(receipt,["scope","operation","grant","catalogRevision"])||!scopeMatches(receipt.scope,selection)||
              receipt.operation!=="call"||receipt.catalogRevision!==expected||!goodGrant(receipt.grant)||
              receipt.grant.effect!==pending.effect||receipt.grant.expiresAt!==pending.expiresAt||receipt.grant.revokedAt!==null) throw Error("receipt");
          } else if (!only(receipt,["scope","operation","grantId","revoked"])||!scopeMatches(receipt.scope,selection)||
            receipt.operation!=="call"||receipt.grantId!==pending.grantId||typeof receipt.revoked!=="boolean") throw Error("receipt");
          const after=await readGrants(ticket,selection);
          if (after.truncated || !(pending.kind==="create"
              ? after.grants.some(g=>sameGrant(g,receipt.grant))
              : after.grants.some(g=>g.grantId===pending.grantId&&g.revokedAt!==null))) throw Error("readback");
          verified=true;sessionSummary=freshSession;grantList=after;
          feedback.textContent=pending.kind==="create"?"İzin kaydı güncel listeden doğrulandı.":"Geri alma güncel listeden doğrulandı.";
          renderPermissions();
        } catch {
          if (dispatched&&!verified) uncertain.set(key,pending);
          if (modal.open && sameScope()) {
            grantList=null;
            feedback.textContent=dispatched
              ?"İşlem sonucu doğrulanamadı; otomatik tekrar yok. Kataloğu yenileyip kesin kayıtları inceleyin."
              :"Kapsam, katalog veya izinler değişti; işlem gönderilmedi. Kataloğu yenileyin.";
            renderPermissions();
          } else if(modal.open) retire();
        }
      },{write:true});
    }
    servers.addEventListener("change",()=>void work(ticket=>loadCatalog(ticket,servers.value,"")));
    tools.addEventListener("change",()=>void work(ticket=>loadPermission(ticket)));
    document.body.append(modal);modal.showModal();close.focus();void loadServers(false);
  }

  // The trusted dashboard passes its current scope and its existing API
  // function; this module never accesses tokens or enables legacy debugging.
  globalThis.UapMcpRoomAdmin=Object.freeze({open});
})();
