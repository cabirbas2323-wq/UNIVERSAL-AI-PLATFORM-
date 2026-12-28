/** Host-owned read-only structural observations for an explicitly bound application view. */
import { createHash, randomUUID } from "node:crypto";
import { CoordinateFrame, CoordinateSpace, CoordinateUnit, type Rect } from "../environment/coordinates.js";
import { EvidenceSource, type AdapterDescriptor, type ElementSnapshot, type EnvironmentEvent,
  type EnvironmentObservation, type ObservationRequest, type ReadOnlyEnvironmentAdapter } from "../environment/models.js";
import { PlatformError, ValidationError } from "../platform/models.js";

const MAX_ELEMENTS = 512;
const MAX_EVENTS = 128;
const MAX_AGE_MS = 5_000;
const MAX_COORDINATE = 1e9;
const opaqueId = /^[A-Za-z0-9:_-]{1,120}$/;
const roles = ["button", "checkbox", "link", "list", "listitem", "menu", "menuitem", "panel",
  "slider", "status", "tab", "table", "textbox"] as const;
const kinds = ["application_state_changed", "document_updated", "accessibility_updated"] as const;

export interface HostApplicationState {
  readonly schemaVersion: 1;
  readonly environmentId: string;
  /** Fresh opaque ID when the host replaces the view or restarts the revision counter. */
  readonly instanceId: string;
  readonly revision: number;
  readonly capturedAt: string;
  readonly frame?: { readonly width: number; readonly height: number; readonly unit: CoordinateUnit.PIXEL | CoordinateUnit.DIP };
  readonly elements: readonly {
    readonly id: string;
    readonly role: typeof roles[number];
    readonly visible?: boolean | null;
    readonly enabled?: boolean | null;
    readonly bounds?: Rect | null;
  }[];
  readonly elementsTruncated?: boolean;
  readonly eventCoverage?: "sample_only" | "unknown";
  readonly eventsTruncated?: boolean;
  readonly events?: readonly {
    readonly id: string;
    readonly kind: typeof kinds[number];
    readonly occurredAt: string;
  }[];
}

export interface HostApplicationAdapterOptions {
  readonly adapterId: string;
  readonly environmentId: string;
  readonly readState: () => HostApplicationState | Promise<HostApplicationState>;
  /** An omitted authorizer denies all observations. */
  readonly authorize?: (actor: string, environmentId: string) => boolean;
  readonly now?: () => number;
}

function validId(value: unknown): value is string {
  return typeof value === "string" && opaqueId.test(value);
}

function digest(parts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function coordinate(value: unknown, minimum = -MAX_COORDINATE): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= MAX_COORDINATE;
}

function validBounds(bounds: Rect): boolean {
  return coordinate(bounds.x) && coordinate(bounds.y) && coordinate(bounds.width, 0) &&
    coordinate(bounds.height, 0) && coordinate(bounds.x + bounds.width) && coordinate(bounds.y + bounds.height);
}

function timestamp(value: unknown): number {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    throw new ValidationError("Application timestamp must be a canonical UTC instant");
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value) {
    throw new ValidationError("Application timestamp is invalid");
  }
  return time;
}

function knownState(value: unknown): value is boolean | null | undefined {
  return value === undefined || value === null || typeof value === "boolean";
}

export class HostApplicationAdapter implements ReadOnlyEnvironmentAdapter {
  readonly descriptor: AdapterDescriptor;
  readonly #environmentId: string;
  readonly #identitySalt = randomUUID();
  readonly #readState: HostApplicationAdapterOptions["readState"];
  readonly #authorize: NonNullable<HostApplicationAdapterOptions["authorize"]>;
  readonly #now: () => number;
  #busy = false;
  #last?: { instance: string; revision: number; time: number; fingerprint: string };
  readonly #retired = new Set<string>();

  constructor(options: HostApplicationAdapterOptions) {
    if (!validId(options.adapterId) || !validId(options.environmentId) || typeof options.readState !== "function") {
      throw new ValidationError("Invalid host application adapter configuration");
    }
    this.#environmentId = options.environmentId;
    this.#readState = options.readState;
    this.#authorize = options.authorize ?? (() => false);
    this.#now = options.now ?? Date.now;
    this.descriptor = {
      adapterId: options.adapterId, displayName: "Host application structure", version: "1.0.0",
      supportedSpaces: [CoordinateSpace.APPLICATION],
      capabilities: ["observe.application.structure", "observe.application.local-geometry", "observe.application.events"],
      metadata: { source: "explicit_host_reader", visualEvidence: "unavailable" },
    };
  }

  #requireAuthorization(actor: string, environmentId: string): void {
    let allowed = false;
    if (environmentId === this.#environmentId && typeof actor === "string" && actor.trim() && actor.length <= 512) {
      try { allowed = this.#authorize(actor, environmentId) === true; }
      catch { /* A failed policy check denies observation. */ }
    }
    if (!allowed) throw new PlatformError("Application observation is not authorized", 403);
  }

