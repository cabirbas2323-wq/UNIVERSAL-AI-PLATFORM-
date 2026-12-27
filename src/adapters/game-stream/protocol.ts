import { ValidationError } from "../../platform/models.js";

export const MAX_FRAME_BYTES = 256 * 1024;
export const MAX_ENTITIES = 512;
export const MAX_EVENTS = 128;
export const MAX_AGE_MS = 5_000;
const roles = ["player", "npc", "obstacle", "object", "zone"] as const;
const kinds = ["entity_moved", "game_paused", "game_resumed", "collision_reported"] as const;

export interface GameScope {
  readonly environmentId: string;
  readonly instanceId: string;
  readonly frame: GameFrame;
}

export type GameFrame =
  | { readonly id: string; readonly basis: "x_right_y_down"; readonly unit: "world"; readonly width: number; readonly height: number }
  | { readonly id: string; readonly basis: "right_handed_y_up"; readonly unit: "world" | "block" | "node" };

export interface GameEntity {
  readonly id: string;
  readonly role: typeof roles[number];
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly z?: number;
  readonly depth?: number;
}

export interface GameEvent {
  readonly kind: typeof kinds[number];
  readonly tick: number;
  readonly occurredAt: string;
}

interface FrameHeader {
  readonly version: 1;
  readonly scope: GameScope;
  readonly seq: number;
  readonly tick: number;
  readonly capturedAt: string;
  readonly paused: boolean;
  readonly truncated: boolean;
  readonly events: readonly GameEvent[];
}

export type StreamFrame = FrameHeader & (
  | { readonly kind: "snapshot"; readonly entities: readonly GameEntity[] }
  | { readonly kind: "delta"; readonly base: number; readonly upsert: readonly GameEntity[]; readonly remove: readonly string[] }
);

const fields = ["version", "scope", "seq", "tick", "capturedAt", "paused", "truncated", "events", "kind"];
const idPattern = /^[A-Za-z0-9:_-]{1,120}$/;
const isoPattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

function fail(message: string): never {
  throw new ValidationError(message);
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("Expected a game object");
  return value as Record<string, unknown>;
}

function fieldsOnly(value: Record<string, unknown>, names: string[]): void {
  if (Object.keys(value).length !== names.length || names.some(name => !Object.hasOwn(value, name))) {
    fail("Unsupported or missing game fields");
  }
}

function id(value: unknown): string {
  if (typeof value !== "string" || !idPattern.test(value)) fail("Invalid opaque game identifier");
  return value;
}

function uint(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) fail("Invalid game integer");
  return value;
}

function number(value: unknown, minimum = -1e9): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > 1e9) {
    fail("Invalid game coordinate or extent");
  }
  return value;
}

export function gameTimestamp(value: unknown): number {
  if (typeof value !== "string" || !isoPattern.test(value)) fail("Invalid game timestamp");
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value) fail("Invalid game timestamp");
  return time;
}

function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") fail("Invalid game status");
  return value;
}

function list(value: unknown, maximum: number): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) fail("Invalid game list or limit exceeded");
  return value;
}

export function validateScope(value: unknown): GameScope {
  const scope = record(value);
  fieldsOnly(scope, ["environmentId", "instanceId", "frame"]);
  const raw = record(scope.frame);
  const frameId = id(raw.id);
  let frame: GameFrame;
  if (raw.basis === "x_right_y_down") {
    fieldsOnly(raw, ["id", "basis", "unit", "width", "height"]);
    if (raw.unit !== "world") fail("Unsupported 2D game frame unit");
    frame = { id: frameId, basis: raw.basis, unit: raw.unit, width: number(raw.width, Number.MIN_VALUE), height: number(raw.height, Number.MIN_VALUE) };
  } else {
    fieldsOnly(raw, ["id", "basis", "unit"]);
    if (raw.basis !== "right_handed_y_up" || (raw.unit !== "world" && raw.unit !== "block" && raw.unit !== "node")) {
      fail("Unsupported game frame");
    }
    frame = { id: frameId, basis: raw.basis, unit: raw.unit };
  }
  return { environmentId: id(scope.environmentId), instanceId: id(scope.instanceId), frame };
}

function entities(value: unknown, dimension3: boolean): GameEntity[] {
  const seen = new Set<string>();
  return list(value, MAX_ENTITIES).map(raw => {
    const item = record(raw);
    const common = ["id", "role", "x", "y", "width", "height"];
    fieldsOnly(item, dimension3 ? [...common, "z", "depth"] : common);
    const entityId = id(item.id);
    const role = roles.find(entry => entry === item.role);
    if (!role || seen.has(entityId)) fail("Unsupported game role or duplicate entity");
    seen.add(entityId);
    const result = {
      id: entityId, role, x: number(item.x), y: number(item.y),
      width: number(item.width, 0), height: number(item.height, 0),
    };
    return dimension3 ? { ...result, z: number(item.z), depth: number(item.depth, 0) } : result;
  });
}

function events(value: unknown, tick: number, snapshotTime: number): GameEvent[] {
  let lastTick = -1;
  let lastTime = -Infinity;
  return list(value, MAX_EVENTS).map(raw => {
    const event = record(raw);
    fieldsOnly(event, ["kind", "tick", "occurredAt"]);
    const kind = kinds.find(entry => entry === event.kind);
    const eventTick = uint(event.tick);
    const occurredAt = gameTimestamp(event.occurredAt);
    if (!kind || eventTick < lastTick || eventTick > tick || occurredAt < lastTime ||
        occurredAt > snapshotTime || occurredAt < snapshotTime - MAX_AGE_MS) {
      fail("Invalid or out-of-order game event");
    }
    lastTick = eventTick;
    lastTime = occurredAt;
    return { kind, tick: eventTick, occurredAt: event.occurredAt as string };
  });
}

export function decodeGameFrame(line: string): StreamFrame {
  if (typeof line !== "string" || line.length > MAX_FRAME_BYTES ||
      Buffer.byteLength(line, "utf8") > MAX_FRAME_BYTES || /[\r\n]/.test(line)) {
    fail("Invalid or oversized game frame");
  }
  let raw: unknown;
  try { raw = JSON.parse(line); } catch { fail("Malformed game JSON"); }
  const frame = record(raw);
  if (frame.version !== 1 || (frame.kind !== "snapshot" && frame.kind !== "delta")) {
    fail("Unsupported game protocol version or frame kind");
  }
  const snapshot = frame.kind === "snapshot";
  fieldsOnly(frame, snapshot ? [...fields, "entities"] : [...fields, "base", "upsert", "remove"]);
  const scope = validateScope(frame.scope);
  const dimension3 = scope.frame.basis === "right_handed_y_up";
  const tick = uint(frame.tick);
  const header: FrameHeader = {
    version: 1, scope, seq: uint(frame.seq), tick, capturedAt: frame.capturedAt as string,
    paused: boolean(frame.paused), truncated: boolean(frame.truncated),
    events: events(frame.events, tick, gameTimestamp(frame.capturedAt)),
  };
  if (snapshot) return { ...header, kind: "snapshot", entities: entities(frame.entities, dimension3) };
  const upsert = entities(frame.upsert, dimension3);
  const remove = list(frame.remove, MAX_ENTITIES).map(id);
  const used = new Set(upsert.map(entity => entity.id));
  for (const element of remove) {
    if (used.has(element)) fail("Repeated or conflicting game entity operation");
    used.add(element);
  }
  return { ...header, kind: "delta", base: uint(frame.base), upsert, remove };
}
