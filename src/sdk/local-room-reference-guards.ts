import {types} from "node:util";
import {canonicalPublicReferenceUrl,canonicalReferenceTitle,canonicalReferenceDate,validReferenceId,
  ROOM_REFERENCE_LIMIT} from "../platform/room-reference-shape.js";
import type {RoomReferenceInput,RoomReferenceLink,RoomReferenceList,RoomReferenceAddResult,
  RoomReferenceRemoveResult} from "../platform/room-reference-contract.js";
import {LocalRoomClientError} from "./local-room-errors.js";
import {parseStrictJson} from "../mcp-host/strict-json.js";
const FIELDS=["linkId","roomId","title","url","createdAt","verified"] as const;
function exact(value:unknown,keys:readonly string[]):Record<string,unknown>|null{
  if(!value||typeof value!=="object"||types.isProxy(value)||Array.isArray(value)||
     ![Object.prototype,null].includes(Object.getPrototypeOf(value)))return null;
  const own=Reflect.ownKeys(value);
  if(own.length!==keys.length||own.some(k=>typeof k!=="string"||!keys.includes(k)))return null;
  const data:Record<string,unknown>=Object.create(null);
  for(const key of keys){
    const prop=Object.getOwnPropertyDescriptor(value,key);
    if(!prop||!Object.hasOwn(prop,"value")||!prop.enumerable)return null;
    data[key]=prop.value;
  }
  return data;
}
export function referenceInput(value:unknown):RoomReferenceInput{
  const data=exact(value,["title","url"]);
  if(!data)throw new LocalRoomClientError("input");
  const title=canonicalReferenceTitle(data.title),url=canonicalPublicReferenceUrl(data.url);
  if(title===null||url===null)throw new LocalRoomClientError("input");
  return {title,url};
}
function isLink(value:unknown,roomId:string):value is RoomReferenceLink{
  const data=exact(value,FIELDS);
  return !!data&&data.roomId===roomId&&validReferenceId(data.linkId)&&data.verified===false&&
    typeof data.title==="string"&&canonicalReferenceTitle(data.title)===data.title&&
    typeof data.url==="string"&&canonicalPublicReferenceUrl(data.url)===data.url&&canonicalReferenceDate(data.createdAt);
}
export function isReferenceList(value:unknown,roomId:string):value is RoomReferenceList{
  const data=exact(value,["links"]);
  return !!data&&Array.isArray(data.links)&&data.links.length<=ROOM_REFERENCE_LIMIT&&
    data.links.every(link=>isLink(link,roomId))&&new Set(data.links.map(link=>link.linkId)).size===data.links.length&&
    new Set(data.links.map(link=>link.url)).size===data.links.length;
}
export function isReferenceAdd(value:unknown,roomId:string,input:RoomReferenceInput,status:number):value is RoomReferenceAddResult{
  const data=exact(value,["link","created"]);
  return !!data&&typeof data.created==="boolean"&&status===(data.created?201:200)&&isLink(data.link,roomId)&&
    data.link.title===input.title&&data.link.url===input.url;
}
export function isReferenceRemove(value:unknown,linkId:string):value is RoomReferenceRemoveResult{
  const data=exact(value,["linkId","removed"]);return !!data&&data.linkId===linkId&&typeof data.removed==="boolean";
}
export function sameReferenceLink(a:RoomReferenceLink,b:RoomReferenceLink):boolean{return FIELDS.every(field=>a[field]===b[field]);}
export function projectReferenceLink(link:RoomReferenceLink):RoomReferenceLink{
  return {linkId:link.linkId,roomId:link.roomId,title:link.title,url:link.url,createdAt:link.createdAt,verified:false};
}
export function parseReferenceWire(text:string):unknown{
  if(text.length>128*1024||new TextEncoder().encode(text).length>128*1024)throw new Error("Invalid reference response.");
  return parseStrictJson(text);
}
