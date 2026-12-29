/** Browser-safe DTO validation for room-shared repository metadata.
 * Do not import the backend's Node-dependent persistence validator at runtime. */
import type { RoomRepositoryInput, RoomRepositoryKind, RoomRepositoryLink, RoomRepositoryList,
  RoomRepositoryAddResult, RoomRepositoryRemoveResult } from "../platform/room-repository-contract.js";
import { LocalRoomClientError } from "./local-room-errors.js";

const ROOM_LINK_LIMIT = 32;
const URL_PATTERN = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9_.-]{1,100})$/;
const LINK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LINK_FIELDS = ["linkId","roomId","url","kind","createdAt","verified"] as const;

function exactData(value:unknown,keys:readonly string[]):Record<string,unknown>|null {
  if(!value||typeof value!=="object")return null;
  try{
    if(Array.isArray(value))return null;
    const proto=Object.getPrototypeOf(value), own=Reflect.ownKeys(value);
    if((proto!==Object.prototype&&proto!==null)||own.length!==keys.length||
      own.some(key=>typeof key!=="string"||!keys.includes(key)))return null;
    const result:Record<string,unknown>=Object.create(null);
    for(const key of keys){
      const field=Object.getOwnPropertyDescriptor(value,key);
      if(!field||!Object.hasOwn(field,"value")||!field.enumerable)return null;
      result[key]=field.value;
    }
    return result;
  }catch{return null;}
}
function kind(value:unknown):value is RoomRepositoryKind {return value==="repo"||value==="fork";}
function canonicalUrl(raw:unknown):string|null {
  if(typeof raw!=="string"||raw.length>159)return null;
  const match=URL_PATTERN.exec(raw);
  if(!match||match[0]!==raw)return null;
  const [,owner,repo]=match;
  if(owner.includes("--")||repo==="."||repo===".."||/\.git$/i.test(repo))return null;
  return "https://github.com/"+owner.toLowerCase()+"/"+repo.toLowerCase();
}
export function repositoryInput(value:unknown):RoomRepositoryInput {
  const data=exactData(value,["url","kind"]);
  if(!data||!kind(data.kind))throw new LocalRoomClientError("input");
  const url=canonicalUrl(data.url);
  if(url===null)throw new LocalRoomClientError("input");
  return {url,kind:data.kind};
}
export function validRepositoryId(value:unknown):value is string {
  return typeof value==="string"&&value.length===36&&LINK_ID.test(value);
}
function canonicalDate(value:unknown):boolean {
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))return false;
  const date=new Date(value);
  return Number.isFinite(date.getTime())&&date.toISOString()===value;
}
function isRoomRepositoryLink(value:unknown,roomId:string):value is RoomRepositoryLink {
  const data=exactData(value,LINK_FIELDS);
  return !!data&&data.roomId===roomId&&validRepositoryId(data.linkId)&&
    typeof data.url==="string"&&canonicalUrl(data.url)===data.url&&
    kind(data.kind)&&canonicalDate(data.createdAt)&&data.verified===false;
}
export function isRoomRepositoryList(value:unknown,roomId:string):value is RoomRepositoryList {
  const data=exactData(value,["links"]);
  if(!data||!Array.isArray(data.links)||data.links.length>ROOM_LINK_LIMIT||
    !data.links.every(link=>isRoomRepositoryLink(link,roomId)))return false;
  return new Set(data.links.map(link=>link.linkId)).size===data.links.length&&
    new Set(data.links.map(link=>link.url)).size===data.links.length;
}
export function isRoomRepositoryAdd(value:unknown,roomId:string,input:RoomRepositoryInput,status:number):value is RoomRepositoryAddResult {
  const data=exactData(value,["link","created"]);
  return !!data&&typeof data.created==="boolean"&&status===(data.created?201:200)&&
    isRoomRepositoryLink(data.link,roomId)&&data.link.url===input.url&&data.link.kind===input.kind;
}
export function isRoomRepositoryRemove(value:unknown,linkId:string):value is RoomRepositoryRemoveResult {
  const data=exactData(value,["removed","linkId"]);
  return !!data&&typeof data.removed==="boolean"&&data.linkId===linkId;
}
export function projectRepositoryLink(link:RoomRepositoryLink):RoomRepositoryLink {
  return {linkId:link.linkId,roomId:link.roomId,url:link.url,kind:link.kind,createdAt:link.createdAt,verified:false};
}
export function sameRepositoryLink(a:RoomRepositoryLink,b:RoomRepositoryLink):boolean {
  return LINK_FIELDS.every(field=>a[field]===b[field]);
}

/** A bounded JSON wire envelope must not interpret ambiguous duplicate member
 * names last-key-wins. The native parser checks syntax; this linear scan
 * rejects duplicates after decoding string escapes and excessive nesting. */
export function parseRepositoryWire(text:string):unknown {
  if(text.length>32*1024)throw new Error("Invalid repository metadata response.");
  const value:unknown=JSON.parse(text);
  const levels:Array<Set<string>|null>=[];
  for(let i=0;i<text.length;i++){
    const char=text[i];
    if(char==="{")levels.push(new Set());
    else if(char==="[")levels.push(null);
    else if(char==="}"||char==="]")levels.pop();
    else if(char==='"'){
      const start=i;
      for(i++;i<text.length;i++){
        if(text[i]==="\\")i++;
        else if(text[i]==='"')break;
      }
      let next=i+1;
      while(next<text.length&&/[ \t\r\n]/.test(text[next]))next++;
      if(text[next]===":"){
        const keys=levels.at(-1),key:string=JSON.parse(text.slice(start,i+1));
        if(!keys||keys.has(key))throw new Error("Invalid repository metadata response.");
        keys.add(key);
      }
    }
    if(levels.length>8)throw new Error("Invalid repository metadata response.");
  }
  return value;
}
