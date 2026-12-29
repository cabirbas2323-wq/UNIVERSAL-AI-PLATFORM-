/**
 * Browser-native implementation of the existing peer-messages.ts v1 wire
 * format, using only standard Web Crypto and byte/string APIs. No Node imports,
 * external scripts, new cryptographic algorithms, signaling or account access.
 * Keep the v1 interoperability tests whenever the wire format changes.
 */
import type { PeerRole, PeerHello, PeerFrame, PeerPacket } from "./peer-messages.js";
import type { FileBodyV4, FileEnvelopeV4 } from "./peer-file-wire-contract.js";

type Invite = { v: 1; roomId: string; secret: string; expiresAt: number };
const MAX_INVITE_LENGTH = 512;
const MAX_INVITE_TTL = 15 * 60_000;
const MAX_FILE_WIRE_LIFETIME_MS = 5 * 60_000;
const MAX_MESSAGE_CHARS = 4000;
const MAX_CIPHERTEXT_BYTES = 24_000;
const MAX_SEQUENCE = Number.MAX_SAFE_INTEGER - 1;
const DOMAIN = "uap-peer-message-v1";
const TOKEN = Symbol("webcrypto-channel");
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function fail(): never { throw new Error("Invalid, expired, replayed or unauthenticated peer message."); }
function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}
function room(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value); }
function role(value: unknown): value is PeerRole { return value === "owner" || value === "guest"; }
function other(value: PeerRole): PeerRole { return value === "owner" ? "guest" : "owner"; }
function messageText(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= MAX_MESSAGE_CHARS && value.trim().length > 0;
}
function encode(value: Uint8Array): string {
  let text = "";
  for (let i = 0; i < value.length; i += 4096) text += String.fromCharCode(...value.subarray(i, i + 4096));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function decode(value: unknown, max: number, expected?: number): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string" || value.length > Math.ceil(max * 4 / 3) + 2 || !/^[A-Za-z0-9_-]+$/.test(value)) fail();
  let text: string;
  try { text = atob(value.replace(/-/g, "+").replace(/_/g, "/")); } catch { return fail(); }
  const buffer = Uint8Array.from(text, c => c.charCodeAt(0));
  if (buffer.length > max || (expected !== undefined && buffer.length !== expected) || encode(buffer) !== value) fail();
  return buffer;
}
function bytes(values: readonly unknown[]): Uint8Array<ArrayBuffer> { return encoder.encode(JSON.stringify(values)); }
function checkedCrypto(crypto: Crypto): Crypto {
  if (!crypto?.subtle || typeof crypto.getRandomValues !== "function") fail();
  return crypto;
}
function parseInvite(code: string, now: number): Invite {
  if (typeof code !== "string" || code.length > MAX_INVITE_LENGTH || !code.startsWith("uap1.")) fail();
  let record: unknown;
  try { record = JSON.parse(decoder.decode(decode(code.slice(5), MAX_INVITE_LENGTH))); } catch { return fail(); }
  if (!exact(record, ["v", "roomId", "secret", "expiresAt"]) || record.v !== 1 ||
    !room(record.roomId) || typeof record.expiresAt !== "number" || !Number.isSafeInteger(record.expiresAt) ||
    !Number.isFinite(now) || record.expiresAt <= now || record.expiresAt - now > MAX_INVITE_TTL) fail();
  const secret = decode(record.secret, 32, 32);
  secret.fill(0);
  return record as Invite;
}
function randomBytes(crypto: Crypto, count: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(count));
}
function proofInput(roomId: string, sender: PeerRole, nonce: string, expiresAt: number): Uint8Array<ArrayBuffer> {
  return bytes([DOMAIN, "hello", roomId, sender, nonce, expiresAt]);
}
function nonceFor(seq: number): Uint8Array<ArrayBuffer> {
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setBigUint64(4, BigInt(seq), false);
  return nonce;
}
function aad(roomId: string, sender: PeerRole, seq: number): Uint8Array<ArrayBuffer> {
  return bytes([DOMAIN, "frame", roomId, sender, seq]);
}
/** Generate the identical uap1 invitation format, share privately out of band. */
export function createBrowserPeerInvitation(roomId: string, now = Date.now(), crypto = globalThis.crypto): string {
  if (!room(roomId) || !Number.isSafeInteger(now) || !Number.isSafeInteger(now + MAX_INVITE_TTL)) fail();
  const secret = randomBytes(checkedCrypto(crypto), 32);
  try {
    const invite: Invite = { v: 1, roomId, secret: encode(secret), expiresAt: now + MAX_INVITE_TTL };
    return "uap1." + encode(encoder.encode(JSON.stringify(invite)));
  } finally { secret.fill(0); }
}
export function matchesBrowserPeerInvitationRoom(code: string, roomId: string, now = Date.now()): boolean {
  try { return parseInvite(code, now).roomId === roomId; } catch { return false; }
}

