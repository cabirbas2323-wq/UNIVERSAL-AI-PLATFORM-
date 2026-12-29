/** Explicit room-shared GitHub repository metadata only. This contract grants
 * no network access, filesystem access, credentials, or repository permissions. */
import { types } from "node:util";
import { ValidationError } from "./models.js";

export const ROOM_REPOSITORY_LIMIT = 32;
export const GLOBAL_REPOSITORY_LIMIT = 256;
export type RoomRepositoryKind = "repo" | "fork";
export interface RoomRepositoryInput { readonly url: string; readonly kind: RoomRepositoryKind }
export interface RoomRepositoryLink extends RoomRepositoryInput {
  readonly linkId: string;
  readonly roomId: string;
  readonly createdAt: string;
  /** Neither repository existence/authentication nor declared fork status is verified. */
  readonly verified: false;
}
export interface RoomRepositoryList { readonly links: readonly RoomRepositoryLink[] }
export interface RoomRepositoryAddResult { readonly link: RoomRepositoryLink; readonly created: boolean }
export interface RoomRepositoryRemoveResult { readonly removed: boolean; readonly linkId: string }

const GITHUB_URL = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9_.-]{1,100})$/;
const LINK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function invalid(): never { throw new ValidationError("Only a canonical HTTPS github.com/owner/repo URL and declared repo/fork kind are allowed."); }
function invalidPersisted(): never { throw new Error("Invalid room repository catalog metadata."); }

/** Reject instead of parsing/normalizing arbitrary URL syntax. Only ASCII
 * GitHub owner/repo names are accepted; canonical case is lower-case. */
export function canonicalRoomRepositoryUrl(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 159) invalid();
  const match=GITHUB_URL.exec(raw);
  if (!match || match[0] !== raw) invalid(); // JS $ may accept trailing newline
  const [,owner,repo]=match;
  if (owner.includes("--") || repo === "." || repo === ".." || /\.git$/i.test(repo)) invalid();
  return `https://github.com/${owner.toLowerCase()}/${repo.toLowerCase()}`;
}

function plainDataFields(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!value || typeof value!=="object" || types.isProxy(value) || Array.isArray(value) ||
      ![Object.prototype,null].includes(Object.getPrototypeOf(value))) return null;
  const own=Reflect.ownKeys(value);
  if (own.length!==keys.length || own.some(key=>typeof key!=="string" || !keys.includes(key))) return null;
  const result:Record<string,unknown>=Object.create(null);
  for (const key of keys) {
    const desc=Object.getOwnPropertyDescriptor(value,key);
    if (!desc || !Object.hasOwn(desc,"value") || !desc.enumerable) return null;
    result[key]=desc.value;
  }
  return result;
}

export function parseRoomRepositoryInput(raw: unknown): RoomRepositoryInput {
  const fields=plainDataFields(raw,["url","kind"]);
  if (!fields || (fields.kind!=="repo" && fields.kind!=="fork")) invalid();
  return {url:canonicalRoomRepositoryUrl(fields.url),kind:fields.kind};
}

export function roomRepositoryLinkId(value: unknown): string {
  if (typeof value!=="string" || value.length!==36 || !LINK_ID.test(value)) throw new ValidationError("Invalid repository link id.");
  return value;
}

/** Bounded persisted and in-memory snapshot validation. Rebuild exact copies
 * before publishing any state; no persisted raw fields are projected on error. */
export function validateRoomRepositoryRecords(raw: unknown, roomIds: ReadonlySet<string>): RoomRepositoryLink[] {
  if (types.isProxy(raw) || !Array.isArray(raw) || Object.getPrototypeOf(raw)!==Array.prototype || raw.length>GLOBAL_REPOSITORY_LIMIT) invalidPersisted();
  const ids=new Set<string>(),urls=new Set<string>(),counts=new Map<string,number>();
  const links:RoomRepositoryLink[]=[];
  for(let index=0;index<raw.length;index++) {
    const item=Object.getOwnPropertyDescriptor(raw,String(index));
    if(!item||!Object.hasOwn(item,"value"))invalidPersisted();
    const fields=plainDataFields(item.value,["linkId","roomId","url","kind","createdAt","verified"]);
    if (!fields || typeof fields.linkId!=="string" || fields.linkId.length!==36 || !LINK_ID.test(fields.linkId) ||
        typeof fields.roomId!=="string" || !fields.roomId || fields.roomId.length>128 || fields.roomId.trim()!==fields.roomId || !roomIds.has(fields.roomId) ||
        (fields.kind!=="repo" && fields.kind!=="fork") || fields.verified!==false ||
        typeof fields.createdAt!=="string" || fields.createdAt.length!==24 ||
        typeof fields.url!=="string") invalidPersisted();
    try {
      if (canonicalRoomRepositoryUrl(fields.url)!==fields.url || new Date(fields.createdAt).toISOString()!==fields.createdAt) invalidPersisted();
    } catch { invalidPersisted(); }
    const key=JSON.stringify([fields.roomId,fields.url]),count=(counts.get(fields.roomId)??0)+1;
    if (ids.has(fields.linkId)||urls.has(key)||count>ROOM_REPOSITORY_LIMIT) invalidPersisted();
    ids.add(fields.linkId);urls.add(key);counts.set(fields.roomId,count);
    links.push({linkId:fields.linkId,roomId:fields.roomId,url:fields.url,kind:fields.kind,createdAt:fields.createdAt,verified:false});
  }
  return links;
}
