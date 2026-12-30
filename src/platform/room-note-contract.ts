/** Actor-private local room notes. No sharing, account credential or AI execution authority. */
import { types } from "node:util";
import { ValidationError } from "./models.js";
import { LOCAL_MEMBER_ID } from "./membership-contract.js";

export const ROOM_NOTE_TEXT_LIMIT = 4000;
export const ROOM_NOTE_PER_ROOM_LIMIT = 64;
export const ROOM_NOTE_PER_ACTOR_LIMIT = 100;
export const GLOBAL_ROOM_NOTE_LIMIT = 1000;

export interface RoomNote {
  readonly roomId: string;
  readonly text: string;
  readonly revision: number;
  readonly updatedAt: string | null;
}
/** Internal persistence only. Actor ownership must never enter the note API view. */
export interface RoomNoteRecord {
  readonly roomId: string;
  readonly actorId: string;
  readonly text: string;
  readonly revision: number;
  readonly updatedAt: string;
}
export interface RoomNoteUpdate {
  readonly expectedRevision: number;
  readonly text: string;
}
const UNSAFE = /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
function invalid(): never { throw new ValidationError("Invalid room note fields or revision."); }
function invalidPersisted(): never { throw new Error("Invalid private room note metadata."); }
function exactDataFields(value: unknown, fields: readonly string[]): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || types.isProxy(value) || Array.isArray(value) ||
      ![Object.prototype,null].includes(Object.getPrototypeOf(value))) return null;
  const keys=Reflect.ownKeys(value);
  if(keys.length!==fields.length || keys.some(key=>typeof key!=="string"||!fields.includes(key)))return null;
  const result:Record<string,unknown>=Object.create(null);
  for(const field of fields){
    const descriptor=Object.getOwnPropertyDescriptor(value,field);
    if(!descriptor||!Object.hasOwn(descriptor,"value")||!descriptor.enumerable)return null;
    result[field]=descriptor.value;
  }
  return result;
}
export function roomNoteRoomId(value: unknown): string {
  if(typeof value!=="string"||!value||value.length>128||value.trim()!==value||
      UNSAFE.test(value)||/[/\\]/.test(value)||value==="."||value==="..")throw new ValidationError("Invalid room note scope.");
  return value;
}
export function roomNoteActorId(value: unknown): string {
  if(typeof value!=="string"||!LOCAL_MEMBER_ID.test(value))throw new ValidationError("Invalid room note identity.");
  return value;
}
export function roomNoteKey(roomId: string, actorId: string): string { return JSON.stringify([roomId,actorId]); }
function noteText(raw: unknown): string {
  if(typeof raw!=="string"||raw.length>ROOM_NOTE_TEXT_LIMIT)invalid();
  const text=raw.replace(/\r\n/g,"\n");
  if(UNSAFE.test(text.replace(/[\n\t]/g,"")))invalid();
  return text;
}
function revision(value:unknown,min:number):value is number {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=min;
}
function isoTime(value:unknown):value is string{
  if(typeof value!=="string"||value.length!==24)return false;
  try{return new Date(value).toISOString()===value;}catch{return false;}
}
export function parseRoomNoteUpdate(raw:unknown):RoomNoteUpdate {
  const fields=exactDataFields(raw,["expectedRevision","text"]);
  if(!fields||!revision(fields.expectedRevision,0))invalid();
  return {expectedRevision:fields.expectedRevision,text:noteText(fields.text)};
}
export function projectRoomNote(roomId:string, record?:RoomNoteRecord):RoomNote {
  return record ? {roomId:record.roomId,text:record.text,revision:record.revision,updatedAt:record.updatedAt}
    : {roomId,text:"",revision:0,updatedAt:null};
}
export function validateRoomNoteRecords(raw:unknown, roomIds:ReadonlySet<string>):RoomNoteRecord[] {
  if(types.isProxy(raw)||!Array.isArray(raw)||Object.getPrototypeOf(raw)!==Array.prototype||raw.length>GLOBAL_ROOM_NOTE_LIMIT)invalidPersisted();
  const keys=new Set<string>(),rooms=new Map<string,number>(),actors=new Map<string,number>(),result:RoomNoteRecord[]=[];
  for(let i=0;i<raw.length;i++){
    const item=Object.getOwnPropertyDescriptor(raw,String(i));
    if(!item||!Object.hasOwn(item,"value"))invalidPersisted();
    const row=exactDataFields(item.value,["roomId","actorId","text","revision","updatedAt"]);
    if(!row||typeof row.roomId!=="string"||!roomIds.has(row.roomId)||typeof row.actorId!=="string"||
      typeof row.text!=="string"||!revision(row.revision,1)||!isoTime(row.updatedAt))invalidPersisted();
    try{if(roomNoteRoomId(row.roomId)!==row.roomId||roomNoteActorId(row.actorId)!==row.actorId||noteText(row.text)!==row.text)invalidPersisted();}
    catch{invalidPersisted();}
    const key=roomNoteKey(row.roomId,row.actorId),roomCount=(rooms.get(row.roomId)??0)+1,actorCount=(actors.get(row.actorId)??0)+1;
    if(keys.has(key)||roomCount>ROOM_NOTE_PER_ROOM_LIMIT||actorCount>ROOM_NOTE_PER_ACTOR_LIMIT)invalidPersisted();
    keys.add(key);rooms.set(row.roomId,roomCount);actors.set(row.actorId,actorCount);
    result.push({roomId:row.roomId,actorId:row.actorId,text:row.text,revision:row.revision,updatedAt:row.updatedAt});
  }
  return result;
}
