/** Experimental single-transfer receive-only assembly. No transport, UI,
 * filesystem, provider/account access or automatic download. The trusted
 * caller must bind this instance to one authenticated encrypted peer pair,
 * an accepted v4 capability and one local user's explicit file consent.
 */
import {
  FILE_CHUNK_BYTES, MAX_FILE_BYTES, MAX_FILE_CHUNKS,
  isFileOfferV4, isFileChunkV4, type FileOfferV4,
} from "./peer-file-share-contract.js";

export type FileReceiverStateV4 = "idle" | "receiving" | "verifying" | "verified" | "taken" |
  "rejected" | "failed" | "aborted" | "revoked" | "closed";

const OFFER_KEYS = ["kind", "v", "transferId", "name", "mediaType", "size", "chunkBytes", "chunks", "sha256"] as const;
const CHUNK_KEYS = ["kind", "v", "transferId", "index", "data"] as const;

/** Make a bounded, accessor-free snapshot before calling the existing wire
 * validators. A normal caller passes already decoded JSON, never executable
 * object proxies. No packet object is retained across calls. */
function snapshot(input: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  try {
    if (typeof input !== "object" || input === null || Array.isArray(input)) return;
    const proto = Object.getPrototypeOf(input);
    if (proto !== Object.prototype && proto !== null) return;
    const own = Reflect.ownKeys(input);
    if (own.length !== keys.length || own.some(key => typeof key !== "string" || !keys.includes(key))) return;
    const copy: Record<string, unknown> = Object.create(null);
    for (const key of keys) {
      const desc = Object.getOwnPropertyDescriptor(input, key);
      if (!desc || !("value" in desc) || desc.enumerable !== true) return;
      copy[key] = desc.value;
    }
    return copy;
  } catch { return undefined; }
}

/** 16 bytes encode to 22 unpadded base64url chars; no nonzero padding bits. */
function canonicalId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-]{21}[AQgw]$/.test(id);
}

function error(): never { throw new Error("Experimental file receive state or packet invalid."); }

/** A single use instance. Rejected/failed/aborted/revoked/closed transfers
 * cannot restart. Call close on disconnect and revoke on consent withdrawal.
 * There is intentionally no automatic timeout, transfer registry or transport.
 * A future integration must bound concurrent instances and idle lifetime.
 */
export class ExperimentalFileReceiverV4 {
  #state: FileReceiverStateV4 = "idle";
  #offer: Readonly<FileOfferV4> | undefined;
  #bytes: Uint8Array<ArrayBuffer> | undefined;
  #nextIndex = 0;

  get state(): FileReceiverStateV4 { return this.#state; }
  /** Metadata-only progress; no partial bytes are ever exposed. */
  get receivedChunks(): number { return this.#nextIndex; }
  get allocatedBytes(): number { return this.#bytes?.byteLength ?? 0; }

  #clear(state: FileReceiverStateV4): void {
    // Best effort only: browser/JS engine copies, strings and internal Web
    // Crypto copies are not under our control.
    this.#bytes?.fill(0);
    this.#bytes = undefined;
    this.#offer = undefined;
    this.#nextIndex = 0;
    this.#state = state;
  }

  #fail(): never {
    if (["idle", "receiving", "verifying", "verified"].includes(this.#state)) this.#clear("failed");
    return error();
  }

  /** Only a local explicit true accepts and allocates one validated offer.
   * False is a terminal refusal, and no offer data is touched in that case. */
  accept(input: unknown, consent: boolean): boolean {
    if (this.#state !== "idle" || typeof consent !== "boolean") return this.#fail();
    if (!consent) { this.#clear("rejected"); return false; }
    const candidate = snapshot(input, OFFER_KEYS);
    if (this.#state !== "idle" || !isFileOfferV4(candidate) || !canonicalId(candidate.transferId) ||
        candidate.size > MAX_FILE_BYTES || candidate.chunks > MAX_FILE_CHUNKS) return this.#fail();
    // Actual digest must use the browser/Node's native SubtleCrypto; no
    // digest-provider injection or fallback algorithm is exposed.
    if (!globalThis.crypto?.subtle || typeof globalThis.crypto.subtle.digest !== "function") return this.#fail();
    try {
      this.#bytes = new Uint8Array(candidate.size);
      this.#offer = Object.freeze(candidate);
      this.#state = "receiving";
      return true;
    } catch { return this.#fail(); }
  }

  /** Accept exactly the next chunk. A replay, gap, wrong transfer, shape,
   * length or data encoding irreversibly discards the entire assembly. */
  receive(input: unknown): void {
    const offer = this.#offer, bytes = this.#bytes, index = this.#nextIndex;
    if (this.#state !== "receiving" || !offer || !bytes || index >= offer.chunks) return this.#fail();
    const packet = snapshot(input, CHUNK_KEYS);
    if (this.#state !== "receiving" || this.#offer !== offer || this.#bytes !== bytes ||
        this.#nextIndex !== index || !isFileChunkV4(packet, offer, index)) return this.#fail();
    // Contract validates exact canonical base64url before decode; the
    // temporary string is bounded by 12,000 bytes and is not retained.
    try {
      const text = atob(packet.data.replace(/-/g, "+").replace(/_/g, "/"));
      const offset = index * FILE_CHUNK_BYTES;
      const expected = Math.min(FILE_CHUNK_BYTES, offer.size - offset);
      if (text.length !== expected || offset + expected > bytes.length) return this.#fail();
      for (let i = 0; i < expected; i++) bytes[offset + i] = text.charCodeAt(i);
      this.#nextIndex++;
    } catch { return this.#fail(); }
  }

  /** Caller explicitly requests completion for the accepted transfer. No
   * bytes are returned, including when digest matches. Late completion after
   * abort/revoke/close or any invalid operation can never restore state. */
  async finish(transferId: string): Promise<void> {
    const offer = this.#offer, bytes = this.#bytes;
    if (this.#state !== "receiving" || !offer || !bytes || transferId !== offer.transferId ||
        this.#nextIndex !== offer.chunks) return this.#fail();
    this.#state = "verifying";
    let digest: Uint8Array | undefined;
    try {
      digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
      if (this.#state !== "verifying" || this.#offer !== offer || this.#bytes !== bytes) return this.#fail();
      const hex = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
      if (hex !== offer.sha256) return this.#fail();
      this.#state = "verified";
    } catch { return this.#fail(); }
    finally { digest?.fill(0); }
  }

  /** Explicit, one-time ownership transfer of verified bytes to the trusted
   * caller. This is not a download/write/preview API. The receiver no longer
   * retains the array and cannot revoke the caller's returned copy. */
  take(transferId: string): Uint8Array<ArrayBuffer> {
    const offer = this.#offer, bytes = this.#bytes;
    if (this.#state !== "verified" || !offer || !bytes || transferId !== offer.transferId) return this.#fail();
    this.#bytes = undefined;
    this.#clear("taken");
    return bytes;
  }

  abort(): void { this.#clear("aborted"); }
  revoke(): void { this.#clear("revoked"); }
  close(): void { this.#clear("closed"); }
}
