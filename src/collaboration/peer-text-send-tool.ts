/** Explicit trusted-host one-shot message tool, not a provider integration or
 * public endpoint. Browser-compatible; no signaling, history, identity,
 * credential or transport creation. */
import type { BrowserPeerRoom } from "./peer-browser-room.js";
import { BrowserOwnerPeerGroup } from "./peer-owner-group.js";

const MAX_TEXT=4000;
const MAX_WAIT_MS=5000;
const localId=/^[A-Za-z0-9:_-]{1,80}$/;
// Recognizable wire invitation/provisioning prefixes and authorization
// headers are excluded; this is not a general-purpose secret detector.
const recognizableCredential=/(?:uap1\.|uap[gdi]1_|\bBearer\s+[A-Za-z0-9_-]{16,}|\b[0-9a-f]{64}\b|\b[A-Za-z0-9_-]{43}\b)/i;
export interface PeerTextSendBinding {
  readonly actorId:string;
  readonly recipientId:string;
  readonly kind:"pair"|"group-member";
}
export type PeerTextSendPhase="before_dispatch"|"after_dispatch";
interface CommonOptions {
  /** Host-owned local policy; actor ID is not a network-authenticated identity. */
  readonly actorId:string;
  readonly recipientId:string;
  /** Exact true only; trusted host must review exact text/recipient and live
   * authority in both phases. This cannot grant permission on its own. */
  readonly authorize:(binding:PeerTextSendBinding,text:string,phase:PeerTextSendPhase)=>boolean;
  readonly timeoutMs?:number;
}
export type PeerTextSendToolOptions=CommonOptions & (
  {readonly kind:"pair";readonly room:BrowserPeerRoom} |
  {readonly kind:"group-member";readonly group:BrowserOwnerPeerGroup}
);
export type PeerTextSendStatus="transport_accepted"|"not_ready"|"denied"|"closed"|"consumed"|"outcome_unknown"|"invalid_input";
export interface PeerTextSendReceipt {
  readonly schemaVersion:1;
  readonly status:PeerTextSendStatus;
  /** RTC transport acceptance is not delivery, reading or remote execution. */
  readonly deliveryConfirmed:false;
}
const receipt=(status:PeerTextSendStatus):PeerTextSendReceipt=>Object.freeze({schemaVersion:1,status,deliveryConfirmed:false});
const definition=Object.freeze({
  name:"uap_send_selected_peer_text",
  description:"Send one explicitly authorized plain-text message to one host-selected encrypted peer. Local transport acceptance is not remote delivery. Never retry automatically or include credentials.",
  inputSchema:Object.freeze({type:"object" as const,additionalProperties:false,required:Object.freeze(["text"]),
    properties:Object.freeze({text:Object.freeze({type:"string" as const,minLength:1,maxLength:MAX_TEXT})})}),
});
export interface PeerTextSendTool {
  readonly definition:typeof definition;
  invoke(input:unknown):Promise<PeerTextSendReceipt>;
  /** Retire capability only; never close room, revoke peer or undo prior send. */
  close():void;
}
function textFrom(input:unknown):string|undefined {
  try{
    if(!input||typeof input!=="object"||Array.isArray(input)||
      ![Object.prototype,null].includes(Object.getPrototypeOf(input)))return;
    const fields=Object.getOwnPropertyDescriptors(input);
    if(Reflect.ownKeys(fields).length!==1||!Object.hasOwn(fields,"text")||!Object.hasOwn(fields.text,"value"))return;
    const text=fields.text.value;
    if(typeof text!=="string"||text.length<1||text.length>MAX_TEXT||!text.trim()||
      /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(text)||recognizableCredential.test(text))return;
    // Reject lone UTF-16 surrogates rather than silently changing approved
    // text when browser encoding/encryption occurs.
    for(const char of text){const cp=char.codePointAt(0)!;if(cp>=0xd800&&cp<=0xdfff)return;}
    return text;
  }catch{return;}
}
function invalid():never{throw new Error("Invalid selected-peer tool configuration.");}

