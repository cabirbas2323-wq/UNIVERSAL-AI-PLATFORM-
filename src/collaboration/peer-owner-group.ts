/** Owner-local, bounded fanout over independent v1 encrypted pair rooms.
 * This is not a group-key protocol or guest-to-guest relay. No message is
 * sent to the signaling provider; guests' messages remain private to owner.
 * Host explicitly creates a fresh signaling provider/invite for each guest. */
import { createBrowserOwnerPeerRoom, type BrowserOwnerPeerRoom, type BrowserRoomOptions } from "./peer-browser-room.js";
import { validateRelayDeadline,relayDeadlineExpired } from "./peer-ice-config.js";
import type { PrivateRoomInvite } from "./peer-room.js";
import type { SignalingProvider } from "./signaling.js";
import type { SelectedPeerIcePath } from "./peer-ice-path.js";

const MAX_MEMBERS=8,MAX_TEXT=4000;
const memberPattern=/^[A-Za-z0-9:_-]{1,80}$/;
export type OwnerGroupMemberState="connecting"|"ready"|"reconnecting"|"closed";
export interface OwnerGroupMember {readonly memberId:string;readonly state:OwnerGroupMemberState}
export interface OwnerGroupInvitation {readonly memberId:string;readonly invite:PrivateRoomInvite;readonly signalingExpiresAt:number}
export type GroupSendStatus="transport_accepted"|"not_ready"|"busy"|"failed"|"closed";
export interface GroupSendResult {readonly memberId:string;readonly status:GroupSendStatus}
/** Narrow host-owned sender tied to the exact existing membership instance.
 * A removed/reinvited identifier never retargets this capability. */
