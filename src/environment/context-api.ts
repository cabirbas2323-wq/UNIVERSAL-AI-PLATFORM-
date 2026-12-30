/**
 * Manual, local-only HTTP consumer of structural observation SDK.
 * Mount behind existing local Host/Origin/body/auth middleware and before the
 * existing error handler. No automatic observation or action endpoint.
 */
import type { Request, Response, Router } from "express";
import { PlatformError, ValidationError } from "../platform/models.js";
import { StructuralContextSession } from "./context.js";
import { validElementCatalogLimit } from "./context-element-catalog.js";
import { validControlStateSelection } from "./context-control-states.js";
import type { ReadOnlyEnvironmentAdapter, EnvironmentObservation } from "./models.js";

export interface StructuralContextApiOptions {
  /** Existing platform-owner authorization. Must throw 401/403 on denial. */
  authorizeOwner(req: Request): string;
  /** Explicit allowlist of enabled structural adapters; throw for unavailable IDs. */
  resolveAdapter(adapterId: string, actor: string): ReadOnlyEnvironmentAdapter;
  /** Idle baseline retention; default 120s, hard ceiling 300s. */
  ttlMs?: number;
  maxSessions?: number;
  maxSessionsPerActor?: number;
  maxInFlight?: number;
  /** HTTP observation timeout; default 30s, hard ceiling 60s. */
  observeTimeoutMs?: number;
}

interface Entry {
  readonly session: StructuralContextSession;
  readonly actor: string;
  readonly adapterId: string;
  readonly adapter: ReadOnlyEnvironmentAdapter;
  busy: boolean;
  cancelled: boolean;
  timer: NodeJS.Timeout | null;
}
const OBSERVE_ROUTE = "/api/environment/context/observe";
const RESET_ROUTE = "/api/environment/context/reset";

function validLimit(value: number | undefined, defaultValue: number, max: number, label: string): number {
  const n = value ?? defaultValue;
  if (!Number.isInteger(n) || n <= 0 || n > max) throw new ValidationError(label + " is out of range");
  return n;
}
function id(value: unknown, field: string): string {
  if (typeof value !== "string" || !value || value.length > 512 ||
      value !== value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new ValidationError(field + " must be a non-empty bounded identity without control characters");
  }
  return value;
}
function parseBody(raw: unknown, observe: boolean): { adapterId: string; environmentId: string; diagnoseIds: string[]; geometryIds: string[]; deltaElementIds?: string[]; elementCatalogLimit?: number; includeTargetState?: boolean; controlStateIds?: string[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("A JSON object is required");
  }
  const body = raw as Record<string, unknown>;
  const keys = observe ? new Set(["adapterId", "environmentId", "diagnoseElementIds", "geometryElementIds", "deltaElementIds", "elementCatalogLimit", "includeTargetState", "controlStateElementIds"]) :
    new Set(["adapterId", "environmentId"]);
  for (const key of Object.keys(body)) if (!keys.has(key)) throw new ValidationError("Unsupported context request field");
  const adapterId = id(body.adapterId, "adapterId");
  const environmentId = id(body.environmentId, "environmentId");
  function targets(field: "diagnoseElementIds" | "geometryElementIds" | "deltaElementIds"): string[] {
    const requested = body[field];
    if (requested !== undefined && (!Array.isArray(requested) || requested.length > 64)) {
      throw new ValidationError(field + " must contain at most 64 IDs");
    }
    const ids = (requested as unknown[] | undefined ?? []).map(value => id(value, field + " entry"));
    if (new Set(ids).size !== ids.length) throw new ValidationError("Duplicate context target identity");
    return ids;
  }
  const elementCatalogLimit = body.elementCatalogLimit;
  if (elementCatalogLimit !== undefined && !validElementCatalogLimit(elementCatalogLimit)) {
    throw new ValidationError("Invalid structural element catalog limit");
  }
  const includeTargetState = body.includeTargetState;
  if (includeTargetState !== undefined && typeof includeTargetState !== "boolean") {
    throw new ValidationError("Invalid structural target state opt-in");
  }
  const controlStateElementIds = body.controlStateElementIds;
  if (controlStateElementIds !== undefined && !validControlStateSelection(controlStateElementIds)) {
    throw new ValidationError("Invalid structural control state selection");
  }
  return {
    adapterId, environmentId, elementCatalogLimit, includeTargetState,
    controlStateIds: controlStateElementIds === undefined ? undefined : [...controlStateElementIds],
    diagnoseIds: targets("diagnoseElementIds"),
    geometryIds: targets("geometryElementIds"),
    deltaElementIds: body.deltaElementIds === undefined ? undefined : targets("deltaElementIds"),
  };
}

