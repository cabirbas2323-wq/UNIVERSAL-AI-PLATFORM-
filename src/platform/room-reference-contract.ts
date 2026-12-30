/** Explicit user-entered metadata only, never content, network access or grants. */
import {types} from "node:util";
import {ValidationError} from "./models.js";
import {canonicalPublicReferenceUrl,canonicalReferenceTitle,canonicalReferenceDate,validReferenceId,
  ROOM_REFERENCE_LIMIT,GLOBAL_REFERENCE_LIMIT} from "./room-reference-shape.js";
export interface RoomReferenceInput {readonly title:string;readonly url:string}
export interface RoomReferenceLink extends RoomReferenceInput {
  readonly linkId:string;readonly roomId:string;readonly createdAt:string;
  /** No DNS, page content, public reachability or destination verified. */
  readonly verified:false;
}
export interface RoomReferenceList {readonly links:readonly RoomReferenceLink[]}
export interface RoomReferenceAddResult {readonly link:RoomReferenceLink;readonly created:boolean}
export interface RoomReferenceRemoveResult {readonly removed:boolean;readonly linkId:string}
function invalid():never{throw new ValidationError("Only a bounded public-intended HTTPS reference URL and title are allowed.")}
function invalidPersisted():never{throw new Error("Invalid room reference catalog metadata.")}
function fields(value:unknown,keys:readonly string[]):Record<string,unknown>|null{
  if(!value||typeof value!=="object"||types.isProxy(value)||Array.isArray(value)||
     ![Object.prototype,null].includes(Object.getPrototypeOf(value)))return null;
  const own=Reflect.ownKeys(value);
  if(own.length!==keys.length||own.some(k=>typeof k!=="string"||!keys.includes(k)))return null;
  const result:Record<string,unknown>=Object.create(null);
  for(const key of keys){
    const desc=Object.getOwnPropertyDescriptor(value,key);
    if(!desc||!Object.hasOwn(desc,"value")||!desc.enumerable)return null;
    result[key]=desc.value;
  }
  return result;
}
export function parseRoomReferenceInput(value:unknown):RoomReferenceInput{
  const data=fields(value,["title","url"]);
  if(!data)invalid();
  const title=canonicalReferenceTitle(data.title),url=canonicalPublicReferenceUrl(data.url);
  if(title===null||url===null)invalid();
  return {title,url};
}
export function roomReferenceId(value:unknown):string{
  if(!validReferenceId(value))throw new ValidationError("Invalid room reference link id.");
  return value;
}
export function validateRoomReferenceRecords(raw:unknown,roomIds:ReadonlySet<string>):RoomReferenceLink[]{
  if(types.isProxy(raw)||!Array.isArray(raw)||Object.getPrototypeOf(raw)!==Array.prototype||raw.length>GLOBAL_REFERENCE_LIMIT)invalidPersisted();
  const links:RoomReferenceLink[]=[],ids=new Set<string>(),urls=new Set<string>(),counts=new Map<string,number>();
  for(let i=0;i<raw.length;i++){
    const item=Object.getOwnPropertyDescriptor(raw,String(i));
    if(!item||!Object.hasOwn(item,"value"))invalidPersisted();
    const data=fields(item.value,["linkId","roomId","title","url","createdAt","verified"]);
    if(!data||!validReferenceId(data.linkId)||typeof data.roomId!=="string"||!data.roomId||
       data.roomId.length>128||data.roomId.trim()!==data.roomId||!roomIds.has(data.roomId)||
       typeof data.title!=="string"||canonicalReferenceTitle(data.title)!==data.title||
       typeof data.url!=="string"||canonicalPublicReferenceUrl(data.url)!==data.url||
       !canonicalReferenceDate(data.createdAt)||data.verified!==false)invalidPersisted();
    const count=(counts.get(data.roomId)??0)+1,key=JSON.stringify([data.roomId,data.url]);
    if(ids.has(data.linkId)||urls.has(key)||count>ROOM_REFERENCE_LIMIT)invalidPersisted();
    ids.add(data.linkId);urls.add(key);counts.set(data.roomId,count);
    links.push({linkId:data.linkId,roomId:data.roomId,title:data.title,url:data.url,createdAt:data.createdAt,verified:false});
  }
  return links;
}
