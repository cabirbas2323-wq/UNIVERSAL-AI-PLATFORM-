/** Explicit human-managed, room-shared checklist metadata. No provider launch,
 * agent execution, handoff, credential, or P2P operation is implied. */
import { types } from "node:util";
import { ValidationError } from "./models.js";

export const ROOM_TASK_LIMIT = 100;
export const GLOBAL_ROOM_TASK_LIMIT = 5000;
export const ROOM_TASK_TITLE_LIMIT = 200;

export interface RoomTask {
  readonly taskId: string;
  readonly roomId: string;
  readonly title: string;
  readonly completed: boolean;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}
export interface RoomTaskList { readonly roomId: string; readonly tasks: readonly RoomTask[] }
export interface RoomTaskCreate { readonly title: string }
export interface RoomTaskUpdate {
  readonly expectedRevision: number;
  readonly title?: string;
  readonly completed?: boolean;
}
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UNSAFE_TEXT = /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
const ROW_FIELDS = ["taskId","roomId","title","completed","revision","createdAt","updatedAt"] as const;

function invalid(): never { throw new ValidationError("Invalid room task fields or revision."); }
function invalidPersisted(): never { throw new Error("Invalid room task catalog metadata."); }

/** Inspect data descriptors rather than invoking caller-controlled getters. */
function plainDataFields(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown>|null {
  if (!value || typeof value !== "object" || types.isProxy(value) || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return null;
  const keys=Reflect.ownKeys(value);
  if(keys.length<required.length || keys.length>required.length+optional.length ||
      keys.some(key=>typeof key!=="string" || !required.includes(key) && !optional.includes(key)) ||
      required.some(key=>!Object.hasOwn(value,key))) return null;
  const fields:Record<string,unknown>=Object.create(null);
  for(const key of keys as string[]) {
    const desc=Object.getOwnPropertyDescriptor(value,key);
    if(!desc || !Object.hasOwn(desc,"value") || !desc.enumerable)return null;
    fields[key]=desc.value;
  }
  return fields;
}

export function roomTaskTitle(value: unknown): string {
  if(typeof value!=="string"||value.length>ROOM_TASK_TITLE_LIMIT||UNSAFE_TEXT.test(value))invalid();
  const title=value.trim();
  if(!title)invalid();
  return title;
}
export function roomTaskRoomId(value: unknown): string {
  if(typeof value!=="string"||!value||value.length>128||value.trim()!==value||UNSAFE_TEXT.test(value))
    throw new ValidationError("Invalid room scope.");
  return value;
}
export function roomTaskId(value: unknown): string {
  if(typeof value!=="string"||value.length!==36||!UUID_V4.test(value))
    throw new ValidationError("Invalid room task id.");
  return value;
}
function validRevision(value: unknown): value is number {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=1;
}
export function parseRoomTaskCreate(raw: unknown): RoomTaskCreate {
  const fields=plainDataFields(raw,["title"]);
  if(!fields)invalid();
  return { title:roomTaskTitle(fields.title) };
}
export function parseRoomTaskUpdate(raw: unknown): RoomTaskUpdate {
  const fields=plainDataFields(raw,["expectedRevision"],["title","completed"]);
  if(!fields || !validRevision(fields.expectedRevision) ||
      !Object.hasOwn(fields,"title") && !Object.hasOwn(fields,"completed")) invalid();
  const hasTitle=Object.hasOwn(fields,"title"),hasCompleted=Object.hasOwn(fields,"completed");
  if(hasCompleted&&typeof fields.completed!=="boolean")invalid();
  return {expectedRevision:fields.expectedRevision,
    ...(hasTitle?{title:roomTaskTitle(fields.title)}:{}),
    ...(hasCompleted?{completed:fields.completed as boolean}:{})};
}
function isoTime(value: unknown): value is string {
  if(typeof value!=="string"||value.length!==24)return false;
  try { return new Date(value).toISOString()===value; }
  catch { return false; }
}

/** Validate and copy persisted/snapshot records before publishing state.
 * Scope, capacity, canonical data and IDs are checked independently of SQL constraints. */
export function validateRoomTaskRecords(raw: unknown, roomIds: ReadonlySet<string>): RoomTask[] {
  if(types.isProxy(raw)||!Array.isArray(raw)||Object.getPrototypeOf(raw)!==Array.prototype||
      raw.length>GLOBAL_ROOM_TASK_LIMIT)invalidPersisted();
  const ids=new Set<string>(),counts=new Map<string,number>(),tasks:RoomTask[]=[];
  for(let i=0;i<raw.length;i++){
    const item=Object.getOwnPropertyDescriptor(raw,String(i));
    if(!item||!Object.hasOwn(item,"value"))invalidPersisted();
    const fields=plainDataFields(item.value,ROW_FIELDS);
    if(!fields || typeof fields.taskId!=="string"||fields.taskId.length!==36||!UUID_V4.test(fields.taskId)||
       typeof fields.roomId!=="string"||!roomIds.has(fields.roomId)||typeof fields.title!=="string"||
       typeof fields.completed!=="boolean"||!validRevision(fields.revision)||
       !isoTime(fields.createdAt)||!isoTime(fields.updatedAt)||fields.updatedAt<fields.createdAt)invalidPersisted();
    try {
      if(roomTaskRoomId(fields.roomId)!==fields.roomId||roomTaskTitle(fields.title)!==fields.title)invalidPersisted();
    } catch {invalidPersisted();}
    const count=(counts.get(fields.roomId)??0)+1;
    if(ids.has(fields.taskId)||count>ROOM_TASK_LIMIT)invalidPersisted();
    ids.add(fields.taskId);counts.set(fields.roomId,count);
    tasks.push({taskId:fields.taskId,roomId:fields.roomId,title:fields.title,completed:fields.completed,
      revision:fields.revision,createdAt:fields.createdAt,updatedAt:fields.updatedAt});
  }
  return tasks;
}
