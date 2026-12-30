/** Explicit current AX checked-state projection for selected opaque IDs.
 * No input values, labels, raw attribute map, extra observation or executor. */
import type { ElementSnapshot, EnvironmentObservation } from "./models.js";
import type { ObservationReference } from "./context.js";
import { browserCheckedState } from "./action-verification.js";
import { validCatalogElementId } from "./context-element-catalog.js";
import { ValidationError } from "../platform/models.js";

export const MAX_CONTROL_STATE_IDS = 64;
export const CONTROL_STATE_ROLES = ["checkbox", "radio", "switch"] as const;
export type StructuralControlRole = typeof CONTROL_STATE_ROLES[number];
export interface StructuralControlStateEntry {
  readonly elementId: string;
  /** Positive observation evidence; absence is not proof of deletion. */
  readonly presence: "observed" | "not_observed";
  /** Only recognized Chromium checkable roles; null is unsupported/unknown. */
  readonly role: StructuralControlRole | null;
  /** AX reported state. Null is never a false/unchecked inference. */
  readonly checked: boolean | "mixed" | null;
}
export interface StructuralControlStates {
  readonly adapterId: string;
  readonly environmentId: string;
  readonly observation: ObservationReference;
  readonly entries: readonly StructuralControlStateEntry[];
}
export function validControlStateSelection(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length <= MAX_CONTROL_STATE_IDS &&
    Array.from(value).every(validCatalogElementId) && new Set(value).size === value.length;
}
function controlRole(o: EnvironmentObservation,e:ElementSnapshot):StructuralControlRole|null {
  if (o.adapterId!=="chromium-cdp-browser" || o.metadata?.source!=="chrome-devtools-protocol" ||
      !/^cdp:[a-f0-9]{64}$/.test(e.elementId)) return null;
  return CONTROL_STATE_ROLES.find(role=>role===e.role) ?? null;
}

/** The owning context session supplies its validated current element map.
 * browserCheckedState applies the existing document/origin/scope/fresh
 * structural-evidence contract before a non-null value can be projected. */
export function projectStructuralControlStates(o:EnvironmentObservation,elements:ReadonlyMap<string,ElementSnapshot>,
  ids:readonly string[]):StructuralControlStates {
  if (!validControlStateSelection(ids) || !validCatalogElementId(o.adapterId) ||
      !validCatalogElementId(o.environmentId) || !validCatalogElementId(o.observationId)) {
    throw new ValidationError("Invalid structural control state projection scope");
  }
  return {adapterId:o.adapterId,environmentId:o.environmentId,
    observation:{observationId:o.observationId,capturedAt:o.capturedAt},
    entries:ids.map(elementId=>{
      const element=elements.get(elementId);
      if (!element) return {elementId,presence:"not_observed",role:null,checked:null};
      const role=controlRole(o,element);
      return {elementId,presence:"observed",role,checked:role===null?null:browserCheckedState(o,element)};
    }),
  };
}
