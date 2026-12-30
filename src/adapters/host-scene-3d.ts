/** Trusted host, fixed local scene/actor binding. No app control, discovery,
 * paths, file reads, gameplay fields, or implicit HTTP/MCP registration. */
import {createHash,randomUUID} from "node:crypto";
import {EvidenceSource,type AdapterDescriptor,type ElementSnapshot,type EnvironmentObservation,
  type ObservationRequest,type ReadOnlyEnvironmentAdapter} from "../environment/models.js";
import {PlatformError,ValidationError} from "../platform/models.js";

const MAX_OBJECTS=512,MAX_AGE_MS=5_000,MAX_COORDINATE=1e9;
const opaque=/^[a-f0-9]{12}4[a-f0-9]{3}[89ab][a-f0-9]{15}$/;
const environment=/^[A-Za-z0-9:_-]{1,120}$/;
const id=(value:unknown,pattern:RegExp):value is string=>typeof value==="string"&&pattern.test(value);
const integer=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0;
const coord=(value:unknown):value is number=>typeof value==="number"&&Number.isFinite(value)&&Math.abs(value)<=MAX_COORDINATE;
const digest=(parts:readonly unknown[])=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
function exact(value:unknown,keys:readonly string[]):value is Record<string,unknown>{
  if(!value||typeof value!=="object"||Array.isArray(value)||![null,Object.prototype].includes(Object.getPrototypeOf(value)))return false;
  const properties=Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(properties).length===keys.length&&keys.every(key=>
    Object.hasOwn(properties,key)&&properties[key].enumerable&&Object.hasOwn(properties[key],"value"));
}
function timestamp(value:unknown):number{
  if(typeof value!=="string"||value.length!==24)return NaN;
  const ms=Date.parse(value);return Number.isFinite(ms)&&new Date(ms).toISOString()===value?ms:NaN;
}
export interface HostSceneBinding {
  readonly adapterId:"scene-state-3d";
  readonly environmentId:string;
  readonly actorId:string;
  /** One fixed opaque UUID4 hex per explicitly configured scene selection. */
  readonly instanceId:string;
}
export interface HostScene3DOptions {
  readonly environmentId:string;
  readonly actorId:string;
  readonly instanceId:string;
  /** Trusted host-supplied reader; no path or command arguments. */
  readonly readState:()=>unknown|Promise<unknown>;
  /** null denies. A nonnegative safe integer denotes an existing live grant
   * revision, incremented on EVERY effective policy change, including revoke/regrant. */
  readonly authorizationRevision:(binding:HostSceneBinding)=>number|null;
  readonly now?:()=>number;
}
export class HostScene3DAdapter implements ReadOnlyEnvironmentAdapter {
  readonly descriptor:AdapterDescriptor={adapterId:"scene-state-3d",displayName:"Local 3D scene (Blender host SDK)",
    version:"1.0.0",supportedSpaces:[],capabilities:["observe.scene.world-geometry-3d"],
    metadata:{mode:"explicit_host_reader",sourceUnit:"blender_unit",projection:"not_available",actions:"not_exposed",labels:"never_collected"}};
  readonly #binding:HostSceneBinding;
  readonly #read:HostScene3DOptions["readState"];
  readonly #authorize:HostScene3DOptions["authorizationRevision"];
  readonly #now:()=>number;
  readonly #salt=randomUUID();
  #busy=false;
  #last:{sequence:number;captured:number}|null=null;
  constructor(options:HostScene3DOptions){
    if(!options||!id(options.environmentId,environment)||!id(options.actorId,environment)||
       !id(options.instanceId,opaque)||typeof options.readState!=="function"||typeof options.authorizationRevision!=="function"||
       (options.now!==undefined&&typeof options.now!=="function"))throw new ValidationError("Invalid local scene binding");
    this.#binding=Object.freeze({adapterId:"scene-state-3d",environmentId:options.environmentId,actorId:options.actorId,instanceId:options.instanceId});
    this.#read=options.readState;this.#authorize=options.authorizationRevision;this.#now=options.now??Date.now;
  }
  #revision():number|null{
    try{const value=this.#authorize(this.#binding);return integer(value)?value:null;}catch{return null;}
  }
  async observe(request:ObservationRequest):Promise<EnvironmentObservation>{
    if(!request||request.environmentId!==this.#binding.environmentId||request.requestedBy!==this.#binding.actorId)
      throw new PlatformError("Local scene observation is not authorized",403);
    const revision=this.#revision();
    if(revision===null)throw new PlatformError("Local scene observation is not authorized",403);
    if(request.includeLabels||request.includePageTitle||request.includeVisualEvidence)
      throw new ValidationError("Local scene adapter only reports structural world bounds");
    if(this.#busy)throw new PlatformError("Local scene observation already in flight",409);
    this.#busy=true;
    try{
      let raw:unknown;
      try{raw=await this.#read();}catch{throw new ValidationError("Local scene sample unavailable");}
      if(this.#revision()!==revision)throw new PlatformError("Local scene authorization changed",403);
      try{
        if(!exact(raw,["schemaVersion","environmentId","instanceId","sequence","capturedAt","basis","sourceUnit","objects"])||
           raw.schemaVersion!==1||raw.environmentId!==this.#binding.environmentId||raw.instanceId!==this.#binding.instanceId||
           !integer(raw.sequence)||raw.sequence===0||raw.basis!=="right_handed_y_up"||raw.sourceUnit!=="blender_unit"||
           !Array.isArray(raw.objects)||raw.objects.length>MAX_OBJECTS)throw new Error();
        const sequence=raw.sequence,objects=raw.objects,captured=timestamp(raw.capturedAt),now=this.#now();
        if(!Number.isSafeInteger(now)||!Number.isFinite(captured)||captured>now||now-captured>MAX_AGE_MS||
           (this.#last&&(sequence<=this.#last.sequence||captured<this.#last.captured)))throw new Error();
        const worldIdentity=digest([this.#salt,this.#binding.environmentId,this.#binding.instanceId]);
        const frameId="scene:"+worldIdentity,seen=new Set<string>();
        const elements:ElementSnapshot[]=[];
        for(const item of objects){
          if(!exact(item,["id","x","y","z","width","height","depth"])||!id(item.id,opaque)||seen.has(item.id)||
             !coord(item.x)||!coord(item.y)||!coord(item.z)||!coord(item.width)||!coord(item.height)||!coord(item.depth)||
             item.width<0||item.height<0||item.depth<0||!coord(item.x+item.width)||!coord(item.y+item.height)||!coord(item.z+item.depth))throw new Error();
          seen.add(item.id);
          elements.push({elementId:"scene:"+digest([worldIdentity,item.id]),role:"object",worldGeometry3D:{
            frameId,basis:"right_handed_y_up",unit:"world",bounds:{x:item.x,y:item.y,z:item.z,width:item.width,height:item.height,depth:item.depth}}});
        }
        elements.sort((a,b)=>a.elementId<b.elementId?-1:a.elementId>b.elementId?1:0);
        const observation:EnvironmentObservation={adapterId:"scene-state-3d",environmentId:this.#binding.environmentId,
          observationId:randomUUID(),capturedAt:new Date(captured).toISOString(),frames:[],elements,events:[],
          evidence:[{source:EvidenceSource.API,description:"Host-supplied selected Blender mesh AABB; not screen or game state",
            reference:"scene-sample:"+digest([worldIdentity,sequence,captured,elements]),capturedAt:new Date(captured).toISOString()}],
          // Explicitly bounded selection, not the entire scene. No gameplay,
          // physics tick/pause or implicit event coverage.
          metadata:{sourceIdentity:worldIdentity,sourceRevision:sequence,sourceRevisionSemantics:"monotonic_revision",
            worldIdentity,sourceSceneUnit:"blender_unit",elementsTruncated:true,eventCoverage:"unknown",screenProjectionAvailable:false}};
        if(this.#revision()!==revision)throw new PlatformError("Local scene authorization changed",403);
        this.#last={sequence,captured};
        return observation;
      }catch(error){
        if(error instanceof PlatformError&&error.statusCode===403)throw error;
        throw new ValidationError("Invalid, stale or unsupported local scene sample");
      }
    }finally{this.#busy=false;}
  }
}
