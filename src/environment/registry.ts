/** Host-local registry for explicitly supplied environment adapters. Registration
 * describes advertised capabilities; it neither probes nor grants access. */

import { ConflictError, NotFoundError, ValidationError } from "../platform/models.js";
import { CoordinateSpace } from "./coordinates.js";
import type { AdapterDescriptor, ReadOnlyEnvironmentAdapter } from "./models.js";

export enum AdapterHealth {
  UNKNOWN = "unknown",
  HEALTHY = "healthy",
  UNHEALTHY = "unhealthy",
}

export interface RegisteredAdapterDescriptor extends Omit<AdapterDescriptor, "supportedSpaces" | "capabilities" | "metadata"> {
  readonly supportedSpaces: readonly CoordinateSpace[];
  readonly capabilities: readonly string[];
  /** Host-local diagnostic declarations, not a remotely shareable catalog. */
  readonly metadata: Readonly<Record<string, string>>;
}

export interface AdapterRegistration {
  readonly descriptor: RegisteredAdapterDescriptor;
  readonly registeredAt: string;
  readonly health: AdapterHealth;
  readonly lastHealthCheckAt: string | null;
  /** Host-local reported diagnostic, not a connectivity probe. */
  readonly healthMessage: string | null;
}

const canonicalId = /^[A-Za-z0-9_:-][A-Za-z0-9_.:-]{0,127}$/;
const capabilityId = /^[A-Za-z0-9_:-][A-Za-z0-9_.:-]{0,127}$/;
const versionTag = /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,79}$/;
const controls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const coordinateSpaces = new Set<string>(Object.values(CoordinateSpace));
const unsafeKeys = new Set(["__proto__", "constructor", "prototype"]);

function validToken(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && value.trim() === value && pattern.test(value);
}

function requireAdapterId(value: unknown): asserts value is string {
  if (!validToken(value, canonicalId)) {
    throw new ValidationError("adapter_id must be a canonical ASCII identifier of at most 128 characters");
  }
}

function boundedText(value: unknown, max: number, empty = false): value is string {
  return typeof value === "string" && value.length <= max && (empty || value.length > 0) &&
    value.trim() === value && !controls.test(value);
}

function dataField(object: object, name: string): unknown {
  const property = Object.getOwnPropertyDescriptor(object, name);
  if (!property || !("value" in property)) throw new ValidationError("adapter descriptor must contain data fields");
  return property.value;
}

function copyUnique<T extends string>(
  value: unknown, limit: number, validate: (item: unknown) => item is T, field: string,
): readonly T[] {
  if (!Array.isArray(value) || value.length > limit) {
    throw new ValidationError(`adapter ${field} must be a bounded array`);
  }
  const result: T[] = [];
  const seen = new Set<T>();
  for (let i = 0; i < value.length; i++) {
    const item = dataField(value, String(i));
    if (!validate(item) || seen.has(item)) {
      throw new ValidationError(`adapter ${field} must contain unique valid values`);
    }
    seen.add(item);
    result.push(item);
  }
  return Object.freeze(result);
}

function copyMetadata(value: unknown): Readonly<Record<string, string>> {
  if (typeof value !== "object" || value === null ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new ValidationError("adapter metadata must be a plain record of strings");
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length > 64) throw new ValidationError("adapter metadata must contain at most 64 fields");
  const copy: Record<string, string> = {};
  for (const key of keys) {
    if (typeof key !== "string" || !validToken(key, capabilityId) || unsafeKeys.has(key)) {
      throw new ValidationError("adapter metadata key is invalid");
    }
    const item = dataField(value, key);
    if (!boundedText(item, 1024, true)) throw new ValidationError("adapter metadata value is invalid");
    copy[key] = item;
  }
  return Object.freeze(copy);
}

function snapshotDescriptor(source: unknown): RegisteredAdapterDescriptor {
  if (source === null || typeof source !== "object" || Array.isArray(source)) {
    throw new ValidationError("adapter descriptor must be an object");
  }
  // Read each declaration once. Never retain plugin-owned arrays or records.
  const adapterId = dataField(source, "adapterId");
  requireAdapterId(adapterId);
  const displayName = dataField(source, "displayName");
  const version = dataField(source, "version");
  if (!boundedText(displayName, 160) || !validToken(version, versionTag)) {
    throw new ValidationError("adapter display name or version is invalid");
  }
  const supportedSpaces = copyUnique(dataField(source, "supportedSpaces"), coordinateSpaces.size,
    (value): value is CoordinateSpace => typeof value === "string" && coordinateSpaces.has(value), "coordinate spaces");
  const capabilities = copyUnique(dataField(source, "capabilities"), 64,
    (value): value is string => validToken(value, capabilityId), "capabilities");
  const metadata = copyMetadata(dataField(source, "metadata"));
  return Object.freeze({ adapterId, displayName, version, supportedSpaces, capabilities, metadata });
}

