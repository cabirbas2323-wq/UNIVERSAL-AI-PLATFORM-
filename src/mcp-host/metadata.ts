/** Narrow UAP host-side local read bridge. There is deliberately no general
 * HTTP client, arbitrary path, auto-scan, model/account or action interface. */
import { request, type IncomingMessage } from "node:http";
import { isDeepStrictEqual } from "node:util";
import { localBearerFingerprint } from "../platform/local-identity.js";
import { isSessionSummary, isListedWorkspace, isListedRoom, setupList } from "../sdk/local-room-setup-guards.js";
import { projectEnvironmentAdapterDiscovery, type DiscoverableEnvironmentAdapterId } from "../environment/adapter-discovery.js";
import { validateRoomRepositoryRecords, type RoomRepositoryLink } from "../platform/room-repository-contract.js";
import { parseStrictJson } from "./strict-json.js";
import { isCatalog } from "../sdk/local-room-projections.js";
import { listRoomTemplates, type RoomTemplate } from "../platform/room-templates.js";
import { CAPABILITY, RESOURCE } from "../sdk/local-room-validation.js";

const EXACT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const SERVER_ID = /^mcp_[a-f0-9]{32}$/;
const roles = ["owner", "editor", "viewer"] as const;
type Role = typeof roles[number];
const MAX_HTTP_BYTES = 512 * 1024;
const MAX_SERVERS = 12;
const MAX_TEMPLATES = 16;
const MAX_TEMPLATE_RESULT_BYTES = 3300;
const TEMPLATE_ID = /^[a-z][a-z0-9-]{0,63}$/;

export type HostTool = "uap_room_status" | "uap_environment_adapter_status" | "uap_room_repository_links" | "uap_room_template_catalog" | "uap_room_template_detail";
export interface HostTemplateSelector {readonly templateId:string;readonly version:number}
export const HOST_TEMPLATE_SELECTOR_SCHEMA=Object.freeze({type:"object" as const,additionalProperties:false,
  required:Object.freeze(["templateId","version"]),properties:Object.freeze({
    templateId:Object.freeze({type:"string" as const,pattern:TEMPLATE_ID.source,minLength:1,maxLength:64}),
    version:Object.freeze({type:"integer" as const,minimum:1,maximum:Number.MAX_SAFE_INTEGER}),
  }),
});
/** Accept only a pinned pair actually present in this distribution's static
 * catalog. No selector is ever interpolated into a URL or command. */
