// Owner-local interface. Never persists, forwards guest text or executes messages.
import {PeerGroupController} from "/peer-sdk/peer-group-controller.js";
import {BrowserOwnerPeerGroup} from "/peer-sdk/peer-owner-group.js";
import {HttpSignalingProvider} from "/peer-sdk/http-signaling.js";
const byId=id=>document.getElementById(id);
const origin=byId("origin"),provision=byId("provision"),message=byId("message"),members=byId("members");
const recipients=byId("recipients"),send=byId("send"),invite=byId("invite"),close=byId("close");
const iceMode=byId("ice-mode"),iceFields=byId("ice-fields");
const selected=new Set();
let current,groupIcePolicy,recoveryDraftMembers=null;
function updateIceFields(){const enabled=iceMode.value!=="host-only",relayOnly=iceMode.value==="relay-only";iceFields.hidden=!enabled;
 byId("stun-url").hidden=relayOnly;byId("turn-url").required=relayOnly;byId("turn-user").required=relayOnly;byId("turn-secret").required=relayOnly;}
function readIcePolicy(){if(iceMode.value==="host-only")return undefined;
 const url=byId("turn-url").value.trim(),username=byId("turn-user").value.trim(),credential=byId("turn-secret").value;
 const relays=(url||username||credential)?[{url,username,credential,expiresAt:Date.now()+15*60_000}]:[],stun=iceMode.value==="direct-preferred"?byId("stun-url").value.trim():"";
 return {mode:iceMode.value,relays,...(stun?{stunUrls:[stun]}:{})};}