export interface BoundOwnerGroupMemberSender {
  readonly memberId:string;
  readonly ready:boolean;
  send(text:string):Promise<GroupSendResult>;
}
export interface OwnerGroupOptions {
  readonly maxMembers?:number;
  readonly onGuestMessage:(message:Readonly<{memberId:string;text:string}>)=>void;
  readonly onMemberState?:(member:OwnerGroupMember)=>void;
  /** Test-only or trusted host factory; must produce an independent v1 owner room. */
  readonly createOwner?:(options:BrowserRoomOptions)=>Promise<BrowserOwnerPeerRoom>;
  readonly roomOptions?:Omit<BrowserRoomOptions,"signaling"|"signal"|"onMessage"|"onState">;
}
interface Entry {
  readonly memberId:string;readonly controller:AbortController;
  state:OwnerGroupMemberState;room?:BrowserOwnerPeerRoom;busy:boolean;provisioning:boolean;
  authenticated:boolean;transportAvailable:boolean;availabilityRevision:number;
}
function validId(id:unknown):id is string{return typeof id==="string"&&memberPattern.test(id);}
function validText(text:unknown):text is string{return typeof text==="string"&&text.trim().length>0&&text.length<=MAX_TEXT;}
function fail():never{throw new Error("Owner group member unavailable, invalid or closed.");}
export class BrowserOwnerPeerGroup {
  readonly #members=new Map<string,Entry>();
  // A removed member is no longer visible or allowed to exchange messages.
  // Its capacity remains reserved until pending provisioning/cleanup settles.
  // Repeated invite/remove cannot create unbounded underlying connections.
  readonly #reservations=new Set<string>();
  #options:OwnerGroupOptions;
  readonly #relayExpiresAt?:number;
  #relayTimer?:ReturnType<typeof setTimeout>;
  readonly #cap:number;
  #closed=false;
  #closePromise?:Promise<void>;
  constructor(options:OwnerGroupOptions){
    const cap=options.maxMembers??MAX_MEMBERS;
    if(!Number.isInteger(cap)||cap<1||cap>MAX_MEMBERS)throw new Error("Owner group peer capacity must be 1–8.");
    validateRelayDeadline(options.roomOptions?.rtcConfig, options.roomOptions?.relayExpiresAt);
    this.#cap=cap;this.#options={...options};
    this.#relayExpiresAt=options.roomOptions?.relayExpiresAt;
    if(this.#relayExpiresAt!==undefined)this.#relayTimer=setTimeout(()=>{void this.close().catch(()=>{});},Math.max(0,this.#relayExpiresAt-Date.now()));
  }
  get closed():boolean{if(!this.#closed&&relayDeadlineExpired(this.#relayExpiresAt))void this.close().catch(()=>{});return this.#closed;}
  list():readonly OwnerGroupMember[]{if(this.closed)return [];return [...this.#members.values()].map(e=>({memberId:e.memberId,state:e.state}));}
  /** Reads only the current selected path for one ready member. */
  async getSelectedIcePath(memberId:string):Promise<SelectedPeerIcePath|null>{
    const entry=this.#members.get(memberId);
    if(!entry||!this.#live(entry)||entry.state!=="ready"||!entry.transportAvailable||entry.room?.state!=="ready")return null;
    const room=entry.room,revision=entry.availabilityRevision,path=await room.getSelectedIcePath?.()??null;
    return this.#live(entry)&&entry.room===room&&entry.state==="ready"&&entry.transportAvailable&&
      room.state==="ready"&&entry.availabilityRevision===revision?path:null;
  }
  #live(entry:Entry):boolean{return !this.closed&&!entry.controller.signal.aborted&&this.#members.get(entry.memberId)===entry;}
  #emit(entry:Entry,state:OwnerGroupMemberState):void{
    entry.state=state;try{this.#options.onMemberState?.({memberId:entry.memberId,state});}catch{}
  }
  #transportAvailability(entry:Entry,available:boolean):void{
    if(!this.#live(entry)||typeof available!=="boolean"||entry.transportAvailable===available)return;
    entry.transportAvailable=available;entry.availabilityRevision++;
    // Authentication is still a separate one-shot gate. An ICE transition
    // alone cannot authorize messages on a new or already closed member.
    if(entry.authenticated&&entry.room?.state==="ready")this.#emit(entry,available?"ready":"reconnecting");
  }
  #retire(entry:Entry):Promise<void>{
    if(this.#members.get(entry.memberId)!==entry)return Promise.resolve();
    this.#members.delete(entry.memberId);entry.controller.abort();this.#emit(entry,"closed");
    const cleanup=entry.room?Promise.resolve().then(()=>entry.room!.close()):Promise.resolve();
    return cleanup.finally(()=>{if(!entry.provisioning)this.#reservations.delete(entry.memberId);});
  }
  /** Each member has a separate secret/ticket/RTC session. Returned invitation
   * must only be given to that guest; it is never included in list()/events. */
  async invite(memberId:string,signaling:SignalingProvider):Promise<OwnerGroupInvitation>{
    if(this.closed||!validId(memberId)||this.#reservations.has(memberId)||this.#reservations.size>=this.#cap)fail();
    const entry:Entry={memberId,controller:new AbortController(),state:"connecting",busy:false,provisioning:true,
      authenticated:false,transportAvailable:true,availabilityRevision:0};
    this.#reservations.add(memberId);
    this.#members.set(memberId,entry);this.#emit(entry,"connecting");
    try{
      if(!this.#live(entry))fail();
      const room=await (this.#options.createOwner??createBrowserOwnerPeerRoom)({...this.#options.roomOptions,signaling,signal:entry.controller.signal,
        onMessage:message=>{
          if(this.#live(entry)&&entry.authenticated&&(entry.state==="ready"||entry.state==="reconnecting")&&message.sender==="guest"&&validText(message.text)){
            // No implicit forwarding, no member identity taken from peer text.
            try{this.#options.onGuestMessage({memberId:entry.memberId,text:message.text});}catch{}
          }
        },
        onTransportAvailability:available=>{
          if(!this.#live(entry))return;
          this.#transportAvailability(entry,available);
          if(this.#live(entry))try{this.#options.roomOptions?.onTransportAvailability?.(available);}catch{}
        },
        onState:state=>{if(state==="closed"&&this.#live(entry))void this.#retire(entry).catch(()=>{});}
      });
      if(!this.#live(entry)||room.role!=="owner"){await room.close().catch(()=>{});fail();}
      entry.room=room;
      void room.ready.then(()=>{
        if(this.#live(entry)&&room.state==="ready"){
          entry.authenticated=true;
          this.#emit(entry,entry.transportAvailable?"ready":"reconnecting");
        }else if(this.#live(entry))void this.#retire(entry).catch(()=>{});
      },()=>{if(this.#live(entry))void this.#retire(entry).catch(()=>{});});
      return {memberId,invite:{...room.invite},signalingExpiresAt:room.signalingExpiresAt};
    }catch(e){await this.#retire(entry).catch(()=>{});throw e;}
    finally{
      entry.provisioning=false;
      if(this.#members.get(memberId)!==entry)this.#reservations.delete(memberId);
    }
  }
  /** Revokes exactly this peer, destroys the mailbox/transport via room.close.
   * Unknown or already retired members are no-op; no other peer is affected. */
  async remove(memberId:string):Promise<boolean>{
    const entry=this.#members.get(memberId);if(this.closed||!entry)return false;
    await this.#retire(entry);return true;
  }
  /** Explicit targeted owner fanout; no guest relay. Each result reports only
   * local transport acceptance, NEVER remote delivery/read receipt. */
  async send(memberIds:readonly string[],text:string):Promise<readonly GroupSendResult[]>{
    if(!validText(text)||!Array.isArray(memberIds)||!memberIds.length||memberIds.length>this.#cap||
       new Set(memberIds).size!==memberIds.length||memberIds.some(id=>!validId(id)))throw new Error("Explicit unique group recipients and bounded text required.");
    return Promise.all(memberIds.map(memberId=>this.#sendEntry(memberId,this.#members.get(memberId),text)));
  }
  #ready(entry:Entry|undefined):entry is Entry & {room:BrowserOwnerPeerRoom}{
    return !!entry&&this.#live(entry)&&entry.state==="ready"&&entry.transportAvailable&&entry.room?.state==="ready";
  }
  async #sendEntry(memberId:string,entry:Entry|undefined,text:string):Promise<GroupSendResult>{
    const result=(status:GroupSendStatus):GroupSendResult=>({memberId,status});
    if(this.closed)return result("closed");
    if(!this.#ready(entry))return result("not_ready");
    if(entry.busy)return result("busy");
    entry.busy=true;
    try{
      await entry.room.send(text);
      return result(this.#live(entry)&&entry.room.state==="ready"?"transport_accepted":"closed");
    }catch{return result(!this.#live(entry)?"closed":!entry.transportAvailable?"not_ready":"failed");}
    finally{entry.busy=false;}
  }
  /** Trusted host selects one already-ready member, not an AI/tool argument.
   * No invitation, peer list, history or identity introspection is exposed. */
  bindMemberSender(memberId:string):BoundOwnerGroupMemberSender {
    if(!validId(memberId))fail();
    const entry=this.#members.get(memberId),group=this;
    if(!this.#ready(entry)||entry.busy)fail();
    return Object.freeze({memberId,
      get ready(){return group.#ready(entry)&&!entry.busy;},
      send(text:string){
        if(!validText(text))return Promise.reject(new Error("Bounded text required."));
        return group.#sendEntry(memberId,entry,text);
      },
    });
  }
  /** Owner closure immediately invalidates every member and aborts any
   * in-flight invite. Late factory completions are closed on resolution. */
  close():Promise<void>{
    if(this.#closePromise)return this.#closePromise;
    this.#closed=true;
    clearTimeout(this.#relayTimer);this.#relayTimer=undefined;
    // Drop private relay configuration and any SDK factory closure once closed.
    this.#options={onGuestMessage:this.#options.onGuestMessage,onMemberState:this.#options.onMemberState};
    const entries=[...this.#members.values()];
    // Install the promise before invoking callbacks (which could reenter).
    this.#closePromise=Promise.resolve().then(async()=>{
      const results=await Promise.allSettled(entries.map(e=>this.#retire(e)));
      if(results.some(r=>r.status==="rejected"))throw new Error("Group locally closed; one or more peer cleanups could not be confirmed.");
    });
    for(const entry of entries)entry.controller.abort();
    return this.#closePromise;
  }
}
