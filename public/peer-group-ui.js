import { capturePeerIcePolicy, peerRtcConfig } from "/peer-sdk/peer-ice-config.js";
// Owner-local interface. Never persists, forwards guest text or executes messages.
import {PeerGroupController} from "/peer-sdk/peer-group-controller.js";
import {BrowserOwnerPeerGroup} from "/peer-sdk/peer-owner-group.js";
import {HttpSignalingProvider} from "/peer-sdk/http-signaling.js";
const byId=id=>document.getElementById(id);
const origin=byId("origin"),provision=byId("provision"),message=byId("message"),members=byId("members");
const recipients=byId("recipients"),send=byId("send"),invite=byId("invite"),close=byId("close");
const iceMode=byId("ice-mode"),iceFields=byId("ice-fields");
const selected=new Set();
let current,groupIcePolicy,recoveryDraftMembers=null,partialDraft=false,pendingAttempt=null;
function updateIceFields(){const enabled=iceMode.value!=="host-only",relayOnly=iceMode.value==="relay-only";iceFields.hidden=!enabled;
 byId("stun-url").hidden=relayOnly;byId("turn-url").required=relayOnly;byId("turn-user").required=relayOnly;byId("turn-secret").required=byId("turn-expiry").required=relayOnly;}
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

const label=(id)=>"Misafir "+id.replace(/^misafir-/,"");
const text=(tag,value)=>{const node=document.createElement(tag);node.textContent=value;return node;};
function sendState(){const disabled=!current?.active||current.adding||current.sending||!!pendingAttempt||!selected.size;message.disabled=disabled;send.disabled=disabled||!message.value.trim();}
function render(view){
  current=view;
  const focusedId=document.activeElement?.id;
  const ready=new Set(view.members.filter(m=>m.state==="ready").map(m=>m.memberId));
  const unavailable=[...selected].filter(id=>!ready.has(id));
  const memberFor=id=>view.members.find(m=>m.memberId===id);
  const terminal=id=>!memberFor(id)||memberFor(id).state==="closed";
  const recoveryTerminal=recoveryDraftMembers&&[...recoveryDraftMembers].some(terminal);
  if(pendingAttempt&&(!view.active||[...pendingAttempt.members].some(terminal))){pendingAttempt.retired=true;pendingAttempt.text="";}
  if(!view.active||recoveryTerminal||pendingAttempt?.retired){selected.clear();message.value="";recoveryDraftMembers=null;partialDraft=false;}
  else if(unavailable.length){
    if(!view.sending&&!pendingAttempt&&message.value&&unavailable.every(id=>memberFor(id)?.state==="reconnecting")){
      recoveryDraftMembers=new Set([...(recoveryDraftMembers??[]),...selected]);selected.clear();
    }else{selected.clear();message.value="";recoveryDraftMembers=null;partialDraft=false;}
  }
  origin.disabled=view.active;provision.disabled=view.adding||view.sending||!!pendingAttempt;
  iceMode.disabled=view.active||view.adding;
  for(const id of ["stun-url","turn-url","turn-user","turn-secret","turn-expiry"])byId(id).disabled=view.active||view.adding;
  invite.disabled=view.adding||view.sending||!!pendingAttempt||view.members.length>=8;close.disabled=!view.active;
  byId("status").textContent=view.active?view.members.length+" bağlantı · "+ready.size+" şifreli hazır"+(recoveryDraftMembers?(partialDraft?" · Taslak korundu; kısmi/belirsiz sonucu inceleyip alıcıları yeniden seçin. Mesaj tekrar ulaşabilir.":" · Taslak korundu; alıcıları yeniden seçin"):""):"Oda hazır değil";
  byId("error").hidden=!view.error;byId("error").textContent=view.error;
  members.replaceChildren(...view.members.map(member=>{
    const row=document.createElement("div");
    row.append(text("h3",label(member.memberId)),text("p",member.state==="ready"?"Şifreli hazır":member.state==="reconnecting"?"Bağlantı toparlanıyor":member.state==="closed"?"Bağlantı kapandı":"Bağlantı bekleniyor"));
    if(member.invite){
      const field=document.createElement("textarea");field.id="invite-"+member.memberId;field.readOnly=true;field.rows=4;field.value=member.invite;field.autocomplete="off";field.spellcheck=false;
      const title=text("label",label(member.memberId)+" özel daveti");title.htmlFor=field.id;row.append(title,field);
      const copy=text("button","Davet kodunu seç");copy.type="button";copy.id="copy-"+member.memberId;copy.addEventListener("click",()=>{field.focus();field.select();});row.append(copy);
    }
    const remove=text("button",label(member.memberId)+" bağlantısını kaldır");remove.type="button";remove.id="remove-"+member.memberId;remove.className="secondary";remove.disabled=view.sending||!!pendingAttempt;
    remove.addEventListener("click",async()=>{await controller.remove(member.memberId);if(!document.getElementById(remove.id))invite.focus();});row.append(remove);
    return row;
  }));
  recipients.replaceChildren(...view.members.filter(m=>m.state==="ready").map(member=>{
    const choice=document.createElement("label"),checkbox=document.createElement("input");
    checkbox.type="checkbox";checkbox.id="select-"+member.memberId;checkbox.checked=selected.has(member.memberId);checkbox.disabled=view.adding||view.sending||!!pendingAttempt;
    checkbox.addEventListener("change",()=>{
      if(message.value&&recoveryDraftMembers){
        if(!confirm(partialDraft?"Önceki denemede mesaj bazı alıcılara ulaşmış olabilir; yerel taşıma onayı teslim garantisi değildir. Aynı metin tekrar ulaşabilir. Korunan taslak için alıcı seçimini değiştirmek istiyor musunuz?":"Bağlantı değişti. Korunan taslak için alıcı seçimini açıkça değiştirmek istiyor musunuz?")){checkbox.checked=selected.has(member.memberId);return;}
      }else if(message.value){
        if(!confirm("Alıcı değişirse mevcut taslak silinir. Devam edilsin mi?")){checkbox.checked=selected.has(member.memberId);return;}
        message.value="";
      }
      if(checkbox.checked)selected.add(member.memberId);else selected.delete(member.memberId);sendState();
    });
    choice.htmlFor=checkbox.id;choice.append(checkbox,document.createTextNode(label(member.memberId)));return choice;
  }));
  byId("transcript").replaceChildren(...view.transcript.map(item=>{
    const row=document.createElement("li");row.append(text("strong",item.sender==="owner"?"Sahip → "+label(item.memberId)+" · yerel taşıma kabul etti":label(item.memberId)+" → Sahip"),text("span",item.text));return row;
  }));
  const states={transport_accepted:"Yerel taşıma kabul etti · teslim doğrulanmadı",not_ready:"Hazır değil · yerel onay yok",busy:"Meşgul · yerel onay yok",failed:"Gönderim hatası · sonuç doğrulanmadı",closed:"Kapandı · sonuç doğrulanmadı",outcome_unknown:"Gönderim sonucu belirsiz"};
  byId("send-results").replaceChildren(...view.results.map(result=>text("li",label(result.memberId)+": "+states[result.status])));
  if(!view.active){origin.value="";provision.value="";message.value="";selected.clear();recoveryDraftMembers=null;partialDraft=false;groupIcePolicy=undefined;}
  sendState();
  // Keep keyboard focus after replacing dynamic controls when still available.
  if(focusedId&&(/^(select|copy|remove|invite)-misafir-/.test(focusedId)))byId(focusedId)?.focus();
}
const controller=new PeerGroupController({provider:(endpoint,provisionToken)=>new HttpSignalingProvider({endpoint,provisionToken}),
  createGroup:options=>new BrowserOwnerPeerGroup(options),render});
