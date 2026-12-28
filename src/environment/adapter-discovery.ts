/** Narrow, read-only catalog of built-in structural observation adapters.
 * Registry reports are not live connectivity tests or permission grants. */
import { CoordinateSpace } from "./coordinates.js";
import { AdapterHealth } from "./registry.js";

const profiles = {
  "chromium-cdp-browser": {
    displayName: "Chromium Accessibility Observer",
    supportedSpaces: [CoordinateSpace.VIEWPORT],
    capabilities: [
      "observe.dom.interactive-elements",
      "observe.viewport-geometry",
      "observe.page-origin",
      "observe.accessibility-tree",
      "observe.events.sample-only",
    ],
  },
  "touchpoint-native-desktop": {
    displayName: "Touchpoint Native Accessibility Observer",
    supportedSpaces: [CoordinateSpace.WINDOW],
    capabilities: [
      "observe.desktop.windows",
      "observe.desktop.accessibility-tree",
      "observe.desktop.viewport-geometry",
    ],
  },
} as const;

export type DiscoverableEnvironmentAdapterId = keyof typeof profiles;
export type DiscoverableEnvironmentCapability =
  (typeof profiles)[DiscoverableEnvironmentAdapterId]["capabilities"][number];

export interface DiscoveredEnvironmentAdapter {
  readonly descriptor: {
    readonly adapterId: DiscoverableEnvironmentAdapterId;
    readonly displayName: string;
    readonly version: string;
    readonly supportedSpaces: readonly CoordinateSpace[];
    readonly capabilities: readonly DiscoverableEnvironmentCapability[];
  };
  readonly registered: true;
  readonly reportedHealth: {
    readonly status: AdapterHealth;
    readonly checkedAt: string | null;
  };
  /** Discovery deliberately does not check the underlying target. */
  readonly availability: "not_probed";
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function knownId(value: string): value is DiscoverableEnvironmentAdapterId {
  return Object.hasOwn(profiles, value);
}

function boundedStrings(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length <= 64 &&
    value.every(part => typeof part === "string" && part.length > 0 && part.length <= 128) &&
    new Set(value).size === value.length;
}

function healthStatus(value: unknown): value is AdapterHealth {
  return value === AdapterHealth.HEALTHY || value === AdapterHealth.UNHEALTHY ||
    value === AdapterHealth.UNKNOWN;
}

function timestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const time = new Date(value);
  return Number.isFinite(time.getTime()) && time.toISOString() === value;
}

/** Project the existing GET /api/adapters registry envelope onto the public
 * SDK's finite vocabulary. Unknown plugins and raw metadata never surface.
 * Malformed or ambiguous responses fail closed rather than yielding a partial
 * result. This does not call the registry's adapter instances. */
export function projectEnvironmentAdapterDiscovery(value: unknown): readonly DiscoveredEnvironmentAdapter[] | null {
  if (!record(value) || !Array.isArray(value.adapters) || value.adapters.length > 256) return null;
  const results: DiscoveredEnvironmentAdapter[] = [];
  const seen = new Set<string>();
  for (const registration of value.adapters) {
    if (!record(registration) || !record(registration.descriptor)) return null;
    const descriptor = registration.descriptor;
    const id = descriptor.adapterId;
    if (typeof id !== "string" || id.length < 1 || id.length > 128 || seen.has(id)) return null;
    seen.add(id);
    if (!knownId(id)) continue;
    const profile = profiles[id];
    const { version, displayName, capabilities, supportedSpaces } = descriptor;
    const { health, lastHealthCheckAt } = registration;
    if (displayName !== profile.displayName ||
        typeof version !== "string" || !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version) ||
        !boundedStrings(capabilities) || !boundedStrings(supportedSpaces) ||
        !healthStatus(health) ||
        !(lastHealthCheckAt === null ? health === AdapterHealth.UNKNOWN : timestamp(lastHealthCheckAt))) return null;
    results.push({
      descriptor: {
        adapterId: id,
        displayName: profile.displayName,
        version,
        supportedSpaces: profile.supportedSpaces.filter(space => supportedSpaces.includes(space)),
        capabilities: profile.capabilities.filter(capability => capabilities.includes(capability)),
      },
      registered: true,
      reportedHealth: { status: health, checkedAt: lastHealthCheckAt as string | null },
      availability: "not_probed",
    });
  }
  return results.sort((a, b) => a.descriptor.adapterId.localeCompare(b.descriptor.adapterId));
}
