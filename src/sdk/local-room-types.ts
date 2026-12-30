import type { AcpPlanCounts } from "../adapters/acp-plan-counts.js";
import type { AgentSession, Room, RoomRole, SessionStatus } from "../platform/models.js";
import type { McpCapabilityDeclaration, McpRoomCapabilityCandidate } from "../platform/mcp-room-classification.js";
import type { RoomRecommendations } from "../platform/room-recommendations.js";
import type { PluginDescriptorManifestReview, PluginRoomRecommendations } from "../platform/plugin-descriptors.js";
import type { HANDOFF_STATES } from "./local-room-validation.js";

export interface LocalAcpProvider {
  providerId: string;
}

/** Provider-reported selector observation, not actual inference model. */
export interface LocalAcpModelSelector {
  source:"provider-reported-session-selector";
  sessionId:string;
  roomId:string;
  modelId:string|null;
}

export interface LocalAcpPlanCounts {
  source:"provider-reported-session-checklist";
  sessionId:string;
  roomId:string;
  counts:AcpPlanCounts|null;
}

export interface LocalAcpSession {
  sessionId: string;
  roomId: string;
  provider: string;
  label: string;
  status: SessionStatus;
}

export interface LocalPluginManifestPreview {
  roomId: string;
  pluginId: string;
  manifest: PluginDescriptorManifestReview;
  recommendations: PluginRoomRecommendations;
}

export type LocalAcpBulkStopOutcome = "stopped" | "already_stopped" | "unverified" | "denied";
export interface LocalAcpBulkStopResult {
  roomId: string;
  results: { sessionId: string; outcome: LocalAcpBulkStopOutcome }[];
}

export interface LocalAcpPromptInput {
  text: string;
  clientRequestId: string;
  timeoutMs?: number;
}

export interface LocalAcpPromptResult {
  session: LocalAcpSession;
  response: string;
  stopReason: string;
  promptRunId: string;
  cancelRequested: boolean;
}

export interface LocalAcpActivePrompt {
  promptRunId: string;
  cancelRequested: boolean;
  clientRequestId: string | null;
}

export interface LocalAcpCancellation {
  promptRunId: string;
  cancelRequested: true;
  verifiedCancelled: false;
}

export interface LocalAcpEvent {
  sequence: number;
  occurredAt: string;
  kind: string;
}

export interface LocalAcpPermission {
  permissionId: string;
  sessionId: string;
  createdAt: string;
  tool: { title: string; name: string; kind: string };
  options: { optionId: string; name: string; kind: "allow_once" | "reject_once" }[];
}

export type LocalAcpPermissionDecision =
  | { decision: "allow-once" | "reject-once"; optionId: string }
  | { decision: "cancel"; optionId?: never };

export interface LocalAcpPermissionReceipt {
  permissionId: string;
  decision: LocalAcpPermissionDecision["decision"];
  recorded: true;
}

export type LocalActionState = "running" | "succeeded" | "failed" | "unverified" | "cancelled" | "denied";
export type LocalAuditCategory = "permission.granted" | "permission.revoked" | "room.member_removed" | "action.started" |
  "action.authorized" | `action.${Exclude<LocalActionState, "running">}` | "other";

export interface LocalAuditActionObservation {
  actionId: string;
  status: LocalActionState;
  observedAt: string;
}

export interface LocalRoomAudit {
  roomId: string;
  source: "room-audit-window";
  events: { eventId: string; category: LocalAuditCategory; occurredAt: string; actionId?: string }[];
  observedActions: LocalAuditActionObservation[];
}

export interface LocalMcpServer {
  serverId: string;
  roomId: string;
  name: string;
  state: "connecting" | "connected" | "failed" | "stopped";
  protocolVersion?: string;
  /** Last observed count; true catalogStale requires a fresh catalog read. */
  toolCount: number;
  catalogStale?: true;
  createdAt: string;
}

