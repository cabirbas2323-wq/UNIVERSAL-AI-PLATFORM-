/** Registry for read-only and action-capable environment adapters. */

import { ConflictError, NotFoundError, PlatformError, ValidationError } from "../platform/models.js";
import { AdapterDescriptor, ReadOnlyEnvironmentAdapter } from "./models.js";

export enum AdapterHealth {
  UNKNOWN = "unknown",
  HEALTHY = "healthy",
  UNHEALTHY = "unhealthy",
}

export interface AdapterRegistration {
  readonly descriptor: AdapterDescriptor;
  readonly registeredAt: string;
  readonly health: AdapterHealth;
  readonly lastHealthCheckAt: string | null;
  readonly healthMessage: string | null;
}

export class AdapterRegistry {
  private readonly entries = new Map<
    string,
    { adapter: ReadOnlyEnvironmentAdapter; registration: AdapterRegistration }
  >();

  register(adapter: ReadOnlyEnvironmentAdapter): AdapterRegistration {
    const d = adapter.descriptor;
    if (!d.adapterId.trim() || !d.displayName.trim() || !d.version.trim()) {
      throw new ValidationError("adapter descriptor fields must not be empty");
    }
    const seen = new Set<string>();
    for (const cap of d.capabilities) {
      if (!cap.trim() || cap !== cap.trim()) {
        throw new ValidationError("capability must be a non-empty trimmed string");
      }
      if (seen.has(cap)) {
        throw new ValidationError("adapter capabilities must be unique");
      }
      seen.add(cap);
    }
    if (this.entries.has(d.adapterId)) {
      throw new ConflictError(`adapter '${d.adapterId}' is already registered`);
    }
    const registration: AdapterRegistration = {
      descriptor: d,
      registeredAt: new Date().toISOString(),
      health: AdapterHealth.UNKNOWN,
      lastHealthCheckAt: null,
      healthMessage: null,
    };
    this.entries.set(d.adapterId, { adapter, registration });
    return registration;
  }

  unregister(adapterId: string): boolean {
    if (!adapterId.trim()) {
      throw new ValidationError("adapter_id must not be empty");
    }
    return this.entries.delete(adapterId);
  }

  getAdapter(adapterId: string): ReadOnlyEnvironmentAdapter {
    const entry = this.entries.get(adapterId);
    if (!entry) {
      throw new NotFoundError(`adapter '${adapterId}' is not registered`);
    }
    return entry.adapter;
  }

  getRegistration(adapterId: string): AdapterRegistration {
    const entry = this.entries.get(adapterId);
    if (!entry) {
      throw new NotFoundError(`adapter '${adapterId}' is not registered`);
    }
    return entry.registration;
  }

  listRegistrations(filter?: {
    capability?: string;
    health?: AdapterHealth;
  }): AdapterRegistration[] {
    let list = Array.from(this.entries.values()).map((e) => e.registration);
    if (filter?.capability) {
      list = list.filter((item) =>
        item.descriptor.capabilities.includes(filter.capability!)
      );
    }
    if (filter?.health) {
      list = list.filter((item) => item.health === filter.health);
    }
    return list.sort((a, b) =>
      a.descriptor.adapterId.localeCompare(b.descriptor.adapterId)
    );
  }

  async checkHealth(adapterId: string): Promise<AdapterRegistration> {
    const entry = this.entries.get(adapterId);
    if (!entry) {
      throw new NotFoundError(`adapter '${adapterId}' is not registered`);
    }
    if (!entry.adapter.healthCheck) {
      throw new PlatformError("This adapter does not provide a read-only health probe.", 501);
    }
    try {
      await entry.adapter.healthCheck();
      return this.reportHealth(adapterId, AdapterHealth.HEALTHY);
    } catch {
      return this.reportHealth(adapterId, AdapterHealth.UNHEALTHY, {
        message: "Read-only health probe failed.",
      });
    }
  }

  reportHealth(
    adapterId: string,
    status: AdapterHealth,
    options?: { checkedAt?: string; message?: string | null }
  ): AdapterRegistration {
    const entry = this.entries.get(adapterId);
    if (!entry) {
      throw new NotFoundError(`adapter '${adapterId}' is not registered`);
    }
    if (!Object.values(AdapterHealth).includes(status)) {
      throw new ValidationError("status must be an AdapterHealth value");
    }
    let timestamp: string;
    if (options?.checkedAt !== undefined) {
      if (typeof options.checkedAt !== "string") {
        throw new ValidationError("checked_at must be a valid date string");
      }
      const parsed = new Date(options.checkedAt);
      if (!Number.isFinite(parsed.getTime())) {
        throw new ValidationError("checked_at must be a valid date string");
      }
      timestamp = parsed.toISOString();
    } else {
      timestamp = new Date().toISOString();
    }
    const prev = entry.registration.lastHealthCheckAt;
    if (prev !== null && timestamp < prev) {
      throw new ValidationError("health check timestamp cannot move backwards");
    }
    let message: string | null = null;
    if (options?.message !== undefined && options?.message !== null) {
      if (typeof options.message !== "string") {
        throw new ValidationError("message must be a string");
      }
      const trimmed = options.message.trim();
      if (trimmed.length > 256) {
        throw new ValidationError("message must be at most 256 characters");
      }
      message = trimmed || null;
    }
    const updated: AdapterRegistration = {
      ...entry.registration,
      health: status,
      lastHealthCheckAt: timestamp,
      healthMessage: message,
    };
    this.entries.set(adapterId, { adapter: entry.adapter, registration: updated });
    return updated;
  }
}
