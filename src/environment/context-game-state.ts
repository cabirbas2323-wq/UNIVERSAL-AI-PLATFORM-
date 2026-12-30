/** Trusted, explicitly local host game target-state projection. No network,
 * discovery, reader creation, action execution, or screen projection. */
import { AxisDirection, CoordinateOrigin, CoordinateSpace, CoordinateUnit } from "./coordinates.js";
import { validWorldGeometry, validWorldIdentity, worldGeometry2D } from "./action-verification.js";
import { EvidenceSource, type EnvironmentObservation } from "./models.js";
import { validCatalogElementId } from "./context-element-catalog.js";
import type { ObservationReference } from "./context.js";
import { MAX_ENTITIES } from "../adapters/game-stream/protocol.js";

type Base = {
  readonly environmentId: string;
  readonly observation: ObservationReference;
  /** Opaque world identity from the authorized host game adapter. */
  readonly worldIdentity: string;
  /** Existing host-reported API evidence reference, not independent proof. */
  readonly sampleEvidenceRef: string;
  readonly tick: number;
  readonly paused: boolean;
  readonly observedEntityCount: number;
  readonly entitiesTruncated: boolean;
  readonly screenProjectionAvailable: false;
};
export type StructuralGameState = Base & (
  | { readonly adapterId: "game-state-2d"; readonly dimension: "2d";
      readonly world: { readonly frameId: string; readonly basis: "x_right_y_down"; readonly unit: "world";
        readonly sourceUnit: "world" | null; readonly width: number; readonly height: number } }
  | { readonly adapterId: "game-state-3d"; readonly dimension: "3d";
      /** No synthetic extents or camera frame; frame ID is null for an empty sample. */
      readonly world: { readonly frameId: string | null; readonly basis: "right_handed_y_up"; readonly unit: "world";
        readonly sourceUnit: "world" | "block" | "node" | null } }
);

const gameId = /^[A-Za-z0-9:_-]{1,120}$/;
const opaqueGameId = /^game:[a-f0-9]{64}$/;
const knownRoles = new Set(["player","npc","obstacle","object","zone"]);
function dimension(value:unknown):value is number {
  return typeof value==="number"&&Number.isFinite(value)&&value>0&&value<=1e9;
}
function integer(value:unknown):value is number {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=0;
}
function timestamp(value:unknown):value is string {
  return typeof value==="string"&&value.length===24&&Number.isFinite(Date.parse(value))&&
    new Date(value).toISOString()===value;
}

/** Same already-authorized observation only; null means unsupported or
 * insufficient/contradictory evidence. Does not claim a fresh reading now or
 * independent engine truth beyond the host's validated API sample. */
export function projectStructuralGameState(o:EnvironmentObservation):StructuralGameState|null {
  if (!o || (o.adapterId!=="game-state-2d"&&o.adapterId!=="game-state-3d") ||
      typeof o.environmentId!=="string"||!gameId.test(o.environmentId)||!validCatalogElementId(o.observationId)||!timestamp(o.capturedAt) ||
      !Array.isArray(o.elements)||o.elements.length>MAX_ENTITIES||!Array.isArray(o.frames)||
      !Array.isArray(o.evidence)||o.evidence.length>5_000) return null;
  const three=o.adapterId==="game-state-3d",m=o.metadata;
  if (!m||m.gameDimension!==(three?"3d":"2d")||!validWorldIdentity(m.worldIdentity)||
      m.sourceIdentity!==m.worldIdentity||!integer(m.gameTick)||m.sourceRevision!==m.gameTick||
      m.sourceRevisionSemantics!=="monotonic_tick"||typeof m.gamePaused!=="boolean"||
      typeof m.elementsTruncated!=="boolean"||m.screenProjectionAvailable!==false) return null;
  const evidence=o.evidence.filter(e=>e?.source===EvidenceSource.API);
  if(evidence.length!==1||evidence[0].capturedAt!==o.capturedAt||typeof evidence[0].reference!=="string"||!/^game-sample:[a-f0-9]{64}$/.test(evidence[0].reference))return null;
  const source=m.sourceGameUnit;
  if(source!==undefined&&source!=="world"&&(!three||(source!=="block"&&source!=="node")))return null;
  const seen=new Set<string>();
  for(const e of o.elements){
    if(!e||typeof e.elementId!=="string"||!opaqueGameId.test(e.elementId)||seen.has(e.elementId)||!knownRoles.has(e.role))return null;
    seen.add(e.elementId);
  }
  const base:Base={environmentId:o.environmentId,observation:{observationId:o.observationId,capturedAt:o.capturedAt},
    worldIdentity:m.worldIdentity,sampleEvidenceRef:evidence[0].reference,tick:m.gameTick,paused:m.gamePaused,
    observedEntityCount:o.elements.length,entitiesTruncated:m.elementsTruncated,screenProjectionAvailable:false};
  if (!three) {
    if(o.frames.length!==1)return null;
    const frame=o.frames[0];
    if(!frame||frame.frameId!=="game:"+m.worldIdentity||frame.space!==CoordinateSpace.GAME_WORLD||
        frame.unit!==CoordinateUnit.WORLD||frame.origin!==CoordinateOrigin.TOP_LEFT||
        frame.xAxis!==AxisDirection.POSITIVE_RIGHT||frame.yAxis!==AxisDirection.POSITIVE_DOWN||
        frame.scaleFactor!==1||frame.screenOffsetX!==null||frame.screenOffsetY!==null||
        !dimension(frame.width)||!dimension(frame.height)||
        o.elements.some(e=>e.frameId!==frame.frameId||!worldGeometry2D(o,e)))return null;
    return {...base,adapterId:"game-state-2d",dimension:"2d",world:{
      frameId:frame.frameId,basis:"x_right_y_down",unit:"world",sourceUnit:source==="world"?"world":null,width:frame.width,height:frame.height}};
  }
  if(o.frames.length!==0)return null;
  let frameId:string|null=null;
  for(const e of o.elements){
    const g=e.worldGeometry3D;
    if(e.bounds!=null||e.frameId!=null||!validWorldGeometry(g)||!opaqueGameId.test(g.frameId)||
       (frameId!==null&&frameId!==g.frameId))return null;
    frameId=g.frameId;
  }
  return {...base,adapterId:"game-state-3d",dimension:"3d",world:{
    frameId,basis:"right_handed_y_up",unit:"world",sourceUnit:source==="world"||source==="block"||source==="node"?source:null}};
}
