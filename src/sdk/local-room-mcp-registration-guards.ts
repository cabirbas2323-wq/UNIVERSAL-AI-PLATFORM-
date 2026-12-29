/** Registration starts a real local subprocess. Keep caller input snapshots and
 * exact wire/readback checks separate from the projected application receipt. */
import { types as utilTypes } from "node:util";
import { isAbsolute, join, normalize, sep, posix, win32 } from "node:path";
import { LocalRoomClientError } from "./local-room-errors.js";
import { choices, integer, only } from "./local-room-validation.js";

const BLOCKED_ENV_KEYS = new Set(["NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES"]);
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const INPUT_FIELDS = ["confirmLocalProcessStart", "name", "command", "args", "workingDirectory", "envKeys"];
const PUBLIC_FIELDS = ["serverId", "roomId", "name", "state", "protocolVersion", "toolCount", "catalogStale", "createdAt"];
const PRIVATE_FIELDS = ["command", "args", "workingDirectory", "envKeys", "serverInfo"];
const nativeAbsolute = (value: string) => isAbsolute(value) && !/^[\\/]{2}/.test(value) &&
  (process.platform !== "win32" || /^[A-Za-z]:[\\/]/.test(value)) && !value.split(/[\\/]/).includes("..");
const noControlText = (value: unknown, max: number, empty = false): value is string =>
  typeof value === "string" && (empty || value.length > 0) && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const canonicalText = (value: unknown, max: number): value is string => noControlText(value,max) && value.trim() === value;
const exactId = (value: unknown): value is string => typeof value === "string" && /^mcp_[a-f0-9]{32}$/.test(value);
const envKey = (value: string) => /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value) && !BLOCKED_ENV_KEYS.has(value.toUpperCase());
const timestamp = (value: unknown): value is string => typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

export interface RegistrationInputSnapshot {
  name: string;
  command: string;
  args: string[];
  workingDirectory?: string;
  envKeys: string[];
}

function snapshotArray(value: unknown, limit: number, textLimit: number): string[] | undefined {
  if (utilTypes.isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > limit) return undefined;
  if (Reflect.ownKeys(value).length !== value.length + 1) return undefined;
  const result: string[] = [];
  for(let i=0;i<value.length;i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value,String(i));
    if (!descriptor || !Object.hasOwn(descriptor,"value") || !descriptor.enumerable || !noControlText(descriptor.value,textLimit,true)) return undefined;
    result.push(descriptor.value);
  }
  return result;
}

export function registrationInput(input: unknown): RegistrationInputSnapshot {
  const invalid = () => new LocalRoomClientError("input");
  // Read no getters or caller-defined serializers and copy before the first await.
  if (!input || typeof input !== "object" || utilTypes.isProxy(input)) throw invalid();
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) throw invalid();
  const fields: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== "string" || !INPUT_FIELDS.includes(key)) throw invalid();
    const descriptor = Object.getOwnPropertyDescriptor(input,key);
    if (!descriptor || !Object.hasOwn(descriptor,"value") || !descriptor.enumerable) throw invalid();
    fields[key] = descriptor.value;
  }
  if (fields.confirmLocalProcessStart !== true || !canonicalText(fields.name,80) || !canonicalText(fields.command,400) ||
      !nativeAbsolute(fields.command) || /\.(?:cmd|bat)$/i.test(fields.command)) throw invalid();
  const args = fields.args === undefined ? [] : snapshotArray(fields.args,64,4096);
  const envKeys = fields.envKeys === undefined ? [] : snapshotArray(fields.envKeys,32,128);
  if (!args || Buffer.byteLength(JSON.stringify(args)) > 16_000 || !envKeys || !envKeys.every(envKey) ||
      new Set(envKeys.map(key=>key.toUpperCase())).size !== envKeys.length) throw invalid();
  const workingDirectory = fields.workingDirectory;
  if(workingDirectory !== undefined && (!canonicalText(workingDirectory,512) || posix.isAbsolute(workingDirectory) ||
      win32.isAbsolute(workingDirectory) || /^[a-z]:/i.test(workingDirectory) || workingDirectory.split(/[\\/]/).includes(".."))) throw invalid();
  return {name:fields.name,command:fields.command,args,envKeys,...(workingDirectory===undefined?{}:{workingDirectory})};
}

