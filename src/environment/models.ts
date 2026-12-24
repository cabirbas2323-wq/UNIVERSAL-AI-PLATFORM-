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

export interface ElementSnapshot {
  readonly elementId: string;
  readonly role: string;
  readonly label?: string | null;
  readonly bounds?: Rect | null;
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
}

export interface ReadOnlyEnvironmentAdapter {
  readonly descriptor: AdapterDescriptor;
  observe(request: ObservationRequest): Promise<EnvironmentObservation>;
  /** Optional read-only availability probe. It must not collect observation content. */
  healthCheck?(): Promise<void>;
}