/** The capability is created by trusted local host code for an exact existing
 * room or member. No model-supplied target, provider, transport or actor. */
export function createPeerTextSendTool(options:PeerTextSendToolOptions):PeerTextSendTool {
  if(!options||typeof options.actorId!=="string"||!localId.test(options.actorId)||
    typeof options.recipientId!=="string"||!localId.test(options.recipientId)||
    typeof options.authorize!=="function")invalid();
  const timeoutMs=options.timeoutMs??MAX_WAIT_MS;
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>MAX_WAIT_MS)invalid();
  const binding:PeerTextSendBinding=Object.freeze({actorId:options.actorId,recipientId:options.recipientId,kind:options.kind});
  const authorize=options.authorize;
  let ready:()=>boolean,send:(text:string)=>Promise<boolean>;
  if(options.kind==="pair"){
    const room=options.room;
    if(!room||!(room.role==="owner"||room.role==="guest")||room.state!=="ready"||typeof room.send!=="function")invalid();
    // Capture the exact room and its send method. Recovery creates a distinct
    // room object; a new peer requires an explicitly new capability.
    const dispatch=room.send.bind(room);
    ready=()=>room.state==="ready";
    send=async text=>{await dispatch(text);return room.state==="ready";};
  }else if(options.kind==="group-member"){
    if(!(options.group instanceof BrowserOwnerPeerGroup))invalid();
    const peer=options.group.bindMemberSender(binding.recipientId);
    ready=()=>peer.ready;
    send=async text=>{
      const result=await peer.send(text);
      return result.memberId===binding.recipientId&&result.status==="transport_accepted"&&peer.ready;
    };
  }else invalid();
  let closed=false,consumed=false,checking=false,retire:undefined|(()=>void);
  const allowed=(text:string,phase:PeerTextSendPhase)=>{
    try{return authorize(binding,text,phase)===true;}catch{return false;}
  };
  const available=()=>{try{return ready()===true;}catch{return false;}};
  return Object.freeze({definition,
    async invoke(input:unknown):Promise<PeerTextSendReceipt>{
      if(closed)return receipt("closed");
      if(consumed||checking)return receipt("consumed");
      // Set a reentrancy fence before input projection and host authorization.
      // A callback can retire this tool or mutate membership, so check afterward.
      checking=true;
      let text:string|undefined;
      try{
        text=textFrom(input);
        if(text===undefined)return receipt("invalid_input");
        if(closed)return receipt("closed");
        if(!allowed(text,"before_dispatch"))return receipt("denied");
        if(closed)return receipt("closed");
        if(!available())return receipt("not_ready");
        if(closed)return receipt("closed");
        consumed=true;
      }finally{checking=false;}
      const approvedText=text;
      const started=performance.now();
      let timer:ReturnType<typeof setTimeout>|undefined;
      const stop=new Promise<PeerTextSendReceipt>(resolve=>{
        retire=()=>resolve(receipt("outcome_unknown"));
        timer=setTimeout(retire,timeoutMs);
      });
      // Once any dispatch begins it is irreversible. On any ambiguity,
      // suppress the success claim, never retry or forward to another peer.
      const work=(async()=>{
        try{
          const accepted=await send(approvedText);
          return receipt(accepted?"transport_accepted":"outcome_unknown");
        }catch{return receipt("outcome_unknown");}
      })();
      try{
        const result=await Promise.race([work,stop]);
        if(closed||performance.now()-started>=timeoutMs)return receipt("outcome_unknown");
        // Final synchronous receipt fence after awaiting the actual attempt;
        // a retired or changed grant never receives an acceptance claim.
        if(!allowed(approvedText,"after_dispatch")||closed||!available()||closed||performance.now()-started>=timeoutMs)return receipt("outcome_unknown");
        return result;
      }finally{clearTimeout(timer);retire=undefined;}
    },
    close(){closed=true;retire?.();},
  });
}