/** A host operator must select and approve this already installed process.
 * Never supply credential values as command arguments or environment keys. */
export interface LocalMcpRegistrationInput {
  confirmLocalProcessStart: true;
  name: string;
  command: string;
  args?: readonly string[];
  workingDirectory?: string;
  /** Environment variable names only; values stay in the local host environment. */
  envKeys?: readonly string[];
}

/** Verified means the exact new connected local registration was read back.
 * It does not certify a tool, credential, executable or external side effect. */
export type LocalMcpRegistrationReceipt =
  | {roomId: string; status: "verified"; serverId: string; toolCount: number}
  | {roomId: string; status: "unknown"; serverId: null; toolCount: null};

/** A verified stop requires the owner DELETE acknowledgement (which is sent
 * only after the host has awaited child-process closure) and an absent exact
 * room/server record on the independent post-read. */
export type LocalMcpStopReceipt =
  | {roomId: string; serverId: string; status: "verified"; registrationRemoved: true; processStopped: true}
  | {roomId: string; serverId: string; status: "unknown"; registrationRemoved: boolean | null; processStopped: null};

export interface LocalMcpCatalog {
  catalogRevision: number;
  executionRequiresGrant: true;
  toolNames: string[];
}

export type LocalMcpJson = null | boolean | number | string | readonly LocalMcpJson[] | LocalMcpObject;
export interface LocalMcpObject {
  readonly [key: string]: LocalMcpJson;
}

export interface LocalMcpCall {
  sessionId: string;
  expectedCatalogRevision: number;
  idempotencyKey: string;
  arguments?: LocalMcpObject;
}

export type LocalMcpOutcome =
  | { outcome: "unverified"; verified: false; actionId: string; content: LocalMcpObject[]; structuredContent?: LocalMcpObject }
  | { outcome: "failed"; verified: false; actionId: string };

export interface McpRecommendationInput {
  declarations?: readonly McpCapabilityDeclaration[];
  resources?: readonly string[];
  expectedCatalogRevision?: number;
  /** Leave undefined for legacy v1; request v2 for Filesystem MCP name hints. */
  rulesetVersion?: 1 | 2;
}

export interface McpRoomRecommendations extends Omit<RoomRecommendations, "source" | "unmatchedDeclaredCapabilities"> {
  source: "mcp-tools-list-metadata";
  rulesetVersion: 1 | 2;
  catalogRevision: number;
  candidates: readonly Omit<McpRoomCapabilityCandidate, "serverId" | "toolName">[];
  permissionReview: readonly {
    toolId: string;
    capabilities: readonly string[];
    effectHint: "possible_write_or_execution" | "read_like_unverified" | "unknown";
    requiresSeparateAuthorization: true;
    verified: false;
  }[];
  unclassifiedToolCount: number;
  unknownDeclaredCapabilities: readonly string[];
}

export type LocalRoomAuth =
  | { mode: "bearer"; token: string }
  | { mode: "development"; actorId: string };

export interface LocalRoomClientOptions {
  baseUrl: string;
  auth: LocalRoomAuth;
  timeoutMs?: number;
}

/** Profile data read from one explicitly selected local room. */
export interface LocalRoomProfile {
  roomId: string;
  name: string;
  description: string;
  revision: number;
}

/** Owner-only profile change guarded by the revision previously read. */
export interface LocalRoomProfileUpdate {
  name: string;
  description: string;
  expectedRevision: number;
}

/** A write with no validated exact-room response may have committed. */
export type LocalRoomProfileUpdateReceipt =
  | { roomId: string; status: "verified"; profile: LocalRoomProfile }
  | { roomId: string; status: "unknown"; profile: null };

export interface LocalAgentMessage {
  messageId: string;
  roomId: string;
  senderSessionId: string;
  recipientSessionId: string;
  body: string;
  createdAt: string;
}

/** One explicit, owner-authenticated local send. The caller supplies the
 * exact room; the server checks it before writing and the client checks the receipt. */
