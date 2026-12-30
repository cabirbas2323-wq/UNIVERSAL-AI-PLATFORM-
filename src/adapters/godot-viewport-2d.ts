/** Explicit, fixed-scope Godot host viewport projection. No game stream registration. */
import { createHash, randomUUID } from "node:crypto";
import { CoordinateFrame, CoordinateSpace, CoordinateUnit, type Rect } from "../environment/coordinates.js";
import { EvidenceSource, type EnvironmentObservation } from "../environment/models.js";
import { PlatformError, ValidationError } from "../platform/models.js";

const MAX_SELECTED = 64;
const MAX_COORDINATE = 1e9;
const MAX_VIEWPORT = 32768;
const ID = /^[A-Za-z0-9:_-]{1,120}$(?![\s\S])/;
export interface GodotViewport2DBinding {
  readonly actorId: string;
  readonly environmentId: string;
  readonly instanceId: string;
}
export interface GodotViewport2DRequest extends GodotViewport2DBinding {
  /** Caller allocates a new, strictly increasing sequence for every authorized read attempt. */
  readonly sequence: number;
  readonly permissionRevision: number;
}
export interface GodotViewport2DSample {
  readonly schemaVersion: 1;
  readonly request: GodotViewport2DRequest;
  readonly capturedAt: string;
  readonly viewport: { readonly width: number; readonly height: number };
  /** Only the fixed selected nodes. Omit no node: if any reference is invalid, the host rejects. */
  readonly bounds: readonly { readonly id: string; readonly bounds: Rect }[];
}
export interface GodotViewport2DOptions extends GodotViewport2DBinding {
  readonly adapterId: string;
  readonly selectedIds: readonly string[];
  /** Explicit host policy: null denies. Revision must increase on every effective policy change. */
  readonly permissionRevision: (binding: Readonly<GodotViewport2DBinding>) => number | null;
  /** Trusted Godot host callback bound to the one fixed Viewport, canvas and selected local Rect2s. */
  readonly readSample: (request: Readonly<GodotViewport2DRequest>) => unknown | Promise<unknown>;
  readonly now?: () => number;
}

function id(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}
function counter(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function shape(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  const exact = Reflect.ownKeys(value);
  return exact.length === fields.length && fields.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && "value" in descriptor;
  });
}
function numeric(value: unknown, lower = -MAX_COORDINATE, upper = MAX_COORDINATE): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= lower && value <= upper;
}
const fields = ["actorId", "environmentId", "instanceId", "sequence", "permissionRevision"] as const;
function requestMatches(value: unknown, expected: GodotViewport2DRequest): boolean {
  return shape(value, fields) && fields.every(key => value[key] === expected[key]);
}
function timestamp(value: unknown): number {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
}
function rect(value: unknown): Rect | undefined {
  if (!shape(value, ["x","y","width","height"])) return;
  const { x, y, width, height } = value;
  if (!numeric(x) || !numeric(y) || !numeric(width, 0) || !numeric(height, 0) ||
      !numeric(x + width) || !numeric(y + height)) return;
  return {x,y,width,height};
}