/** Single-use handshake. Concurrent hello/complete operations fail immediately.
 * Abort invalidates in-flight work; CryptoKey objects are non-extractable and
 * retained only as long as needed. JS/Web Crypto memory erasure is best effort.
 */
export class BrowserPeerHandshake {
  readonly #invite: Invite;
  readonly #secret: Uint8Array<ArrayBuffer>;
  readonly #role: PeerRole;
  readonly #nonce: string;
  readonly #crypto: Crypto;
  #used = false;
  #busy = false;
  constructor(code: string, peerRole: PeerRole, now = Date.now(), crypto = globalThis.crypto) {
    if (!role(peerRole)) fail();
    this.#crypto = checkedCrypto(crypto);
    this.#invite = parseInvite(code, now);
    this.#secret = decode(this.#invite.secret, 32, 32);
    this.#invite.secret = "";
    this.#role = peerRole;
    this.#nonce = encode(randomBytes(this.#crypto, 32));
  }
  #active(): void { if (this.#used) fail(); }
  #enter(): void { this.#active(); if (this.#busy) fail(); this.#busy = true; }
  abort(): void { this.#used = true; this.#secret.fill(0); this.#invite.secret = ""; }
  async #hmac(): Promise<CryptoKey> {
    const key = await this.#crypto.subtle.importKey("raw", this.#secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    this.#active();
    return key;
  }
  async hello(): Promise<PeerHello> {
    this.#enter();
    try {
      const { roomId, expiresAt } = this.#invite;
      const key = await this.#hmac();
      const signature = await this.#crypto.subtle.sign("HMAC", key, proofInput(roomId, this.#role, this.#nonce, expiresAt));
      this.#active();
      return { v: 1, roomId, role: this.#role, nonce: this.#nonce, proof: encode(new Uint8Array(signature)) };
    } catch { return fail(); }
    finally { this.#busy = false; }
  }
  async complete(input: unknown, now = Date.now()): Promise<BrowserPeerMessageChannel> {
    this.#enter();
    const started = performance.now();
    try {
      const { roomId, expiresAt } = this.#invite;
      if (!Number.isFinite(now) || now >= expiresAt || !exact(input, ["v", "roomId", "role", "nonce", "proof"]) ||
        input.v !== 1 || input.roomId !== roomId || input.role !== other(this.#role)) fail();
      const remoteNonce = encode(decode(input.nonce, 32, 32));
      if (remoteNonce === this.#nonce) fail();
      const actualProof = decode(input.proof, 32, 32);
      const hmac = await this.#hmac();
      const verified = await this.#crypto.subtle.verify("HMAC", hmac, actualProof,
        proofInput(roomId, other(this.#role), remoteNonce, expiresAt));
      if (!verified) fail();
      this.#active();
      const ownerNonce = this.#role === "owner" ? this.#nonce : remoteNonce;
      const guestNonce = this.#role === "guest" ? this.#nonce : remoteNonce;
      const salt = await this.#crypto.subtle.digest("SHA-256", bytes([DOMAIN, roomId, ownerNonce, guestNonce, expiresAt]));
      this.#active();
      const hkdf = await this.#crypto.subtle.importKey("raw", this.#secret, "HKDF", false, ["deriveKey"]);
      this.#active();
      const derive = (sender: PeerRole, usage: KeyUsage) => this.#crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt, info: bytes([DOMAIN, "key", sender]) }, hkdf,
        { name: "AES-GCM", length: 256 }, false, [usage]);
      const [sendKey, receiveKey] = await Promise.all([derive(this.#role, "encrypt"), derive(other(this.#role), "decrypt")]);
      this.#active();
      if (now + (performance.now() - started) >= expiresAt) fail();
      const channel = new BrowserPeerMessageChannel(TOKEN, roomId, this.#role, sendKey, receiveKey, this.#crypto);
      this.abort();
      return channel;
    } catch { return fail(); }
    finally { this.#busy = false; }
  }
}

/** Independent send/receive locks reject overlapping operations in the same
 * direction: a GCM nonce can never be issued twice. No receive sequence advance
 * on validation failure. Close invalidates in-flight work and key references.
 */
export class BrowserPeerMessageChannel {
  readonly #roomId: string;
  readonly #role: PeerRole;
  readonly #crypto: Crypto;
  #sendKey?: CryptoKey;
  #receiveKey?: CryptoKey;
  #dedicated: "sharing" | "file" | null = null;
  #onDedicatedClose?: () => void;
  #sendSeq = 0;
  #receiveSeq = 0;
  #sendBusy = false;
  #receiveBusy = false;
  #closed = false;
  constructor(token: typeof TOKEN, roomId: string, peerRole: PeerRole, send: CryptoKey, receive: CryptoKey, crypto: Crypto) {
    if (token !== TOKEN || !room(roomId) || !role(peerRole)) fail();
    this.#roomId = roomId; this.#role = peerRole; this.#crypto = crypto;
    this.#sendKey = send; this.#receiveKey = receive;
  }
  async seal(text: string): Promise<PeerFrame> {
    if (!messageText(text)) fail();
    return this.#seal({ kind: "message", text });
  }
  async sealControl(operation: "confirm" | "close"): Promise<PeerFrame> {
    if (operation !== "confirm" && operation !== "close") fail();
    return this.#seal({ kind: "control", operation });
  }
  /** Dedicated, unused pair only. Never upgrades a private conversation. */
  experimentalSharing(scope: SharingScope) { return this.#dedicate(scope, false); }
  experimentalTrio(scope: SharingScope) {
    if (scope.member !== "slot1" && scope.member !== "slot2") fail();
    return this.#dedicate(scope, true);
  }
  #dedicate(scope: SharingScope, trio: boolean) {
    if (this.#closed || this.#dedicated || this.#sendBusy || this.#receiveBusy ||
      this.#sendSeq || this.#receiveSeq || scope.pair !== this.#roomId) fail();
    const channel = this;
    const api = sharingContract(this.#role, this.#roomId, scope,
      packet => channel.#seal(packet),
      async (frame, validate) => {
        const packet = await channel.#open(frame, false, validate);
        if (packet.kind !== "sharing") fail();
        return packet;
      }, () => channel.closed, () => channel.close(), trio);
    this.#dedicated = "sharing";
    return api;
  }
  /** Dedicated, unused authenticated pair only. No upgrade of existing text.
   * The trusted caller activates only after local opt-in and uses the separate
   * v4 negotiation and sender/receiver state machines for body semantics. */
  experimentalFile(scope: ExperimentalFileScope, consent: true) {
    const unused=()=>!this.#closed&&!this.#dedicated&&!this.#sendBusy&&!this.#receiveBusy&&!this.#sendSeq&&!this.#receiveSeq;
    if (consent !== true || !unused()) fail();
    const captured:Record<string,unknown>=Object.create(null);
    try {
      const proto=Object.getPrototypeOf(scope),keys=Reflect.ownKeys(scope);
      if((proto!==Object.prototype&&proto!==null)||keys.length!==3||
        keys.some(key=>typeof key!=="string"||!["pair","expires","membership"].includes(key)))fail();
      for(const key of ["pair","expires","membership"]){
        const descriptor=Object.getOwnPropertyDescriptor(scope,key);
        if(!descriptor||!("value" in descriptor)||!descriptor.enumerable)fail();
        captured[key]=descriptor.value;
      }
    } catch { fail(); }
    const {pair, expires, membership}=captured;
    const start=Date.now();
    const aborted=(signal:AbortSignal)=>Object.getOwnPropertyDescriptor(AbortSignal.prototype,"aborted")!.get!.call(signal)===true;
    if(!unused()||typeof pair!=="string"||pair!==this.#roomId||!/^[a-f0-9]{32}$/.test(pair)||
      typeof expires!=="number"||!Number.isSafeInteger(expires)||expires<=start||
      expires>start+MAX_FILE_WIRE_LIFETIME_MS||!(membership instanceof AbortSignal)||aborted(membership))fail();
    let last=start,busy=false;
    const channel=this;
    const detach=()=>EventTarget.prototype.removeEventListener.call(membership,"abort",retire);
    const retire=()=>channel.close();
    // Packet fields are primitive and bounded in number. Capture them before
    // the first await, without calling getters or retaining a mutable object.
    const snapshot=(input:unknown)=>{
      if(typeof input!=="object"||input===null||Array.isArray(input))return fail();
      const proto=Object.getPrototypeOf(input),keys=Reflect.ownKeys(input);
      if((proto!==Object.prototype&&proto!==null)||keys.length>12)return fail();
      const data:Record<string,unknown>=Object.create(null);
      for(const key of keys){
        if(typeof key!=="string")return fail();
        const descriptor=Object.getOwnPropertyDescriptor(input,key);
        if(!descriptor||!("value" in descriptor)||!descriptor.enumerable)return fail();
        const value=descriptor.value;
        if(typeof value!=="string"&&typeof value!=="number"&&typeof value!=="boolean")return fail();
        data[key]=value;
      }
      return Object.freeze(data);
    };
    const live=()=>{
      const now=Date.now();
      if(channel.closed||aborted(membership)||!Number.isSafeInteger(now)||now<last||now>=expires){retire();fail();}
      last=now;
    };
    const transition=async<T>(operation:()=>Promise<T>):Promise<T>=>{
      live();if(busy)fail();busy=true;
      try{const value=await operation();live();return value;}
      catch{retire();return fail();}
      finally{busy=false;}
    };
    if(!unused())fail();
    this.#dedicated="file";
    this.#onDedicatedClose=detach;
    try{EventTarget.prototype.addEventListener.call(membership,"abort",retire,{once:true});live();}
    catch{retire();fail();}
    return Object.freeze({
      async send(body:FileBodyV4):Promise<PeerFrame>{
        return transition(async()=>{
          const captured=snapshot(body);
          const {envelopeFileBodyV4}=await import("./peer-file-wire-contract.js");
          live();
          return channel.#seal(envelopeFileBodyV4(captured,pair,channel.#role));
        });
      },
      async receive(frame:unknown):Promise<FileBodyV4>{
        return transition(async()=>{
          const captured=snapshot(frame);
          const {normalizeFileEnvelopeV4}=await import("./peer-file-wire-contract.js");
          live();
          const envelope=await channel.#open(captured,false,input=>normalizeFileEnvelopeV4(input,pair,other(channel.#role)));
          if(envelope.kind!=="file-v4")return fail();
          return envelope.body;
        });
      },
      close:retire,
    });
  }
  async #seal(packet: PeerPacket | SharingPacket | FileEnvelopeV4): Promise<PeerFrame> {
    const mode=packet.kind==="sharing"?"sharing":packet.kind==="file-v4"?"file":null;
    if (this.#dedicated !== mode) fail();
    const key = this.#sendKey;
    if (!key || this.#closed || this.#sendBusy || this.#sendSeq >= MAX_SEQUENCE) fail();
    this.#sendBusy = true;
    const seq = this.#sendSeq + 1;
    const payload = encoder.encode(JSON.stringify(packet));
    try {
      if (payload.length > MAX_CIPHERTEXT_BYTES) fail();
      const encrypted = new Uint8Array(await this.#crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonceFor(seq), additionalData: aad(this.#roomId, this.#role, seq), tagLength: 128 }, key, payload));
      if (this.#closed || !this.#sendKey) fail();
      const ciphertext = encode(encrypted.subarray(0, encrypted.length - 16));
      const tag = encode(encrypted.subarray(encrypted.length - 16));
      this.#sendSeq = seq;
      return { v: 1, roomId: this.#roomId, sender: this.#role, seq, ciphertext, tag };
    } catch {
      // Crypto failure may occur after a nonce was used; retire the keys instead
      // of risking reuse when the caller retries a legitimate message.
      if (payload.length <= MAX_CIPHERTEXT_BYTES) this.close();
      fail();
    } finally { payload.fill(0); this.#sendBusy = false; }
  }
  async open(input: unknown): Promise<{ kind: "message"; text: string }> {
    const packet = await this.#open(input, false);
    if (packet.kind !== "message") fail();
    return packet;
  }
  async openPacket(input: unknown): Promise<PeerPacket> { return this.#open(input, true); }
  async #open(input: unknown, allowControl: boolean): Promise<PeerPacket>;
  async #open(input: unknown, allowControl: false, validate: SharingValidator): Promise<SharingPacket>;
  async #open(input: unknown, allowControl: false, validate: FileValidator): Promise<FileEnvelopeV4>;
  async #open(input: unknown, allowControl: boolean, validate?: SharingValidator | FileValidator): Promise<PeerPacket | SharingPacket | FileEnvelopeV4> {
    if (Boolean(this.#dedicated) !== !!validate) fail();
    const key = this.#receiveKey;
    if (!key || this.#closed || this.#receiveBusy || !exact(input, ["v", "roomId", "sender", "seq", "ciphertext", "tag"]) ||
      input.v !== 1 || input.roomId !== this.#roomId || input.sender !== other(this.#role) ||
      typeof input.seq !== "number" || !Number.isSafeInteger(input.seq) ||
      input.seq !== this.#receiveSeq + 1 || input.seq > MAX_SEQUENCE) fail();
    this.#receiveBusy = true;
    // Snapshot sequence and wire bytes before yielding to prevent caller mutation.
    const seq = input.seq;
    let plaintext: Uint8Array | undefined;
    try {
      const ciphertext = decode(input.ciphertext, MAX_CIPHERTEXT_BYTES), tag = decode(input.tag, 16, 16);
      const data = new Uint8Array(ciphertext.length + tag.length);
      data.set(ciphertext); data.set(tag, ciphertext.length);
      plaintext = new Uint8Array(await this.#crypto.subtle.decrypt(
        { name: "AES-GCM", iv: nonceFor(seq), additionalData: aad(this.#roomId, other(this.#role), seq), tagLength: 128 }, key, data));
      if (this.#closed || !this.#receiveKey) fail();
      const payload: unknown = JSON.parse(decoder.decode(plaintext));
      if (validate) {
        const verified = validate(payload);
        // Canonical bytes reject duplicate keys, unknown fields and alternate encodings.
        const bytes = encoder.encode(JSON.stringify(verified));
        if (bytes.length !== plaintext.length || !bytes.every((b,i) => b === plaintext![i])) fail();
        this.#receiveSeq = seq;
        return verified;
      }
      if (exact(payload, ["kind", "text"]) && payload.kind === "message" && messageText(payload.text)) {
        this.#receiveSeq = seq;
        return { kind: "message", text: payload.text };
      }
      if (allowControl && exact(payload, ["kind", "operation"]) && payload.kind === "control" &&
        (payload.operation === "confirm" || payload.operation === "close")) {
        this.#receiveSeq = seq;
        return { kind: "control", operation: payload.operation };
      }
      return fail();
    } catch { return fail(); }
    finally { plaintext?.fill(0); this.#receiveBusy = false; }
  }
  get closed(): boolean { return this.#closed; }
  close(): void {
    this.#closed = true; this.#sendKey = undefined; this.#receiveKey = undefined;
    this.#onDedicatedClose?.(); this.#onDedicatedClose=undefined;
  }
}

export interface ExperimentalFileScope { readonly pair:string;readonly expires:number;readonly membership:AbortSignal; }
type FileValidator = (input: unknown) => FileEnvelopeV4;

// Experimental contract only. No relay, delivery, account identity or UI integration.
export interface SharingScope {
  readonly pair: string;
  readonly group: string;
  readonly member: string;
  readonly epoch: number;
  readonly expires: number;
  readonly membership: AbortSignal;
}
type SharingStep = "offer" | "accept" | "ready" | "request" | "owner-post" | "other-post";
type SharingPacket = Omit<SharingScope, "membership"> & {
  kind: "sharing"; v: 2 | 3; step: SharingStep; text?: string;
};
type SharingValidator = (input: unknown) => SharingPacket;
type SharingState = "new" | "offered" | "accepted" | "ready";

function sharingContract(role: PeerRole, pair: string, scope: SharingScope,
  seal: (packet: SharingPacket) => Promise<PeerFrame>,
  open: (frame: unknown, validate: SharingValidator) => Promise<SharingPacket>,
  closed: () => boolean, retire: () => void, trio: boolean) {
  const {group, member, epoch, expires, membership} = scope;
  const start = Date.now();
  if (!room(group) || group.length < 16 || !room(member) || !Number.isSafeInteger(epoch) ||
    epoch < 1 || !Number.isSafeInteger(expires) || expires <= start || expires > start + 300_000 ||
    !(membership instanceof AbortSignal) || membership.aborted) fail();
  let state: SharingState = "new", busy = false, last = start;
  const limits = {request: [] as number[], "owner-post": [] as number[], "other-post": [] as number[]};
  const revoke = () => {
    membership.removeEventListener("abort", revoke);
    retire();
  };
  membership.addEventListener("abort", revoke, {once:true});
  function live() {
    const now = Date.now();
    if (closed() || membership.aborted || now >= expires || now < last) {
      revoke();
      fail();
    }
    last = now;
  }
  function expected(sender: PeerRole, requested?: unknown): SharingStep {
    if (trio && sender === "owner" && state === "ready" && (requested === "owner-post" || requested === "other-post")) return requested;
    if (sender === "owner" && state === "new") return "offer";
    if (sender === "guest" && state === "offered") return "accept";
    if (sender === "owner" && state === "accepted") return "ready";
    if (sender === "guest" && state === "ready") return "request";
    return fail();
  }
  function packet(step: SharingStep, text?: unknown): SharingPacket {
    const base: SharingPacket = {kind:"sharing",v:trio ? 3 : 2,step,pair,group,member,epoch,expires};
    if (step === "offer" || step === "accept" || step === "ready") return base;
    const requests = limits[step];
    if (!messageText(text) || encoder.encode(text).length > 2048 ||
      decoder.decode(encoder.encode(text)) !== text) fail();
    while (requests.length && last - requests[0] >= 10_000) requests.shift();
    if (requests.length >= 5) fail();
    return {...base,text};
  }
  async function transition<T>(step: () => SharingStep, operation: () => Promise<T>) {
    live();
    if (busy) fail();
    busy = true;
    try {
      const result = await operation();
      live();
      const completed = step();
      if (completed === "request" || completed === "owner-post" || completed === "other-post") limits[completed].push(last);
      else state = completed === "offer" ? "offered" : completed === "accept" ? "accepted" : "ready";
      return result;
    } catch {
      revoke();
      return fail();
    } finally { busy = false; }
  }
  function send(step: SharingStep, consent: true, text?: string) {
    if (consent !== true || expected(role,step) !== step) fail();
    return transition(() => step, () => seal(packet(step,text)));
  }
  return Object.freeze({
    async offer(consent: true) { return send("offer",consent); },
    async accept(consent: true) { return send("accept",consent); },
    async confirm(consent: true) { return send("ready",consent); },
    async request(text: string, consent: true) { return send("request",consent,text); },
    async deliver(text: string, source: "owner" | "other", consent: true) {
      if (!trio || (source !== "owner" && source !== "other")) fail();
      return send(source === "owner" ? "owner-post" : "other-post", consent, text);
    },
    async receive(frame: unknown) {
      let step: SharingStep;
      return transition(() => step, async () => {
        const verified = await open(frame, input => {
          const content = exact(input,["kind","v","step","pair","group","member","epoch","expires","text"]);
          step = expected(other(role), content ? input.step : undefined);
          return packet(step, content ? input.text : undefined);
        });
        return Object.freeze(verified);
      });
    },
    revoke,
  });
}
