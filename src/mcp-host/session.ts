/** Legacy MCP 2025-11-25 stdio session: fixed metadata-only tools.
 * The client cannot select a room, adapter, URI, command or endpoint. */
import { HostMetadataBridge, HostBridgeError, HOST_TEMPLATE_SELECTOR_SCHEMA, parseHostTemplateSelector, type HostTool, type HostTemplateSelector } from "./metadata.js";

export const LEGACY_MCP_VERSION="2025-11-25";
export const MAX_WIRE_LINE_BYTES=16_384;
export const MAX_WIRE_OUTPUT_BYTES=8_192;
export const MAX_WIRE_LINES=1024;
const MAX_REQUEST_IDS=512;
const MAX_CALLS_PER_MINUTE=20;

type RpcId=string|number;
type Wire=Record<string,unknown>;
type Emit=(message:Wire)=>Promise<void>;
type Active={id:RpcId;controller:AbortController;cancelled:boolean;done:Promise<void>};

const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
const allowed=(value:unknown,required:readonly string[],optional:readonly string[]=[]):value is Record<string,unknown>=>
  isRecord(value)&&required.every(key=>Object.hasOwn(value,key))&&
  Object.keys(value).every(key=>required.includes(key)||optional.includes(key));
const meta=(value:Record<string,unknown>)=>!Object.hasOwn(value,"_meta")||isRecord(value._meta);
const emptyParams=(value:unknown)=>value===undefined||(allowed(value,[],["_meta"])&&meta(value));
const boundedText=(value:unknown,max:number):value is string=>typeof value==="string"&&
  value.length>0&&Buffer.byteLength(value,"utf8")<=max&&!/[\p{Cc}\p{Cs}]/u.test(value);

const ERRORS={
  parse:[-32700,"Malformed JSON-RPC message."],
  invalid:[-32600,"Invalid or ambiguous JSON-RPC request."],
  method:[-32601,"Method not implemented by this bridge."],
  params:[-32602,"Invalid parameters for this fixed-scope request."],
  init:[-32002,"Legacy MCP initialization required."],
  busy:[-32001,"Bridge has one metadata read in progress."],
  rate:[-32003,"Bridge metadata read limit reached."],
  limit:[-32004,"Bridge connection request limit reached."],
  oversized:[-32600,"Bridge input size limit exceeded."],
} as const;

export function protocolError(id:RpcId|null,kind:keyof typeof ERRORS):Wire {
  const [code,message]=ERRORS[kind];
  return {jsonrpc:"2.0",id,error:{code,message}};
}
function result(id:RpcId,value:Record<string,unknown>):Wire {return {jsonrpc:"2.0",id,result:value};}
function toolResult(value:Record<string,unknown>,isError=false):Record<string,unknown>{
  return {content:[{type:"text",text:JSON.stringify(value)}],structuredContent:value,isError};
}
function toolFailure(error:unknown):Record<string,unknown>{
  const reason=error instanceof HostBridgeError?error.reason:"unavailable";
  // Never include service response, actor/room ID, credential, exception,
  // tool arguments or external metadata in an error.
  const message=reason==="timeout"?"Local metadata read timed out; no cached result was returned.":
    "Selected local identity, room or metadata could not be verified.";
  return toolResult({error:reason,message},true);
}
const inputSchema={type:"object",properties:{},additionalProperties:false} as const;
function tools(bridge:HostMetadataBridge):Record<string,unknown>[] {
  return [
    {name:"uap_room_status",description:"Read aggregate status metadata for the one operator-configured local room. No room or session selection, labels, identifiers, commands, messages, files, AI invocation or tool execution. Not a live provider health test.",
      inputSchema,annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},
    ...(bridge.templatesEnabled?[{name:"uap_room_template_catalog",
      description:"Read the verified built-in ready-room template catalog, only for the explicitly configured local actor/workspace/room. Returns fixed template names, IDs, versions and counts; no custom instructions, room creation, permissions, resources bound or agent execution.",
      inputSchema,annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},
      {name:"uap_room_template_detail",
        description:"Read one verified built-in room template pinned by templateId and version from the catalog. Returns fixed labels, subroom keys, recommended roles, capability hints and required resource types only; not permissions, actions, custom instructions, room creation or agent execution.",
        inputSchema:HOST_TEMPLATE_SELECTOR_SCHEMA,annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}}]:[]),
    ...(bridge.repositoriesEnabled?[{name:"uap_room_repository_links",
      description:"Read only explicitly room-shared GitHub URL metadata for the one operator-configured local room. The repo/fork kinds are user declarations, not verified. No repository access, navigation, clone, credentials, remote calls, or write permissions. Large results may be explicitly truncated.",
      inputSchema,annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}}]:[]),
    ...(bridge.adapterEnabled?[{name:"uap_environment_adapter_status",
      description:"Read registry metadata only for the one explicitly operator-configured built-in browser or desktop structure adapter; existing local owner authorization still applies. No target discovery, observation, screenshot, action or connection test.",
      inputSchema,annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}}]:[]),
  ];
}

