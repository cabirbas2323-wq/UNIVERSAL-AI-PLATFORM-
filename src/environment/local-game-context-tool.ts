/** Opt-in trusted host function-tool for a fixed local configured game.
 * No provider call, MCP/HTTP listener, game execution, path or dynamic actor. */
import { StructuralContextSession, type ObservationReference, type StructuralElementCatalog, type StructuralElementGeometry } from "./context.js";
import type { StructuralGameState } from "./context-game-state.js";
import type { ContextEventSummary } from "./context-events.js";
import type { ReadOnlyEnvironmentAdapter } from "./models.js";
import { validCatalogElementId } from "./context-element-catalog.js";
import { PlatformError } from "../platform/models.js";

const MAX_CATALOG=64;
const MAX_GEOMETRY=16;
const MAX_RESULT_BYTES=64*1024;
const DEFAULT_TIMEOUT_MS=5_000;
const gameEnvironmentId=/^[A-Za-z0-9:_-]{1,120}$/;
const opaqueEntity=/^game:[a-f0-9]{64}$/;

export interface LocalGameToolBinding {
  readonly adapterId:"game-state-2d"|"game-state-3d";
  readonly environmentId:string;
  readonly actorId:string;
}
export interface LocalGameContextToolOptions {
  readonly adapter:ReadOnlyEnvironmentAdapter;
  readonly environmentId:string;
  readonly actorId:string;
  /** Existing live host policy; does not create a grant. Exact true required. */
  readonly authorize:(binding:LocalGameToolBinding)=>boolean;
  /** Host-configured bounded deadline. Not a tool-call argument. */
  readonly timeoutMs?:number;
}
export interface LocalGameContextToolResult {
  readonly schemaVersion:1;
  readonly observation:ObservationReference;
  readonly gameState:StructuralGameState;
  readonly elementCatalog:StructuralElementCatalog;
  readonly geometry:readonly StructuralElementGeometry[];
  /** Counts in this sample only; repeated producer tick may repeat counts. */
  readonly eventSummary:ContextEventSummary;
}
export type LocalGameToolErrorCode="invalid_input"|"denied"|"busy"|"timeout"|"closed"|"unavailable";
const messages:Record<LocalGameToolErrorCode,string>={
  invalid_input:"Invalid local game context tool input.",
  denied:"Local game context is not authorized.",
  busy:"Local game context observation already in progress.",
  timeout:"Local game context observation timed out.",
  closed:"Local game context tool is closed.",
  unavailable:"No valid authorized local game context was returned.",
};
export class LocalGameContextToolError extends Error {
  constructor(readonly code:LocalGameToolErrorCode){super(messages[code]);this.name="LocalGameContextToolError";}
}
const fail=(code:LocalGameToolErrorCode)=>new LocalGameContextToolError(code);
const definition=Object.freeze({
  name:"uap_read_local_game_context",
  description:"Read bounded structural context from the host-configured authorized local game. Read-only; no actions or game discovery.",
  inputSchema:Object.freeze({
    type:"object" as const,additionalProperties:false,
    properties:Object.freeze({
      catalogLimit:Object.freeze({type:"integer" as const,minimum:1,maximum:MAX_CATALOG}),
      selectedEntityIds:Object.freeze({type:"array" as const,maxItems:MAX_GEOMETRY,uniqueItems:true,
        items:Object.freeze({type:"string" as const,pattern:opaqueEntity.source})}),
    }),
  }),
});
export interface LocalGameContextTool {
  readonly definition:typeof definition;
  /** Supply plain parsed tool arguments from the user's trusted local host. */
  invoke(args:unknown):Promise<LocalGameContextToolResult>;
  /** Retire this capability and suppress a pending result, not the game/reader. */
  close():void;
}
function parseArgs(input:unknown):{catalogLimit:number;selectedEntityIds:string[]} {
  try {
    if(!input||typeof input!=="object"||Array.isArray(input)||
      ![Object.prototype,null].includes(Object.getPrototypeOf(input)))throw fail("invalid_input");
    const fields=Object.getOwnPropertyDescriptors(input);
    if(Reflect.ownKeys(fields).some(k=>typeof k!=="string"||!(k==="catalogLimit"||k==="selectedEntityIds")||
      !Object.hasOwn(fields[k],"value")))throw fail("invalid_input");
    const limit=Object.hasOwn(fields,"catalogLimit")?fields.catalogLimit.value:32;
    if(typeof limit!=="number"||!Number.isSafeInteger(limit)||limit<1||limit>MAX_CATALOG)throw fail("invalid_input");
    const raw=Object.hasOwn(fields,"selectedEntityIds")?fields.selectedEntityIds.value:[];
    if(!Array.isArray(raw))throw fail("invalid_input");
    const elements=Object.getOwnPropertyDescriptors(raw as object),length=elements.length?.value;
    if(!Number.isSafeInteger(length)||length<0||length>MAX_GEOMETRY||Reflect.ownKeys(elements).length!==length+1)throw fail("invalid_input");
    const ids:string[]=[];
    for(let i=0;i<length;i++){
      const descriptor=elements[String(i)];
      if(!descriptor||!Object.hasOwn(descriptor,"value")||typeof descriptor.value!=="string"||
        !opaqueEntity.test(descriptor.value))throw fail("invalid_input");
      ids.push(descriptor.value);
    }
    if(new Set(ids).size!==ids.length)throw fail("invalid_input");
    return {catalogLimit:limit,selectedEntityIds:ids};
  }catch{throw fail("invalid_input");}
}
function sanitize(error:unknown):LocalGameContextToolError {
  if(error instanceof LocalGameContextToolError&&Object.hasOwn(messages,error.code))return fail(error.code);
  if(error instanceof PlatformError&&error.statusCode===403)return fail("denied");
  return fail("unavailable");
}

