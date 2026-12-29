/** Narrow UAP host-side local read bridge. There is deliberately no general
 * HTTP client, arbitrary path, auto-scan, model/account or action interface. */
import { request, type IncomingMessage } from "node:http";
import { localBearerFingerprint } from "../platform/local-identity.js";
import { isSessionSummary, setupList } from "../sdk/local-room-setup-guards.js";
import { projectEnvironmentAdapterDiscovery, type DiscoverableEnvironmentAdapterId } from "../environment/adapter-discovery.js";
import { validateRoomRepositoryRecords, type RoomRepositoryLink } from "../platform/room-repository-contract.js";
import { parseStrictJson } from "./strict-json.js";

const EXACT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const SERVER_ID = /^mcp_[a-f0-9]{32}$/;
const roles = ["owner", "editor", "viewer"] as const;
type Role = typeof roles[number];
const MAX_HTTP_BYTES = 512 * 1024;
const MAX_SERVERS = 12;

export type HostTool = "uap_room_status" | "uap_environment_adapter_status" | "uap_room_repository_links";
export interface HostBridgeConfig {
  readonly port: number;
  readonly actor: string;
  readonly room: string;
  readonly bearer: string;
  readonly fingerprint: string;
  readonly adapter?: DiscoverableEnvironmentAdapterId;
  readonly repositories?: true;
  readonly timeoutMs: number;
}
export type BridgeFailure = "unavailable" | "timeout" | "invalid_response" | "scope_changed";
export class HostBridgeError extends Error {
  constructor(readonly reason: BridgeFailure) {
    super("Selected local metadata could not be verified.");
  }
}
function configError(): never { throw new Error("Invalid opt-in UAP MCP host configuration."); }
function invalidResponse(): never { throw new HostBridgeError("invalid_response"); }
function unavailable(): never { throw new HostBridgeError("unavailable"); }
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const only = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  record(v) && Object.keys(v).length === keys.length && keys.every(key => Object.hasOwn(v, key));
const role = (v: unknown): v is Role => roles.some(r=>r===v);
function decimal(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,5}$/.test(value)) return configError();
  const num=Number(value);
  if (!Number.isSafeInteger(num) || num<minimum || num>maximum) return configError();
  return num;
}
/** Nothing is implicitly enabled, discovered or placed in command arguments. */
export function readHostBridgeConfig(env: NodeJS.ProcessEnv): HostBridgeConfig {
  if(env.UAP_MCP_HOST_ENABLE!=="1") return configError();
  const actor=env.UAP_MCP_HOST_ACTOR_ID,room=env.UAP_MCP_HOST_ROOM_ID,bearer=env.UAP_MCP_HOST_BEARER;
  if (!actor || !EXACT_ID.test(actor) || !room || !EXACT_ID.test(room) || !bearer) return configError();
  let fingerprint: string;
  try { fingerprint=localBearerFingerprint(bearer); } catch { return configError(); }
  const rawAdapter=env.UAP_MCP_HOST_ADAPTER_ID;
  if (rawAdapter!==undefined && rawAdapter!=="chromium-cdp-browser" && rawAdapter!=="touchpoint-native-desktop") return configError();
  if ([actor,room].some(value=>value.includes(bearer)||value.includes(fingerprint))) return configError();
  const rawRepositories=env.UAP_MCP_HOST_REPOSITORIES;
  if(rawRepositories!==undefined&&rawRepositories!=="1")return configError();
  const port=decimal(env.UAP_MCP_HOST_PORT,1,65535);
  const timeoutMs=env.UAP_MCP_HOST_TIMEOUT_MS===undefined?5000:decimal(env.UAP_MCP_HOST_TIMEOUT_MS,250,10_000);
  return Object.freeze({port,actor,room,bearer,fingerprint,adapter:rawAdapter,repositories:rawRepositories==="1"?true:undefined,timeoutMs});
}

