/** Shared, framework-independent observation, adapter, and action data models. */

import { CoordinateFrame, CoordinateSpace, Rect } from "./coordinates.js";

export enum EvidenceSource {
  STRUCTURAL = "structural",
  VISUAL = "visual",
  EVENT = "event",
  API = "api",
}

export enum EnvironmentActionStatus {
  SUCCEEDED = "succeeded",
  FAILED = "failed",
  UNVERIFIED = "unverified",
  DENIED = "denied",
}

export interface Evidence {
  readonly source: EvidenceSource;
  readonly description: string;
  readonly reference?: string | null;
  readonly capturedAt: string;
}

/** A world-axis AABB, never a screen-space rectangle or camera projection.
 * The engine's local origin and world identity are represented by frameId. */
export interface WorldGeometry3D {
  readonly frameId: string;
  readonly basis: "right_handed_y_up";
  readonly unit: "world";
  readonly bounds: {
    readonly x: number; readonly y: number; readonly z: number;
    readonly width: number; readonly height: number; readonly depth: number;
  };
}

export interface ElementSnapshot {
  readonly elementId: string;
  readonly role: string;
  readonly label?: string | null;
  readonly bounds?: Rect | null;
  readonly worldGeometry3D?: WorldGeometry3D | null;
  readonly frameId?: string | null;
  readonly visible?: boolean | null;
  readonly enabled?: boolean | null;
  readonly attributes?: Record<string, string>;
}

export interface EnvironmentEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly occurredAt: string;
  readonly payload: Record<string, unknown>;
  readonly schemaVersion: 1;
  readonly sequence?: number | null;
}

export interface EnvironmentObservation {
  readonly observationId: string;
  readonly environmentId: string;
  readonly adapterId: string;
  readonly capturedAt: string;
  readonly frames: CoordinateFrame[];
  readonly elements: ElementSnapshot[];
  readonly events: EnvironmentEvent[];
  readonly evidence: Evidence[];
  readonly metadata: Record<string, unknown>;
}

export interface AdapterDescriptor {
  readonly adapterId: string;
  readonly displayName: string;
  readonly version: string;
  readonly supportedSpaces: CoordinateSpace[];
  readonly capabilities: string[];
  readonly metadata: Record<string, string>;
}

export interface ObservationRequest {
  readonly environmentId: string;
  readonly requestedBy: string;
  readonly includeVisualEvidence?: boolean;
  /** Include accessible names only when the caller explicitly opts in. */
  readonly includeLabels?: boolean;
  /** Include the current browser tab title only when explicitly requested. */
  readonly includePageTitle?: boolean;
  readonly sinceEventId?: string | null;
  /** Optional bounded opaque IDs for host structural geometry collection.
   * Adapters may ignore this hint; it never grants access or permits a raw selector. */
  readonly geometryTargetIds?: readonly string[];
}

export interface ReadOnlyEnvironmentAdapter {
  readonly descriptor: AdapterDescriptor;
  observe(request: ObservationRequest): Promise<EnvironmentObservation>;
}
