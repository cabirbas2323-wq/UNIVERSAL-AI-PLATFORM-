import { parseGodotStateLine } from "../godot-state-line.js";
import type { LocalGamePort } from "./local.js";
import { decodeGameFrame, gameTimestamp, validateScope } from "./protocol.js";
import type { GameEntity, GameEvent, GameScope, StreamFrame } from "./protocol.js";
import { ValidationError } from "../../platform/models.js";

export interface GameSample {
  readonly tick: number;
  readonly capturedAt: string;
  readonly paused: boolean;
  readonly truncated: boolean;
  readonly entities: readonly GameEntity[];
  readonly events: readonly GameEvent[];
}

/** Preserves the last accepted baseline. Reattach by constructing a fresh publisher. */
export function createGamePublisher(scopeInput: GameScope, port: LocalGamePort) {
  const scope = validateScope(scopeInput);
  let previous = new Map<string, string>();
  let sequence = 0;
  return {
    publish(sample: GameSample): boolean {
      const snapshotFrame = decodeGameFrame(JSON.stringify({
        kind: "snapshot", version: 1, scope, seq: sequence, tick: sample.tick, capturedAt: sample.capturedAt,
        paused: sample.paused, truncated: sample.truncated, events: sample.events, entities: sample.entities,
      }));
      if (snapshotFrame.kind !== "snapshot") throw new ValidationError("Expected game snapshot");
      const next = new Map(snapshotFrame.entities.map(entity => [entity.id, JSON.stringify(entity)]));
      let line = JSON.stringify(snapshotFrame);
      if (sequence > 0) {
        const { entities, ...header } = snapshotFrame;
        const delta: StreamFrame = {
          ...header, kind: "delta", base: sequence - 1,
          upsert: entities.filter(entity => previous.get(entity.id) !== next.get(entity.id)),
          remove: [...previous.keys()].filter(id => !next.has(id)),
        };
        const deltaLine = JSON.stringify(delta);
        if (Buffer.byteLength(deltaLine) < Buffer.byteLength(line)) line = deltaLine;
      }
      if (!port.offer(line)) return false;
      previous = next;
      sequence++;
      return true;
    },
    close: () => port.close(),
  };
}

/** Convert the approved V1/V2 engine SDK shape, selecting only documented fields. */
export function legacyGameSample(payload: unknown, scopeInput: GameScope): GameSample {
  const scope = validateScope(scopeInput);
  const three = scope.frame.basis === "right_handed_y_up";
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new ValidationError("Invalid legacy game sample");
  const raw = payload as Record<string, unknown>;
  if (raw.schemaVersion !== (three ? 2 : 1) || raw.environmentId !== scope.environmentId ||
      raw.instanceId !== scope.instanceId ||
      (scope.frame.basis === "right_handed_y_up"
        ? raw.basis !== scope.frame.basis
        : raw.width !== scope.frame.width || raw.height !== scope.frame.height)) {
    throw new ValidationError("Legacy game sample scope mismatch");
  }
  if (!Array.isArray(raw.entities) || raw.entities.length > 512 || !Array.isArray(raw.events) || raw.events.length > 128) {
    throw new ValidationError("Invalid legacy game list or limit exceeded");
  }
  const entities = raw.entities.map(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new ValidationError("Invalid legacy game entity");
    const common = { id: entry.id, role: entry.role, x: entry.x, y: entry.y, width: entry.width, height: entry.height };
    return three ? { ...common, z: entry.z, depth: entry.depth } : common;
  });
  const events = raw.events.map(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new ValidationError("Invalid legacy game event");
    return { kind: entry.kind, tick: entry.tick, occurredAt: entry.occurredAt };
  });
  events.sort((left, right) => left.tick - right.tick || gameTimestamp(left.occurredAt) - gameTimestamp(right.occurredAt));
  const validated = decodeGameFrame(JSON.stringify({
    version: 1, kind: "snapshot", scope, seq: 0, tick: raw.tick, capturedAt: raw.capturedAt,
    paused: raw.paused, truncated: raw.truncated, entities, events,
  }));
  if (validated.kind !== "snapshot") throw new ValidationError("Expected game snapshot");
  return {
    tick: validated.tick, capturedAt: validated.capturedAt, paused: validated.paused, truncated: validated.truncated,
    entities: validated.entities, events: validated.events,
  };
}

export function godotGameSample(line: string, scope: GameScope): GameSample {
  return legacyGameSample(parseGodotStateLine(line, scope.frame.basis === "right_handed_y_up" ? "3d" : "2d"), scope);
}