iceMode.addEventListener("change",updateIceFields);updateIceFields();
byId("setup").addEventListener("submit",event=>{event.preventDefault();const endpoint=origin.value,token=provision.value;
  let ice;try{ice=current?.active?groupIcePolicy:readIcePolicy();peerRtcConfig(ice);}catch{reportIceError();return;}if(!current?.active)groupIcePolicy=ice;
  provision.value="";for(const id of ["stun-url","turn-url","turn-user","turn-secret","turn-expiry"])byId(id).value="";
  void controller.add(endpoint,token,ice);});
message.addEventListener("input",()=>{if(!message.value){recoveryDraftMembers=null;partialDraft=false;}sendState();});
byId("message-form").addEventListener("submit",async event=>{event.preventDefault();if(send.disabled)return;
  const recipients=[...selected],attempt={text:message.value,members:new Set([...(recoveryDraftMembers??[]),...recipients]),retired:false};
  pendingAttempt=attempt;
  let accepted=false;
  try{accepted=await controller.send(recipients,attempt.text)===true;}catch{accepted=false;}
  finally{
    pendingAttempt=null;const view=controller.view;
    const preserve=!accepted&&!attempt.retired&&view.active&&[...attempt.members].every(id=>view.members.some(m=>m.memberId===id&&m.state!=="closed"));
    if(!accepted)selected.clear();
    message.value=preserve?attempt.text:"";recoveryDraftMembers=preserve?attempt.members:null;partialDraft=preserve;
    render(view);
  }
  if(!message.disabled)message.focus();
});
close.addEventListener("click",()=>{controller.close();origin.focus();});
window.addEventListener("pagehide",()=>controller.close());