export class McpHostSession {
  readonly #bridge:HostMetadataBridge;
  readonly #emit:Emit;
  readonly #ids=new Set<RpcId>();
  readonly #reads:number[]=[];
  #state:"new"|"awaiting_initialized"|"ready"="new";
  #active?:Active;
  #closed=false;
  constructor(bridge:HostMetadataBridge,emit:Emit){this.#bridge=bridge;this.#emit=emit;}
  get closed():boolean{return this.#closed;}
  retire():void {
    this.#closed=true;
    if(this.#active){this.#active.cancelled=true;this.#active.controller.abort();}
  }
  async close():Promise<void>{this.retire();await this.#active?.done;}
  #validId(value:unknown):value is RpcId {
    return (typeof value==="number"&&Number.isSafeInteger(value))||
      (boundedText(value,128)&&!this.#bridge.containsSecret(value));
  }
  async #send(message:Wire):Promise<void>{
    if(this.#closed)return;
    try{await this.#emit(message);}catch{this.retire();}
  }

  async receive(message:unknown):Promise<void>{
    if(this.#closed)return;
    const candidateId=isRecord(message)&&this.#validId(message.id)?message.id:null;
    const isNotification=isRecord(message)&&!Object.hasOwn(message,"id")&&message.jsonrpc==="2.0"&&typeof message.method==="string";
    if(!allowed(message,["jsonrpc","method"],["id","params"])||message.jsonrpc!=="2.0"||
      !boundedText(message.method,128)||(Object.hasOwn(message,"params")&&!isRecord(message.params))){
      if(!isNotification)await this.#send(protocolError(candidateId,"invalid"));
      return;
    }
    const method=message.method,params=message.params;
    if(!Object.hasOwn(message,"id")){
      // Notifications are one-way. Invalid/unknown/cancelled IDs ignored;
      // cancellation reason is never logged or echoed.
      if(method==="notifications/initialized"&&this.#state==="awaiting_initialized"&&emptyParams(params))
        this.#state="ready";
      else if(method==="notifications/cancelled"&&allowed(params,["requestId"],["reason","_meta"])&&
        meta(params)&&this.#validId(params.requestId)&&
        (!Object.hasOwn(params,"reason")||boundedText(params.reason,1024))&&this.#active?.id===params.requestId){
        this.#active.cancelled=true;this.#active.controller.abort();
      }
      return;
    }
    const id=message.id;
    if(!this.#validId(id)||this.#ids.has(id)){await this.#send(protocolError(null,"invalid"));return;}
    if(this.#ids.size>=MAX_REQUEST_IDS){await this.#send(protocolError(id,"limit"));this.retire();return;}
    this.#ids.add(id);

    if(method==="initialize"){
      if(this.#state!=="new"){await this.#send(protocolError(id,"invalid"));return;}
      if(!allowed(params,["protocolVersion","capabilities","clientInfo"],["_meta"])||!meta(params)||
        typeof params.protocolVersion!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(params.protocolVersion)||
        !isRecord(params.capabilities)||!isRecord(params.clientInfo)||
        !boundedText(params.clientInfo.name,128)||!boundedText(params.clientInfo.version,128)){
        await this.#send(protocolError(id,"params"));return;
      }
      // A request for another revision receives the sole revision supported;
      // a client must disconnect if it cannot use that legacy lifecycle.
      this.#state="awaiting_initialized";
      await this.#send(result(id,{protocolVersion:LEGACY_MCP_VERSION,
        capabilities:{tools:{listChanged:false}},serverInfo:{name:"uap-read-only-local-host",version:"0.1.0"}}));
      return;
    }
    if(method==="ping"){
      await this.#send(emptyParams(params)?result(id,{}):protocolError(id,"params"));return;
    }
    if(method!=="tools/list"&&method!=="tools/call"){
      // Includes modern server/discover, remote transport, resources/prompts,
      // arbitrary API execution, task/sampling/logging and unimplemented methods.
      await this.#send(protocolError(id,"method"));return;
    }
    if(this.#state!=="ready"){await this.#send(protocolError(id,"init"));return;}
    if(method==="tools/list"){
      // Static at most five entries; no cursor is ever issued.
      await this.#send(emptyParams(params)?result(id,{tools:tools(this.#bridge)}):protocolError(id,"params"));
      return;
    }
    if(!allowed(params,["name"],["arguments","_meta"])||!meta(params)||
      !boundedText(params.name,128)||
      (params.name!=="uap_room_status"&&!(params.name==="uap_environment_adapter_status"&&this.#bridge.adapterEnabled)&&
        !(params.name==="uap_room_repository_links"&&this.#bridge.repositoriesEnabled)&&
        !((params.name==="uap_room_template_catalog"||params.name==="uap_room_template_detail")&&this.#bridge.templatesEnabled))){
      await this.#send(protocolError(id,"params"));return;
    }
    const detail=params.name==="uap_room_template_detail";
    const selector=detail?parseHostTemplateSelector(params.arguments):undefined;
    if(detail?!selector:Object.hasOwn(params,"arguments")&&(!isRecord(params.arguments)||Object.keys(params.arguments).length!==0)){
      await this.#send(protocolError(id,"params"));return;
    }
    if(this.#active){await this.#send(protocolError(id,"busy"));return;}
    const now=performance.now();
    while(this.#reads.length&&now-this.#reads[0]>=60_000)this.#reads.shift();
    if(this.#reads.length>=MAX_CALLS_PER_MINUTE){await this.#send(protocolError(id,"rate"));return;}
    this.#reads.push(now);
    const active:Active={id,controller:new AbortController(),cancelled:false,done:Promise.resolve()};
    this.#active=active;
    active.done=this.#read(active,params.name as HostTool,selector);
    // No blocking the input reader on metadata HTTP: cancellation can abort
    // the one outstanding request, and a second one is rejected as busy.
  }
  async #read(active:Active,tool:HostTool,selector?:HostTemplateSelector):Promise<void>{
    const deadline=AbortSignal.timeout(this.#bridge.timeoutMs);
    const signal=AbortSignal.any([deadline,active.controller.signal]);
    let payload:Record<string,unknown>;
    try{
      const data=await this.#bridge.call(tool,signal,selector);
      signal.throwIfAborted();
      payload=toolResult(data);
    }catch(error){payload=toolFailure(deadline.aborted?new HostBridgeError("timeout"):error);}
    try{
      if(!this.#closed&&!active.cancelled&&this.#active===active){
        // Do not let a late success overtake a deadline or revoke/cancel.
        if(deadline.aborted)payload=toolFailure(new HostBridgeError("timeout"));
        await this.#send(result(active.id,payload));
      }
    }finally{if(this.#active===active)this.#active=undefined;}
  }
}
