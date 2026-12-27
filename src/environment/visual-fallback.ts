/** Optional host-local visual fallback. Computes coarse sampled RGB-change
 * evidence, never retains pixels or sends screenshots, labels, OCR or actions.
 * Scope, capture and permission callbacks are owned by the local host. */
import { createHash,randomUUID } from "node:crypto";
import { PlatformError,ValidationError } from "../platform/models.js";
import { diagnoseStructuralElement } from "./context.js";
import { EvidenceSource,type Evidence,type EnvironmentObservation } from "./models.js";

const GRID=8, PROBES=4, THRESHOLD=24, MAX_PIXELS=8_388_608, MAX_AGE=5000;
const id=(value:unknown):value is string=>typeof value==="string"&&value.length>0&&value.length<=512&&value===value.trim()&&!/[\u0000-\u001f\u007f]/u.test(value);
const timestamp=(value:unknown):number=>typeof value==="string"&&value.length<=64?Date.parse(value):NaN;
export interface VisualPixelSample {
  readonly environmentId:string;
  /** Host-provided opaque identity for the same application surface. */
  readonly surfaceIdentity:string;
  readonly capturedAt:string;
  readonly width:number;
  readonly height:number;
  /** Opaque RGBA8, row-major. No file paths, encoded images or network input. */
  readonly rgba:Uint8Array;
}
export interface VisualStructuralEvidence {
  readonly observationId:string;
  readonly documentIdentity:string|null;
  readonly pageOrigin:string|null;
  readonly viewport: { readonly width:number;readonly height:number }|null;
  readonly viewportIdentity:string|null;
}
export interface VisualFallbackOptions {
  readonly ownerId:string; readonly environmentId:string; readonly structuralAdapterId:string;
  readonly authorize:(actor:string,environmentId:string)=>boolean;
  readonly capture:(scope:{actor:string;environmentId:string;structuralEvidence:VisualStructuralEvidence})=>Promise<VisualPixelSample>;
  readonly now?:()=>number;
}
export interface VisualFallbackRequest {
  readonly requestedBy:string;
  readonly includeVisualEvidence:boolean;
  readonly structural:EnvironmentObservation;
  readonly elementId:string;
}
export interface VisualFallbackEvidence {
  readonly schemaVersion:1;
  readonly status:"sampled"|"not_needed";
  readonly observationId:string;
  readonly relation:"initial"|"comparable"|"surface_changed"|"not_applicable";
  readonly changedCells:readonly {readonly column:number;readonly row:number}[];
  readonly gridSize:8;
  readonly method:"sampled_mean_rgb";
  readonly threshold:24;
  readonly evidence:Evidence|null;
}
type Baseline={key:string;stamp:number;means:Float64Array};
/** Sample up to 1,024 evenly spaced pixels. Cell means stay in memory only.
 * Bright/color changes below this threshold or between probes can be missed. */
