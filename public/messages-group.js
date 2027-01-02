import { capturePeerIcePolicy, peerRtcConfig } from "/peer-sdk/peer-ice-config.js";
import { PeerGroupController } from "/peer-sdk/peer-group-controller.js";
import { BrowserOwnerPeerGroup } from "/peer-sdk/peer-owner-group.js";
import { HttpSignalingProvider } from "/peer-sdk/http-signaling.js";
import { installPersistentMessagingNavigation } from "/internal-navigation-guard.js";

export function startGroup({ $, node, symbol, clearPreview, groupDeviceGrant, renderIceChoice }) {
  const directory = $("directory"),
    message = $("message"),
    send = $("send"),
    create = $("create"),
    leave = $("leave");
  const selected = new Set(),
    list = node("div", ""),
    targets = node("div", ""),
    back = node("a", "group-back", "Mesajlaşmayı ayrı sekmede aç");
  let view,
    title = "",
    showing = "",
    pending = false,
    pendingAttempt = null,
    groupIcePolicy, recoveryDraftMembers = null, partialDraft = false;
  let unread = 0;
  const navigation = installPersistentMessagingNavigation({
    shouldKeep: () => !!view?.active || !!view?.adding,
    onReturn: () => { unread = 0; navigation.updateUnread(0); },
  });
  back.href = "/messages";
  back.target = "_blank";
  back.rel = "noopener noreferrer";
  targets.id = "targets";
  targets.role = "status";
  message.setAttribute("aria-describedby", "targets");
  $("composer").prepend(targets);
  create.replaceChildren(symbol("add"), "Davet oluştur");
  directory.replaceChildren(
    node(
      "div",
      "spread",
      node("h2", "", symbol("users"), "Grup odası"),
      create,
    ),
    back,
    node(
      "small",
      "",
      "Bu ekran oda sahibi içindir. Her misafir ayrı kodla Mesajlaşma ekranından katılır ve yalnızca size yazar. Mesajlar diğer katılımcılara otomatik iletilmez.",
    ),
    node("h3", "", "Katılımcılar · alıcı seç"),
    list,
    node(
      "small",
      "",
      "En çok 8 misafir. Numaralar bağlantıları belirtir, kimlik doğrulamaz. Gönderim durumu teslim garantisi vermez.",
    ),
  );
  document.title = "Mesajlaşma · Grup odası";
  leave.title = "Grubu kapat";
  leave.setAttribute("aria-label", leave.title);
  $("guest-fields").hidden = true;
  $("token").required = true;
  $("setup-title").textContent = "Özel misafir daveti";
  $("start").textContent = "Davet oluştur";
  $("device-grant-help").textContent="Her davet için ayrı kısa kod gerekir. Önce Sinyal adresi ayarla üzerinden adresi güvenilir olarak kaydedin. Aynı tarayıcı daha önce operatörce onaylandıysa kısa kod isteyebilirsiniz; davet otomatik oluşturulmaz.";

  const codeDialog = node("dialog", ""),
    code = $("code"),
    copy = $("copy"),
    dismiss = node("button", "", "Kapat");
  codeDialog.id = "group-code";
  codeDialog.setAttribute("aria-label", "Özel davet");
  codeDialog.append($("invite"), dismiss);
  document.body.append(codeDialog);
  $("invite").hidden = false;
  copy.replaceChildren(symbol("copy"), "Kodu seç");
  copy.onclick = () => {
    code.focus();
    code.select();
  };
  const hideCode = () => {
    showing = "";
    code.value = "";
    codeDialog.close();
  };
  dismiss.onclick = hideCode;
  codeDialog.oncancel = hideCode;
  const label = (id) => "Misafir " + id.split("-")[1];
  const icePath = (path) => path === "direct"
    ? "Doğrudan P2P"
    : path === "relay-tls"
      ? "TURN rölesi (TLS)"
      : path === "relay-tcp"
        ? "TURN rölesi (TCP)"
        : path === "relay-udp"
          ? "TURN rölesi (UDP)"
          : "Bağlantı yolu doğrulanamadı";
  function reveal(id) {
    const value = view.members.find((m) => m.memberId === id)?.invite;
    if (!value) return;
    showing = id;
    code.value = value;
    codeDialog.querySelector("label").textContent =
      label(id) +
      " · Kodu yalnızca ilgili kişiyle güvenli bir kanaldan paylaşın.";
    codeDialog.showModal();
    copy.focus();
  }
  function controls() {
    const busy = view.adding || view.sending || pending;
    const names = [...selected].map(label).join(", ");
    const targetHint = names
      ? "Yalnızca → " + names + (partialDraft ? " · Önceki denemenin sonuçlarını inceleyin; mesaj tekrar ulaşabilir." : "")
      : recoveryDraftMembers ? (partialDraft ? "Taslak korundu. Kısmi veya belirsiz gönderimin sonuçlarını inceleyin; alıcıları yeniden açıkça seçin. Mesaj tekrar ulaşabilir." : "Taslak korundu. Göndermek için alıcıları yeniden açıkça seçin.") : !view.members.length
        ? (view.adding ? "Davet hazırlanıyor; bağlantı hazır olunca alıcı seçebilirsiniz." : "Henüz alıcı yok. Önce Davet oluştur seçeneğini kullanın.")
        : !view.members.some(m => m.state === "ready")
          ? "Gönderim için önce bir misafirin bağlantısının hazır olması gerekir."
          : "Göndermek için hazır bir alıcı seçin";
    // Avoid re-announcing identical guidance on every input/render.
    if (targets.textContent !== targetHint) targets.textContent = targetHint;
    message.disabled = busy || !selected.size;
    send.disabled = message.disabled || !message.value.trim();
    create.disabled = busy || view.members.length >= 8;
    leave.disabled = !view.active;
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
    renderIceChoice();
    $("ice-mode").disabled = !!view?.active || !!view?.adding;
    for (const id of ["stun-url", "turn-url", "turn-user", "turn-secret", "turn-expiry"]) $(id).disabled = !!view?.active || !!view?.adding;
  }
  function render(next) {
    const last = next.transcript.at(-1), prior = view?.transcript.at(-1);
    if (!next.active) unread = 0;
    else if (navigation.isHidden() && last?.sender !== "owner" && last &&
      (next.transcript.length !== view?.transcript.length || last.text !== prior?.text || last.memberId !== prior?.memberId)) unread++;
    navigation.updateUnread(unread);
    view = next;
    if (!view.active) groupIcePolicy = undefined;
    const focus = document.activeElement?.id;
    const ready = view.members.filter((m) => m.state === "ready");
    if (
      showing &&
      !view.members.some((m) => m.memberId === showing && m.invite)
    )
      hideCode();
    const memberFor=id=>view.members.find(m=>m.memberId===id);
    const unavailable=[...selected].filter(id=>!ready.some(m=>m.memberId===id));
    // Temporary outage keeps only the unsent draft, never the old recipient
    // set. A terminal close/removal of an original recipient clears it.
    const terminal=id=>!memberFor(id)||memberFor(id).state==="closed";
    const recoveryTerminal=recoveryDraftMembers&&[...recoveryDraftMembers].some(terminal);
    if(pendingAttempt&&(!view.active||[...pendingAttempt.members].some(terminal))){pendingAttempt.retired=true;pendingAttempt.text="";}
    if(!view.active||recoveryTerminal||pendingAttempt?.retired){
      selected.clear();message.value="";recoveryDraftMembers=null;partialDraft=false;
    }else if(unavailable.length){
      if(!pending&&message.value&&unavailable.every(id=>memberFor(id)?.state==="reconnecting")){
        recoveryDraftMembers=new Set([...(recoveryDraftMembers??[]),...selected]);selected.clear();
      }else{selected.clear();message.value="";recoveryDraftMembers=null;partialDraft=false;}
    }
    $("room-title").textContent = view.active ? title : "Çok kişili oda";
    $("subtitle").textContent = view.active
      ? "Oda sahibi · " +
        ready.length +
        " şifreli bağlantı · " +
        (view.members.length - ready.length) +
        " bekleyen"
      : "İlk misafiri davet ederek başlayın";
    $("count").textContent = "Aktif oda · " + Number(view.active);
    $("connection").textContent = $("signal").textContent = ready.length
      ? "P2P bağlı"
      : "P2P bekliyor";
    $("connection").classList.toggle("online", ready.length > 0);
    $("total").textContent =
      (view.active ? 1 + ready.length : 0) + " katılımcı";
    list.replaceChildren();
    if (!view.members.length)
      list.append(node("small", "soft", view.adding ? "Misafir daveti hazırlanıyor…" : "Henüz davet edilen misafir yok."));
    if (view.active)
      list.append(
        node(
          "div",
          "member",
          node("span", "orb", symbol("user")),
          "Siz · Oda sahibi",
        ),
      );
    const states = {
      transport_accepted: "Yerel taşıma kabul etti · teslim doğrulanmadı",
      busy: "Meşgul · yerel onay yok",
      failed: "Gönderim hatası · sonuç doğrulanmadı",
      not_ready: "Hazır değil · yerel onay yok",
      closed: "Kapandı · sonuç doğrulanmadı",
      outcome_unknown: "Gönderim sonucu belirsiz",
    };
    for (const m of view.members) {
      const id = m.memberId,
        row = node("div", "group-row"),
        choice = node("input", "");
      choice.type = "checkbox";
      choice.id = "select-" + id;
      choice.checked = selected.has(id);
      choice.disabled =
        m.state !== "ready" || view.adding || view.sending || pending;
      choice.onchange = () => {
        if(message.value&&recoveryDraftMembers){
          if(!confirm(partialDraft?"Önceki denemede mesaj bazı alıcılara ulaşmış olabilir; yerel taşıma onayı teslim garantisi değildir. Aynı metin tekrar ulaşabilir. Korunan taslak için alıcı seçimini değiştirmek istiyor musunuz?":"Bağlantı değişti. Korunan taslak için alıcı seçimini açıkça değiştirmek istiyor musunuz?")){
            choice.checked=selected.has(id);return;
          }
        }else{
          if(message.value&&!confirm("Alıcı değişirse mevcut taslak silinir. Devam edilsin mi?")){
            choice.checked=selected.has(id);return;
          }
          message.value="";recoveryDraftMembers=null;partialDraft=false;
        }
        if (choice.checked) selected.add(id);
        else selected.delete(id);
        controls();
      };
      row.append(
        node(
          "label",
          "",
          choice,
          node("span", "orb guest", symbol("user")),
          label(id),
        ),
        node(
          "small",
          "",
          m.state === "ready" ? "Şifreli hazır · " + icePath(m.icePath) : m.state==="reconnecting"?"Bağlantı toparlanıyor":m.state==="closed"?"Bağlantı kapandı":"Bağlantı bekleniyor",
        ),
      );
      const result = view.results.find((r) => r.memberId === id);
      if (result) row.append(node("small", "", states[result.status]));
      const actions = node("div", "row"),
        remove = node("button", "", symbol("leave"), "Kaldır");
      remove.id = "remove-" + id;
      remove.setAttribute("aria-label", label(id) + " bağlantısını kaldır");
      remove.disabled = view.sending || pending;
      remove.onclick = async () => {
        if (
          !confirm(label(id) + " bağlantısı ve ilgili geçmiş kaldırılsın mı?")
        )
          return;
        await controller.remove(id);
        create.focus();
      };
      if (m.invite) {
        const show = node("button", "", "Kodu göster");
        show.id = "show-" + id;
        show.onclick = () => reveal(id);
        actions.append(show);
      }
      actions.append(remove);
      row.append(actions);
      list.append(row);
    }
    $("status").textContent =
      view.error || (view.adding ? "Davet hazırlanıyor…" : "");
    updateIceFields();
    const log = $("log"),
      bottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    const rows = view.transcript.map((item) => {
      const own = item.sender === "owner";
      const meta = own
        ? "Siz → " + label(item.memberId) + " · yerel taşıma kabul etti"
        : label(item.memberId) + " → Siz";
      return node(
        "div",
        own ? "post self" : "post",
        node(
          "div",
          "content",
          node("strong", "meta", meta),
          node("div", "bubble", item.text),
        ),
      );
    });
    if (!rows.length)
      rows.push(
        node("div", "empty", symbol("chat"), "Özel mesajlar burada görünür."),
      );
    log.replaceChildren(...rows);
    if (bottom) log.scrollTop = log.scrollHeight;
    controls();
    if (focus && /^(select|remove|show)-misafir-/.test(focus))
      $(focus)?.focus();
  }
  const controller = new PeerGroupController({
    provider: (endpoint, provisionToken) =>
      new HttpSignalingProvider({ endpoint, provisionToken }),
    createGroup: (options) => new BrowserOwnerPeerGroup(options),
    render,
  });
  create.onclick = () => {
    $("label").value = view.active ? title : "Grup odası";
    $("label").readOnly = view.active;
    $("origin").value = groupDeviceGrant.prepare(view.active ? view.origin : "");
    $("origin").readOnly = view.active;
    if (view.active && groupIcePolicy) $("ice-mode").value = groupIcePolicy.mode;
    else $("ice-mode").value = "host-only";
    updateIceFields();
    $("setup").showModal();
    groupDeviceGrant.update();
    $(view.active ? "token" : "label").focus();
  };
  $("cancel").onclick = () => $("setup").close();
  $("setup").onclose = () => {
    groupDeviceGrant.close();
    $("token").value = "";
    for (const id of ["stun-url", "turn-url", "turn-user", "turn-secret", "turn-expiry"]) $(id).value = "";
  };
  $("connect").onsubmit = async (e) => {
    e.preventDefault();
    let ice;
    try { ice = view.active ? groupIcePolicy : readIcePolicy(); peerRtcConfig(ice); }
    catch { reportIceError(); return; }
    const grant=groupDeviceGrant.take();
    if(!grant)return;
    if (!view.active) title = $("label").value.trim() || "Grup odası";
    if (!view.active) groupIcePolicy = ice;
    $("token").value = "";
    $("setup").close();
    let id=null;
    try{id=await controller.add(grant.origin,grant.token,ice);}
    finally{groupDeviceGrant.finish(grant.attempted,id);}
    if (id) reveal(id);
  };
  $("ice-mode").addEventListener("change", updateIceFields);
  updateIceFields();
  message.oninput = ()=>{if(!message.value){recoveryDraftMembers=null;partialDraft=false;}controls();};
  message.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!send.disabled) $("composer").requestSubmit();
    }
  };
  $("composer").onsubmit = async (e) => {
    e.preventDefault();
    if (send.disabled) return;
    const recipients=[...selected],attempt={text:message.value,members:new Set([...(recoveryDraftMembers??[]),...recipients]),retired:false};
    pendingAttempt=attempt;pending=true;
    let accepted=false;
    try {
      accepted=await controller.send(recipients,attempt.text)===true;
    } catch { accepted=false; } finally {
      pending = false;
      pendingAttempt=null;
      selected.clear();
      // Keep exact text only for the same still-live group and recipients.
      // A terminal event during the await latches retirement; never resurrect
      // private text after the room/member close or a later same-ID room.
      const current=controller.view;
      const preserve=!accepted&&!attempt.retired&&current.active&&
        [...attempt.members].every(id=>current.members.some(m=>m.memberId===id&&m.state!=="closed"));
      message.value=preserve?attempt.text:"";
      recoveryDraftMembers=preserve?attempt.members:null;partialDraft=preserve;
      render(current);
      list.querySelector("input:enabled")?.focus();
    }
  };
  function close() {
    groupDeviceGrant.close();
    hideCode();
    $("setup").close();
    $("connect").reset();
    $("local").close();
    clearPreview();
    title = "";
    controller.close();
  }
  leave.onclick = () => {
    if (
      confirm("Tüm bağlantılar kapatılsın ve yerel grup geçmişi silinsin mi?")
    ) {
      close();
      create.focus();
    }
  };
  window.addEventListener("pagehide", close);
}