export class AdapterRegistry {
  private readonly entries = new Map<
    string,
    { adapter: ReadOnlyEnvironmentAdapter; registration: AdapterRegistration }
  >();

  private readonly registeredAdapters = new WeakSet<ReadOnlyEnvironmentAdapter>();

  register(adapter: ReadOnlyEnvironmentAdapter): AdapterRegistration {
    if (adapter === null || typeof adapter !== "object" || typeof adapter.observe !== "function") {
      throw new ValidationError("adapter must provide an explicit observation implementation");
    }
    const descriptor = snapshotDescriptor(adapter.descriptor);
    if (this.entries.has(descriptor.adapterId) || this.registeredAdapters.has(adapter)) {
      throw new ConflictError("adapter identifier or instance is already registered");
    }
    const registration: AdapterRegistration = Object.freeze({
      descriptor,
      registeredAt: new Date().toISOString(),
      health: AdapterHealth.UNKNOWN,
      lastHealthCheckAt: null,
      healthMessage: null,
    });
    this.entries.set(descriptor.adapterId, { adapter, registration });
    this.registeredAdapters.add(adapter);
    return registration;
  }

  unregister(adapterId: string): boolean {
    requireAdapterId(adapterId);
    const entry = this.entries.get(adapterId);
    if (!entry) return false;
    this.registeredAdapters.delete(entry.adapter);
    return this.entries.delete(adapterId);
  }

  /** Return the host's original, explicitly registered implementation; it
   * remains the host's responsibility to authorize each observation. */
  getAdapter(adapterId: string): ReadOnlyEnvironmentAdapter {
    requireAdapterId(adapterId);
    const entry = this.entries.get(adapterId);
    if (!entry) {
      throw new NotFoundError("adapter is not registered");
    }
    return entry.adapter;
  }

  getRegistration(adapterId: string): AdapterRegistration {
    requireAdapterId(adapterId);
    const entry = this.entries.get(adapterId);
    if (!entry) {
      throw new NotFoundError("adapter is not registered");
    }
    return entry.registration;
  }

  listRegistrations(filter?: {
    capability?: string;
    health?: AdapterHealth;
  }): AdapterRegistration[] {
    if (filter?.capability !== undefined && !validToken(filter.capability, capabilityId)) {
      throw new ValidationError("adapter capability filter is invalid");
    }
    if (filter?.health !== undefined && !Object.values(AdapterHealth).includes(filter.health)) {
      throw new ValidationError("adapter health filter is invalid");
    }
    let list = Array.from(this.entries.values()).map((e) => e.registration);
    const { capability, health } = filter ?? {};
    if (capability !== undefined) {
      list = list.filter((item) => item.descriptor.capabilities.includes(capability));
    }
    if (health !== undefined) {
      list = list.filter((item) => item.health === health);
    }
    // Compare canonical ASCII identifiers by code point rather than host locale.
    return list.sort((a, b) => a.descriptor.adapterId < b.descriptor.adapterId ? -1
      : a.descriptor.adapterId > b.descriptor.adapterId ? 1 : 0);
  }

  reportHealth(
    adapterId: string,
    status: AdapterHealth,
    options?: { checkedAt?: string; message?: string | null }
  ): AdapterRegistration {
    requireAdapterId(adapterId);
    const entry = this.entries.get(adapterId);
    if (!entry) {
      throw new NotFoundError("adapter is not registered");
    }
    if (!Object.values(AdapterHealth).includes(status)) {
      throw new ValidationError("status must be an AdapterHealth value");
    }
    const checkedAt = options?.checkedAt;
    let time: number;
    if (checkedAt !== undefined) {
      if (typeof checkedAt !== "string" || checkedAt.length > 64) {
        throw new ValidationError("checked_at must be a valid date string");
      }
      time = Date.parse(checkedAt);
      if (!Number.isFinite(time)) {
        throw new ValidationError("checked_at must be a valid date string");
      }
    } else {
      time = Date.now();
    }
    const prev = entry.registration.lastHealthCheckAt;
    if (prev !== null && time < Date.parse(prev)) {
      throw new ValidationError("health check timestamp cannot move backwards");
    }
    let message: string | null = null;
    const rawMessage = options?.message;
    if (rawMessage !== undefined && rawMessage !== null) {
      if (typeof rawMessage !== "string") {
        throw new ValidationError("message must be a string");
      }
      const trimmed = rawMessage.trim();
      if (trimmed.length > 256) {
        throw new ValidationError("message must be at most 256 characters");
      }
      message = trimmed || null;
    }
    const updated: AdapterRegistration = Object.freeze({
      ...entry.registration,
      health: status,
      lastHealthCheckAt: new Date(time).toISOString(),
      healthMessage: message,
    });
    if (this.entries.get(adapterId) !== entry) {
      throw new ConflictError("adapter registration changed during health report");
    }
    this.entries.set(adapterId, { adapter: entry.adapter, registration: updated });
    return updated;
  }
}