export interface LocalAgentMessageInput {
  roomId: string;
  senderSessionId: string;
  recipientSessionId: string;
  body: string;
}

export interface LocalAgentMessagePageQuery {
  limit?: number;
  before?: string;
  /** Optional local response fence using a room ID already known to the caller. */
  expectedRoomId?: string;
  /** Optional local response fence when this history is expected to involve one peer. */
  peerSessionId?: string;
}

export interface LocalAgentMessagePage {
  messages: LocalAgentMessage[];
  nextBefore: string | null;
}

export interface InstantiateRoomsInput {
  roomKeys?: readonly string[];
  idempotencyKey?: string;
}

export interface RoomInstantiation {
  templateId: string;
  requiredResources: string[];
  rooms: Room[];
  capabilityHints: { roomKey: string; recommendedAgentRole: string; capabilities: string[] }[];
  resourcesBound: false;
  agentSessionsCreated: false;
  permissionsGranted: false;
}

export interface RoomOverviewPage {
  workspaceId: string;
  source: "local-platform-registry";
  rooms: {
    roomId: string;
    name: string;
    selfRole: RoomRole;
    templateId: string | null;
    templateInCatalog: boolean | null;
    /** Explicit human checklist metadata; not AI/project progress. */
    taskCount: number;
    completedTaskCount: number;
    sessionCount: number;
    sessions: Pick<AgentSession, "sessionId" | "provider" | "status">[];
    sessionsTruncated: boolean;
  }[];
  nextOffset: number | null;
}

export interface SessionMove {
  sourceSession: AgentSession & { status: SessionStatus.STOPPED; messagingEnabled: false };
  session: AgentSession & { status: SessionStatus.CREATED; messagingEnabled: false };
}

/** Immediate local readback result; unknown means the write may have committed. */
export type VerifiedSessionMove =
  | { readonly status: "verified"; readonly sourceSession: AgentSession & { status: SessionStatus.STOPPED; messagingEnabled: false };
      readonly session: AgentSession & { status: SessionStatus.CREATED; messagingEnabled: false } }
  | { readonly status: "unknown"; readonly sourceSessionId: string; readonly workspaceId: string;
      readonly sourceRoomId: string; readonly destinationRoomId: string };

export type HandoffState = (typeof HANDOFF_STATES)[number];
export interface HandoffQuery {
  state?: HandoffState;
  direction?: "sent" | "received";
  limit?: number;
  offset?: number;
}

export interface HandoffTask {
  taskId: string;
  roomId: string;
  senderSessionId: string;
  recipientSessionId: string;
  body: string;
  result?: string;
  state: HandoffState;
  expiresAt: number;
  execution?: {
    clientRequestId: string;
    status: "running" | "completed" | "cancelled" | "unverified";
    promptRunId?: string;
    cancelRequested?: boolean;
    stopReason?: string;
    resultTruncated?: true;
  };
}

export interface HandoffPage {
  tasks: HandoffTask[];
  nextOffset: number | null;
}

export interface HandoffOffer {
  recipientSessionId: string;
  body: string;
  idempotencyKey?: string;
}

export type HandoffDecision =
  | { decision: "accept" | "decline" | "withdraw"; result?: never }
  | { decision: "complete"; result: string };

export interface HandoffRunInput {
  expectedBody: string;
  clientRequestId: string;
}

export interface HandoffExecutionCancellation {
  taskId: string;
  promptRunId: string;
  cancelRequested: true;
  verifiedCancelled: false;
}

export interface HandoffExecutionReceipt {
  taskId: string;
  status: "running" | "completed" | "cancelled" | "unverified";
  clientRequestId: string;
  promptRunId?: string;
  cancelRequested: boolean;
  stopReason?: string;
  expiresAt: number;
}

export interface LocalWorkspaceSummary {
  workspaceId: string;
  name: string;
  selfRole: import("../platform/models.js").WorkspaceRole;
}

