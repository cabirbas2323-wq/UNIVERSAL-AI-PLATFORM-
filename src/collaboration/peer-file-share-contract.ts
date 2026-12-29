/** Fail-closed packet shapes for a future, separate experimental file-transfer transport.
 * This module does not send, persist, assemble, preview, or download file bytes. */
export const FILE_TRANSFER_PROTOCOL_VERSION = 4;
export const MAX_FILE_BYTES = 1_048_576;
export const FILE_CHUNK_BYTES = 12_000;
export const MAX_FILE_CHUNKS = Math.ceil(MAX_FILE_BYTES / FILE_CHUNK_BYTES);
const MAX_NAME = 120;
const MIME_TYPES = new Set(["application/octet-stream", "application/pdf", "image/jpeg", "image/png", "text/plain"]);

export interface FileOfferV4 {
  readonly kind: "file-offer";
  readonly v: 4;
  readonly transferId: string;
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly chunkBytes: 12000;
  readonly chunks: number;
  readonly sha256: string;
}
export interface FileChunkV4 {
  readonly kind: "file-chunk";
  readonly v: 4;
  readonly transferId: string;
  readonly index: number;
  readonly data: string;
}
export const FILE_CAPABILITY_TTL_MS = 60_000;
export type PeerRole = "owner" | "guest";
export type FileCapabilityOfferV4 = Readonly<{kind:"file-capability";v:4;step:"offer";pair:string;role:PeerRole;nonce:string;expiresAt:number}>;
export type FileCapabilityAcceptV4 = Readonly<{kind:"file-capability";v:4;step:"accept";pair:string;role:PeerRole;offerNonce:string;nonce:string;expiresAt:number}>;
export type FileCapabilityRejectV4 = Readonly<{kind:"file-capability";v:4;step:"reject";pair:string;role:PeerRole;offerNonce:string;expiresAt:number}>;
export type FileCapabilityConfirmV4 = Readonly<{kind:"file-capability";v:4;step:"confirm";pair:string;role:PeerRole;offerNonce:string;acceptNonce:string;expiresAt:number}>;
export type FileCapabilityPacketV4 = FileCapabilityOfferV4|FileCapabilityAcceptV4|FileCapabilityRejectV4|FileCapabilityConfirmV4;