const label=(id)=>"Misafir "+id.replace(/^misafir-/,"");
const text=(tag,value)=>{const node=document.createElement(tag);node.textContent=value;return node;};
function sendState(){const disabled=!current?.active||current.adding||current.sending||!selected.size;message.disabled=disabled;send.disabled=disabled||!message.value.trim();}
function render(view){
  current=view;
  const focusedId=document.activeElement?.id;
  const ready=new Set(view.members.filter(m=>m.state==="ready").map(m=>m.memberId));
  const unavailable=[...selected].filter(id=>!ready.has(id));
  const memberFor=id=>view.members.find(m=>m.memberId===id);
  const recoveryTerminal=recoveryDraftMembers&&[...recoveryDraftMembers].some(id=>!memberFor(id)||memberFor(id).state==="closed");
  if(!view.active||recoveryTerminal){selected.clear();message.value="";recoveryDraftMembers=null;}
  else if(unavailable.length){
    if(!view.sending&&message.value&&unavailable.every(id=>memberFor(id)?.state==="reconnecting")){
      recoveryDraftMembers=new Set([...(recoveryDraftMembers??[]),...selected]);selected.clear();
    }else{selected.clear();message.value="";recoveryDraftMembers=null;}
  }
  origin.disabled=view.active;provision.disabled=view.adding||view.sending;
  iceMode.disabled=view.active||view.adding;
  for(const id of ["stun-url","turn-url","turn-user","turn-secret"])byId(id).disabled=view.active||view.adding;
  invite.disabled=view.adding||view.sending||view.members.length>=8;close.disabled=!view.active;
  byId("status").textContent=view.active?view.members.length+" bağlantı · "+ready.size+" şifreli hazır"+(recoveryDraftMembers?" · Taslak korundu; alıcıları yeniden seçin":""):"Oda hazır değil";
  byId("error").hidden=!view.error;byId("error").textContent=view.error;
  members.replaceChildren(...view.members.map(member=>{
    const row=document.createElement("div");
    row.append(text("h3",label(member.memberId)),text("p",member.state==="ready"?"Şifreli hazır":member.state==="reconnecting"?"Bağlantı toparlanıyor":member.state==="closed"?"Bağlantı kapandı":"Bağlantı bekleniyor"));
    if(member.invite){
      const field=document.createElement("textarea");field.id="invite-"+member.memberId;field.readOnly=true;field.rows=4;field.value=member.invite;field.autocomplete="off";field.spellcheck=false;
      const title=text("label",label(member.memberId)+" özel daveti");title.htmlFor=field.id;row.append(title,field);
      const copy=text("button","Davet kodunu seç");copy.type="button";copy.id="copy-"+member.memberId;copy.addEventListener("click",()=>{field.focus();field.select();});row.append(copy);
    }
    const remove=text("button",label(member.memberId)+" bağlantısını kaldır");remove.type="button";remove.id="remove-"+member.memberId;remove.className="secondary";
    remove.addEventListener("click",async()=>{await controller.remove(member.memberId);if(!document.getElementById(remove.id))invite.focus();});row.append(remove);
    return row;
  }));
  recipients.replaceChildren(...view.members.filter(m=>m.state==="ready").map(member=>{
    const choice=document.createElement("label"),checkbox=document.createElement("input");
    checkbox.type="checkbox";checkbox.id="select-"+member.memberId;checkbox.checked=selected.has(member.memberId);checkbox.disabled=view.adding||view.sending;
    checkbox.addEventListener("change",()=>{
      if(message.value&&recoveryDraftMembers){
        if(!confirm("Bağlantı değişti. Korunan taslak için alıcı seçimini açıkça değiştirmek istiyor musunuz?")){checkbox.checked=selected.has(member.memberId);return;}
      }else if(message.value){
        if(!confirm("Alıcı değişirse mevcut taslak silinir. Devam edilsin mi?")){checkbox.checked=selected.has(member.memberId);return;}
        message.value="";
      }
      if(checkbox.checked)selected.add(member.memberId);else selected.delete(member.memberId);sendState();
    });
    choice.htmlFor=checkbox.id;choice.append(checkbox,document.createTextNode(label(member.memberId)));return choice;
  }));
  byId("transcript").replaceChildren(...view.transcript.map(item=>{
    const row=document.createElement("li");row.append(text("strong",item.sender==="owner"?"Sahip → "+label(item.memberId):label(item.memberId)+" → Sahip"),text("span",item.text));return row;
  }));
  const states={transport_accepted:"Yerel taşıma kabul etti",not_ready:"Hazır değil",busy:"Meşgul",failed:"Başarısız",closed:"Kapandı"};
  byId("send-results").replaceChildren(...view.results.map(result=>text("li",label(result.memberId)+": "+states[result.status])));
  if(!view.active){origin.value="";provision.value="";message.value="";selected.clear();recoveryDraftMembers=null;groupIcePolicy=undefined;}
  sendState();
  // Keep keyboard focus after replacing dynamic controls when still available.
  if(focusedId&&(/^(select|copy|remove|invite)-misafir-/.test(focusedId)))byId(focusedId)?.focus();
}
const controller=new PeerGroupController({provider:(endpoint,provisionToken)=>new HttpSignalingProvider({endpoint,provisionToken}),
  createGroup:options=>new BrowserOwnerPeerGroup(options),render});
iceMode.addEventListener("change",updateIceFields);updateIceFields();
byId("setup").addEventListener("submit",event=>{event.preventDefault();const endpoint=origin.value,token=provision.value;
  const ice=current?.active?groupIcePolicy:readIcePolicy();if(!current?.active)groupIcePolicy=ice;
  provision.value="";for(const id of ["stun-url","turn-url","turn-user","turn-secret"])byId(id).value="";
  void controller.add(endpoint,token,ice);});
message.addEventListener("input",()=>{if(!message.value)recoveryDraftMembers=null;sendState();});
byId("message-form").addEventListener("submit",async event=>{event.preventDefault();if(send.disabled)return;const value=message.value;
  // A user-initiated attempt may already have delivered to one peer. Do
  // not leave the same text ready for a silent retry to a changed subset.
  let accepted=false;try{accepted=await controller.send([...selected],value);}finally{message.value="";if(!accepted)selected.clear();recoveryDraftMembers=null;render(controller.view);}
  if(!message.disabled)message.focus();
});
close.addEventListener("click",()=>{controller.close();origin.focus();});
window.addEventListener("pagehide",()=>controller.close());