export interface LocalRoomSummary {
  roomId: string;
  workspaceId: string;
  name: string;
  templateId: string | null;
  selfRole: RoomRole;
}

/** Readback-verified result of one explicit blank-room clone request. */
export type LocalEmptyRoomCloneReceipt =
  | { readonly status: "verified"; readonly operationId: string; readonly sourceRoomId: string;
      readonly room: LocalRoomSummary & { readonly ownerUserId: string } }
  | { readonly status: "unverified"; readonly operationId: string; readonly sourceRoomId: string; readonly room: null };

export interface LocalSessionConfiguration extends Omit<LocalAcpSession, "status"> {
  status: SessionStatus.CREATED;
}

export interface LocalSessionConfigurationInput {
  workspaceId:string;
  roomId:string;
  sessionId:string;
  provider:string;
  label:string;
}

/** Verified means valid create response and readback; observed is read-only
 * evidence of the exact current record, not attribution of a past write. */
export type LocalSessionConfigurationReceipt =
  | {status:"verified"|"observed";sessionId:string;roomId:string;configuration:LocalSessionConfiguration}
  | {status:"unknown";sessionId:string;roomId:string;configuration:null};



/** Room-shared structural status. Labels of other owners are not projected. */
export type LocalRoomSessionSummary = Omit<LocalAcpSession, "label"> & {
  readonly ownedBySelf: boolean;
  readonly label?: string;
};

/** Verification refers only to the immediate local metadata readback, not GitHub. */
export type LocalRoomRepositoryAddReceipt =
  | { readonly roomId:string; readonly status:"verified"; readonly link:import("../platform/room-repository-contract.js").RoomRepositoryLink; readonly created:boolean }
  | { readonly roomId:string; readonly status:"unknown"; readonly link:null; readonly created:null };
export type LocalRoomRepositoryRemoveReceipt =
  | { readonly roomId:string; readonly linkId:string; readonly status:"verified"; readonly removed:boolean }
  | { readonly roomId:string; readonly linkId:string; readonly status:"unknown"; readonly removed:null };

/** Local reference metadata readback only; never public reachability verification. */
export type LocalRoomReferenceAddReceipt =
  | {readonly roomId:string;readonly status:"verified";readonly link:import("../platform/room-reference-contract.js").RoomReferenceLink;readonly created:boolean}
  | {readonly roomId:string;readonly status:"unknown";readonly link:null;readonly created:null};
export type LocalRoomReferenceRemoveReceipt =
  | {readonly roomId:string;readonly linkId:string;readonly status:"verified";readonly removed:boolean}
  | {readonly roomId:string;readonly linkId:string;readonly status:"unknown";readonly removed:null};

/** Verified is an immediate local catalog readback, not AI execution or remote sync.
 * Unknown means the explicit mutation may have committed: list before any new write. */
export type LocalRoomTaskMutationReceipt =
  | { readonly roomId: string; readonly status: "verified"; readonly task: import("../platform/room-task-contract.js").RoomTask }
  | { readonly roomId: string; readonly status: "unknown"; readonly task: null };

/** Exact immediate readback of local unstarted-session metadata, not provider work. */
export type LocalSessionLabelUpdateReceipt =
  | { readonly roomId: string; readonly sessionId: string; readonly status: "verified"; readonly record: import("../platform/session-label-contract.js").SessionLabel }
  | { readonly roomId: string; readonly sessionId: string; readonly status: "unknown"; readonly record: null };

/** Verified is immediate exact local readback under the confirmed actor, not sharing or remote sync.
 * Unknown deliberately withholds private note text because write/readback may be uncertain. */
export type LocalPrivateRoomNoteUpdateReceipt =
  | { readonly roomId: string; readonly status: "verified"; readonly note: import("../platform/room-note-contract.js").RoomNote }
  | { readonly roomId: string; readonly status: "unknown"; readonly note: null };
