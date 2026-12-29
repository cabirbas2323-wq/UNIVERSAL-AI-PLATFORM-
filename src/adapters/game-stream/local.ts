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
  interface ObservationRead {
    readonly token: object | undefined;
    readonly actor: string;
    sample?: {
      readonly frame: StreamFrame;
      readonly entities: ReadonlyMap<string, GameEntity>;
      readonly eventGap: boolean;
      readonly consumedPending: boolean;
    };
  }
  let activeObservation: ObservationRead | undefined;

  function isCurrent(token: object | undefined): token is object {
    return token !== undefined && connected === token && !disposed;
  }

  function authorizedFor(token: object | undefined, actor: string): boolean {
    // Host callbacks may synchronously publish or replace the connection.
    // Authorization of a replacement port never authorizes the original read.
    if (!isCurrent(token) || options.canPublish(scope) !== true || !isCurrent(token)) return false;
    return options.canObserve(actor, scope) === true && isCurrent(token);
  }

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

  function requireEntities(candidate: ReadonlyMap<string, GameEntity>) {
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
      const reading = activeObservation;
      return !!reading && reading.actor === actor && authorizedFor(reading.token, actor);
    },
    async readState() {
      const reading = activeObservation;
      const token = reading?.token;
      if (!reading || !isCurrent(token)) throw new PlatformError("Game stream authorization or connection changed", 403);
      const latest = frame;
      const currentEntities = entities;
      const eventGap = currentFrameHasEventGap;
      if (!latest) throw new PlatformError("No game snapshot available", 409);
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
      if (!isCurrent(token) || frame !== latest || activeObservation !== reading) {
        throw new PlatformError("Game stream authorization or connection changed", 403);
      }
      // Bind the final authorization and gap metadata to the snapshot actually
      // read, not the frame present before host authorization callbacks.
      reading.sample = { frame: latest, entities: currentEntities, eventGap, consumedPending: pending };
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
      const actor = request.requestedBy;
      if (activeObservation) {
        // Do not let a competing receiver read or replace the active sample
        // binding. A different actor gets no information about the other read.
        if (request.environmentId !== scope.environmentId || activeObservation.actor !== actor) {
          throw new PlatformError("Game observation is not authorized", 403);
        }
        throw new PlatformError("Game observation already in flight", 409);
      }
      const reading: ObservationRead = { token: connected, actor };
      activeObservation = reading;
      let delivered = false;
      try {
        const observation = await core.observe(request);
        const actual = reading.sample;
        if (!actual || !authorizedFor(reading.token, actor)) {
          throw new PlatformError("Game stream authorization or connection changed", 403);
        }
        requireEntities(actual.entities);
        // The host sharing callback can synchronously replace the connection.
        if (!isCurrent(reading.token)) {
          throw new PlatformError("Game stream authorization or connection changed", 403);
        }
        delivered = true;
        return {
          ...observation,
          metadata: {
            ...observation.metadata,
            ...(actual.eventGap ? { eventsTruncated: true } : {}),
            sourceGameFrame: scope.frame.id,
            sourceGameUnit: scope.frame.unit,
          },
        };
      } finally {
        // The core releases the one-frame mailbox when it reads the sample.
        // If that consumed frame is subsequently denied, reflect that missed
        // event window in the next frame (or a newer pending frame). A replaced
        // connection has its own gap handling in clearConnection().
        if (!delivered && reading.sample?.consumedPending && isCurrent(reading.token)) {
          if (frame === reading.sample.frame) eventWindowInterrupted = true;
          else if (frame) currentFrameHasEventGap = true;
        }
        if (activeObservation === reading) activeObservation = undefined;
      }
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