function project(sample:VisualPixelSample):Float64Array{
  const {width:w,height:h,rgba}=sample;
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<GRID||h<GRID||w>4096||h>4096||w*h>MAX_PIXELS||
      !(rgba instanceof Uint8Array)||!(rgba.buffer instanceof ArrayBuffer)||rgba.byteLength!==w*h*4) throw new ValidationError("Invalid or oversized RGBA visual sample");
  const means=new Float64Array(GRID*GRID*3);
  for(let y=0;y<GRID;y++)for(let x=0;x<GRID;x++){
    const cell=3*(y*GRID+x);
    for(let py=0;py<PROBES;py++)for(let px=0;px<PROBES;px++){
      const ix=Math.floor((x+(px+.5)/PROBES)*w/GRID),iy=Math.floor((y+(py+.5)/PROBES)*h/GRID);
      const index=(iy*w+ix)*4;
      if(rgba[index+3]!==255) throw new ValidationError("Sampled pixels must be opaque (host must composite explicitly)");
      for(let c=0;c<3;c++)means[cell+c]+=rgba[index+c]/(PROBES*PROBES);
    }
  }
  return means;
}
export class VisualFallbackSession{
  readonly #options:VisualFallbackOptions;
  readonly #now:()=>number;
  #baseline:Baseline|null=null;
  #busy=false;
  #generation=0;
  constructor(options:VisualFallbackOptions){
    if(!id(options.ownerId)||!id(options.environmentId)||!id(options.structuralAdapterId))throw new ValidationError("Invalid visual fallback scope");
    this.#options={...options};this.#now=options.now??Date.now;
  }
  reset():void{this.#baseline=null;this.#generation++;}
  #allowed(actor:string):boolean{return actor===this.#options.ownerId&&this.#options.authorize(actor,this.#options.environmentId);}
  async sample(request:VisualFallbackRequest):Promise<VisualFallbackEvidence>{
    const actor=request.requestedBy;
    if(!this.#allowed(actor)){if(actor===this.#options.ownerId)this.reset();throw new PlatformError("Visual observation not authorized",403);}
    if(request.includeVisualEvidence!==true)throw new PlatformError("Explicit visual observation opt-in required",403);
    if(this.#busy)throw new PlatformError("Visual capture already in progress",409);
    const o=request.structural;
    if(o.environmentId!==this.#options.environmentId||o.adapterId!==this.#options.structuralAdapterId||!id(o.observationId)||!id(request.elementId))throw new ValidationError("Structural evidence is outside visual fallback scope");
    const requestedAt=this.#now(),structuralAt=timestamp(o.capturedAt);
    if(!Number.isFinite(requestedAt)||!Number.isFinite(structuralAt)||structuralAt>requestedAt||structuralAt<requestedAt-MAX_AGE)throw new ValidationError("Structural observation stale or future-dated");
    const findings=diagnoseStructuralElement(o,request.elementId).findings.map(f=>f.code);
    const observationId=o.observationId;
    const frame=o.frames.find(f=>f.space==="viewport");
    const structuralEvidence:VisualStructuralEvidence={
      observationId,documentIdentity:typeof o.metadata.documentIdentity==="string"&&/^[a-f0-9]{64}$/.test(o.metadata.documentIdentity)?o.metadata.documentIdentity:null,
      pageOrigin:typeof o.metadata.pageOrigin==="string"&&o.metadata.pageOrigin.length<=2048?o.metadata.pageOrigin:null,
      viewport:frame?{width:frame.width,height:frame.height}:null,
      viewportIdentity:typeof o.metadata.visualViewportIdentity==="string"&&/^[a-f0-9]{64}$/.test(o.metadata.visualViewportIdentity)?o.metadata.visualViewportIdentity:null
    };
    const resultBase={schemaVersion:1 as const,observationId,gridSize:GRID as 8,method:"sampled_mean_rgb" as const,threshold:THRESHOLD as 24};
    // A hidden element is already explained structurally; do not capture just
    // because its geometry is missing. Other known results also avoid capture.
    if(findings.includes("visibility_reported_hidden")||!findings.some(f=>f==="not_observed"||f==="geometry_unavailable"||f==="visibility_unreported")){
      return {...resultBase,status:"not_needed",relation:"not_applicable",changedCells:[],evidence:null};
    }
    const generation=this.#generation;
    this.#busy=true;
    try{
      const visual=await this.#options.capture({actor,environmentId:this.#options.environmentId,structuralEvidence});
      if(generation!==this.#generation||!this.#allowed(actor)){this.reset();throw new PlatformError("Visual permission or session changed during capture",403);}
      const at=timestamp(visual.capturedAt),now=this.#now();
      if(visual.environmentId!==this.#options.environmentId||!id(visual.surfaceIdentity)||!Number.isFinite(now)||!Number.isFinite(at)||
         at<requestedAt||at<now-MAX_AGE||at>now|| (this.#baseline!==null&&at<=this.#baseline.stamp))throw new ValidationError("Visual sample scope, freshness or ordering invalid");
      const means=project(visual);
      const key=createHash("sha256").update(JSON.stringify([visual.surfaceIdentity,visual.width,visual.height])).digest("hex");
      const prior=this.#baseline && at-this.#baseline.stamp<=120_000?this.#baseline:null;
      const relation=!prior?"initial":prior.key===key?"comparable":"surface_changed";
      const changedCells:{column:number;row:number}[]=[];
      if(prior&&relation==="comparable")for(let i=0;i<GRID*GRID;i++){
        if([0,1,2].some(c=>Math.abs(means[3*i+c]-prior.means[3*i+c])>=THRESHOLD))changedCells.push({column:i%GRID,row:Math.floor(i/GRID)});
      }
      this.#baseline={key,stamp:at,means};
      return {...resultBase,status:"sampled",relation,changedCells,evidence:{source:EvidenceSource.VISUAL,reference:"visual-sample:"+randomUUID(),capturedAt:new Date(at).toISOString(),description:"Coarse sampled RGB change only; object identity, exact changes, visibility, action success and OCR are not established."}};
    }finally{this.#busy=false;}
  }
}
