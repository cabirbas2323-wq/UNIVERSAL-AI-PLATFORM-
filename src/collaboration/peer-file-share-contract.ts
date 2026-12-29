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
function transferId(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9_-]{22}$/.test(value); }
function safeName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_NAME && value === value.normalize("NFC") &&
    value !== "." && value !== ".." && !/[\/\\:\u0000-\u001f\u007f]/u.test(value) && !value.startsWith(".");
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
    safeName(input.name) && typeof input.mediaType === "string" && MIME_TYPES.has(input.mediaType) &&
    Number.isSafeInteger(size) && (size as number) >= 1 && (size as number) <= MAX_FILE_BYTES &&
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
