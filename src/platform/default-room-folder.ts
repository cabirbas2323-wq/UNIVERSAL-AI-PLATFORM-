import { createHash } from "node:crypto";
import fs, { type BigIntStats } from "node:fs";
import path from "node:path";

/** Same deterministic directory name as the existing fresh/default ACP launch. */
export function defaultRoomDirectoryName(roomId: string): string {
  return "room-" + createHash("sha256").update(roomId).digest("hex").slice(0,24);
}
export type DefaultRoomFolderStatus = "directory_present" | "directory_missing" | "unverified";
export interface DefaultRoomFolderHint {
  readonly roomId: string;
  readonly relativeDirectory: string;
  readonly status: DefaultRoomFolderStatus;
  readonly absolutePath: string | null;
}
const MAX_PATH = 4096;
const MAX_COMPONENTS = 128;
const forbidden = /[\p{Cc}\p{Cf}\p{Cs}]/u;
function canonicalComponents(root: string): string[] | null {
  if (!root || root.length > MAX_PATH || forbidden.test(root) || !path.isAbsolute(root) ||
      root !== path.resolve(root)) return null;
  const parsed = path.parse(root);
  if (process.platform === "win32") {
    // Ordinary drive-absolute paths only: no UNC, device, alternate data streams,
    // trailing-dot/space aliases or reserved Win32 device component names.
    if (!/^[A-Za-z]:\\$/.test(parsed.root)) return null;
  } else if (parsed.root !== "/" || root.includes("\\") || root.includes(":") ||
      /^(?:\/dev|\/proc|\/sys)(?:\/|$)/.test(root)) return null;
  const parts = root.slice(parsed.root.length).split(path.sep);
  if (parts.length < 1 || parts.length > MAX_COMPONENTS || parts.some(part=>!part ||
      Buffer.byteLength(part,"utf8")>255 || part==="." || part===".." ||
      (process.platform==="win32" && (/[<>:"/\\|?*]|[ .]$/.test(part) || /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\..*)?$/i.test(part))))) return null;
  return parts;
}
function checkedDir(name: string): BigIntStats {
  const info=fs.lstatSync(name,{bigint:true});
  if (!info.isDirectory() || info.isSymbolicLink() || info.ino===0n) throw Error("unverified");
  return info;
}
function same(a:BigIntStats,b:BigIntStats):boolean{
  return a.dev===b.dev && a.ino===b.ino && a.mode===b.mode;
}
function rootSnapshot(root:string,parts:string[]):Map<string,BigIntStats>{
  const entries=new Map<string,BigIntStats>();
  let dir=path.parse(root).root;
  entries.set(dir,checkedDir(dir));
  for(const part of parts){dir=path.join(dir,part);entries.set(dir,checkedDir(dir));}
  if(fs.realpathSync.native(root)!==root)throw Error("unverified");
  return entries;
}
function unchanged(before:Map<string,BigIntStats>,after:Map<string,BigIntStats>):boolean{
  return before.size===after.size&&[...before].every(([key,info])=>{
    const current=after.get(key);return current!==undefined&&same(info,current);
  });
}
function childSnapshot(target:string):BigIntStats|null{
  let first:BigIntStats;
  try{first=checkedDir(target);}
  catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return null;throw error;}
  // Do not follow an existing link/junction to another directory.
  if(fs.realpathSync.native(target)!==target)throw Error("unverified");
  return first;
}

/** Synchronous bounded metadata-only hint. Never opens files, enumerates,
 * creates directories, invokes Git or grants access. Not an OS sandbox or
 * proof of the runtime cwd; filesystem can change immediately after return. */
export function inspectDefaultRoomFolder(configuredRoot: string, roomId: string): DefaultRoomFolderHint {
  const relativeDirectory=defaultRoomDirectoryName(roomId);
  const withheld:DefaultRoomFolderHint={roomId,relativeDirectory,status:"unverified",absolutePath:null};
  try{
    const parts=canonicalComponents(configuredRoot);
    if(!parts)return withheld;
    const expected=path.join(configuredRoot,relativeDirectory);
    if(expected.length>MAX_PATH||path.dirname(expected)!==configuredRoot)return withheld;
    const before=rootSnapshot(configuredRoot,parts),child=childSnapshot(expected);
    const childAfter=childSnapshot(expected),after=rootSnapshot(configuredRoot,parts);
    if(!unchanged(before,after)||(child===null)!==(childAfter===null)||
       (child&&childAfter&&(!same(child,childAfter)||child.dev!==before.get(configuredRoot)!.dev)))return withheld;
    return {roomId,relativeDirectory,status:child?"directory_present":"directory_missing",absolutePath:expected};
  }catch{return withheld;}
}