function exactRecord(input: unknown, keys: readonly string[]): input is Record<string, unknown> {
  try {
    if (typeof input !== "object" || input === null || Array.isArray(input)) return false;
    const proto = Object.getPrototypeOf(input);
    if (proto !== Object.prototype && proto !== null) return false;
    const own = Reflect.ownKeys(input);
    if (own.length !== keys.length || own.some(key => typeof key !== "string" || !keys.includes(key))) return false;
    return keys.every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      return !!descriptor && "value" in descriptor && descriptor.enumerable === true;
    });
  } catch { return false; }
}
function transferId(value: unknown): value is string { return typeof value === "string" && value.length === 22 && canonicalBase64Url(value); }
function validPair(value:unknown):value is string{return typeof value==="string"&&/^[a-f0-9]{32}$/.test(value);}
function validRole(value:unknown):value is PeerRole{return value==="owner"||value==="guest";}
function otherRole(role:PeerRole):PeerRole{return role==="owner"?"guest":"owner";}
function safeName(value: unknown): value is string {
  // Treat the name as display metadata, never as a path. Reject invisible
  // direction/format controls and names that cannot safely survive a Windows save.
  if (typeof value !== "string" || !value.length || value.length > MAX_NAME ||
      value !== value.normalize("NFC") || value !== value.trim() ||
      value.startsWith(".") || value.endsWith(".") || /[\/\\:<>"|?*\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) return false;
  const stem = value.split(".", 1)[0].trimEnd();
  return !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$/iu.test(stem);
}
/** Metadata-only selection preflight. No byte read, digest, allocation,
 * network, capability grant or file-transfer state is performed. The offer
 * validator uses exactly the same constraints. */
export function isFileMetadataV4(name: unknown, mediaType: unknown, size: unknown): boolean {
  return safeName(name) && typeof mediaType === "string" && MIME_TYPES.has(mediaType) &&
    Number.isSafeInteger(size) && (size as number) >= 1 && (size as number) <= MAX_FILE_BYTES;
}
function encodedLength(bytes: number): number { return Math.ceil(bytes * 4 / 3); }
function canonicalBase64Url(value: string): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return false;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const last = alphabet.indexOf(value[value.length - 1]);
  return value.length % 4 === 2 ? (last & 15) === 0 : value.length % 4 === 3 ? (last & 3) === 0 : true;
}

/** Validate metadata before any allocation or UI display; does not trust MIME or filename as identity. */
export function isFileOfferV4(input: unknown): input is FileOfferV4 {
  const keys = ["kind", "v", "transferId", "name", "mediaType", "size", "chunkBytes", "chunks", "sha256"] as const;
  if (!exactRecord(input, keys)) return false;
  const size = input.size;
  return input.kind === "file-offer" && input.v === FILE_TRANSFER_PROTOCOL_VERSION && transferId(input.transferId) &&
    isFileMetadataV4(input.name, input.mediaType, size) &&
    input.chunkBytes === FILE_CHUNK_BYTES && input.chunks === Math.ceil((size as number) / FILE_CHUNK_BYTES) &&
    typeof input.sha256 === "string" && /^[a-f0-9]{64}$/.test(input.sha256);
}

/** Validate a single expected-size chunk against its already accepted offer. */
export function isFileChunkV4(input: unknown, offer: FileOfferV4, expectedIndex: number): input is FileChunkV4 {
  const keys = ["kind", "v", "transferId", "index", "data"] as const;
  if (!isFileOfferV4(offer) || !exactRecord(input, keys) || !Number.isSafeInteger(expectedIndex) ||
      expectedIndex < 0 || expectedIndex >= offer.chunks) return false;
  const bytes = expectedIndex === offer.chunks - 1
    ? offer.size - expectedIndex * FILE_CHUNK_BYTES
    : FILE_CHUNK_BYTES;
  return input.kind === "file-chunk" && input.v === FILE_TRANSFER_PROTOCOL_VERSION && input.transferId === offer.transferId &&
    input.index === expectedIndex && typeof input.data === "string" && input.data.length === encodedLength(bytes) &&
    canonicalBase64Url(input.data);
}

type NegotiationState="idle"|"offered"|"awaiting-confirm"|"ready"|"rejected"|"expired"|"closed";
/** Local, single-use v4 capability handshake contract. Caller must carry packets only inside the encrypted peer session. */
export class FileCapabilityNegotiatorV4 {
  readonly #pair:string;readonly #role:PeerRole;
  #state:NegotiationState="idle";#offerNonce="";#acceptNonce="";#expiresAt=0;#lastNow=0;
  constructor(pair:string,role:PeerRole){if(!validPair(pair)||!validRole(role))throw new Error("File capability scope invalid.");this.#pair=pair;this.#role=role;}
  get ready():boolean{return this.#state==="ready";}
  get state():NegotiationState{return this.#state;}
  #live(now:number){
    if(!Number.isSafeInteger(now))throw new Error("File capability time invalid.");
    if(now<this.#lastNow){this.#state="expired";throw new Error("File capability time moved backwards.");}
    this.#lastNow=now;
    if(now>=this.#expiresAt){this.#state="expired";throw new Error("File capability expired.");}
  }
  /** Caller invokes only after the sender explicitly opts in and supplies a CSPRNG nonce. */
  offer(nonce:string,now:number):FileCapabilityOfferV4{
    if(this.#state!=="idle"||!transferId(nonce)||!Number.isSafeInteger(now)||now<0)throw new Error("File capability offer unavailable.");
    this.#expiresAt=now+FILE_CAPABILITY_TTL_MS;
    if(!Number.isSafeInteger(this.#expiresAt))throw new Error("File capability time invalid.");
    this.#offerNonce=nonce;this.#lastNow=now;this.#state="offered";
    return Object.freeze({kind:"file-capability",v:FILE_TRANSFER_PROTOCOL_VERSION,step:"offer",pair:this.#pair,role:this.#role,nonce,expiresAt:this.#expiresAt});
  }
  /** Receiver must pass an explicit boolean from the local user's accept/reject action. */
  answer(input:unknown,consent:boolean,nonce:string,now:number):FileCapabilityAcceptV4|FileCapabilityRejectV4{
    if(this.#state!=="idle"||typeof consent!=="boolean"||!exactRecord(input,["kind","v","step","pair","role","nonce","expiresAt"]))throw new Error("File capability offer invalid.");
    if(input.kind!=="file-capability"||input.v!==FILE_TRANSFER_PROTOCOL_VERSION||input.step!=="offer"||input.pair!==this.#pair||
       !validRole(input.role)||input.role!==otherRole(this.#role)||!transferId(input.nonce)||!Number.isSafeInteger(input.expiresAt)||
       (input.expiresAt as number)<=now||(input.expiresAt as number)>now+FILE_CAPABILITY_TTL_MS)throw new Error("File capability offer invalid.");
    this.#expiresAt=input.expiresAt as number;this.#live(now);this.#offerNonce=input.nonce;
    if(!consent){this.#state="rejected";return Object.freeze({kind:"file-capability",v:FILE_TRANSFER_PROTOCOL_VERSION,step:"reject",pair:this.#pair,role:this.#role,offerNonce:this.#offerNonce,expiresAt:this.#expiresAt});}
    if(!transferId(nonce)||nonce===this.#offerNonce)throw new Error("File capability nonce invalid.");
    this.#acceptNonce=nonce;this.#state="awaiting-confirm";
    return Object.freeze({kind:"file-capability",v:FILE_TRANSFER_PROTOCOL_VERSION,step:"accept",pair:this.#pair,role:this.#role,offerNonce:this.#offerNonce,nonce,expiresAt:this.#expiresAt});
  }
  /** Initiator accepts a matching response, rejects a peer decline, and emits the final bound confirmation. */
  confirm(input:unknown,now:number):FileCapabilityConfirmV4|null{
    if(this.#state!=="offered")throw new Error("File capability response unavailable.");
    this.#live(now);
    if(typeof input!=="object"||input===null||Array.isArray(input))throw new Error("File capability response invalid.");
    let step:unknown;
    try {
      const descriptor=Object.getOwnPropertyDescriptor(input,"step");
      if(!descriptor||!("value" in descriptor)||!descriptor.enumerable)throw new Error("invalid step");
      step=descriptor.value;
    } catch { throw new Error("File capability response invalid."); }
    const keys=step==="reject"?["kind","v","step","pair","role","offerNonce","expiresAt"]:
      ["kind","v","step","pair","role","offerNonce","nonce","expiresAt"];
    if((step!=="accept"&&step!=="reject")||!exactRecord(input,keys)||input.kind!=="file-capability"||input.v!==FILE_TRANSFER_PROTOCOL_VERSION||
       input.pair!==this.#pair||input.role!==otherRole(this.#role)||input.offerNonce!==this.#offerNonce||input.expiresAt!==this.#expiresAt)throw new Error("File capability response invalid.");
    if(step==="reject"){this.#state="rejected";return null;}
    if(!transferId(input.nonce)||input.nonce===this.#offerNonce)throw new Error("File capability response invalid.");
    this.#acceptNonce=input.nonce;this.#state="ready";
    return Object.freeze({kind:"file-capability",v:FILE_TRANSFER_PROTOCOL_VERSION,step:"confirm",pair:this.#pair,role:this.#role,offerNonce:this.#offerNonce,acceptNonce:this.#acceptNonce,expiresAt:this.#expiresAt});
  }
  /** Receiver completes only after the final confirmation matches its own accepted nonce. */
  finish(input:unknown,now:number):void{
    if(this.#state!=="awaiting-confirm")throw new Error("File capability confirmation unavailable.");
    this.#live(now);
    if(!exactRecord(input,["kind","v","step","pair","role","offerNonce","acceptNonce","expiresAt"])||input.kind!=="file-capability"||
       input.v!==FILE_TRANSFER_PROTOCOL_VERSION||input.step!=="confirm"||input.pair!==this.#pair||input.role!==otherRole(this.#role)||
       input.offerNonce!==this.#offerNonce||input.acceptNonce!==this.#acceptNonce||input.expiresAt!==this.#expiresAt)throw new Error("File capability confirmation invalid.");
    this.#state="ready";
  }
  close():void{this.#state="closed";this.#offerNonce="";this.#acceptNonce="";this.#expiresAt=0;}
}
