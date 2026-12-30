import { parseRoomNoteUpdate, roomNoteRoomId, roomNoteActorId, type RoomNote, type RoomNoteUpdate } from "../platform/room-note-contract.js";
import { LocalRoomClientError } from "./local-room-errors.js";
import { localId, only } from "./local-room-validation.js";

function input<T>(parse:(value:unknown)=>T,value:unknown):T {
  try{return parse(value);}catch{throw new LocalRoomClientError("input");}
}
export const privateNotePath=(roomId:unknown):string=>"/api/rooms/"+localId(input(roomNoteRoomId,roomId))+"/note";
export const privateNoteActor=(actorId:unknown):string=>input(roomNoteActorId,actorId);
export const privateNoteInput=(value:unknown):RoomNoteUpdate=>input(parseRoomNoteUpdate,value);

function canonicalTime(value:unknown):value is string {
  if(typeof value!=="string"||value.length!==24)return false;
  try{return new Date(value).toISOString()===value;}catch{return false;}
}
export function isPrivateRoomNote(value:unknown,roomId:string):value is RoomNote {
  if(!only(value,"roomId","text","revision","updatedAt")||value.roomId!==roomId||typeof value.text!=="string")return false;
  try{
    const canonical=parseRoomNoteUpdate({expectedRevision:value.revision,text:value.text});
    if(canonical.text!==value.text)return false; // wire text must already have canonical LF
    return canonical.expectedRevision===0 ? value.text===""&&value.updatedAt===null : canonicalTime(value.updatedAt);
  }catch{return false;}
}
export function samePrivateRoomNote(a:RoomNote,b:RoomNote):boolean {
  return a.roomId===b.roomId&&a.text===b.text&&a.revision===b.revision&&a.updatedAt===b.updatedAt;
}
export function matchesPrivateRoomNoteEdit(record:RoomNote,previous:RoomNote,selected:RoomNoteUpdate):boolean {
  if(record.roomId!==previous.roomId||record.text!==selected.text)return false;
  if(selected.text===previous.text)return samePrivateRoomNote(record,previous);
  return record.revision===previous.revision+1&&record.updatedAt!==null&&
    (previous.updatedAt===null||record.updatedAt>=previous.updatedAt);
}
