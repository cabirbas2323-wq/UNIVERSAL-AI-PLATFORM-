/** Experimental v4 packet normalization for an already authenticated,
 * dedicated unused peer pair. Not connected to RTC or user files. */
import {
  FILE_CHUNK_BYTES, MAX_FILE_CHUNKS,
  isFileOfferV4, type FileCapabilityPacketV4, type FileOfferV4, type FileChunkV4,
} from "./peer-file-share-contract.js";
import type { PeerRole } from "./peer-messages.js";

export type FileControlV4 =
  | Readonly<{kind:"file-decision";v:4;transferId:string;accepted:boolean}>
  | Readonly<{kind:"file-ack";v:4;transferId:string;index:number}>
  | Readonly<{kind:"file-result";v:4;transferId:string;sha256:string}>
  | Readonly<{kind:"file-abort";v:4;transferId:string;reason:"rejected"|"cancelled"|"invalid"}>;
export type FileBodyV4 = FileCapabilityPacketV4 | FileOfferV4 | FileChunkV4 | FileControlV4;
export type FileEnvelopeV4 = Readonly<{kind:"file-v4";v:4;pair:string;role:PeerRole;body:FileBodyV4}>;

function fail():never { throw new Error("Experimental file packet invalid or unauthorized."); }
function snapshot(value:unknown, fields:readonly string[]):Record<string,unknown>{
  try{
    if(typeof value!=="object"||value===null||Array.isArray(value))return fail();
    const proto=Object.getPrototypeOf(value);if(proto!==Object.prototype&&proto!==null)return fail();
    const keys=Reflect.ownKeys(value);
    if(keys.length!==fields.length||keys.some(k=>typeof k!=="string"||!fields.includes(k)))return fail();
    const out:Record<string,unknown>=Object.create(null);
    for(const key of fields){const d=Object.getOwnPropertyDescriptor(value,key);
      if(!d||!("value" in d)||!d.enumerable)return fail();out[key]=d.value;}
    return out;
  }catch{return fail();}
}
function discriminant(value:unknown,key:string):unknown {
  try { if(typeof value!=="object"||value===null)return fail();const d=Object.getOwnPropertyDescriptor(value,key);
    if(!d||!("value" in d)||!d.enumerable)return fail();return d.value; } catch{return fail();}
}
function id(value:unknown):value is string {return typeof value==="string"&&/^[A-Za-z0-9_-]{21}[AQgw]$/.test(value);}
function pairId(value:unknown):value is string {return typeof value==="string"&&/^[a-f0-9]{32}$/.test(value);}
function peerRole(value:unknown):value is PeerRole {return value==="owner"||value==="guest";}
function digest(value:unknown):value is string {return typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);}
function chunkData(value:unknown):value is string{
  if(typeof value!=="string"||value.length<2||value.length>Math.ceil(FILE_CHUNK_BYTES*4/3)||
     !/^[A-Za-z0-9_-]+$/.test(value)||value.length%4===1)return false;
  const last="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".indexOf(value.at(-1)!);
  return value.length%4===2?(last&15)===0:value.length%4===3?(last&3)===0:true;
}
function capability(value:unknown,pair:string,role:PeerRole):FileCapabilityPacketV4{
  const step=discriminant(value,"step");
  const base=["kind","v","step","pair","role"];
  const fields=step==="offer"?[...base,"nonce","expiresAt"]:
    step==="accept"?[...base,"offerNonce","nonce","expiresAt"]:
    step==="reject"?[...base,"offerNonce","expiresAt"]:
    step==="confirm"?[...base,"offerNonce","acceptNonce","expiresAt"]:fail();
  const d=snapshot(value,fields);
  if(d.kind!=="file-capability"||d.v!==4||d.step!==step||d.pair!==pair||d.role!==role||
      !Number.isSafeInteger(d.expiresAt)||(d.expiresAt as number)<0)return fail();
  // Lifetime and nonce equality are validated by the active negotiator. The
  // authenticated packet normalizer must not create or renew that authority.
  const common={kind:"file-capability" as const,v:4 as const,pair,role};
  const expiresAt=d.expiresAt as number;
  if(step==="offer"&&id(d.nonce))return Object.freeze({...common,step,nonce:d.nonce,expiresAt});
  if(step==="accept"&&id(d.offerNonce)&&id(d.nonce)&&d.nonce!==d.offerNonce)
    return Object.freeze({...common,step,offerNonce:d.offerNonce,nonce:d.nonce,expiresAt});
  if(step==="reject"&&id(d.offerNonce))return Object.freeze({...common,step,offerNonce:d.offerNonce,expiresAt});
  if(step==="confirm"&&id(d.offerNonce)&&id(d.acceptNonce)&&d.offerNonce!==d.acceptNonce)
    return Object.freeze({...common,step,offerNonce:d.offerNonce,acceptNonce:d.acceptNonce,expiresAt});
  return fail();
}
export function normalizeFileBodyV4(value:unknown,pair:string,role:PeerRole):FileBodyV4 {
  if(!pairId(pair)||!peerRole(role))return fail();
  const kind=discriminant(value,"kind");
  if(kind==="file-capability")return capability(value,pair,role);
  if(kind==="file-offer"){
    const d=snapshot(value,["kind","v","transferId","name","mediaType","size","chunkBytes","chunks","sha256"]);
    if(!isFileOfferV4(d))return fail();
    return Object.freeze({kind:d.kind,v:d.v,transferId:d.transferId,name:d.name,mediaType:d.mediaType,
      size:d.size,chunkBytes:d.chunkBytes,chunks:d.chunks,sha256:d.sha256});
  }
  const base=["kind","v","transferId"];
  const fields=kind==="file-chunk"?[...base,"index","data"]:
    kind==="file-decision"?[...base,"accepted"]:
    kind==="file-ack"?[...base,"index"]:
    kind==="file-result"?[...base,"sha256"]:
    kind==="file-abort"?[...base,"reason"]:fail();
  const d=snapshot(value,fields);
  if(d.kind!==kind||d.v!==4||!id(d.transferId))return fail();
  const common={v:4 as const,transferId:d.transferId};
  if(kind==="file-chunk"&&Number.isSafeInteger(d.index)&&(d.index as number)>=0&&(d.index as number)<MAX_FILE_CHUNKS&&chunkData(d.data))
    return Object.freeze({kind,...common,index:d.index as number,data:d.data});
  if(kind==="file-decision"&&typeof d.accepted==="boolean")return Object.freeze({kind,...common,accepted:d.accepted});
  if(kind==="file-ack"&&Number.isSafeInteger(d.index)&&(d.index as number)>=0&&(d.index as number)<MAX_FILE_CHUNKS)
    return Object.freeze({kind,...common,index:d.index as number});
  if(kind==="file-result"&&digest(d.sha256))return Object.freeze({kind,...common,sha256:d.sha256});
  if(kind==="file-abort"&&(d.reason==="rejected"||d.reason==="cancelled"||d.reason==="invalid"))
    return Object.freeze({kind,...common,reason:d.reason});
  return fail();
}
export function envelopeFileBodyV4(value:unknown,pair:string,role:PeerRole):FileEnvelopeV4 {
  return Object.freeze({kind:"file-v4",v:4,pair,role,body:normalizeFileBodyV4(value,pair,role)});
}
export function normalizeFileEnvelopeV4(value:unknown,pair:string,role:PeerRole):FileEnvelopeV4 {
  const record=snapshot(value,["kind","v","pair","role","body"]);
  if(record.kind!=="file-v4"||record.v!==4||record.pair!==pair||record.role!==role)return fail();
  return envelopeFileBodyV4(record.body,pair,role);
}