/** The caller is the trusted game host. The tool arguments can select only
 * current opaque entity IDs/limits, never credentials, adapter, actor or path.
 * Every invocation takes one fresh authorized sample and discards its baseline;
 * no cached result/event history survives a changed grant or read failure. */
export function createLocalGameContextTool(options:LocalGameContextToolOptions):LocalGameContextTool{
  if(!options||typeof options.environmentId!=="string"||!gameEnvironmentId.test(options.environmentId)||
      !validCatalogElementId(options.actorId)||typeof options.authorize!=="function"||
      !options.adapter||typeof options.adapter.observe!=="function")throw fail("invalid_input");
  const adapter=options.adapter,authorize=options.authorize,adapterId=adapter.descriptor?.adapterId;
  const timeoutMs=options.timeoutMs===undefined?DEFAULT_TIMEOUT_MS:options.timeoutMs;
  if((adapterId!=="game-state-2d"&&adapterId!=="game-state-3d")||typeof timeoutMs!=="number"||
      !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>DEFAULT_TIMEOUT_MS)throw fail("invalid_input");
  const binding:LocalGameToolBinding=Object.freeze({adapterId,environmentId:options.environmentId,actorId:options.actorId});
  type Active={retired?:LocalGameToolErrorCode;stop:(code:LocalGameToolErrorCode)=>void};
  let active:Active|undefined,closed=false;
  function check(job:Active){
    if(job.retired)throw fail(job.retired);
    if(closed)throw fail("closed");
    let allowed=false;
    try{allowed=authorize(binding)===true;}catch{throw fail("denied");}
    if(job.retired)throw fail(job.retired);
    if(closed)throw fail("closed");
    if(!allowed)throw fail("denied");
    if(adapter.descriptor.adapterId!==binding.adapterId)throw fail("unavailable");
  }
  return Object.freeze({
    definition,
    async invoke(args:unknown){
      const input=parseArgs(args);
      if(closed)throw fail("closed");
      if(active)throw fail("busy");
      let rejectRetired!:(error:Error)=>void;
      const retired=new Promise<never>((_,reject)=>{rejectRetired=reject;});
      const job:Active={stop(code){if(!job.retired){job.retired=code;rejectRetired(fail(code));}}};
      active=job;
      const started=performance.now();
      const timer=setTimeout(()=>job.stop("timeout"),timeoutMs);
      function live(){
        if(performance.now()-started>=timeoutMs)job.stop("timeout");
        check(job);
      }
      const work=(async():Promise<LocalGameContextToolResult>=>{
        try{
          live();
          const observation=await adapter.observe({environmentId:binding.environmentId,requestedBy:binding.actorId,
            includeLabels:false,includePageTitle:false,includeVisualEvidence:false,
            geometryTargetIds:Object.freeze([...input.selectedEntityIds])});
          live();
          if(observation.adapterId!==binding.adapterId||observation.environmentId!==binding.environmentId)throw fail("unavailable");
          const session=new StructuralContextSession(binding);
          try{
            const update=session.accept(observation,[],input.selectedEntityIds,[],input.catalogLimit,undefined,undefined,{includeGameState:true});
            if(!update.gameState||!update.elementCatalog)throw fail("unavailable");
            const result:LocalGameContextToolResult={schemaVersion:1,observation:update.observation,gameState:update.gameState,
              elementCatalog:update.elementCatalog,geometry:update.geometry??[],eventSummary:update.eventSummary};
            if(Buffer.byteLength(JSON.stringify(result),"utf8")>MAX_RESULT_BYTES)throw fail("unavailable");
            live();
            return result;
          }finally{session.reset();}
        }finally{
          // An adapter may ignore cancellation. Keep the capability busy
          // until actual settlement so timed-out reads cannot pile up.
          if(active===job)active=undefined;
        }
      })();
      try{
        const result=await Promise.race([work,retired]);
        live(); // final synchronous delivery fence
        return result;
      }catch(error){throw sanitize(error);}
      finally{clearTimeout(timer);}
    },
    close(){closed=true;active?.stop("closed");},
  });
}