export class GodotViewport2DReader {
  readonly #binding: Readonly<GodotViewport2DBinding>;
  readonly #adapterId: string;
  readonly #selected: readonly string[];
  readonly #policy: GodotViewport2DOptions["permissionRevision"];
  readonly #read: GodotViewport2DOptions["readSample"];
  readonly #now: () => number;
  readonly #salt = randomUUID();
  #lastSequence = -1;
  #lastPermission = -1;
  #lastTime = -Infinity;
  #busy = false;
  constructor(options: GodotViewport2DOptions) {
    if (!id(options.adapterId) || !id(options.actorId) || !id(options.environmentId) || !id(options.instanceId) ||
        typeof options.permissionRevision !== "function" || typeof options.readSample !== "function" ||
        !Array.isArray(options.selectedIds) || options.selectedIds.length < 1 || options.selectedIds.length > MAX_SELECTED ||
        !options.selectedIds.every(id) || new Set(options.selectedIds).size !== options.selectedIds.length) {
      throw new ValidationError("Invalid fixed Godot viewport configuration");
    }
    this.#binding = Object.freeze({actorId:options.actorId, environmentId:options.environmentId, instanceId:options.instanceId});
    this.#adapterId = options.adapterId;
    this.#selected = Object.freeze([...options.selectedIds]);
    this.#policy = options.permissionRevision;
    this.#read = options.readSample;
    this.#now = options.now ?? Date.now;
  }
  #requirePermission(revision: number): void {
    let actual: number | null = null;
    try { actual = this.#policy(this.#binding); } catch { /* unavailable denies */ }
    if (!counter(actual) || actual < this.#lastPermission) {
      throw new PlatformError("Godot viewport observation not authorized",403);
    }
    this.#lastPermission = actual;
    if (actual !== revision) throw new PlatformError("Godot viewport observation not authorized",403);
  }
  #digest(parts: readonly (string | number)[]): string {
    return createHash("sha256").update(JSON.stringify([this.#salt,this.#adapterId,...parts])).digest("hex");
  }
  async readProjection(input: GodotViewport2DRequest): Promise<EnvironmentObservation> {
    if (!shape(input,fields) || !counter(input.sequence) || !counter(input.permissionRevision) ||
        input.actorId !== this.#binding.actorId || input.environmentId !== this.#binding.environmentId ||
        input.instanceId !== this.#binding.instanceId) {
      throw new ValidationError("Invalid Godot viewport request scope");
    }
    const request = Object.freeze({...this.#binding,sequence:input.sequence,permissionRevision:input.permissionRevision});
    if (this.#busy || request.sequence <= this.#lastSequence) {
      throw new PlatformError("Godot viewport read is stale or busy",409);
    }
    this.#requirePermission(request.permissionRevision);
    this.#busy = true;
    this.#lastSequence = request.sequence;
    try {
      let raw: unknown;
      try { raw = await this.#read(request); }
      catch { throw new PlatformError("Godot viewport reader failed",502); }
      this.#requirePermission(request.permissionRevision);
      if (!shape(raw,["schemaVersion","request","capturedAt","viewport","bounds"]) || raw.schemaVersion !== 1 ||
          !requestMatches(raw.request,request) || !shape(raw.viewport,["width","height"]) ||
          !numeric(raw.viewport.width,1,MAX_VIEWPORT) || !numeric(raw.viewport.height,1,MAX_VIEWPORT) ||
          !Array.isArray(raw.bounds) || raw.bounds.length !== this.#selected.length) {
        throw new ValidationError("Invalid Godot viewport sample");
      }
      const time = timestamp(raw.capturedAt);
      let now: number;
      try { now = this.#now(); } catch { throw new PlatformError("Godot viewport clock unavailable",502); }
      if (!Number.isFinite(time) || !Number.isFinite(now) || time < now - 5000 || time > now + 1000 || time < this.#lastTime) {
        throw new ValidationError("Godot viewport sample is stale or unordered");
      }
      const view = this.#digest([request.permissionRevision]);
      const frameId = "godot-viewport:"+view;
      const frame = new CoordinateFrame({frameId,space:CoordinateSpace.VIEWPORT,unit:CoordinateUnit.PIXEL,
        width:raw.viewport.width,height:raw.viewport.height,screenOffsetX:null,screenOffsetY:null});
      const projected = new Map<string,Rect>();
      for (const entry of raw.bounds) {
        if (!shape(entry,["id","bounds"]) || !id(entry.id) || !this.#selected.includes(entry.id) || projected.has(entry.id)) {
          throw new ValidationError("Invalid Godot viewport selection");
        }
        const bounds = rect(entry.bounds);
        if (!bounds) throw new ValidationError("Invalid Godot viewport bounds");
        projected.set(entry.id,bounds);
      }
      const elements = this.#selected.map(selected => ({
        elementId:"godot-object:"+this.#digest([view,selected]),role:"game_object",frameId,bounds:projected.get(selected)!,
        visible:null,enabled:null,
      }));
      this.#requirePermission(request.permissionRevision);
      this.#lastTime = time;
      const capturedAt = new Date(time).toISOString();
      return {
        observationId:randomUUID(),adapterId:this.#adapterId,environmentId:this.#binding.environmentId,capturedAt,
        frames:[frame],elements,events:[],
        evidence:[{source:EvidenceSource.STRUCTURAL,description:"Bounded host-projected Godot 2D viewport geometry.",
          reference:"godot-projection:"+this.#digest([view,request.sequence]),capturedAt}],
        metadata:{sourceIdentity:view,documentIdentity:view,sourceRevision:request.sequence,
          sourceRevisionSemantics:"monotonic_revision",elementsTruncated:true,eventCoverage:"unknown",
          projection:"godot_2d_viewport_aabb"},
      };
    } finally { this.#busy = false; }
  }
}