export interface WireRegistrationRecord {
  serverId: string; roomId: string; name: string; state: string; protocolVersion?: string;
  toolCount: number; catalogStale?: true; createdAt: string;
  command?: string; args?: string[]; workingDirectory?: string; envKeys?: string[];
  serverInfo?: {name:string;version:string};
}

function wireRegistrationRecord(value: unknown, roomId: string): value is WireRegistrationRecord {
  if(!only(value,...PUBLIC_FIELDS,...PRIVATE_FIELDS) || !exactId(value.serverId) || value.roomId!==roomId ||
      !canonicalText(value.name,80) || !choices(value.state,["connecting","connected","failed","stopped"]) ||
      !integer(value.toolCount,0,200) || !timestamp(value.createdAt) ||
      (value.protocolVersion!==undefined && !choices(value.protocolVersion,PROTOCOLS)) ||
      (value.state==="connected" && value.protocolVersion===undefined) ||
      (value.catalogStale!==undefined && value.catalogStale!==true)) return false;
  if(!PRIVATE_FIELDS.some(key=>Object.hasOwn(value,key))) return true;
  return noControlText(value.command,400) && Array.isArray(value.args) && value.args.length<=64 &&
    value.args.every(arg=>typeof arg==="string" && arg.length<=4096) && Buffer.byteLength(JSON.stringify(value.args))<=16_000 &&
    noControlText(value.workingDirectory,4096) && isAbsolute(value.workingDirectory) &&
    Array.isArray(value.envKeys) && value.envKeys.length<=32 && value.envKeys.every(key=>typeof key==="string" && envKey(key)) &&
    new Set(value.envKeys).size===value.envKeys.length && (value.serverInfo===undefined ||
      (only(value.serverInfo,"name","version") && typeof value.serverInfo.name==="string" && value.serverInfo.name.length<=120 &&
        typeof value.serverInfo.version==="string" && value.serverInfo.version.length<=80));
}

export function isRegistrationList(value: unknown, roomId: string): value is {servers: WireRegistrationRecord[]} {
  return only(value,"servers") && Array.isArray(value.servers) && value.servers.length<=12 &&
    value.servers.every(server=>wireRegistrationRecord(server,roomId)) &&
    new Set(value.servers.map(server=>server.serverId)).size===value.servers.length;
}

// The host resolves a canonical root that is intentionally not exposed by the SDK.
// Check the requested/default relative directory suffix and then exact readback.
function matchesWorkingDirectory(actual: string, requested: string | undefined, roomId: string, serverId: string): boolean {
  const relative = normalize(requested ?? join("mcp",roomId,serverId));
  const canonical = normalize(actual);
  const suffix = relative.endsWith(sep) ? relative.slice(0,-1) : relative;
  return suffix==="." || canonical.endsWith(sep+suffix);
}

const sameArray = (a: readonly string[] | undefined,b:readonly string[]) => a!==undefined && a.length===b.length && a.every((v,i)=>v===b[i]);
export function isRegistrationReply(value:unknown,roomId:string,input:RegistrationInputSnapshot,previousIds:Set<string>): value is {server:WireRegistrationRecord} {
  return only(value,"server") && wireRegistrationRecord(value.server,roomId) &&
    value.server.state==="connected" && value.server.catalogStale===undefined && !previousIds.has(value.server.serverId) &&
    value.server.name===input.name && value.server.command===input.command && sameArray(value.server.args,input.args) &&
    sameArray(value.server.envKeys,input.envKeys) && value.server.workingDirectory!==undefined && matchesWorkingDirectory(value.server.workingDirectory,input.workingDirectory,roomId,value.server.serverId);
}

export function sameRegistration(a:WireRegistrationRecord,b:WireRegistrationRecord):boolean {
  return a.serverId===b.serverId && a.roomId===b.roomId && a.name===b.name && a.state==="connected" && b.state==="connected" &&
    a.createdAt===b.createdAt && a.protocolVersion===b.protocolVersion && a.toolCount===b.toolCount && b.catalogStale===undefined &&
    a.command===b.command && a.workingDirectory===b.workingDirectory && b.args!==undefined && sameArray(a.args,b.args) &&
    b.envKeys!==undefined && sameArray(a.envKeys,b.envKeys) &&
    a.serverInfo?.name===b.serverInfo?.name && a.serverInfo?.version===b.serverInfo?.version;
}
