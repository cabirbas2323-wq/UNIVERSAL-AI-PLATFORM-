/** In-memory owner-local group UI state. No storage, automatic relay, account
 * access or command execution. One explicit provision request per invitation. */
import type {BrowserOwnerPeerGroup,OwnerGroupOptions,OwnerGroupMember,GroupSendResult} from "./peer-owner-group.js";
import type {SignalingProvider} from "./signaling.js";
import {peerRtcConfig,type PeerIcePolicy} from "./peer-ice-config.js";
import {validCreateGrantToken} from "./http-signaling-protocol.js";
import {httpSignalingGuidance} from "./http-signaling.js";
import type {SelectedPeerIcePath} from "./peer-ice-path.js";
const MAX=8, MAX_TEXT=4000, MAX_ROWS=100, MAX_CHARS=100_000, MAX_INVITE=2048;
type Group=Pick<BrowserOwnerPeerGroup,"list"|"invite"|"send"|"remove"|"close"> & Partial<Pick<BrowserOwnerPeerGroup,"getSelectedIcePath">>;
type IcePathSummary="direct"|"relay-tls"|"relay-tcp"|"relay-udp"|"unknown";
type Row=Readonly<{memberId:string;sender:"owner"|"guest";text:string}>;
export interface GroupView {
  readonly active:boolean;readonly origin:string;readonly adding:boolean;readonly sending:boolean;
  readonly members:readonly (OwnerGroupMember & {readonly invite:string;readonly icePath:IcePathSummary})[];
  readonly transcript:readonly Row[];readonly results:readonly GroupSendResult[];readonly error:string;
}
export interface GroupDependencies {
  provider:(origin:string,provisionToken?:string)=>SignalingProvider;
  createGroup:(options:OwnerGroupOptions)=>Group;
  render:(view:GroupView)=>void;
}
function validText(text:unknown):text is string{return typeof text==="string"&&text.length<=MAX_TEXT&&!!text.trim();}
function endpoint(raw:string):string{
  const url=new URL(raw.trim());
  if(raw.length>2048||/[?#]/.test(raw)||url.protocol!=="https:"||url.username||url.password||url.pathname!=="/"||url.search||url.hash)
    throw Error("Yalnızca güvenilir HTTPS origin girin.");
  return url.origin;
}
const ERROR="Bağlantı kurulamadı. Yeni davet deneyin.";
export class PeerGroupController {
  readonly #deps:GroupDependencies;
  #group?:Group; #origin=""; #generation=0; #counter=0;
  #pendingId:string|null=null; #clearToken?:()=>void; #sending=false;
  #iceKey="";
  #invites=new Map<string,string>(); #icePaths=new Map<string,IcePathSummary>(); #iceRevisions=new Map<string,number>(); #transcript:Row[]=[]; #results:GroupSendResult[]=[]; #error="";
  constructor(deps:GroupDependencies){this.#deps=deps;this.#render();}
  get view():GroupView{
    return {active:!!this.#group,origin:this.#origin,adding:!!this.#pendingId,sending:this.#sending,
      members:(this.#group?.list()??[]).map(m=>({...m,invite:this.#invites.get(m.memberId)??"",icePath:this.#icePaths.get(m.memberId)??"unknown"})),
      transcript:this.#transcript.map(m=>({...m})),results:this.#results.map(r=>({...r})),error:this.#error};
  }
  #render(){try{this.#deps.render(this.view);}catch{}}
  #live(generation:number,group?:Group){return this.#generation===generation&&!!this.#group&&(!group||group===this.#group);}
  #append(row:Row){
    if(!validText(row.text))return;
    this.#transcript.push({...row});
    let chars=this.#transcript.reduce((sum,m)=>sum+m.text.length,0);
    while(this.#transcript.length>MAX_ROWS||chars>MAX_CHARS)chars-=this.#transcript.shift()!.text.length;
  }
  #forget(id:string){
    this.#invites.delete(id);
    this.#icePaths.delete(id);this.#iceRevisions.delete(id);
    this.#transcript=this.#transcript.filter(m=>m.memberId!==id);
    this.#results=this.#results.filter(m=>m.memberId!==id);
    if(this.#pendingId===id)this.#clearToken?.();
  }
  #invalidateIcePath(memberId:string):number{
    const revision=(this.#iceRevisions.get(memberId)??0)+1;
    this.#iceRevisions.set(memberId,revision);this.#icePaths.set(memberId,"unknown");
    return revision;
  }
  async #observeIcePath(generation:number,group:Group,memberId:string):Promise<void>{
    if(!this.#live(generation,group)||!group.list().some(m=>m.memberId===memberId&&m.state==="ready"))return;
    const revision=this.#invalidateIcePath(memberId);
    const current=()=>this.#live(generation,group)&&this.#iceRevisions.get(memberId)===revision&&
      group.list().some(m=>m.memberId===memberId&&m.state==="ready");
    this.#render();
    if(!group.getSelectedIcePath)return;
    // Authentication and selected-path observation are separate. Chromium can
    // open/authenticate the data channel while the room connection reference
    // or the settled selected-pair stats are still unavailable. Only retry a
    // completed null observation, never wait on it to enable sending.
    for(const delay of [0,150,300]){
      if(delay)await new Promise<void>(resolve=>setTimeout(resolve,delay));
      if(!current())return;
      let timer:ReturnType<typeof setTimeout>|undefined;
      const expired=Symbol("ICE stats timed out");
      try{
        const timeout=new Promise<typeof expired>(resolve=>{timer=setTimeout(()=>resolve(expired),1000);});
        const path=await Promise.race([group.getSelectedIcePath(memberId),timeout]);
        if(!current()||path===expired)return;
        if(path){this.#icePaths.set(memberId,summarize(path));this.#render();return;}
      }catch{return;}
      finally{if(timer)clearTimeout(timer);}
    }
  }
  #start(origin:string,ice?:PeerIcePolicy){
    const generation=++this.#generation;this.#origin=origin;this.#counter=0;
    this.#iceKey=JSON.stringify(ice??{mode:"host-only"});
    this.#group=this.#deps.createGroup({maxMembers:MAX,roomOptions:{rtcConfig:peerRtcConfig(ice)},
      onGuestMessage:m=>{
        if(this.#live(generation)&&this.#group!.list().some(p=>p.memberId===m.memberId&&(p.state==="ready"||p.state==="reconnecting"))){
          this.#append({memberId:m.memberId,sender:"guest",text:m.text});this.#render();
        }
      },
      onMemberState:m=>{
        if(!this.#live(generation))return;
        if(m.state==="ready"){this.#invites.delete(m.memberId);void this.#observeIcePath(generation,this.#group!,m.memberId);}
        if(m.state==="reconnecting"){this.#invites.delete(m.memberId);this.#invalidateIcePath(m.memberId);}
        if(m.state==="closed"){this.#forget(m.memberId);}
        this.#render();
      }});
  }
  /** Origin is fixed for the group's lifetime; token only survives one create request. */
  async add(rawOrigin:string,token:string,ice?:PeerIcePolicy):Promise<string|null>{
    if(this.#pendingId||this.#sending)return null;
    let origin:string;
    try{origin=endpoint(rawOrigin);}catch{this.#error="Yalnızca güvenilir HTTPS origin girin; adres grup boyunca değişmez.";this.#render();return null;}
    if(!validCreateGrantToken(token)){this.#error="Operatörden alınan kısa ömürlü tek oda create kodunu kullanın; global operator secret'ı bu forma girmeyin.";this.#render();return null;}
    try{peerRtcConfig(ice);}catch{this.#error="STUN/TLS TURN ayarı geçersiz veya süresi dolmuş; adresi kontrol edin, yeni geçici TURN credential alın.";this.#render();return null;}
    if(this.#group&&(origin!==this.#origin||JSON.stringify(ice??{mode:"host-only"})!==this.#iceKey)){
      this.#error="Grup başladıktan sonra origin veya ICE ayarı değiştirilemez; odayı kapatıp yeniden açın.";this.#render();return null;
    }
    if(!this.#group){try{this.#start(origin,ice);}catch{this.#origin="";this.#error=ERROR;this.#render();return null;}}
    const group=this.#group!,generation=this.#generation;
    if(group.list().length>=MAX){this.#error="En fazla 8 bağımsız misafir bağlantısı.";this.#render();return null;}
    const memberId="misafir-"+(++this.#counter);
    let once:string|undefined=token;token="";
    const clear=()=>{once=undefined;};
    this.#clearToken=clear;this.#pendingId=memberId;this.#error="";this.#render();
    try{
      const provider=this.#deps.provider,ordinary=provider(origin);
      const scoped:SignalingProvider={
        create:async()=>{const secret=once;clear();if(!secret||!this.#live(generation,group))throw Error("Provisioning unavailable.");return provider(origin,secret).create();},
        join:r=>ordinary.join(r),publish:(cap,d)=>ordinary.publish(cap,d),poll:cap=>ordinary.poll(cap),close:cap=>ordinary.close(cap),
      };
      const item=await group.invite(memberId,scoped);
      if(!this.#live(generation,group)||!group.list().some(m=>m.memberId===memberId))return null;
      const code=JSON.stringify({v:1,origin,invite:item.invite});
      if(code.length>MAX_INVITE){await group.remove(memberId);throw Error("Invite too long");}
      if(group.list().some(m=>m.memberId===memberId&&m.state==="connecting"))this.#invites.set(memberId,code);
      return memberId;
    }catch(error){if(this.#live(generation,group))this.#error=httpSignalingGuidance(error)??ERROR;return null;}
    finally{clear();if(this.#live(generation,group)){this.#clearToken=undefined;this.#pendingId=null;this.#render();}}
  }
  /** Never infer recipients from message content; the owner must select them. */
  async send(memberIds:readonly string[],text:string):Promise<boolean>{
    const group=this.#group,generation=this.#generation;
    if(!group||this.#sending||this.#pendingId||!validText(text)||!Array.isArray(memberIds)||!memberIds.length||memberIds.length>MAX||
      new Set(memberIds).size!==memberIds.length||memberIds.some(id=>!group.list().some(m=>m.memberId===id&&m.state==="ready")))return false;
    const selected=[...memberIds];
    this.#sending=true;this.#error="";this.#results=[];this.#render();
    try{
      const results=await group.send(selected,text);
      if(!this.#live(generation,group))return false;
      const live=new Set(group.list().map(m=>m.memberId));
      this.#results=results.filter(r=>selected.includes(r.memberId)&&live.has(r.memberId)).map(r=>({...r}));
      for(const result of this.#results)if(result.status==="transport_accepted")this.#append({memberId:result.memberId,sender:"owner",text});
      if(results.some(r=>r.status!=="transport_accepted"))this.#error="Tüm alıcılar için yerel gönderim onayı alınamadı; sonuçları inceleyin.";
      return results.length===selected.length&&results.every(r=>r.status==="transport_accepted");
    }catch{if(this.#live(generation,group))this.#error="Gönderim başarısız.";return false;}
    finally{if(this.#live(generation,group)){this.#sending=false;this.#render();}}
  }
  async remove(memberId:string):Promise<boolean>{
    const group=this.#group,generation=this.#generation;
    if(!group||!group.list().some(m=>m.memberId===memberId))return false;
    this.#forget(memberId);this.#render();
    try{return await group.remove(memberId);}
    catch{if(this.#live(generation,group)){this.#error="Yerel üyelik kaldırıldı; bağlantı temizliği doğrulanamadı.";this.#render();}return false;}
  }
  close():void{
    const group=this.#group,generation=++this.#generation;
    this.#group=undefined;this.#origin="";this.#clearToken?.();this.#clearToken=undefined;this.#pendingId=null;
    this.#sending=false;this.#iceKey="";this.#invites.clear();this.#icePaths.clear();this.#iceRevisions.clear();this.#transcript=[];this.#results=[];this.#error="";this.#render();
    if(group)void group.close().catch(()=>{if(this.#generation===generation&&!this.#group){this.#error="Yerel oda kapandı; uzak bağlantı temizliği doğrulanamadı.";this.#render();}});
  }
}
function summarize(path:SelectedPeerIcePath|null):IcePathSummary{
  if(!path)return"unknown";
  if(path.kind==="direct")return"direct";
  if(path.localRelayProtocol==="tls")return"relay-tls";
  if(path.localRelayProtocol==="tcp")return"relay-tcp";
  if(path.localRelayProtocol==="udp")return"relay-udp";
  return"unknown";
}