async function readJson(response:IncomingMessage, config:HostBridgeConfig):Promise<unknown>{
  if(response.statusCode!==200) return unavailable(); // includes redirect, 401/403/404
  const type=response.headers["content-type"],encoding=response.headers["content-encoding"];
  if(typeof type!=="string"||!/^application\/json(?:\s*;|$)/i.test(type)||
      (encoding&&encoding!=="identity"))return invalidResponse();
  const rawLength=response.headers["content-length"];
  if(rawLength!==undefined&&(!/^\d+$/.test(rawLength)||Number(rawLength)>MAX_HTTP_BYTES))return invalidResponse();
  const chunks:Buffer[]=[];let size=0;
  for await (const chunk of response){
    const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    size+=bytes.length;if(size>MAX_HTTP_BYTES)return invalidResponse();
    chunks.push(bytes);
  }
  try{
    const text=new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks,size));
    const result=parseStrictJson(text);
    const normalized=JSON.stringify(result);
    if(text.includes(config.bearer)||text.includes(config.fingerprint)||
      normalized?.includes(config.bearer)||normalized?.includes(config.fingerprint))return invalidResponse();
    return result;
  }catch{return invalidResponse();}
}

export class HostMetadataBridge {
  readonly #config: HostBridgeConfig;
  constructor(config: HostBridgeConfig){this.#config=config;}
  get adapterEnabled():boolean{return this.#config.adapter!==undefined;}
  get repositoriesEnabled():boolean{return this.#config.repositories===true;}
  get timeoutMs():number{return this.#config.timeoutMs;}
  /** Used by the wire boundary only to block accidental credential echoes. */
  containsSecret(value:string):boolean{
    return value.includes(this.#config.bearer)||value.includes(this.#config.fingerprint);
  }

  async #get(endpoint:"identity"|"catalog"|"sessions"|"adapters"|"repositories",signal:AbortSignal):Promise<unknown>{
    const config=this.#config;
    const room="/api/rooms/"+encodeURIComponent(config.room);
    const path=endpoint==="identity"?"/api/identity":endpoint==="catalog"?room+"/mcp/catalog":
      endpoint==="sessions"?room+"/session-summaries":endpoint==="repositories"?room+"/repositories":"/api/adapters";
    let response:IncomingMessage|undefined;
    try{
      signal.throwIfAborted();
      response=await new Promise<IncomingMessage>((resolve,reject)=>{
        // Numeric loopback, fixed HTTP GETs, no DNS/proxy/redirect handling,
        // no secret in path, body, returned error or log.
        const outgoing=request({hostname:"127.0.0.1",port:config.port,path,method:"GET",agent:false,signal,
          headers:{Authorization:"Bearer "+config.bearer,Accept:"application/json","Cache-Control":"no-store"}},resolve);
        outgoing.once("error",reject);outgoing.end();
      });
      return await readJson(response,config);
    }catch(error){
      if(signal.aborted)throw new HostBridgeError("timeout");
      if(error instanceof HostBridgeError)throw error;
      throw new HostBridgeError("unavailable");
    }finally{response?.destroy();}
  }
  async #identity(signal:AbortSignal):Promise<void>{
    const identity=await this.#get("identity",signal);
    if(!only(identity,["actorId","mode"])||identity.mode!=="local-bearer"||identity.actorId!==this.#config.actor)
      return unavailable();
  }
  async #room(signal:AbortSignal):Promise<{role:Role;connectedServers:number}>{
    const value=await this.#get("catalog",signal);
    if(!only(value,["roomId","role","servers"])||value.roomId!==this.#config.room||!role(value.role)||
      !Array.isArray(value.servers)||value.servers.length>MAX_SERVERS||
      value.servers.some(s=>!only(s,["serverId","name"])||typeof s.serverId!=="string"||
        !SERVER_ID.test(s.serverId)||typeof s.name!=="string"||!s.name.length||s.name.length>80)||
      new Set(value.servers.map(s=>s.serverId)).size!==value.servers.length)return invalidResponse();
    // Names and identifiers stay inside the checked projection; only count.
    return {role:value.role,connectedServers:value.servers.length};
  }

  async #repositories(signal:AbortSignal):Promise<RoomRepositoryLink[]>{
    const value=await this.#get("repositories",signal);
    if(!only(value,["links"]))return invalidResponse();
    try{
      const links=validateRoomRepositoryRecords(value.links,new Set([this.#config.room]));
      // A canonical lower-case URL must not reveal a case-normalized bearer.
      if(links.some(link=>link.url.includes(this.#config.bearer.toLowerCase())))return invalidResponse();
      return links.sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.linkId.localeCompare(b.linkId));
    }catch{return invalidResponse();}
  }

  async call(name:HostTool,signal:AbortSignal):Promise<Record<string,unknown>>{
    if(name==="uap_room_repository_links"&&!this.repositoriesEnabled)return unavailable();
    await this.#identity(signal);
    const first=await this.#room(signal);
    let result:Record<string,unknown>;
    let repositorySample:RoomRepositoryLink[]|undefined;
    if(name==="uap_room_status"){
      const value=await this.#get("sessions",signal);
      if(!only(value,["sessions"])||!setupList(value.sessions,isSessionSummary,row=>row.sessionId)||
        value.sessions.some(row=>row.roomId!==this.#config.room))return invalidResponse();
      const states={created:0,connecting:0,ready:0,busy:0,failed:0,stopped:0};
      const providers={codex:0,claude:0,gemini:0,other:0};
      let ownedBySelf=0;
      for(const row of value.sessions){
        states[row.status]++;
        const provider=row.provider==="codex"||row.provider==="claude"||row.provider==="gemini"?row.provider:"other";
        providers[provider]++;
        if(row.ownedBySelf)ownedBySelf++;
      }
      result={source:"local_registry_metadata",scope:"configured_room",role:first.role,
        sessions:{total:value.sessions.length,ownedBySelf,byState:states,byProvider:providers},
        connectedMcpServerCount:first.connectedServers,liveProviderHealth:"not_verified"};
    }else if(name==="uap_room_repository_links"&&this.repositoriesEnabled){
      repositorySample=await this.#repositories(signal);
      const links: Pick<RoomRepositoryLink,"url"|"kind"|"verified">[]=[];
      result={source:"local_room_shared_metadata",scope:"configured_room",total:repositorySample.length,
        returned:0,truncated:repositorySample.length>0,links,repositoryAccess:"not_verified"};
      // Legacy MCP repeats structured JSON in text content. Keep both
      // representations safely below the existing 8192-byte wire ceiling.
      for(const row of repositorySample){
        links.push({url:row.url,kind:row.kind,verified:false});
        result.returned=links.length;
        result.truncated=links.length<repositorySample.length;
        if(Buffer.byteLength(JSON.stringify(result))>3300){
          links.pop();result.returned=links.length;result.truncated=true;break;
        }
      }
    }else if(name==="uap_environment_adapter_status"&&this.#config.adapter){
      // Existing API independently requires platform-owner authorization.
      // Existing SDK projection discards registry metadata and unknown plugins.
      const projected=projectEnvironmentAdapterDiscovery(await this.#get("adapters",signal));
      if(!projected)return invalidResponse();
      const adapter=projected.find(row=>row.descriptor.adapterId===this.#config.adapter);
      const kind=this.#config.adapter==="chromium-cdp-browser"?"browser_structure":"desktop_structure";
      result=adapter?{source:"local_registry_metadata",scope:"explicit_built_in_adapter",kind,
        registered:true,version:adapter.descriptor.version,capabilities:adapter.descriptor.capabilities,
        supportedSpaces:adapter.descriptor.supportedSpaces,reportedHealth:adapter.reportedHealth.status,
        availability:"not_probed"}
        :{source:"local_registry_metadata",scope:"explicit_built_in_adapter",kind,
          registered:false,availability:"not_probed"};
    }else{return unavailable();}
    // No cached authority or stale result accepted across calls. Independent
    // room role and identity recheck before releasing any projection.
    const lastRoom=await this.#room(signal);
    await this.#identity(signal);
    signal.throwIfAborted();
    if(lastRoom.role!==first.role)throw new HostBridgeError("scope_changed");
    if(repositorySample){
      // Re-read exact records after the ordinary identity/room recheck:
      // membership removal or metadata withdrawal cannot leave a stale cached URL.
      const current=await this.#repositories(signal);
      if(JSON.stringify(current)!==JSON.stringify(repositorySample))throw new HostBridgeError("scope_changed");
      signal.throwIfAborted();
    }
    if(name==="uap_room_status")result.connectedMcpServerCount=lastRoom.connectedServers;
    if(this.containsSecret(JSON.stringify(result)))return invalidResponse();
    return result;
  }
}
