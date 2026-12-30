/** Explicit bounded discovery of already observed, opaque structural IDs.
 * This never collects another sample or discloses labels, raw roles, bounds,
 * selectors, window titles, text, origins, or adapter metadata. */
import { ValidationError } from "../platform/models.js";
import type { ElementSnapshot, EnvironmentObservation } from "./models.js";
import type { ObservationReference } from "./context.js";

export const MAX_ELEMENT_CATALOG_LIMIT = 256;
export const MAX_ELEMENT_CATALOG_OBSERVED_COUNT = 5_000;
export const ELEMENT_CATALOG_ROLES = [
  "button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox",
  "list", "listbox", "listitem", "option", "menu", "menuitem", "menuitemcheckbox",
  "menuitemradio", "tab", "panel", "slider", "spinbutton", "switch", "treeitem",
  "table", "status", "player", "npc", "obstacle", "object", "zone", "other",
] as const;
export type ElementCatalogRole = (typeof ELEMENT_CATALOG_ROLES)[number];
const knownRoles = new Set<string>(ELEMENT_CATALOG_ROLES);

export interface StructuralElementCatalogEntry {
  readonly elementId: string;
  readonly role: ElementCatalogRole;
  /** Explicit adapter reports only; null means unknown, not false. */
  readonly visible: boolean | null;
  readonly enabled: boolean | null;
}
export interface StructuralElementCatalog {
  readonly adapterId: string;
  readonly environmentId: string;
  readonly observation: ObservationReference;
  /** Number of elements in this bounded sample, not the entire environment. */
  readonly observedCount: number;
  readonly coverage: "bounded_or_unknown" | "adapter_reports_not_truncated";
  /** True only if this projection omitted rows due to the requested limit. */
  readonly outputTruncated: boolean;
  readonly entries: readonly StructuralElementCatalogEntry[];
}

export function validElementCatalogLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= MAX_ELEMENT_CATALOG_LIMIT;
}

export function validCatalogElementId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && value.trim() === value &&
    !/[\p{Cc}\p{Cf}]/u.test(value);
}

function compareIds(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }
function catalogRole(value: unknown): ElementCatalogRole {
  // Do not surface arbitrary native/adapter role strings. Even a role can
  // contain a private custom label. Unknown values map to the fixed fallback.
  if (typeof value !== "string" || value.length > 80) return "other";
  const normalized = value.toLowerCase();
  return knownRoles.has(normalized) ? normalized as ElementCatalogRole : "other";
}

export function projectStructuralElementCatalog(
  observation: EnvironmentObservation, elements: ReadonlyMap<string, ElementSnapshot>, limit: number,
): StructuralElementCatalog {
  if (!validElementCatalogLimit(limit) || elements.size > MAX_ELEMENT_CATALOG_OBSERVED_COUNT) {
    throw new ValidationError("Invalid structural element catalog limit");
  }
  // Existing observation index has already rejected duplicate identities.
  // Reject malformed IDs across the sample before producing a partial result.
  const sorted = [...elements.keys()];
  if (!sorted.every(validCatalogElementId)) throw new ValidationError("Invalid structural element catalog identity");
  sorted.sort(compareIds);
  const entries = sorted.slice(0, limit).map(elementId => {
    const item = elements.get(elementId)!;
    return { elementId, role: catalogRole(item.role),
      visible: typeof item.visible === "boolean" ? item.visible : null,
      enabled: typeof item.enabled === "boolean" ? item.enabled : null };
  });
  return {
    adapterId: observation.adapterId, environmentId: observation.environmentId,
    observation: { observationId: observation.observationId, capturedAt: observation.capturedAt },
    observedCount: elements.size,
    coverage: observation.metadata.elementsTruncated === false && observation.metadata.accessibilityTreeTruncated !== true
      ? "adapter_reports_not_truncated" : "bounded_or_unknown",
    outputTruncated: elements.size > limit, entries,
  };
}
