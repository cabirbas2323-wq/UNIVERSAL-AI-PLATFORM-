import { GameStateAdapter } from "../game-state.js";
import type { ReadOnlyEnvironmentAdapter } from "../../environment/models.js";
import { PlatformError, ValidationError } from "../../platform/models.js";
import { decodeGameFrame, gameTimestamp, MAX_AGE_MS, MAX_ENTITIES, validateScope } from "./protocol.js";
import type { GameEntity, GameScope, StreamFrame } from "./protocol.js";

export interface LocalGameOptions {
  readonly scope: GameScope;
  readonly canPublish: (scope: GameScope) => boolean;
  readonly canObserve: (actor: string, scope: GameScope) => boolean;
  readonly canShareEntity: (id: string, scope: GameScope) => boolean;
  readonly now?: () => number;
}

export interface LocalGamePort {
  /** False means the one-frame mailbox is full. Producer must retry or resample. */
  offer(line: string): boolean;
  close(): void;
}

/** A host-owned capability. Call attach only for an approved local publisher. */
export function createLocalGameStream(options: LocalGameOptions) {
  const scope = validateScope(options.scope);
  Object.freeze(scope.frame);
  Object.freeze(scope);
  const scopeKey = JSON.stringify(scope);
  const now = options.now ?? Date.now;
  const three = scope.frame.basis === "right_handed_y_up";
  let disposed = false;
  let connected: object | undefined;
  let frame: StreamFrame | undefined;
  let entities = new Map<string, GameEntity>();
  let pending = false;
  let eventWindowInterrupted = false;
  let currentFrameHasEventGap = false;
  let highTick = -1;
  let highTime = -Infinity;

  function clearConnection() {
    if (frame) eventWindowInterrupted = true;
    connected = undefined;
    frame = undefined;
    entities = new Map();
    pending = false;
  }

  function requirePublisher(token: object) {
    if (connected !== token || disposed) throw new PlatformError("Game publisher is disconnected", 409);
    const allowed = options.canPublish(scope) === true;
    if (connected !== token || disposed) throw new PlatformError("Game publisher is disconnected", 409);
    if (!allowed) {
      clearConnection();
      throw new PlatformError("Game publisher authorization changed", 403);
    }
  }

  function requireEntities(candidate: Map<string, GameEntity>) {
    for (const id of candidate.keys()) {
      if (options.canShareEntity(id, scope) !== true) throw new PlatformError("Game entity is not shared", 403);
    }
  }

  function attach(): LocalGamePort {
    if (disposed || options.canPublish(scope) !== true) throw new PlatformError("Game publisher is not authorized", 403);
    if (connected) throw new PlatformError("Game publisher already connected", 409);
    const token = {};
    connected = token;
    return {
      offer(line) {
        requirePublisher(token);
        if (pending) return false;
        const next = decodeGameFrame(line);
        const stamp = gameTimestamp(next.capturedAt);
        if (JSON.stringify(next.scope) !== scopeKey) throw new ValidationError("Game frame scope mismatch");
        if (next.seq !== (frame ? frame.seq + 1 : 0) ||
            (next.kind === "delta" && (!frame || next.base !== frame.seq))) {
          throw new ValidationError("Game frame sequence or base mismatch");
        }
        const clock = now();
        if (!Number.isFinite(clock) || next.tick <= highTick || stamp < highTime ||
            stamp < clock - MAX_AGE_MS || stamp > clock + 1000 ||
            next.events.some(event => event.tick <= highTick || gameTimestamp(event.occurredAt) <= highTime)) {
          throw new ValidationError("Stale, future or replayed game frame or event");
        }
        const candidate = new Map(next.kind === "snapshot" ? [] : entities);
        if (next.kind === "snapshot") {
          for (const entity of next.entities) candidate.set(entity.id, entity);
        } else {
          for (const id of next.remove) {
            if (!candidate.delete(id)) throw new ValidationError("Game delta removes an unknown entity");
          }
          for (const entity of next.upsert) candidate.set(entity.id, entity);
        }
        if (candidate.size > MAX_ENTITIES) throw new ValidationError("Game state entity limit exceeded");
        requireEntities(candidate);
        // Recheck after host callbacks before committing a new mailbox item.
        requirePublisher(token);
        if (pending) throw new PlatformError("Concurrent game publication is not supported", 409);
        frame = next;
        entities = candidate;
        currentFrameHasEventGap = eventWindowInterrupted;
        eventWindowInterrupted = false;
        highTick = next.tick;
        highTime = stamp;
        pending = true;
        return true;
      },
      close() {
        if (connected === token) clearConnection();
      },
    };
  }

  const core = new GameStateAdapter({
    environmentId: scope.environmentId,
    dimension: three ? "3d" : "2d",
    now,
    authorize(actor) {
      return !disposed && !!connected && options.canPublish(scope) === true && options.canObserve(actor, scope) === true;
    },
    async readState() {
      const token = connected;
      const latest = frame;
      const currentEntities = entities;
      if (!latest || !token) throw new PlatformError("No game snapshot available", 409);
      try {
        if (now() - gameTimestamp(latest.capturedAt) > MAX_AGE_MS) {
          throw new ValidationError("Game snapshot expired");
        }
        requireEntities(currentEntities);
      } catch (error) {
        // Only release the mailbox for the sample this read attempted.
        if (connected === token && frame === latest && pending) {
          eventWindowInterrupted = true;
          pending = false;
        }
        throw error;
      }
      if (connected !== token || frame !== latest) {
        throw new PlatformError("Game stream authorization or connection changed", 403);
      }
      pending = false;
      return {
        environmentId: scope.environmentId,
        instanceId: scope.instanceId,
        ...(scope.frame.basis === "right_handed_y_up"
          ? { schemaVersion: 2, basis: scope.frame.basis }
          : { schemaVersion: 1, width: scope.frame.width, height: scope.frame.height }),
        tick: latest.tick, capturedAt: latest.capturedAt, paused: latest.paused, truncated: latest.truncated,
        entities: [...currentEntities.values()],
        events: latest.events.map((event, index) => ({ ...event, id: `stream-${latest.tick}-${index}` })),
      };
    },
  });

  const adapter: ReadOnlyEnvironmentAdapter = {
    descriptor: core.descriptor,
    async observe(request) {
      const token = connected;
      const observedEntities = entities;
      const eventGap = currentFrameHasEventGap;
      const observation = await core.observe(request);
      if (!token || token !== connected || options.canPublish(scope) !== true ||
          options.canObserve(request.requestedBy, scope) !== true) {
        throw new PlatformError("Game stream authorization or connection changed", 403);
      }
      requireEntities(observedEntities);
      // The host sharing callback can synchronously replace the connection.
      if (token !== connected || disposed) {
        throw new PlatformError("Game stream authorization or connection changed", 403);
      }
      return {
        ...observation,
        metadata: {
          ...observation.metadata,
          ...(eventGap ? { eventsTruncated: true } : {}),
          sourceGameFrame: scope.frame.id,
          sourceGameUnit: scope.frame.unit,
        },
      };
    },
  };

  return {
    scope,
    adapter,
    attach,
    close() {
      disposed = true;
      clearConnection();
    },
  };
}