  async observe(request: ObservationRequest): Promise<EnvironmentObservation> {
    const { requestedBy, environmentId } = request;
    this.#requireAuthorization(requestedBy, environmentId);
    if (request.includeLabels || request.includeVisualEvidence || request.includePageTitle || request.sinceEventId != null) {
      throw new ValidationError("Application adapter exposes only bounded structural observations");
    }
    if (this.#busy) throw new PlatformError("Application observation already in progress", 409);
    this.#busy = true;
    try {
      let input: HostApplicationState;
      try { input = await this.#readState(); }
      catch { throw new PlatformError("Application state reader failed", 502); }
      this.#requireAuthorization(requestedBy, environmentId);
      return this.#project(input, requestedBy);
    } finally {
      this.#busy = false;
    }
  }

  #project(input: HostApplicationState, actor: string): EnvironmentObservation {
    if (!input || input.schemaVersion !== 1 || input.environmentId !== this.#environmentId ||
        !validId(input.instanceId) || !Number.isSafeInteger(input.revision) || input.revision < 0 ||
        (input.elementsTruncated !== undefined && typeof input.elementsTruncated !== "boolean") ||
        (input.eventsTruncated !== undefined && typeof input.eventsTruncated !== "boolean") ||
        (input.eventCoverage !== undefined && input.eventCoverage !== "sample_only" && input.eventCoverage !== "unknown")) {
      throw new ValidationError("Invalid application state contract or scope");
    }
    const time = timestamp(input.capturedAt);
    const now = this.#now();
    if (!Number.isFinite(now) || time < now - MAX_AGE_MS || time > now + 1_000 ||
        (this.#last && time < this.#last.time)) throw new ValidationError("Application state is stale or unordered");
    const binding = [this.#identitySalt, this.descriptor.adapterId, this.#environmentId, input.instanceId];
    const viewIdentity = digest(["view", ...binding]);
    if (this.#retired.has(viewIdentity)) throw new ValidationError("Retired application view cannot be replayed");
    if (!Array.isArray(input.elements) || input.elements.length > MAX_ELEMENTS ||
        (input.events !== undefined && (!Array.isArray(input.events) || input.events.length > MAX_EVENTS))) {
      throw new ValidationError("Invalid application observation list or size");
    }
    const { frame: sourceFrame } = input;
    const frameId = "app-frame:" + viewIdentity;
    const frames: CoordinateFrame[] = [];
    if (sourceFrame !== undefined) {
      if (!sourceFrame || !coordinate(sourceFrame.width, 0) || !coordinate(sourceFrame.height, 0) ||
          (sourceFrame.unit !== CoordinateUnit.PIXEL && sourceFrame.unit !== CoordinateUnit.DIP)) {
        throw new ValidationError("Invalid application local frame");
      }
      frames.push(new CoordinateFrame({ frameId, space: CoordinateSpace.APPLICATION,
        width: sourceFrame.width, height: sourceFrame.height, unit: sourceFrame.unit }));
    }
    const ids = new Set<string>();
    const elements: ElementSnapshot[] = [];
    for (const entry of input.elements) {
      if (!entry || !validId(entry.id) || ids.has(entry.id) || !roles.includes(entry.role) ||
          !knownState(entry.visible) || !knownState(entry.enabled) ||
          (entry.bounds != null && (!sourceFrame || !validBounds(entry.bounds)))) {
        throw new ValidationError("Invalid or duplicate application element");
      }
      ids.add(entry.id);
      const bounds = entry.bounds;
      elements.push({
        elementId: "app:" + digest(["element", ...binding, entry.id]), role: entry.role,
        visible: entry.visible ?? null, enabled: entry.enabled ?? null,
        ...(bounds && { frameId, bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } }),
      });
    }
    const eventIds = new Set<string>();
    const events: EnvironmentEvent[] = [];
    for (const entry of input.events ?? []) {
      if (!entry || !validId(entry.id) || eventIds.has(entry.id) || !kinds.includes(entry.kind)) {
        throw new ValidationError("Invalid or duplicate application event");
      }
      const occurred = timestamp(entry.occurredAt);
      if (occurred > time || occurred < time - MAX_AGE_MS) throw new ValidationError("Application event is outside sample bounds");
      eventIds.add(entry.id);
      events.push({ eventId: "app-event:" + digest(["event", ...binding, entry.id]), eventType: entry.kind,
        schemaVersion: 1, occurredAt: entry.occurredAt, payload: {} });
    }
    const fingerprint = digest([JSON.stringify([
      frames, [...elements].sort((a, b) => a.elementId.localeCompare(b.elementId)), input.elementsTruncated,
    ])]);
    if (this.#last?.instance === viewIdentity) {
      if (input.revision < this.#last.revision ||
          (input.revision === this.#last.revision && fingerprint !== this.#last.fingerprint)) {
        throw new ValidationError("Application revision is stale or does not match the observed structure");
      }
    } else if (this.#last && this.#retired.size >= 64) {
      throw new ValidationError("Application view history limit reached");
    }
    this.#requireAuthorization(actor, this.#environmentId);
    if (this.#last && this.#last.instance !== viewIdentity) this.#retired.add(this.#last.instance);
    this.#last = { instance: viewIdentity, revision: input.revision, time, fingerprint };
    const capturedAt = new Date(time).toISOString();
    return {
      observationId: randomUUID(), environmentId: this.#environmentId, adapterId: this.descriptor.adapterId,
      capturedAt, frames, elements, events,
      evidence: [{ source: EvidenceSource.API, description: "Bounded host-reported application structure.",
        reference: "app-sample:" + digest(["sample", ...binding, String(input.revision)]), capturedAt }],
      metadata: { documentIdentity: viewIdentity,
        ...(input.elementsTruncated !== undefined && { elementsTruncated: input.elementsTruncated }),
        eventCoverage: input.events === undefined ? "unknown" : input.eventCoverage ?? "unknown", eventsTruncated: input.eventsTruncated ?? false },
    };
  }
}