export function parseHostTemplateSelector(value:unknown):HostTemplateSelector|undefined{
  try{
    if(!record(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return;
    const fields=Object.getOwnPropertyDescriptors(value);
    if(Reflect.ownKeys(fields).length!==2||!Object.hasOwn(fields,"templateId")||!Object.hasOwn(fields,"version")||
      !Object.hasOwn(fields.templateId,"value")||!Object.hasOwn(fields.version,"value"))return;
    const templateId=fields.templateId.value,version=fields.version.value;
    if(typeof templateId!=="string"||!TEMPLATE_ID.test(templateId)||!Number.isSafeInteger(version)||version<1||
      !listRoomTemplates().some(t=>t.templateId===templateId&&t.version===version))return;
    return Object.freeze({templateId,version});
  }catch{return;}
}
export interface HostBridgeConfig {
  readonly port: number;
  readonly actor: string;
  readonly room: string;
  readonly workspace?: string;
  readonly templates?: true;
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
  const workspace=env.UAP_MCP_HOST_WORKSPACE_ID;
  if(workspace!==undefined&&!EXACT_ID.test(workspace))return configError();
  const rawTemplates=env.UAP_MCP_HOST_TEMPLATES;
  if(rawTemplates!==undefined&&(rawTemplates!=="1"||workspace===undefined))return configError();
  if ([actor,room,...(workspace===undefined?[]:[workspace])].some(value=>value.toLowerCase().includes(bearer.toLowerCase())||value.toLowerCase().includes(fingerprint))) return configError();
  const rawRepositories=env.UAP_MCP_HOST_REPOSITORIES;
  if(rawRepositories!==undefined&&rawRepositories!=="1")return configError();
  const port=decimal(env.UAP_MCP_HOST_PORT,1,65535);
  const timeoutMs=env.UAP_MCP_HOST_TIMEOUT_MS===undefined?5000:decimal(env.UAP_MCP_HOST_TIMEOUT_MS,250,10_000);
  return Object.freeze({port,actor,room,bearer,fingerprint,adapter:rawAdapter,repositories:rawRepositories==="1"?true:undefined,
    ...(workspace===undefined?{}:{workspace}),...(rawTemplates==="1"?{templates:true as const}:{}),timeoutMs});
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
    const contains=(value:string|undefined)=>value!==undefined&&
      (value.toLowerCase().includes(config.bearer.toLowerCase())||value.toLowerCase().includes(config.fingerprint));
    if(contains(text)||contains(normalized))return invalidResponse();
    return result;
  }catch{return invalidResponse();}
}

export class HostMetadataBridge {
  readonly #config: HostBridgeConfig;
  constructor(config: HostBridgeConfig){this.#config=config;}
  get adapterEnabled():boolean{return this.#config.adapter!==undefined;}
  get repositoriesEnabled():boolean{return this.#config.repositories===true;}
  get templatesEnabled():boolean{return this.#config.workspace!==undefined&&this.#config.templates===true;}
  get timeoutMs():number{return this.#config.timeoutMs;}
  /** Used by the wire boundary only to block accidental credential echoes. */
  containsSecret(value:string):boolean{
    const lower=value.toLowerCase();
    return lower.includes(this.#config.bearer.toLowerCase())||lower.includes(this.#config.fingerprint);
  }

  async #get(endpoint:"identity"|"catalog"|"sessions"|"adapters"|"repositories"|"workspaces"|"rooms"|"templates",signal:AbortSignal):Promise<unknown>{
    const config=this.#config;
    const room="/api/rooms/"+encodeURIComponent(config.room);
    // The selected workspace is explicit configuration, never an argument.
    // These extra routes are inaccessible in the original room-only mode.
    if(((endpoint==="workspaces"||endpoint==="rooms")&&config.workspace===undefined)||
      (endpoint==="templates"&&!this.templatesEnabled))return unavailable();
    const workspace=config.workspace===undefined?"":"/api/workspaces/"+encodeURIComponent(config.workspace);
    const path=endpoint==="identity"?"/api/identity":endpoint==="catalog"?room+"/mcp/catalog":
      endpoint==="sessions"?room+"/session-summaries":endpoint==="repositories"?room+"/repositories":
      endpoint==="workspaces"?"/api/workspaces":endpoint==="rooms"?workspace+"/rooms":
      endpoint==="templates"?"/api/room-templates":"/api/adapters";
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

  /** Existing SDK scope guards, but retain this host's cancellable, strict
   * bounded HTTP reader. Only the selected workspace/room roles escape;
   * unrelated authorized list metadata, including titles, is discarded. */
  async #workspaceScope(signal:AbortSignal):Promise<{workspaceRole:Role;roomRole:Role}|undefined>{
    const workspace=this.#config.workspace;
    if(workspace===undefined)return undefined;
    const actor=this.#config.actor;
    const value=await this.#get("workspaces",signal);
    if(!only(value,["workspaces"])||!setupList(value.workspaces,isListedWorkspace,row=>row.workspaceId)||
      value.workspaces.some(row=>(row.selfRole==="owner")!==(row.ownerUserId===actor)))return invalidResponse();
    const selectedWorkspace=value.workspaces.find(row=>row.workspaceId===workspace);
    if(!selectedWorkspace)return unavailable();
    const roomList=await this.#get("rooms",signal);
    if(!only(roomList,["rooms"])||!setupList(roomList.rooms,isListedRoom,row=>row.roomId)||
      roomList.rooms.some(row=>row.workspaceId!==workspace||(row.selfRole==="owner")!==(row.ownerUserId===actor)))return invalidResponse();
    const selectedRoom=roomList.rooms.find(row=>row.roomId===this.#config.room);
    if(!selectedRoom)return unavailable();
    return {workspaceRole:selectedWorkspace.selfRole,roomRole:selectedRoom.selfRole};
  }

  async #readBuiltInTemplates(signal:AbortSignal):Promise<RoomTemplate[]>{
    const sample=await this.#get("templates",signal),builtin=listRoomTemplates();
    // The current API is exactly the built-in catalog. Compare every field
    // to this distribution's compiled immutable catalog, and only project
    // known labels/IDs/counts, never arbitrary instructions or HTTP text.
    if(builtin.length<1||builtin.length>MAX_TEMPLATES||
      !record(sample)||!Array.isArray(sample.templates)||sample.templates.length!==builtin.length||
      !isCatalog(sample)||!isDeepStrictEqual(sample,{templates:builtin})||
      builtin.some(t=>!/^[a-z][a-z0-9-]{0,63}$/.test(t.templateId)||!Number.isSafeInteger(t.version)||t.version<1||
        !t.name.length||t.name.length>80||t.rooms.length<1||t.rooms.length>8||t.requiredResources.length>16)||
      new Set(builtin.map(t=>t.templateId+"@"+t.version)).size!==builtin.length)return invalidResponse();
    return builtin;
  }

  async #templates(signal:AbortSignal):Promise<Record<string,unknown>>{
    const builtin=await this.#readBuiltInTemplates(signal);
    const result={source:"built_in_room_template_catalog",scope:"configured_workspace_room",
      total:builtin.length,templates:builtin.map(t=>({templateId:t.templateId,version:t.version,name:t.name,
        roomCount:t.rooms.length,requiredResourceCount:t.requiredResources.length})),
      agentSessionsCreated:false,resourcesBound:false,permissionsGranted:false};
    if(Buffer.byteLength(JSON.stringify(result),"utf8")>MAX_TEMPLATE_RESULT_BYTES)return invalidResponse();
    return result;
  }

  async #templateDetail(selector:HostTemplateSelector,signal:AbortSignal):Promise<Record<string,unknown>>{
    const builtin=await this.#readBuiltInTemplates(signal);
    const template=builtin.find(t=>t.templateId===selector.templateId&&t.version===selector.version);
    if(!template)return invalidResponse();
    const tokenList=(values:readonly string[],pattern:RegExp,max:number)=>values.length<=max&&
      values.every(v=>typeof v==="string"&&pattern.test(v))&&new Set(values).size===values.length;
    const safeLabel=(value:string)=>value.length>0&&value.length<=80&&!/[\p{Cc}\p{Cs}\p{Cf}]/u.test(value);
    if(!safeLabel(template.name)||!tokenList(template.requiredResources,RESOURCE,16)||
      new Set(template.rooms.map(r=>r.key)).size!==template.rooms.length||
      template.rooms.some(r=>!TEMPLATE_ID.test(r.key)||!TEMPLATE_ID.test(r.recommendedAgentRole)||
        !safeLabel(r.name)||!tokenList(r.capabilityHints,CAPABILITY,16)))return invalidResponse();
    // Only compiled fixed declaration identifiers/labels. No descriptions,
    // instructions, user data, resource paths, actual grants or effects.
    const result={source:"built_in_room_template_detail",scope:"configured_workspace_room",
      templateId:template.templateId,version:template.version,name:template.name,
      requiredResourceTypes:[...template.requiredResources],
      rooms:template.rooms.map(r=>({key:r.key,name:r.name,recommendedAgentRole:r.recommendedAgentRole,
        capabilityHints:[...r.capabilityHints]})),
      capabilityHintsOnly:true,agentSessionsCreated:false,resourcesBound:false,permissionsGranted:false};
    if(Buffer.byteLength(JSON.stringify(result),"utf8")>MAX_TEMPLATE_RESULT_BYTES)return invalidResponse();
    return result;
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

  async call(name:HostTool,signal:AbortSignal,selector?:HostTemplateSelector):Promise<Record<string,unknown>>{
    const detail=name==="uap_room_template_detail",selected=detail?parseHostTemplateSelector(selector):undefined;
    if((name==="uap_room_repository_links"&&!this.repositoriesEnabled)||
      ((name==="uap_room_template_catalog"||detail)&&!this.templatesEnabled)||
      (detail&&!selected)||(!detail&&selector!==undefined))return unavailable();
    await this.#identity(signal);
    const firstScope=await this.#workspaceScope(signal);
    const first=await this.#room(signal);
    if(firstScope&&firstScope.roomRole!==first.role)throw new HostBridgeError("scope_changed");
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
    }else if(name==="uap_room_template_catalog"&&this.templatesEnabled){
      result=await this.#templates(signal);
    }else if(name==="uap_room_template_detail"&&selected&&this.templatesEnabled){
      result=await this.#templateDetail(selected,signal);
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
    const lastScope=await this.#workspaceScope(signal);
    const lastRoom=await this.#room(signal);
    await this.#identity(signal);
    signal.throwIfAborted();
    if(lastRoom.role!==first.role||!isDeepStrictEqual(firstScope,lastScope)||
      lastScope&&lastScope.roomRole!==lastRoom.role)throw new HostBridgeError("scope_changed");
    if(lastScope){
      result.workspaceRole=lastScope.workspaceRole;
      if(name==="uap_room_template_catalog"||detail)result.roomRole=lastScope.roomRole;
    }
    if(repositorySample){
      // Re-read exact records after the ordinary identity/room recheck:
      // membership removal or metadata withdrawal cannot leave a stale cached URL.
      const current=await this.#repositories(signal);
      if(JSON.stringify(current)!==JSON.stringify(repositorySample))throw new HostBridgeError("scope_changed");
      signal.throwIfAborted();
      // In the new workspace-bound mode, recheck after the extra repository
      // read too; that room-only endpoint cannot prove current workspace role.
      if(firstScope){
        const confirmedScope=await this.#workspaceScope(signal);
        const confirmedRoom=await this.#room(signal);
        await this.#identity(signal);
        if(!isDeepStrictEqual(firstScope,confirmedScope)||confirmedRoom.role!==first.role)
          throw new HostBridgeError("scope_changed");
        signal.throwIfAborted();
      }
    }
    if(name==="uap_room_status")result.connectedMcpServerCount=lastRoom.connectedServers;
    const serialized=JSON.stringify(result);
    // MCP repeats this in text and structuredContent; keep both bounded
    // including the final verified role metadata.
    if((name==="uap_room_template_catalog"||detail)&&Buffer.byteLength(serialized,"utf8")>MAX_TEMPLATE_RESULT_BYTES)return invalidResponse();
    if(this.containsSecret(serialized))return invalidResponse();
    return result;
  }
}
