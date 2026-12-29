/** Experimental in-memory sender contract. Not wired to UI, RTC, signaling,
 * filesystem or downloads. Scope a single instance to one authenticated pair
 * and supply the pair's accepted capability and revocation signal locally. */
import {
  FILE_CHUNK_BYTES, FILE_TRANSFER_PROTOCOL_VERSION, MAX_FILE_BYTES,
  isFileOfferV4, isFileChunkV4, type FileOfferV4, type FileChunkV4,
} from "./peer-file-share-contract.js";

export type FileSenderState = "idle" | "hashing" | "offered" | "accepted" |
  "awaiting-ack" | "awaiting-verification" | "digest-acknowledged" | "rejected" | "failed" | "closed";
function encoded(bytes: Uint8Array): string {
  // The largest encoded chunk is 12,000 input bytes; no unbounded spread.
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
function digestHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("");
}
export class ExperimentalFileSenderV4 {
  readonly #capability: Readonly<{ ready: boolean }>;
  readonly #membership: AbortSignal;
  readonly #onAbort: () => void;
  #state: FileSenderState = "idle";
  #bytes: Uint8Array<ArrayBuffer> | null = null;
  #offer: FileOfferV4 | null = null;
  #index = 0;
  constructor(capability: Readonly<{ ready: boolean }>, membership: AbortSignal) {
    this.#capability = capability; this.#membership = membership;
    this.#onAbort = () => this.close();
    if (membership.aborted) this.close();
    else membership.addEventListener("abort", this.#onAbort, { once: true });
  }
  get state(): FileSenderState { return this.#state; }
  #wipe(): void {
    this.#bytes?.fill(0); this.#bytes = null; this.#offer = null; this.#index = 0;
  }
  #end(state: FileSenderState): void {
    this.#wipe(); this.#state = state;
    this.#membership.removeEventListener("abort", this.#onAbort);
  }
  #fail(): never {
    if (!["closed","failed","rejected","digest-acknowledged"].includes(this.#state)) this.#end("failed");
    throw new Error("File sender transition rejected.");
  }
  #live(expected: FileSenderState): void {
    if (this.#membership.aborted || this.#capability.ready !== true) {
      this.close(); throw new Error("File sender authorization unavailable.");
    }
    if (this.#state !== expected) {
      // Terminal states are never revived or converted back into active ones.
      if (["closed", "failed", "rejected", "digest-acknowledged"].includes(this.#state))
        throw new Error("File sender unavailable.");
      this.#fail();
    }
  }
  /** Bytes are already provided by an explicit local selection, not a path. */
  async prepare(input: Readonly<{ bytes: Uint8Array; name: string; mediaType: string }>, consent: boolean): Promise<FileOfferV4> {
    this.#live("idle");
    if (consent !== true) this.#fail();
    // Local selection is plain data, not executable object accessors. Read
    // each own descriptor once, then fence reentrant close before allocation.
    let selected: Record<string,unknown>;
    try {
      const proto=Object.getPrototypeOf(input),keys=Reflect.ownKeys(input);
      if((proto!==Object.prototype&&proto!==null)||keys.length!==3||
        keys.some(key=>typeof key!=="string"||!["bytes","name","mediaType"].includes(key)))return this.#fail();
      selected=Object.create(null);
      for(const key of ["bytes","name","mediaType"]){
        const descriptor=Object.getOwnPropertyDescriptor(input,key);
        if(!descriptor||!("value" in descriptor)||!descriptor.enumerable)return this.#fail();
        selected[key]=descriptor.value;
      }
    } catch { return this.#fail(); }
    this.#live("idle");
    const source=selected.bytes;
    if(!ArrayBuffer.isView(source)||!(source instanceof Uint8Array)||
      Object.getPrototypeOf(source)!==Uint8Array.prototype) return this.#fail();
    const typedArrayPrototype=Object.getPrototypeOf(Uint8Array.prototype);
    const size=Object.getOwnPropertyDescriptor(typedArrayPrototype,"byteLength")!.get!.call(source) as number;
    const buffer=Object.getOwnPropertyDescriptor(typedArrayPrototype,"buffer")!.get!.call(source);
    if(!(buffer instanceof ArrayBuffer)||size<1||size>MAX_FILE_BYTES||
      typeof selected.name!=="string"||typeof selected.mediaType!=="string")return this.#fail();
    const transferId = encoded(crypto.getRandomValues(new Uint8Array(16)));
    const metadata: FileOfferV4 = {
      kind: "file-offer", v: FILE_TRANSFER_PROTOCOL_VERSION, transferId, name: selected.name,
      mediaType: selected.mediaType, size, chunkBytes: FILE_CHUNK_BYTES, chunks: Math.ceil(size / FILE_CHUNK_BYTES),
      sha256: "0".repeat(64),
    };
    if (!isFileOfferV4(metadata)) this.#fail();
    this.#live("idle");
    try {
      this.#state = "hashing";
      this.#bytes = new Uint8Array(size); Uint8Array.prototype.set.call(this.#bytes,source);
      this.#live("hashing");
      const sha256 = digestHex(await crypto.subtle.digest("SHA-256", this.#bytes));
      this.#live("hashing");
      this.#offer = Object.freeze({ ...metadata, sha256 });
      this.#state = "offered";
      return this.#offer;
    } catch {
      if (this.#state !== "closed") this.#end("failed");
      throw new Error("File offer unavailable.");
    }
  }
  /** The transport must call this only for an authenticated receiver response. */
  accept(transferId: string, consent: boolean): void {
    this.#live("offered");
    if (this.#offer?.transferId !== transferId || typeof consent !== "boolean") this.#fail();
    if (!consent) { this.#end("rejected"); return; }
    this.#state = "accepted";
  }
  /** Exactly one outstanding chunk. The caller must not send bytes before opt-in. */
  nextChunk(): FileChunkV4 {
    this.#live("accepted");
    const offer = this.#offer!, bytes = this.#bytes!;
    const start = this.#index * FILE_CHUNK_BYTES;
    const chunk = Object.freeze({ kind: "file-chunk" as const, v: FILE_TRANSFER_PROTOCOL_VERSION,
      transferId: offer.transferId, index: this.#index,
      data: encoded(bytes.subarray(start, Math.min(start + FILE_CHUNK_BYTES, bytes.length))) });
    if (!isFileChunkV4(chunk, offer, this.#index)) this.#fail();
    this.#state = "awaiting-ack";
    return chunk;
  }
  /** A chunk ACK alone never proves that the receiver verified the file hash. */
  acknowledge(transferId: string, index: number): void {
    this.#live("awaiting-ack");
    const offer = this.#offer!;
    if (transferId !== offer.transferId || index !== this.#index) this.#fail();
    this.#index++;
    if (this.#index === offer.chunks) {
      this.#bytes?.fill(0); this.#bytes = null; this.#state = "awaiting-verification";
    } else this.#state = "accepted";
  }
  /** Must be an authenticated receiver digest result; not a download confirmation. */
  confirmDigest(transferId: string, sha256: string): void {
    this.#live("awaiting-verification");
    if (this.#offer?.transferId !== transferId || this.#offer.sha256 !== sha256) this.#fail();
    this.#end("digest-acknowledged");
  }
  close(): void {
    if (["closed", "failed", "rejected", "digest-acknowledged"].includes(this.#state)) return;
    this.#end("closed");
  }
}