/**
 * Returns cleanup control for application shutdown. Busy adapter work cannot
 * necessarily be aborted by today's adapter interface. On timeout/reset it is
 * invalidated immediately and its slot remains reserved until it settles,
 * preventing unbounded concurrent work and stale baseline replacement.
 */
export function registerStructuralContextRoutes(router: Router, options: StructuralContextApiOptions): {
  close(): void;
} {
  const ttl = validLimit(options.ttlMs, 120_000, 300_000, "ttlMs");
  const cap = validLimit(options.maxSessions, 24, 64, "maxSessions");
  const actorCap = validLimit(options.maxSessionsPerActor, Math.min(8, cap), cap, "maxSessionsPerActor");
  const concurrentCap = validLimit(options.maxInFlight, Math.min(4, cap), cap, "maxInFlight");
  const timeout = validLimit(options.observeTimeoutMs, 30_000, 60_000, "observeTimeoutMs");
  const entries = new Map<string, Entry>();
  let inFlight = 0;
  let closed = false;
  const scopeKey = (actor: string, adapterId: string, environmentId: string) => JSON.stringify([actor, adapterId, environmentId]);

  function clearTimer(entry: Entry): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
  }
  function erase(key: string, entry: Entry): void {
    clearTimer(entry);
    entry.session.reset();
    if (entries.get(key) === entry) entries.delete(key);
  }
  function invalidateWhere(predicate: (entry: Entry) => boolean): void {
    // A known authority/adapter discontinuity is relevant to every cached
    // target in that actor/adapter scope, not just the requested target.
    // Never free a busy slot until its old adapter actually settles.
    for (const [key, entry] of entries) {
      if (!predicate(entry)) continue;
      if (entry.busy) {
        entry.cancelled = true;
        entry.session.reset();
      } else erase(key, entry);
    }
  }
  function resolveEnabledAdapter(adapterId: string, actor: string): ReadOnlyEnvironmentAdapter {
    let adapter: ReadOnlyEnvironmentAdapter;
    try {
      adapter = options.resolveAdapter(adapterId, actor);
      if (adapter.descriptor.adapterId !== adapterId) throw new PlatformError("Structural adapter identity mismatch", 503);
    } catch (error) {
      invalidateWhere(entry => entry.actor === actor && entry.adapterId === adapterId);
      throw error;
    }
    // A short-lived replacement also breaks the baseline. Fence old work
    // before the busy/capacity checks, in case the old object returns later.
    invalidateWhere(entry => entry.actor === actor && entry.adapterId === adapterId && entry.adapter !== adapter);
    return adapter;
  }
  function scheduleExpiry(key: string, entry: Entry): void {
    clearTimer(entry);
    entry.timer = setTimeout(() => {
      if (entries.get(key) === entry && !entry.busy) erase(key, entry);
    }, ttl);
    entry.timer.unref();
  }
  function release(key: string, entry: Entry, successful: boolean): void {
    entry.busy = false;
    inFlight--;
    if (!successful || entry.cancelled || closed) erase(key, entry);
    else scheduleExpiry(key, entry);
  }
  function ensureOpen(): void {
    if (closed) throw new PlatformError("Structural context service is closed", 503);
  }

  router.post(OBSERVE_ROUTE, async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    const actor = id(options.authorizeOwner(req), "authenticated actor");
    ensureOpen();
    const { adapterId, environmentId, diagnoseIds, geometryIds, deltaElementIds, elementCatalogLimit, includeTargetState, controlStateIds } = parseBody(req.body, true);
    const adapter = resolveEnabledAdapter(adapterId, actor);
    const key = scopeKey(actor, adapterId, environmentId);
    let entry = entries.get(key);
    if (entry?.busy) throw new PlatformError("Context observation already in progress for this scope", 409);
    if (inFlight >= concurrentCap) throw new PlatformError("Structural observation capacity reached", 429);
    if (!entry) {
      if (entries.size >= cap || [...entries.values()].filter(e => e.actor === actor).length >= actorCap) {
        throw new PlatformError("Context session capacity reached; reset a scope or wait for expiry", 429);
      }
      entry = {
        session: new StructuralContextSession({ adapterId, environmentId }),
        actor, adapterId, adapter, busy: false, cancelled: false, timer: null,
      };
      entries.set(key, entry);
    }
    const active = entry;
    clearTimer(active);
    active.busy = true;
    inFlight++;
    let timer: NodeJS.Timeout | undefined;
    let settled = false;
    let completedSuccessfully = false;
    let timedOut = false;
    // Resolve an actual adapter return or sync throw in a Promise microtask.
    // Only the authorized actor is sent; no labels, page title, visual evidence
    // or arbitrary polling/cursors/metadata request can be selected by caller.
    // Prioritize already selected opaque geometry/diagnosis/delta targets within
    // one bounded local observation; no raw selectors reach the adapter.
    const geometryTargets = [...new Set([...geometryIds, ...diagnoseIds, ...(deltaElementIds ?? [])])];
    // A broad delta request must retain legacy full geometry coverage.
    const geometryTargetIds = deltaElementIds !== undefined && geometryTargets.length <= 64
      ? Object.freeze(geometryTargets) : undefined;
    const observationWork = Promise.resolve().then(() => adapter.observe({
      environmentId, requestedBy: actor,
      includeVisualEvidence: false, includeLabels: false, includePageTitle: false,
      ...(geometryTargetIds === undefined ? {} : { geometryTargetIds }),
    })).then((observation: EnvironmentObservation) => {
      settled = true;
      if (timedOut) release(key, active, false);
      return observation;
    }, () => {
      settled = true;
      if (timedOut) release(key, active, false);
      throw new PlatformError("Structural adapter observation failed", 502);
    });
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        active.cancelled = true;
        active.session.reset();
        reject(new PlatformError("Structural adapter observation timed out", 504));
      }, timeout);
    });
    // A disconnected HTTP client cannot receive an observation and must not
    // leave a later asynchronous result as a usable baseline.
    const onDisconnect = () => {
      if (!res.writableFinished) {
        active.cancelled = true;
        active.session.reset();
      }
    };
    res.once("close", onDisconnect);
    try {
      const observation = await Promise.race([observationWork, deadline]);
      if (active.cancelled || closed || res.destroyed) throw new PlatformError("Context observation was reset or closed", 409);
      // Re-check privilege and the enabled adapter after await, before storing
      // or returning any derived context. A revoked owner cannot retrieve data.
      try {
        if (id(options.authorizeOwner(req), "authenticated actor") !== actor) {
          throw new PlatformError("Context owner authorization changed", 403);
        }
      } catch (error) {
        // Only an already-authenticated active request can establish this
        // actor-wide discontinuity; an anonymous/forged actor header cannot
        // evict another owner's cache.
        invalidateWhere(entry => entry.actor === actor);
        throw error;
      }
      if (resolveEnabledAdapter(adapterId, actor) !== adapter) {
        throw new PlatformError("Structural adapter changed during observation", 409);
      }
      let update;
      try {
        update = active.session.accept(observation, diagnoseIds, geometryIds, deltaElementIds, elementCatalogLimit, includeTargetState, controlStateIds);
      } catch {
        throw new PlatformError("Structural adapter returned incompatible observation", 502);
      }
      // No raw adapter observation is returned or persisted.
      res.json({ context: update });
      completedSuccessfully = true;
    } finally {
      if (timer) clearTimeout(timer);
      res.off("close", onDisconnect);
      // A timed-out adapter may remain pending: it releases its occupied slot
      // only on actual settlement. A failed/reset result is never committed.
      if (settled && !timedOut) release(key, active, completedSuccessfully);
    }
  });

  router.post(RESET_ROUTE, (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    const actor = id(options.authorizeOwner(req), "authenticated actor");
    ensureOpen();
    const { adapterId, environmentId } = parseBody(req.body, false);
    // Reset does not resolve or call an adapter, including a revoked/disabled one.
    const key = scopeKey(actor, adapterId, environmentId);
    const entry = entries.get(key);
    if (entry?.busy) {
      entry.cancelled = true;
      entry.session.reset();
    } else if (entry) erase(key, entry);
    res.json({ reset: true, pendingObservation: entry?.busy === true });
  });

  return {
    close() {
      if (closed) return;
      closed = true;
      for (const [key, entry] of entries) {
        if (entry.busy) {
          entry.cancelled = true;
          entry.session.reset();
        } else erase(key, entry);
      }
    },
  };
}
