/** Explicit, host-owned read-only adapter for a developer-provided 2D or opt-in 3D game
 * state reader. No screen scraping, remote I/O, input injection or engine API
 * discovery. The host must supply a reader and authorize each observation. */
import { createHash, randomUUID } from "node:crypto";
import { CoordinateFrame, CoordinateSpace, CoordinateUnit, CoordinateOrigin } from "../environment/coordinates.js";
import { EvidenceSource, type AdapterDescriptor, type ElementSnapshot, type EnvironmentEvent, type EnvironmentObservation, type ObservationRequest, type ReadOnlyEnvironmentAdapter } from "../environment/models.js";
import { PlatformError, ValidationError } from "../platform/models.js";

const MAX_ENTITIES = 512;
const MAX_EVENTS = 128;
const MAX_AGE_MS = 5_000;
const ROLES = ["player","npc","obstacle","object","zone"] as const;
const KINDS = ["entity_moved","game_paused","game_resumed","collision_reported"] as const;
const idPattern = /^[A-Za-z0-9:_-]{1,120}$/;
type RecordValue = Record<string, unknown>;
type GameKind = typeof KINDS[number];

function record(value: unknown, name: string): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ValidationError(name+" must be an object");
  return value as RecordValue;
}
function id(value: unknown, name: string): string {
  if (typeof value !== "string" || !idPattern.test(value)) throw new ValidationError(name+" must be a bounded opaque identifier");
  return value;
}
function finite(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 1e9) throw new ValidationError(name+" must be a finite world coordinate within the supported range");
  return value;
}
function date(value: unknown, name: string): number {
  if(typeof value !== "string" || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) throw new ValidationError(name+" must be an ISO UTC instant");
  const stamp=Date.parse(value);
  if(!Number.isFinite(stamp) || new Date(stamp).toISOString()!==value) throw new ValidationError(name+" must be a valid timestamp");
  return stamp;
}
function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
function integer(value: unknown,name:string):number {
  if(typeof value!=="number" || !Number.isSafeInteger(value) || value<0) throw new ValidationError(name+" must be a non-negative safe integer");
  return value;
}
export interface GameStateAdapterOptions {
  readonly environmentId: string;
  /** Explicit dimension; V1 remains 2D, V2 supplies world-axis 3D AABBs. */
  readonly dimension?: "2d" | "3d";
  /** Only the host chooses this reader. It must return a fresh bounded snapshot. */
  readonly readState: () => Promise<unknown>;
  /** Rechecked after await, so an in-flight sample cannot survive revocation. */
  readonly authorize: (actor: string, environmentId: string) => boolean;
  readonly now?: () => number;
}
export class GameStateAdapter implements ReadOnlyEnvironmentAdapter {
  readonly descriptor: AdapterDescriptor;
  readonly #dimension: "2d" | "3d";
  readonly #environmentId:string;
  readonly #readState:()=>Promise<unknown>;
  readonly #authorize:(actor:string,environmentId:string)=>boolean;
  readonly #now:()=>number;
  #busy=false;
  #last: {instance:string;tick:number;timestamp:number;fingerprint:string}|null=null;
  #retired=new Set<string>();
  constructor(options:GameStateAdapterOptions){
    this.#dimension=options.dimension??"2d";
    if(this.#dimension!=="2d" && this.#dimension!=="3d") throw new ValidationError("Invalid game dimension");
    const three=this.#dimension==="3d";
    this.descriptor={
      adapterId:three?"game-state-3d":"game-state-2d",
      displayName:three?"Game state 3D (host SDK)":"Game state 2D (host SDK)",version:"1.0.0",
      supportedSpaces:[CoordinateSpace.GAME_WORLD],
      capabilities:["observe.game.entities",three?"observe.game.world-geometry-3d":"observe.game.world-geometry","observe.game.events"],
      metadata:{mode:"explicit_host_reader",projection:"not_available",actions:"not_exposed",labels:"never_collected",dimension:this.#dimension},
    };
    this.#environmentId=id(options.environmentId,"environmentId");
    this.#readState=options.readState;this.#authorize=options.authorize;this.#now=options.now??Date.now;
  }
  async observe(request:ObservationRequest):Promise<EnvironmentObservation>{
    const actor=request.requestedBy;
    if(request.environmentId!==this.#environmentId || !this.#authorize(actor,this.#environmentId)) throw new PlatformError("Game observation is not authorized",403);
    if(request.includeVisualEvidence || request.includeLabels || request.includePageTitle) throw new ValidationError("Game adapter only supplies allowlisted structural state");
    if(this.#busy) throw new PlatformError("Game observation already in flight",409);
    this.#busy=true;
    try{
      const payload=record(await this.#readState(),"game state");
      if(!this.#authorize(actor,this.#environmentId)) throw new PlatformError("Game observation authorization changed",403);
      const three=this.#dimension==="3d";
      if(payload.schemaVersion!==(three?2:1) || payload.environmentId!==this.#environmentId || typeof payload.paused!=="boolean" || typeof payload.truncated!=="boolean") throw new ValidationError("Invalid game state contract or scope");
      const instance=id(payload.instanceId,"instanceId");
      const tick=integer(payload.tick,"tick");
      const stamp=date(payload.capturedAt,"capturedAt");
      const now=this.#now();
      if(!Number.isFinite(now)||stamp>now+1000||stamp<now-MAX_AGE_MS) throw new ValidationError("Game state is stale or future-dated");
      if(this.#last && stamp<this.#last.timestamp) throw new ValidationError("Game snapshot timestamp moved backwards");
      if(this.#retired.has(instance)) throw new ValidationError("Retired game instance cannot be replayed");
      if(this.#last?.instance===instance && tick<this.#last.tick) throw new ValidationError("Game tick moved backwards");
      if(three && payload.basis!=="right_handed_y_up") throw new ValidationError("Unsupported 3D world basis");
      const frameId="game:"+digest(this.#environmentId,instance,...(three?["3d"]:[]));
      // Never invent a two-dimensional projection for a 3D world. Its AABB
      // gets an explicit separate geometry field and no pixel-capable frame.
      const frames=three?[]:[new CoordinateFrame({frameId,space:CoordinateSpace.GAME_WORLD,unit:CoordinateUnit.WORLD,origin:CoordinateOrigin.TOP_LEFT,width:finite(payload.width,"world width"),height:finite(payload.height,"world height"),screenOffsetX:null,screenOffsetY:null})];
      if(!Array.isArray(payload.entities)||payload.entities.length>MAX_ENTITIES) throw new ValidationError("Game entity limit exceeded or invalid");
      const seen=new Set<string>();
      const elements:ElementSnapshot[]=payload.entities.map(raw=>{
        const e=record(raw,"game entity"), source=id(e.id,"entity id");
        if(seen.has(source)) throw new ValidationError("Duplicate game entity identity"); seen.add(source);
        if(!ROLES.includes(e.role as typeof ROLES[number])) throw new ValidationError("Unknown game entity role");
        const x=finite(e.x,"entity x"),y=finite(e.y,"entity y"),w=finite(e.width,"entity width"),h=finite(e.height,"entity height");
        if(w<0||h<0) throw new ValidationError("Game entity extents must be non-negative");
        const elementId="game:"+digest(this.#environmentId,instance,source,...(three?["3d"]:[]));
        if(three){
          const z=finite(e.z,"entity z"),d=finite(e.depth,"entity depth");
          if(d<0) throw new ValidationError("Game entity extents must be non-negative");
          return {elementId,role:e.role as string,worldGeometry3D:{frameId,basis:"right_handed_y_up",unit:"world",bounds:{x,y,z,width:w,height:h,depth:d}}};
        }
        return {elementId,role:e.role as string,frameId,bounds:{x,y,width:w,height:h}};
      });
      if(!Array.isArray(payload.events)||payload.events.length>MAX_EVENTS) throw new ValidationError("Game event limit exceeded or invalid");
      const seenEvents=new Set<string>();
      const events:EnvironmentEvent[]=payload.events.map(raw=>{
        const event=record(raw,"game event"),eid=id(event.id,"event id"),kind=event.kind as GameKind;
        if(seenEvents.has(eid)||!KINDS.includes(kind)) throw new ValidationError("Duplicate or unsupported game event");seenEvents.add(eid);
        const occurred=date(event.occurredAt,"event timestamp");
        const eventTick=integer(event.tick,"event tick");
        if(occurred>stamp||occurred<stamp-MAX_AGE_MS||eventTick>tick) throw new ValidationError("Game event is outside sample bounds");
        // Only event kind and opaque digest cross the contract; payload deliberately empty.
        return {eventId:"game:"+digest(this.#environmentId,instance,eid),eventType:kind,occurredAt:new Date(occurred).toISOString(),schemaVersion:1,sequence:eventTick,payload:{}};
      });
      // The same tick must identify the same geometry and event evidence.
      const fingerprint=digest(JSON.stringify([
        payload.paused,frames,payload.truncated,
        [...elements].sort((a,b)=>a.elementId.localeCompare(b.elementId)),
        [...events].sort((a,b)=>a.eventId.localeCompare(b.eventId)),
      ]));
      if(this.#last?.instance===instance && tick===this.#last.tick && fingerprint!==this.#last.fingerprint) throw new ValidationError("Game state changed without a new tick");
      if(this.#last && this.#last.instance!==instance){
        if(this.#retired.size>=64) throw new ValidationError("Game instance history limit reached; create a new authorized adapter");
        this.#retired.add(this.#last.instance);
      }
      this.#last={instance,tick,timestamp:stamp,fingerprint};
      return {observationId:randomUUID(),environmentId:this.#environmentId,adapterId:this.descriptor.adapterId,capturedAt:new Date(stamp).toISOString(),frames,elements,events,
        evidence:[{source:EvidenceSource.API,description:"Host-supplied bounded "+(three?"3D":"2D")+" game state, not screen projection or independent proof",reference:"game-sample:"+digest(this.#environmentId,instance,String(tick)),capturedAt:new Date(stamp).toISOString()}],
        metadata:{elementsTruncated:payload.truncated,eventsTruncated:payload.truncated,eventCoverage:"sample_only",gamePaused:payload.paused,gameTick:tick,sourceRevision:tick,sourceRevisionSemantics:"monotonic_tick",sourceIdentity:digest(this.#environmentId,instance),worldIdentity:digest(this.#environmentId,instance),eventSequenceSemantics:"sample_tick",screenProjectionAvailable:false,gameDimension:this.#dimension}};
    }finally{this.#busy=false;}
  }
}
