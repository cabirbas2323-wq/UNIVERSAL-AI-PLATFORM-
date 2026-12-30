import { isLocalProcessResources, type LocalProcessResources } from "../platform/local-process-resources.js";
export type { LocalProcessResources } from "../platform/local-process-resources.js";
import { isAcpPlanCounts } from "../adapters/acp-plan-counts.js";
import { safeAcpModelSelectorId } from "../adapters/acp-model-selector.js";
import { createHash, randomUUID } from "node:crypto";
import { types as utilTypes } from "node:util";
import { LOCAL_MEMBER_ID, MAX_MEMBER_PAGE, type LocalMembershipScope, type LocalMembershipQuery,
  type LocalMembershipPage, type LocalAssignableRole, type LocalMembershipRole,
  type LocalRoleChangeReceipt, type LocalRoomRemovalReceipt } from "../platform/membership-contract.js";
export type { LocalMembershipScope, LocalMembershipQuery, LocalMembershipPage, LocalMembership,
  LocalMembershipRole, LocalAssignableRole, LocalRoleChangeReceipt, LocalRoomRemovalReceipt } from "../platform/membership-contract.js";
import { RoomRole, WorkspaceRole, SessionStatus, type AgentSession, type Workspace, type Room } from "../platform/models.js";
import type { RoomTemplate } from "../platform/room-templates.js";
import type { RoomRecommendationInput, RoomRecommendations } from "../platform/room-recommendations.js";

export type { RoomRecommendationInput, RoomRecommendations } from "../platform/room-recommendations.js";
export type { RoomTemplate } from "../platform/room-templates.js";
import type {
  LocalAcpProvider, LocalAcpModelSelector, LocalAcpPlanCounts, LocalAcpSession, LocalAcpPromptInput, LocalAcpPromptResult, LocalAcpActivePrompt, LocalAcpCancellation, LocalAcpEvent, LocalAcpPermission,
  LocalAcpPermissionDecision, LocalAcpPermissionReceipt, LocalAcpBulkStopResult, LocalRoomAudit, LocalMcpServer, LocalMcpRegistrationInput, LocalMcpRegistrationReceipt, LocalMcpStopReceipt, LocalMcpCatalog, LocalMcpCall, LocalMcpOutcome, McpRecommendationInput,
  LocalWorkspaceSummary, LocalRoomSummary, LocalSessionConfiguration, LocalSessionConfigurationInput, LocalSessionConfigurationReceipt, LocalRoomSessionSummary, McpRoomRecommendations, LocalRoomClientOptions, InstantiateRoomsInput, RoomInstantiation, RoomOverviewPage, SessionMove, HandoffQuery, HandoffTask, HandoffPage, HandoffOffer, HandoffDecision, HandoffRunInput, HandoffExecutionCancellation, HandoffExecutionReceipt,
  LocalPluginManifestPreview, LocalEmptyRoomCloneReceipt, VerifiedSessionMove,
  LocalAgentMessage, LocalAgentMessageInput, LocalAgentMessagePage, LocalAgentMessagePageQuery,
  LocalRoomProfile, LocalRoomProfileUpdate, LocalRoomProfileUpdateReceipt,
} from "./local-room-types.js";
export type {
  LocalAcpProvider, LocalAcpModelSelector, LocalAcpPlanCounts, LocalAcpSession, LocalAcpBulkStopOutcome, LocalAcpBulkStopResult, LocalAcpPromptInput, LocalAcpPromptResult, LocalAcpActivePrompt, LocalAcpCancellation,
  LocalAcpEvent, LocalAcpPermission, LocalAcpPermissionDecision, LocalAcpPermissionReceipt, LocalActionState, LocalAuditCategory,
  LocalAuditActionObservation, LocalRoomAudit, LocalMcpServer, LocalMcpRegistrationInput, LocalMcpRegistrationReceipt, LocalMcpStopReceipt, LocalMcpCatalog, LocalMcpJson, LocalMcpObject,
  LocalMcpCall, LocalMcpOutcome, McpRecommendationInput, McpRoomRecommendations, LocalRoomAuth, LocalRoomClientOptions,
  InstantiateRoomsInput, RoomInstantiation, RoomOverviewPage, SessionMove, HandoffState, HandoffQuery, LocalEmptyRoomCloneReceipt,
  HandoffTask, HandoffPage, HandoffOffer, HandoffDecision, HandoffRunInput, HandoffExecutionCancellation, HandoffExecutionReceipt, LocalWorkspaceSummary, LocalRoomSummary, LocalSessionConfiguration, LocalSessionConfigurationInput, LocalSessionConfigurationReceipt, LocalRoomSessionSummary, VerifiedSessionMove,
  LocalAgentMessage, LocalAgentMessageInput, LocalAgentMessagePage, LocalAgentMessagePageQuery,
  LocalRoomProfile, LocalRoomProfileUpdate, LocalRoomProfileUpdateReceipt,
} from "./local-room-types.js";
export type { LocalPluginManifestPreview } from "./local-room-types.js";
import { LocalRoomClientError } from "./local-room-errors.js";
export { LocalRoomClientError } from "./local-room-errors.js";
import { LocalRoomTransport } from "./local-room-transport.js";
import type { RoomRepositoryInput, RoomRepositoryLink, RoomRepositoryList, RoomRepositoryAddResult,
  RoomRepositoryRemoveResult } from "../platform/room-repository-contract.js";
import type { LocalRoomRepositoryAddReceipt, LocalRoomRepositoryRemoveReceipt } from "./local-room-types.js";
export type { LocalRoomRepositoryAddReceipt, LocalRoomRepositoryRemoveReceipt } from "./local-room-types.js";
import type { RoomReferenceInput, RoomReferenceLink, RoomReferenceList, RoomReferenceAddResult,
  RoomReferenceRemoveResult } from "../platform/room-reference-contract.js";
import type { LocalRoomReferenceAddReceipt, LocalRoomReferenceRemoveReceipt } from "./local-room-types.js";
export type { LocalRoomReferenceAddReceipt, LocalRoomReferenceRemoveReceipt } from "./local-room-types.js";
import {validReferenceId} from "../platform/room-reference-shape.js";
import {referenceInput,isReferenceList,isReferenceAdd,isReferenceRemove,sameReferenceLink,projectReferenceLink,parseReferenceWire} from "./local-room-reference-guards.js";
import type { RoomNote, RoomNoteUpdate } from "../platform/room-note-contract.js";
import type { LocalPrivateRoomNoteUpdateReceipt } from "./local-room-types.js";
export type { RoomNote, RoomNoteUpdate } from "../platform/room-note-contract.js";
export type { LocalPrivateRoomNoteUpdateReceipt } from "./local-room-types.js";
import { privateNotePath, privateNoteActor, privateNoteInput, isPrivateRoomNote, samePrivateRoomNote,
  matchesPrivateRoomNoteEdit } from "./local-room-private-note-guards.js";
import type { SessionLabel, SessionLabelUpdate } from "../platform/session-label-contract.js";
import type { LocalSessionLabelUpdateReceipt } from "./local-room-types.js";
export type { SessionLabel, SessionLabelUpdate } from "../platform/session-label-contract.js";
export type { LocalSessionLabelUpdateReceipt } from "./local-room-types.js";
import { sessionLabelPath, sessionLabelInput, isSessionLabel, sameSessionLabel, matchesSessionLabelEdit } from "./local-room-session-label-guards.js";
import type { RoomTask, RoomTaskCreate, RoomTaskUpdate, RoomTaskList } from "../platform/room-task-contract.js";
import type { LocalRoomTaskMutationReceipt } from "./local-room-types.js";
export type { RoomTask, RoomTaskCreate, RoomTaskUpdate, RoomTaskList } from "../platform/room-task-contract.js";
export type { LocalRoomTaskMutationReceipt } from "./local-room-types.js";
import { taskCreateInput, taskUpdateInput, taskIdInput, taskRoomPath, isTaskList, isTaskReply,
  sameTask, isCreatedTask, isUpdatedTask } from "./local-room-task-guards.js";
import { repositoryInput, validRepositoryId, isRoomRepositoryList, isRoomRepositoryAdd, isRoomRepositoryRemove,
  projectRepositoryLink, sameRepositoryLink, parseRepositoryWire } from "./local-room-repository-guards.js";

import { TOOL_ID, CAPABILITY, RESOURCE, MCP_SERVER, HANDOFF_STATES, localId, only, texts, integer, choices, identifiers, boundedText } from "./local-room-validation.js";
import { DECISION_STATES, isCatalog, isInstantiation, isOverview, isSession, isMove, isTask, isHandoffPage, isAuditWindow, summarizeAudit, isMetadataRecommendation, isMcpRecommendation } from "./local-room-projections.js";
import type { WireAuditEvent } from "./local-room-projections.js";
import { ACP_PROVIDER, ACP_EVENT_KINDS, acpUuid, acpSummary, isAcpProviders, isAcpActivePrompt, isAcpCancellation, isAcpPrompt, isAcpEvents, isAcpPermissions, isAcpBulkStopResult } from "./local-room-acp-guards.js";
import type { WireAcpPrompt, WireAcpEvent, WireAcpPermission } from "./local-room-acp-guards.js";
import { MAX_MCP_ARGUMENT_BYTES, isMcpServerList, mcpToolName, isMcpCatalog, isBoundedMcpObject, isMcpResult, mcpServerPath } from "./local-room-mcp-guards.js";
import type { WireMcpResult } from "./local-room-mcp-guards.js";
import { registrationInput, isRegistrationList, isRegistrationReply, sameRegistration, type WireRegistrationRecord } from "./local-room-mcp-registration-guards.js";
import { parseStrictJson } from "../mcp-host/strict-json.js";
import { isPluginManifestPreview } from "./local-room-plugin-guards.js";
import { createPluginDescriptorRegistry, MAX_PLUGIN_MANIFEST_BYTES, parsePluginDescriptorManifest } from "../platform/plugin-descriptors.js";

const TYPED_ARRAY_PROTOTYPE = Object.getPrototypeOf(Uint8Array.prototype);
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTOTYPE, "byteLength")!.get!;
const TYPED_ARRAY_BUFFER = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTOTYPE, "buffer")!.get!;

function canonicalMessageId(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() !== value) return false;
  try { localId(value); return true; } catch { return false; }
}
function isRoomProfile(value: unknown): value is LocalRoomProfile {
  return only(value, "roomId", "name", "description", "revision") &&
    canonicalMessageId(value.roomId) &&
    boundedText(value.name, 120) && value.name.trim() === value.name &&
    !/[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value.name) &&
    typeof value.description === "string" && value.description.length <= 1000 && value.description.trim() === value.description &&
    !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value.description.replace(/[\r\n\t]/g, "")) &&
    integer(value.revision, 0, Number.MAX_SAFE_INTEGER);
}
function isAgentMessage(value: unknown): value is LocalAgentMessage {
  return only(value, "messageId", "roomId", "senderSessionId", "recipientSessionId", "body", "createdAt") &&
    canonicalMessageId(value.messageId) && canonicalMessageId(value.roomId) &&
    canonicalMessageId(value.senderSessionId) && canonicalMessageId(value.recipientSessionId) &&
    value.senderSessionId !== value.recipientSessionId && boundedText(value.body, 4000) && value.body.trim() === value.body &&
    typeof value.createdAt === "string" && Number.isFinite(Date.parse(value.createdAt)) &&
    new Date(value.createdAt).toISOString() === value.createdAt;
}

function snapshotPluginManifestBytes(input: unknown): Uint8Array | undefined {
  try {
    if (utilTypes.isProxy(input) || !utilTypes.isUint8Array(input)) return undefined;
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Uint8Array.prototype && prototype !== Buffer.prototype) return undefined;
    const byteLength = Reflect.apply(TYPED_ARRAY_LENGTH, input, []) as number;
    if (!Number.isSafeInteger(byteLength) || byteLength < 1 || byteLength > MAX_PLUGIN_MANIFEST_BYTES - 128 ||
        utilTypes.isSharedArrayBuffer(Reflect.apply(TYPED_ARRAY_BUFFER, input, []))) return undefined;
    const snapshot = new Uint8Array(byteLength);
    Uint8Array.prototype.set.call(snapshot, input);
    return snapshot;
  } catch {
    return undefined;
  }
}

import {
  isWorkspace, isRoom, isSetupSession, isListedWorkspace, isListedRoom, isSessionSummary, setupList, setupText,
} from "./local-room-setup-guards.js";
import type { ListedWorkspace, ListedRoom } from "./local-room-setup-guards.js";

import {
  isMcpPermissionChoice, mcpPermissionId, type McpPermissionChoice, type McpPermissionList, type McpPermissionReceipt,
  type McpPermissionRevocation, type McpPermissionScope,
} from "../platform/mcp-permission-contract.js";
import { isPermissionList, isPermissionReceipt, isPermissionRevocation, permissionPath } from "./local-room-mcp-permission-guards.js";
export type {
  McpPermissionChoice, McpPermissionList, McpPermissionReceipt, McpPermissionRevocation, McpPermissionScope, McpPermissionSummary,
} from "../platform/mcp-permission-contract.js";

/**
 * Direct Node.js HTTP client for an explicitly configured numeric loopback listener.
 *
 * Public entry point: request orchestration and request-bound response checks.
 * Internal modules keep transport, DTO contracts, common validation, room/handoff
 * projections and ACP/MCP-specific wire guards separate. Those helpers are not
 * part of the public client surface.
 */
export class LocalRoomClient {
  readonly #transport: LocalRoomTransport;

  constructor(options: LocalRoomClientOptions) {
    this.#transport = new LocalRoomTransport(options);
  }

  #membershipPath(scope: LocalMembershipScope): string {
    if (!scope || (scope.kind !== "workspace" && scope.kind !== "room") || typeof scope.id !== "string" || scope.id.trim() !== scope.id) {
      throw new LocalRoomClientError("input");
    }
    return `/api/${scope.kind}s/${localId(scope.id)}/members`;
  }

  async listMemberships(scope: LocalMembershipScope, query: LocalMembershipQuery = {}): Promise<LocalMembershipPage> {
    const path = this.#membershipPath(scope);
    const { kind, id } = scope;
    const { limit = MAX_MEMBER_PAGE, offset = 0, actorId } = query;
    if (!integer(limit, 1, MAX_MEMBER_PAGE) || !integer(offset) ||
        (actorId !== undefined && (typeof actorId !== "string" || !LOCAL_MEMBER_ID.test(actorId) || offset !== 0))) {
      throw new LocalRoomClientError("input");
    }
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (actorId !== undefined) params.set("actorId", actorId);
    return this.#call(path + "?" + params, (value): value is LocalMembershipPage =>
      only(value, "scope", "members", "nextOffset") && only(value.scope, "kind", "id") &&
      value.scope.kind === kind && value.scope.id === id && Array.isArray(value.members) &&
      value.members.length <= (actorId === undefined ? limit : 1) &&
      value.members.every(row => only(row, "actorId", "role") && typeof row.actorId === "string" &&
        LOCAL_MEMBER_ID.test(row.actorId) && (actorId === undefined || row.actorId === actorId) &&
        choices(row.role, ["owner", "editor", "viewer"])) &&
      new Set(value.members.map(row => row.actorId)).size === value.members.length &&
      (value.nextOffset === null || (actorId === undefined && value.members.length === limit &&
        integer(value.nextOffset) && value.nextOffset === offset + limit)));
  }

  async setMembershipRole(scope: LocalMembershipScope, actorId: string, role: LocalAssignableRole): Promise<LocalRoleChangeReceipt> {
    const path = this.#membershipPath(scope);
    const selectedScope = { kind: scope.kind, id: scope.id } as LocalMembershipScope;
    if (typeof actorId !== "string" || !LOCAL_MEMBER_ID.test(actorId) || !choices(role, ["editor", "viewer"])) {
      throw new LocalRoomClientError("input");
    }
    let cleanupUnverified = false;
    try {
      await this.#transport.call(path, (value): value is undefined => value === undefined,
        { memberUserId: actorId, role }, "POST", undefined, 204);
    } catch (error) {
      if (!(error instanceof LocalRoomClientError) || error.code !== "http" || error.status !== 503 ||
          selectedScope.kind !== "room" || role !== "viewer") throw error;
      cleanupUnverified = true;
    }
    let observedRole: LocalMembershipRole | null = null;
    try {
      const page = await this.listMemberships(selectedScope, { actorId, limit: 1 });
      observedRole = page.members[0]?.role ?? null;
    } catch {
      // The POST may already have committed. Never retry it.
    }
    return { scope: selectedScope, actorId, requestedRole: role, observedRole,
      status: cleanupUnverified ? "cleanup_unverified" : observedRole === role ? "verified" : "role_unverified" };
  }

  async removeRoomMember(roomId: string, actorId: string): Promise<LocalRoomRemovalReceipt> {
    const scope={kind:"room" as const,id:roomId};
    const path=this.#membershipPath(scope);
    if(typeof actorId!=="string"||!LOCAL_MEMBER_ID.test(actorId))throw new LocalRoomClientError("input");
    let cleanupUnverified=false;
    try {
      await this.#transport.call(path+"/"+localId(actorId),(value):value is undefined=>value===undefined,
        undefined,"DELETE",undefined,204);
    } catch(error) {
      if(!(error instanceof LocalRoomClientError)||error.code!=="http"||error.status!==503)throw error;
      cleanupUnverified=true;
    }
    let observedRole:LocalMembershipRole|null=null;
    let verified=false;
    try {
      const page=await this.listMemberships(scope,{actorId,limit:1});
      observedRole=page.members[0]?.role??null;
      verified=true;
    }catch{/* No implicit retry of a committed removal. */}
    return {roomId,actorId,observedRole,status:cleanupUnverified?"cleanup_unverified":
      verified&&observedRole===null?"verified":"membership_unverified"};
  }

  /** Read exactly the selected room with strict wire and credential validation. */
  async getRoomProfile(roomId: string): Promise<LocalRoomProfile> {
    if (!canonicalMessageId(roomId) || this.#transport.containsCredential(roomId))
      throw new LocalRoomClientError("input");
    const path = `/api/rooms/${localId(roomId)}/profile`;
    return this.#transport.call(path, (value): value is LocalRoomProfile =>
      isRoomProfile(value) && value.roomId === roomId &&
      !this.#transport.containsCredential(value.name) && !this.#transport.containsCredential(value.description),
      undefined, "GET", undefined, 200, parseStrictJson);
  }

  /** One revision-guarded PATCH, then exact independent readback. Never replay. */
  async updateRoomProfile(roomId: string, input: LocalRoomProfileUpdate): Promise<LocalRoomProfileUpdateReceipt> {
    if (!canonicalMessageId(roomId) || this.#transport.containsCredential(roomId))
      throw new LocalRoomClientError("input");
    const path = `/api/rooms/${localId(roomId)}/profile`;
    if (!input || typeof input !== "object" || Array.isArray(input) || utilTypes.isProxy(input) ||
        Object.keys(input).sort().join(",") !== "description,expectedRevision,name")
      throw new LocalRoomClientError("input");
    const { name, description, expectedRevision } = input;
    if (!boundedText(name, 120) || /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(name) ||
        typeof description !== "string" || description.length > 1000 ||
        /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(description.replace(/[\r\n\t]/g, "")) ||
        !integer(expectedRevision, 0, Number.MAX_SAFE_INTEGER - 1) ||
        this.#transport.containsCredential(name) || this.#transport.containsCredential(description))
      throw new LocalRoomClientError("input");
    const selected = Object.freeze({ name: name.trim(), description: description.trim(), expectedRevision });
    const previous = await this.getRoomProfile(roomId);
    if (previous.revision !== expectedRevision) throw new LocalRoomClientError("profile_conflict");
    const nextRevision = expectedRevision + Number(previous.name !== selected.name || previous.description !== selected.description);
    const matches = (value: unknown): value is LocalRoomProfile =>
      isRoomProfile(value) && value.roomId === roomId && value.name === selected.name &&
      value.description === selected.description && value.revision === nextRevision;
    try {
      await this.#transport.call(path, matches, selected, "PATCH", undefined, 200, parseStrictJson);
    } catch (error) {
      if (error instanceof LocalRoomClientError && error.code === "http" && error.status !== undefined &&
          [400,401,403,404,409,429].includes(error.status)) throw error;
      return { roomId, status: "unknown", profile: null };
    }
    try {
      const profile = await this.getRoomProfile(roomId);
      if (matches(profile)) return { roomId, status: "verified", profile };
    } catch { /* A readback error cannot prove a prior PATCH failed. */ }
    return { roomId, status: "unknown", profile: null };
  }

  #privateNoteScope(roomId:string,expectedActorId:string):string {
    const path=privateNotePath(roomId);
    privateNoteActor(expectedActorId);
    if(this.#transport.containsCredential(roomId)||this.#transport.containsCredential(expectedActorId))
      throw new LocalRoomClientError("input");
    if(!this.#transport.matchesDevelopmentActor(expectedActorId))
      throw new LocalRoomClientError("private_note_actor_mismatch");
    return path;
  }

  /** Actor confirmation is local verification in addition to the compare-only request precondition. */
  async #assertPrivateNoteActor(expectedActorId:string):Promise<void> {
    const identity=await this.#transport.call("/api/identity",
      (value):value is {actorId:string;mode:"development-header"|"local-bearer"}=>
        only(value,"actorId","mode")&&typeof value.actorId==="string"&&LOCAL_MEMBER_ID.test(value.actorId)&&
        (value.mode==="development-header"||value.mode==="local-bearer")&&
        !this.#transport.containsCredential(JSON.stringify(value)),
      undefined,"GET",undefined,200,parseStrictJson);
    if(identity.actorId!==expectedActorId||!this.#transport.matchesIdentity(identity.actorId,identity.mode))
      throw new LocalRoomClientError("private_note_actor_mismatch");
  }

  async #readPrivateRoomNote(roomId:string,path:string,expectedActorId:string):Promise<RoomNote> {
    await this.#assertPrivateNoteActor(expectedActorId);
    const note=await this.#transport.call(path,
      (value):value is RoomNote=>isPrivateRoomNote(value,roomId)&&!this.#transport.containsCredential(JSON.stringify(value)),
      undefined,"GET",undefined,200,parseStrictJson,expectedActorId);
    await this.#assertPrivateNoteActor(expectedActorId);
    return note;
  }

  /** Explicit access to the authenticated actor's own local private note only.
   * Verify the selected actor before reading and again before returning text. */
  async getPrivateRoomNote(roomId:string,expectedActorId:string):Promise<RoomNote> {
    return this.#readPrivateRoomNote(roomId,this.#privateNoteScope(roomId,expectedActorId),expectedActorId);
  }

  /** One explicit revision-guarded PATCH and independent local readback.
   * No identity/actor override, retry, autosave, AI execution or sharing. */
  async updatePrivateRoomNote(roomId:string,expectedActorId:string,input:RoomNoteUpdate):Promise<LocalPrivateRoomNoteUpdateReceipt> {
    const path=this.#privateNoteScope(roomId,expectedActorId),selected=privateNoteInput(input);
    if(this.#transport.containsCredential(selected.text))throw new LocalRoomClientError("input");
    const previous=await this.#readPrivateRoomNote(roomId,path,expectedActorId);
    if(previous.revision!==selected.expectedRevision||
        (previous.revision===Number.MAX_SAFE_INTEGER&&previous.text!==selected.text))
      throw new LocalRoomClientError("private_note_conflict");
    const unknown:LocalPrivateRoomNoteUpdateReceipt={roomId,status:"unknown",note:null};
    let reply:RoomNote;
    try{
      reply=await this.#transport.call(path,
        (value):value is RoomNote=>isPrivateRoomNote(value,roomId)&&matchesPrivateRoomNoteEdit(value,previous,selected)&&
          !this.#transport.containsCredential(JSON.stringify(value)),
        selected,"PATCH",undefined,200,parseStrictJson,expectedActorId);
    }catch(error){
      if(error instanceof LocalRoomClientError&&error.code==="http"&&error.status!==undefined&&
          [400,401,403,404,409,413,429].includes(error.status))throw error;
      return unknown;
    }
    try{
      const current=await this.#readPrivateRoomNote(roomId,path,expectedActorId);
      if(samePrivateRoomNote(current,reply))return {roomId,status:"verified",note:{...reply}};
    }catch{/* No private text in uncertain outcome; never repeat the write. */}
    return unknown;
  }

  #sessionLabelPath(roomId: string, sessionId: string): string {
    const path = sessionLabelPath(roomId,sessionId);
    if (this.#transport.containsCredential(roomId) || this.#transport.containsCredential(sessionId))
      throw new LocalRoomClientError("input");
    return path;
  }

  /** Private owner metadata for a known unstarted session; no provider operation. */
  async getSessionLabel(roomId: string, sessionId: string): Promise<SessionLabel> {
    return this.#transport.call(this.#sessionLabelPath(roomId,sessionId),
      (value): value is SessionLabel => isSessionLabel(value,roomId,sessionId) &&
        !this.#transport.containsCredential(JSON.stringify(value)),
      undefined,"GET",undefined,200,parseStrictJson);
  }

  /** Exact pre-read, one PATCH, and independent exact GET readback. Never replay an uncertain mutation. */
  async updateSessionLabel(roomId: string, sessionId: string, input: SessionLabelUpdate): Promise<LocalSessionLabelUpdateReceipt> {
    const path = this.#sessionLabelPath(roomId,sessionId), selected = sessionLabelInput(input);
    if (this.#transport.containsCredential(selected.label) || this.#transport.containsCredential(selected.expectedLabel))
      throw new LocalRoomClientError("input");
    const previous = await this.getSessionLabel(roomId,sessionId);
    if (previous.label !== selected.expectedLabel || previous.updatedAt !== selected.expectedUpdatedAt)
      throw new LocalRoomClientError("session_label_conflict");
    const unknown: LocalSessionLabelUpdateReceipt = {roomId,sessionId,status:"unknown",record:null};
    let reply: SessionLabel;
    try {
      reply = await this.#transport.call(path,
        (value):value is SessionLabel => isSessionLabel(value,roomId,sessionId) &&
          matchesSessionLabelEdit(value,previous,selected) && !this.#transport.containsCredential(JSON.stringify(value)),
        selected,"PATCH",undefined,200,parseStrictJson);
    } catch (error) {
      if (error instanceof LocalRoomClientError && error.code === "http" && error.status !== undefined &&
          [400,401,403,404,409,413,429].includes(error.status)) throw error;
      return unknown;
    }
    try {
      const current = await this.getSessionLabel(roomId,sessionId);
      if (sameSessionLabel(current,reply)) return {roomId,sessionId,status:"verified",record:{...reply}};
    } catch { /* A readback failure does not prove the explicit patch failed. */ }
    return unknown;
  }

  #taskPath(roomId: string): string {
    const path = taskRoomPath(roomId);
    if (this.#transport.containsCredential(roomId)) throw new LocalRoomClientError("input");
    return path;
  }

  /** Explicit local checklist metadata. No AI session, handoff, execution or P2P operation. */
  async listRoomTasks(roomId: string): Promise<RoomTask[]> {
    const result = await this.#transport.call(this.#taskPath(roomId),
      (value): value is RoomTaskList => isTaskList(value, roomId) &&
        !this.#transport.containsCredential(JSON.stringify(value)),
      undefined, "GET", undefined, 200, parseStrictJson);
    return result.tasks.map(task => ({ ...task }));
  }

  async #verifiedTaskMutation(
    roomId: string, path: string, selected: RoomTaskCreate | RoomTaskUpdate, method: "POST" | "PATCH",
    matches: (task: RoomTask) => boolean,
  ): Promise<LocalRoomTaskMutationReceipt> {
    const unknown: LocalRoomTaskMutationReceipt = { roomId, status: "unknown", task: null };
    let reply: { task: RoomTask };
    try {
      reply = await this.#transport.call(path, (value): value is { task: RoomTask } =>
        isTaskReply(value, roomId) && matches(value.task) && !this.#transport.containsCredential(JSON.stringify(value)),
        selected, method, undefined, method === "POST" ? 201 : 200, parseStrictJson);
    } catch (error) {
      if (error instanceof LocalRoomClientError && error.code === "http" && error.status !== undefined &&
          [400, 401, 403, 404, 409, 429].includes(error.status)) throw error;
      // No validated task ID means no safe way to identify an ambiguous POST by title.
      // Never repeat a potentially committed mutation.
      return unknown;
    }
    try {
      const current = await this.listRoomTasks(roomId);
      if (current.some(task => sameTask(task, reply.task)))
        return { roomId, status: "verified", task: { ...reply.task } };
    } catch { /* A readback error cannot prove the write failed. */ }
    return unknown;
  }

  /** One explicit POST; a lost or invalid receipt does not trigger a retry or title-based guess. */
  async createRoomTask(roomId: string, input: RoomTaskCreate): Promise<LocalRoomTaskMutationReceipt> {
    const path = this.#taskPath(roomId), selected = taskCreateInput(input);
    if (this.#transport.containsCredential(selected.title)) throw new LocalRoomClientError("input");
    const existingIds = new Set((await this.listRoomTasks(roomId)).map(task => task.taskId));
    return this.#verifiedTaskMutation(roomId, path, selected, "POST", task =>
      !existingIds.has(task.taskId) && isCreatedTask(task, selected));
  }

  /** Pre-read exact scope and revision; send one optimistic PATCH, then independently read back. */
  async updateRoomTask(roomId: string, taskId: string, input: RoomTaskUpdate): Promise<LocalRoomTaskMutationReceipt> {
    const path = this.#taskPath(roomId) + "/" + taskIdInput(taskId), selected = taskUpdateInput(input);
    if (this.#transport.containsCredential(taskId) ||
        (selected.title !== undefined && this.#transport.containsCredential(selected.title)))
      throw new LocalRoomClientError("input");
    const previous = (await this.listRoomTasks(roomId)).find(task => task.taskId === taskId);
    if (!previous) throw new LocalRoomClientError("task_missing");
    if (previous.revision !== selected.expectedRevision ||
        (previous.revision === Number.MAX_SAFE_INTEGER &&
        ((selected.title ?? previous.title) !== previous.title || (selected.completed ?? previous.completed) !== previous.completed)))
      throw new LocalRoomClientError("task_conflict");
    return this.#verifiedTaskMutation(roomId, path, selected, "PATCH", task => isUpdatedTask(task, previous, selected));
  }

  #repositoryPath(roomId:string):string {
    if(typeof roomId!=="string"||roomId.trim()!==roomId||this.#transport.containsCredential(roomId))
      throw new LocalRoomClientError("input");
    return `/api/rooms/${localId(roomId)}/repositories`;
  }

  /** Explicit declared room metadata; no GitHub access or credentials. */
  async listRoomRepositories(roomId:string):Promise<RoomRepositoryLink[]> {
    const path=this.#repositoryPath(roomId);
    const reply=await this.#transport.call(path,
      (value):value is RoomRepositoryList=>isRoomRepositoryList(value,roomId)&&!this.#transport.containsCredential(JSON.stringify(value)),
      undefined,"GET",undefined,200,parseRepositoryWire);
    return reply.links.map(projectRepositoryLink);
  }

  /** One mutation and one independent local readback. Never auto-retry a write. */
  async addRoomRepository(roomId:string,input:RoomRepositoryInput):Promise<LocalRoomRepositoryAddReceipt> {
    const path=this.#repositoryPath(roomId),selected=repositoryInput(input);
    if(this.#transport.containsCredential(selected.url))throw new LocalRoomClientError("input");
    const unknown:LocalRoomRepositoryAddReceipt={roomId,status:"unknown",link:null,created:null};
    let reply:RoomRepositoryAddResult;
    try{
      reply=await this.#transport.call(path,(value,status):value is RoomRepositoryAddResult=>
        isRoomRepositoryAdd(value,roomId,selected,status)&&!this.#transport.containsCredential(JSON.stringify(value)),
        selected,"POST",undefined,[200,201],parseRepositoryWire);
    }catch(error){
      if(error instanceof LocalRoomClientError && error.code==="http" && error.status!==undefined &&
        [400,401,403,404,409,429].includes(error.status))throw error;
      // The mutation could already have committed, even with a broken response.
      return unknown;
    }
    try{
      const current=await this.listRoomRepositories(roomId);
      if(current.some(link=>sameRepositoryLink(link,reply.link))){
        return {roomId,status:"verified",link:projectRepositoryLink(reply.link),created:reply.created};
      }
    }catch{/* A successful-looking receipt is not a verified catalog update. */}
    return unknown;
  }

  async removeRoomRepository(roomId:string,linkId:string):Promise<LocalRoomRepositoryRemoveReceipt> {
    const path=this.#repositoryPath(roomId);
    if(!validRepositoryId(linkId))throw new LocalRoomClientError("input");
    const unknown:LocalRoomRepositoryRemoveReceipt={roomId,linkId,status:"unknown",removed:null};
    let reply:RoomRepositoryRemoveResult;
    try{
      reply=await this.#transport.call(path+"/"+linkId,
        (value):value is RoomRepositoryRemoveResult=>isRoomRepositoryRemove(value,linkId),
        undefined,"DELETE",undefined,200,parseRepositoryWire);
    }catch(error){
      if(error instanceof LocalRoomClientError && error.code==="http" && error.status!==undefined &&
        [400,401,403,404,409,429].includes(error.status))throw error;
      return unknown;
    }
    try{
      const current=await this.listRoomRepositories(roomId);
      if(!current.some(link=>link.linkId===linkId)){
        return {roomId,linkId,status:"verified",removed:reply.removed};
      }
    }catch{/* Never replay a potentially committed deletion. */}
    return unknown;
  }

  #referencePath(roomId:string):string{
    if(typeof roomId!=="string"||roomId.trim()!==roomId||this.#transport.containsCredential(roomId))
      throw new LocalRoomClientError("input");
    return `/api/rooms/${localId(roomId)}/references`;
  }
  async #referenceActor():Promise<string>{
    const actor=await this.#setupActor();
    if(!LOCAL_MEMBER_ID.test(actor)||this.#transport.containsCredential(actor))throw new LocalRoomClientError("response");
    return actor;
  }
  async #readReferences(roomId:string,path:string,actor:string):Promise<RoomReferenceLink[]>{
    const reply=await this.#transport.call(path,
      (value):value is RoomReferenceList=>isReferenceList(value,roomId)&&!this.#transport.containsCredential(JSON.stringify(value)),
      undefined,"GET",undefined,200,parseReferenceWire,actor);
    if(await this.#referenceActor()!==actor)throw new LocalRoomClientError("response");
    return reply.links.map(projectReferenceLink);
  }
  /** Local metadata only. Never resolves DNS, visits or fetches the reference. */
  async listRoomReferences(roomId:string):Promise<RoomReferenceLink[]>{
    const path=this.#referencePath(roomId),actor=await this.#referenceActor();
    return this.#readReferences(roomId,path,actor);
  }
  async addRoomReference(roomId:string,input:RoomReferenceInput):Promise<LocalRoomReferenceAddReceipt>{
    const path=this.#referencePath(roomId),selected=referenceInput(input);
    if(this.#transport.containsCredential(selected.title)||this.#transport.containsCredential(selected.url))
      throw new LocalRoomClientError("input");
    const actor=await this.#referenceActor();
    const unknown:LocalRoomReferenceAddReceipt={roomId,status:"unknown",link:null,created:null};
    let reply:RoomReferenceAddResult;
    try{
      reply=await this.#transport.call(path,(value,status):value is RoomReferenceAddResult=>
        isReferenceAdd(value,roomId,selected,status)&&!this.#transport.containsCredential(JSON.stringify(value)),
        selected,"POST",undefined,[200,201],parseReferenceWire,actor);
    }catch(error){
      if(error instanceof LocalRoomClientError&&error.code==="http"&&error.status!==undefined&&
        [400,401,403,404,409,413,429].includes(error.status))throw error;
      return unknown;
    }
    try{
      if((await this.#readReferences(roomId,path,actor)).some(link=>sameReferenceLink(link,reply.link)))
        return {roomId,status:"verified",link:projectReferenceLink(reply.link),created:reply.created};
    }catch{/* Never replay a possibly committed write. */}
    return unknown;
  }
  async removeRoomReference(roomId:string,linkId:string):Promise<LocalRoomReferenceRemoveReceipt>{
    const path=this.#referencePath(roomId);
    if(!validReferenceId(linkId)||this.#transport.containsCredential(linkId))throw new LocalRoomClientError("input");
    const actor=await this.#referenceActor();
    const unknown:LocalRoomReferenceRemoveReceipt={roomId,linkId,status:"unknown",removed:null};
    let reply:RoomReferenceRemoveResult;
    try{
      reply=await this.#transport.call(path+"/"+linkId,
        (value):value is RoomReferenceRemoveResult=>isReferenceRemove(value,linkId)&&!this.#transport.containsCredential(JSON.stringify(value)),
        undefined,"DELETE",undefined,200,parseReferenceWire,actor);
    }catch(error){
      if(error instanceof LocalRoomClientError&&error.code==="http"&&error.status!==undefined&&
        [400,401,403,404,409,413,429].includes(error.status))throw error;
      return unknown;
    }
    try{
      if(!(await this.#readReferences(roomId,path,actor)).some(link=>link.linkId===linkId))
        return {roomId,linkId,status:"verified",removed:reply.removed};
    }catch{/* Never replay a possibly committed deletion. */}
    return unknown;
  }

  async listWorkspaces(): Promise<LocalWorkspaceSummary[]> {
    const actorId = await this.#setupActor();
    const { workspaces } = await this.#call("/api/workspaces",
      (value): value is { workspaces: ListedWorkspace[] } => only(value, "workspaces") &&
        setupList(value.workspaces, isListedWorkspace, (entry) => entry.workspaceId) &&
        value.workspaces.every((entry) => (entry.selfRole === "owner") === (entry.ownerUserId === actorId)));
    return workspaces.map(({ workspaceId, name, selfRole }) => ({ workspaceId, name, selfRole }));
  }

  async createWorkspace(name: string): Promise<LocalWorkspaceSummary> {
    if (!setupText(name, 120)) throw new LocalRoomClientError("input");
    const actorId = await this.#setupActor();
    const { workspace } = await this.#transport.call("/api/workspaces",
      (value): value is { workspace: Workspace } => only(value, "workspace") && isWorkspace(value.workspace) &&
        value.workspace.name === name.trim() && value.workspace.ownerUserId === actorId,
      { name: name.trim() }, "POST", undefined, 201);
    return { workspaceId: workspace.workspaceId, name: workspace.name, selfRole: WorkspaceRole.OWNER };
  }

  async listRooms(workspaceId: string): Promise<LocalRoomSummary[]> {
    const path = `/api/workspaces/${localId(workspaceId)}/rooms`;
    const actorId = await this.#setupActor();
    const { rooms } = await this.#call(path,
      (value): value is { rooms: ListedRoom[] } => only(value, "rooms") &&
        setupList(value.rooms, isListedRoom, (entry) => entry.roomId) &&
        value.rooms.every((entry) => entry.workspaceId === workspaceId.trim() &&
          (entry.selfRole === "owner") === (entry.ownerUserId === actorId)));
    return rooms.map(({ roomId, workspaceId, name, templateId, selfRole }) => ({
      roomId, workspaceId, name, templateId, selfRole,
    }));
  }

  async createRoom(workspaceId: string, name: string): Promise<LocalRoomSummary> {
    const path = `/api/workspaces/${localId(workspaceId)}/rooms`;
    if (!setupText(name, 120)) throw new LocalRoomClientError("input");
    const actorId = await this.#setupActor();
    const { room } = await this.#transport.call(path,
      (value): value is { room: Room } => only(value, "room") && isRoom(value.room) &&
        value.room.workspaceId === workspaceId.trim() && value.room.name === name.trim() &&
        value.room.ownerUserId === actorId && value.room.templateId === null,
      { name: name.trim() }, "POST", undefined, 201);
    return { roomId: room.roomId, workspaceId: room.workspaceId, name: room.name, templateId: null,
      selfRole: RoomRole.OWNER };
  }

  /** Create one blank room from an explicitly selected room. The caller must
   * own that room and have workspace write authority. This sends one POST and
   * resolves uncertain replies only by an authorized exact-ID room readback. */
  async cloneEmptyRoom(workspaceId: string, sourceRoomId: string, name: string,
    options: { operationId?: string } = {}): Promise<LocalEmptyRoomCloneReceipt> {
    const sourceId = localId(sourceRoomId);
    localId(workspaceId);
    if (workspaceId !== workspaceId.trim() || sourceRoomId !== sourceRoomId.trim() ||
        !setupText(name, 120) || /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(name.trim()) ||
        [workspaceId, sourceRoomId, name].some(value => this.#transport.containsCredential(value)) ||
        !options || utilTypes.isProxy(options) || Object.getPrototypeOf(options) !== Object.prototype ||
        Reflect.ownKeys(options).some(key => key !== "operationId") ||
        (Object.hasOwn(options, "operationId") && !Object.hasOwn(Object.getOwnPropertyDescriptor(options, "operationId") ?? {}, "value"))) {
      throw new LocalRoomClientError("input");
    }
    const operationId = options.operationId === undefined ? `room_${randomUUID().replaceAll("-", "")}` : options.operationId;
    if (typeof operationId !== "string" || !/^room_[a-f0-9]{32}$/.test(operationId)) {
      throw new LocalRoomClientError("input");
    }
    const actorId = await this.#setupActor();
    const workspaces = await this.listWorkspaces();
    const workspaceRow = workspaces.find((entry) => entry.workspaceId === workspaceId.trim());
    const rooms = await this.listRooms(workspaceId);
    const source = rooms.find((entry) => entry.roomId === sourceRoomId.trim());
    if (!workspaceRow || ![WorkspaceRole.OWNER, WorkspaceRole.EDITOR].includes(workspaceRow.selfRole) ||
        !source || source.selfRole !== RoomRole.OWNER) throw new LocalRoomClientError("http", 403);
    // A pre-existing ID is not evidence that this operation created a room.
    // An explicit retry is rejected before sending another write.
    if (rooms.some((entry) => entry.roomId === operationId)) throw new LocalRoomClientError("http", 409);
    const catalog = await this.listTemplates();
    if (await this.#setupActor() !== actorId) throw new LocalRoomClientError("response");
    const expectedTemplate = source.templateId && catalog.some((template) =>
      `${template.templateId}@${template.version}` === source.templateId) ? source.templateId : null;
    const path = `/api/rooms/${sourceId}/clone-empty`;
    const unknown: LocalEmptyRoomCloneReceipt = { status: "unverified", operationId, sourceRoomId: sourceRoomId.trim(), room: null };
    try {
      await this.#transport.call(path,
        (value): value is { operationId: string; room: Room } => only(value, "operationId", "room") &&
          Object.keys(value).length === 2 && value.operationId === operationId && isRoom(value.room) &&
          value.room.roomId === operationId && value.room.workspaceId === workspaceId.trim() &&
          value.room.ownerUserId === actorId && value.room.name === name.trim() && value.room.templateId === expectedTemplate,
        { operationId, name: name.trim() }, "POST", undefined, 201);
    } catch (error) {
      if (error instanceof LocalRoomClientError && error.code === "http" && error.status !== undefined &&
          [400, 401, 403, 404, 409, 429].includes(error.status)) throw error;
      // Any other failure may follow a committed create. Never resend.
    }
    try {
      const [currentWorkspaces, currentRooms] = await Promise.all([
        this.listWorkspaces(), this.listRooms(workspaceId),
      ]);
      const currentWorkspace = currentWorkspaces.find((entry) => entry.workspaceId === workspaceId.trim());
      const currentSource = currentRooms.find((entry) => entry.roomId === sourceRoomId.trim());
      const matches = currentRooms.filter((entry) => entry.roomId === operationId);
      const room = matches.length === 1 ? matches[0] : undefined;
      if (await this.#setupActor() !== actorId || !currentWorkspace || currentWorkspace.selfRole !== workspaceRow.selfRole ||
          ![WorkspaceRole.OWNER, WorkspaceRole.EDITOR].includes(currentWorkspace.selfRole) ||
          !currentSource || currentSource.selfRole !== RoomRole.OWNER || !room || room.workspaceId !== workspaceId.trim() ||
          room.name !== name.trim() || room.selfRole !== RoomRole.OWNER ||
          room.templateId !== expectedTemplate) return unknown;
      return { status: "verified", operationId, sourceRoomId: sourceRoomId.trim(), room: { ...room, ownerUserId: actorId } };
    } catch {
      return unknown;
    }
  }

  async listRoomSessions(roomId: string): Promise<LocalRoomSessionSummary[]> {
    const path = `/api/rooms/${localId(roomId)}/session-summaries`;
    const { sessions } = await this.#call(path,
      (value): value is { sessions: LocalRoomSessionSummary[] } => only(value, "sessions") &&
        setupList(value.sessions, isSessionSummary, (entry) => entry.sessionId) &&
        value.sessions.every((entry) => entry.roomId === roomId.trim()));
    return sessions;
  }

  async createSessionConfiguration(roomId: string, provider: string, label: string): Promise<LocalSessionConfiguration> {
    const path = `/api/rooms/${localId(roomId)}/sessions`;
    if (typeof provider !== "string" || !ACP_PROVIDER.test(provider.trim().toLowerCase()) || !setupText(label, 120)) {
      throw new LocalRoomClientError("input");
    }
    const selected = provider.trim().toLowerCase();
    const actorId = await this.#setupActor();
    const { session } = await this.#transport.call(path,
      (value): value is { session: LocalSessionConfiguration & AgentSession } => only(value, "session") &&
        isSetupSession(value.session) && value.session.ownerUserId === actorId && value.session.roomId === roomId.trim() &&
        value.session.provider === selected && value.session.label === label.trim() &&
        value.session.status === "created" && !value.session.messagingEnabled,
      { provider: selected, label: label.trim() }, "POST", undefined, 201);
    const { sessionId, roomId: confirmedRoomId, provider: confirmedProvider, label: confirmedLabel, status } = session;
    return { sessionId, roomId: confirmedRoomId, provider: confirmedProvider, label: confirmedLabel, status };
  }

  /** Create one exact configuration; never replay or choose another ID. */
  async createSessionConfigurationVerified(input:LocalSessionConfigurationInput):Promise<LocalSessionConfigurationReceipt>{
    const selected=this.#exactConfigurationInput(input);
    const {workspaceId,roomId,sessionId}=selected;
    const actorId=await this.#strictMoveActor();
    const roles=await this.#strictCreateScope(workspaceId,roomId,actorId);
    const summaries=await this.#strictMoveSummaries(roomId);
    if(summaries.some(row=>row.sessionId===sessionId))throw new LocalRoomClientError("http",409);
    const existing=await this.#readOwnedSessionIfMissing(sessionId,actorId);
    if(existing!==null)throw new LocalRoomClientError("http",409);
    if(await this.#strictMoveActor()!==actorId)throw new LocalRoomClientError("response");
    const unknown:LocalSessionConfigurationReceipt={status:"unknown",sessionId,roomId,configuration:null};
    try{
      await this.#transport.call(`/api/rooms/${localId(roomId)}/sessions`,
        (value):value is {session:AgentSession}=>only(value,"session") && isSetupSession(value.session) &&
          this.#exactCreatedRecord(value.session,selected,actorId) && !this.#transport.containsCredential(JSON.stringify(value)),
        {sessionId,provider:selected.provider,label:selected.label},"POST",undefined,201,parseStrictJson);
    }catch(error){
      if(error instanceof LocalRoomClientError && error.code==="http" && error.status!==undefined &&
        [400,401,403,404,409,429].includes(error.status))throw error;
      // A malformed/lost response can follow a commit. Do not claim success
      // or retry; the caller can explicitly recover the same ID read-only.
      return unknown;
    }
    try{
      const configuration=await this.#observeExactConfiguration(selected,actorId,roles);
      return configuration?{status:"verified",sessionId,roomId,configuration}:unknown;
    }catch{return unknown;}
  }

  /** Explicit recovery reads only the requested ID, never creates anything.
   * Observed describes its current record, not proof of a past request. */
  async recoverSessionConfiguration(input:LocalSessionConfigurationInput):Promise<LocalSessionConfigurationReceipt>{
    const selected=this.#exactConfigurationInput(input);
    const {workspaceId,roomId,sessionId}=selected;
    const unknown:LocalSessionConfigurationReceipt={status:"unknown",sessionId,roomId,configuration:null};
    try{
      const actorId=await this.#strictMoveActor();
      const roles=await this.#strictCreateScope(workspaceId,roomId,actorId);
      const configuration=await this.#observeExactConfiguration(selected,actorId,roles);
      return configuration?{status:"observed",sessionId,roomId,configuration}:unknown;
    }catch{return unknown;}
  }

  #exactConfigurationInput(input:LocalSessionConfigurationInput):Readonly<LocalSessionConfigurationInput>{
    if(!input || typeof input!=="object" || Array.isArray(input) || utilTypes.isProxy(input) ||
      Object.keys(input).sort().join(",")!=="label,provider,roomId,sessionId,workspaceId")throw new LocalRoomClientError("input");
    const {workspaceId,roomId,sessionId,provider,label}=input;
    if(![workspaceId,roomId,sessionId].every(value=>canonicalMessageId(value)&&!this.#transport.containsCredential(value)) ||
      typeof provider!=="string" || !ACP_PROVIDER.test(provider.trim().toLowerCase()) || !setupText(label,120) ||
      /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(label) ||
      this.#transport.containsCredential(provider) || this.#transport.containsCredential(label))throw new LocalRoomClientError("input");
    return Object.freeze({workspaceId,roomId,sessionId,provider:provider.trim().toLowerCase(),label:label.trim()});
  }

  #exactCreatedRecord(record:AgentSession,selected:Readonly<LocalSessionConfigurationInput>,actorId:string):boolean{
    return record.sessionId===selected.sessionId && record.roomId===selected.roomId && record.ownerUserId===actorId &&
      record.provider===selected.provider && record.label===selected.label && record.status===SessionStatus.CREATED &&
      record.messagingEnabled===false;
  }

  async #observeExactConfiguration(selected:Readonly<LocalSessionConfigurationInput>,actorId:string,roles:readonly string[]):Promise<LocalSessionConfiguration|null>{
    const {workspaceId,roomId,sessionId,provider,label}=selected;
    const [rows,record]=await Promise.all([this.#strictMoveSummaries(roomId),this.#readOwnedSessionIfMissing(sessionId,actorId)]);
    const currentRoles=await this.#strictCreateScope(workspaceId,roomId,actorId);
    if(await this.#strictMoveActor()!==actorId || roles.some((role,index)=>role!==currentRoles[index]) ||
       !rows.some(row=>row.sessionId===sessionId&&row.roomId===roomId&&row.ownedBySelf&&row.provider===provider&&row.label===label&&row.status==="created") ||
       !record || !this.#exactCreatedRecord(record,selected,actorId))return null;
    return {sessionId,roomId,provider,label,status:SessionStatus.CREATED};
  }

  async #strictCreateScope(workspaceId:string,roomId:string,actorId:string):Promise<readonly string[]> {
    const [{workspaces},{rooms}]=await Promise.all([
      this.#transport.call("/api/workspaces",(v):v is {workspaces:ListedWorkspace[]} =>
        only(v,"workspaces") && setupList(v.workspaces,isListedWorkspace,e=>e.workspaceId) &&
        v.workspaces.every(e=>(e.selfRole==="owner")===(e.ownerUserId===actorId)) &&
        !this.#transport.containsCredential(JSON.stringify(v)),undefined,"GET",undefined,200,parseStrictJson),
      this.#transport.call(`/api/workspaces/${localId(workspaceId)}/rooms`,(v):v is {rooms:ListedRoom[]} =>
        only(v,"rooms") && setupList(v.rooms,isListedRoom,e=>e.roomId) &&
        v.rooms.every(e=>e.workspaceId===workspaceId && (e.selfRole==="owner")===(e.ownerUserId===actorId)) &&
        !this.#transport.containsCredential(JSON.stringify(v)),undefined,"GET",undefined,200,parseStrictJson),
    ]);
    const ws=workspaces.find(e=>e.workspaceId===workspaceId),room=rooms.find(e=>e.roomId===roomId);
    if(!ws || !room || ws.selfRole==="viewer" || room.selfRole==="viewer") throw new LocalRoomClientError("http",403);
    return [ws.selfRole,room.selfRole];
  }

  async #readOwnedSessionIfMissing(sessionId:string,actorId:string):Promise<AgentSession|null> {
    try { return await this.#readOwnedSession(sessionId,actorId); }
    catch(error) {
      if(error instanceof LocalRoomClientError && error.code==="http" && error.status===404) return null;
      throw error;
    }
  }

  async #setupActor(): Promise<string> {
    const { actorId } = await this.#call("/api/identity",
      (value): value is { actorId: string } => only(value, "actorId", "mode") &&
        setupText(value.actorId, 128) && this.#transport.matchesIdentity(value.actorId, value.mode));
    return actorId;
  }

  async listTemplates(): Promise<RoomTemplate[]> {
    return (await this.#call("/api/room-templates", isCatalog)).templates;
  }

  async recommendTemplates(workspaceId: string, input: RoomRecommendationInput): Promise<RoomRecommendations> {
    if (!Array.isArray(input?.tools) || input.tools.length > 128 ||
        (input.resources !== undefined && !identifiers(input.resources, 64, RESOURCE))) {
      throw new LocalRoomClientError("input");
    }
    const ids = new Set<string>();
    const tools = input.tools.map((entry) => {
      if (!entry || typeof entry.toolId !== "string" || !TOOL_ID.test(entry.toolId) ||
          ids.has(entry.toolId) || !identifiers(entry.capabilities, 32, CAPABILITY)) {
        throw new LocalRoomClientError("input");
      }
      ids.add(entry.toolId);
      return { toolId: entry.toolId, capabilities: entry.capabilities };
    });
    return this.#call(`/api/workspaces/${localId(workspaceId)}/room-template-recommendations`,
      isMetadataRecommendation, { tools, resources: input.resources });
  }

  async recommendMcpTemplates(roomId: string, serverId: string, input: McpRecommendationInput = {}): Promise<McpRoomRecommendations> {
    const { declarations = [], resources, expectedCatalogRevision, rulesetVersion } = input;
    if (typeof serverId !== "string" || !MCP_SERVER.test(serverId) ||
        !Array.isArray(declarations) || declarations.length > 200 ||
        (resources !== undefined && !identifiers(resources, 64, RESOURCE)) ||
        (expectedCatalogRevision !== undefined && !integer(expectedCatalogRevision)) ||
        (rulesetVersion !== undefined && rulesetVersion !== 1 && rulesetVersion !== 2)) {
      throw new LocalRoomClientError("input");
    }
    const names = new Set<string>();
    const entries = declarations.map((entry) => {
      if (!entry || !boundedText(entry.toolName, 128) || entry.toolName.trim() !== entry.toolName ||
          /[\u0000-\u001f\u007f]/.test(entry.toolName) || names.has(entry.toolName) ||
          !identifiers(entry.capabilities, 32, CAPABILITY)) {
        throw new LocalRoomClientError("input");
      }
      names.add(entry.toolName);
      return { toolName: entry.toolName, capabilities: entry.capabilities };
    });
    return this.#call(`/api/rooms/${localId(roomId)}/mcp/servers/${localId(serverId)}/room-template-recommendations`,
      (value): value is McpRoomRecommendations => isMcpRecommendation(value) &&
        (expectedCatalogRevision === undefined || value.catalogRevision === expectedCatalogRevision) &&
        value.rulesetVersion === (rulesetVersion ?? 1),
      { declarations: entries, resources, expectedCatalogRevision, rulesetVersion });
  }

  async previewPluginManifest(roomId: string, pluginId: string, manifestBytes: Uint8Array): Promise<LocalPluginManifestPreview> {
    const canonicalRoomId = localId(roomId);
    if (typeof pluginId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(pluginId)) {
      throw new LocalRoomClientError("input");
    }
    const snapshot = snapshotPluginManifestBytes(manifestBytes);
    if (!snapshot) throw new LocalRoomClientError("input");
    const expectedHash = createHash("sha256").update(snapshot).digest("hex");
    let expected: LocalPluginManifestPreview;
    try {
      const manifest = parsePluginDescriptorManifest(snapshot);
      if (manifest.descriptor.pluginId !== pluginId) throw new LocalRoomClientError("input");
      const registry = createPluginDescriptorRegistry();
      registry.register(manifest.descriptor, 0);
      const recommendations = registry.reader.recommend({ pluginIds: [pluginId], expectedCatalogRevision: 1 });
      expected = { roomId: canonicalRoomId, pluginId, manifest, recommendations };
    } catch {
      throw new LocalRoomClientError("input");
    }
    return this.#call(`/api/rooms/${canonicalRoomId}/plugin-manifest-preview`,
      (value): value is LocalPluginManifestPreview => isPluginManifestPreview(value, expected) &&
        expected.manifest.manifestSha256 === expectedHash && expected.manifest.manifestSizeBytes === snapshot.byteLength,
      { pluginId, manifestBase64url: Buffer.from(snapshot).toString("base64url") });
  }

  async instantiate(workspaceId: string, templateId: string, input: InstantiateRoomsInput = {}): Promise<RoomInstantiation> {
    const { roomKeys, idempotencyKey } = input;
    if (roomKeys !== undefined && (!texts(roomKeys) || roomKeys.length === 0 || roomKeys.length > 20 ||
        new Set(roomKeys).size !== roomKeys.length || roomKeys.some((key) => !/^[a-z][a-z0-9-]{0,63}$/.test(key)))) {
      throw new LocalRoomClientError("input");
    }
    if (idempotencyKey !== undefined && (typeof idempotencyKey !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(idempotencyKey))) {
      throw new LocalRoomClientError("input");
    }
    return this.#call(`/api/workspaces/${localId(workspaceId)}/room-templates/${localId(templateId)}/instantiate`,
      (value): value is RoomInstantiation => isInstantiation(value) &&
        (templateId.includes("@") ? value.templateId === templateId : value.templateId.split("@")[0] === templateId) &&
        value.rooms.length > 0 && value.rooms.length === value.capabilityHints.length &&
        new Set(value.rooms.map((room) => room.roomId)).size === value.rooms.length &&
        value.rooms.every((room) => room.workspaceId === workspaceId.trim() && room.templateId === value.templateId &&
          this.#matchesDevelopmentActor(room.ownerUserId)) &&
        (roomKeys === undefined || (value.capabilityHints.length === roomKeys.length &&
          roomKeys.every((key) => value.capabilityHints.some((hint) => hint.roomKey === key)))),
      { roomKeys, idempotencyKey });
  }

  async roomOverview(workspaceId: string, offset = 0): Promise<RoomOverviewPage> {
    if (!integer(offset)) throw new LocalRoomClientError("input");
    return this.#call(`/api/workspaces/${localId(workspaceId)}/room-overview?offset=${offset}`, (value): value is RoomOverviewPage =>
      isOverview(value) && value.workspaceId === workspaceId.trim() &&
      new Set(value.rooms.map((room) => room.roomId)).size === value.rooms.length &&
      (value.nextOffset === null || (value.rooms.length === 20 && value.nextOffset === offset + value.rooms.length))
    );
  }

  async moveCreatedSession(sessionId: string, destinationRoomId: string): Promise<SessionMove> {
    localId(destinationRoomId);
    return this.#call(`/api/sessions/${localId(sessionId)}/move`, (value): value is SessionMove =>
      isMove(value) && value.sourceSession.sessionId === sessionId.trim() &&
      value.session.sessionId !== value.sourceSession.sessionId && value.session.roomId === destinationRoomId.trim() &&
      value.sourceSession.roomId !== value.session.roomId && value.sourceSession.ownerUserId === value.session.ownerUserId &&
      this.#matchesDevelopmentActor(value.session.ownerUserId) &&
      value.sourceSession.provider === value.session.provider && value.sourceSession.label === value.session.label,
    { destinationRoomId });
  }

  /** Move exact local configuration; one POST and exact independent readback. */
  async moveCreatedSessionVerified(input: {
    workspaceId: string; sourceRoomId: string; destinationRoomId: string; sessionId: string;
  }): Promise<VerifiedSessionMove> {
    if (!input || typeof input !== "object" || Array.isArray(input) || utilTypes.isProxy(input) ||
        Object.keys(input).sort().join(",") !== "destinationRoomId,sessionId,sourceRoomId,workspaceId")
      throw new LocalRoomClientError("input");
    const {workspaceId,sourceRoomId,destinationRoomId,sessionId} = input;
    if (![workspaceId,sourceRoomId,destinationRoomId,sessionId].every(value =>
      canonicalMessageId(value) && !this.#transport.containsCredential(value)) ||
        sourceRoomId === destinationRoomId) throw new LocalRoomClientError("input");

    const actorId = await this.#strictMoveActor();
    const before = await this.#strictMoveScope(workspaceId,sourceRoomId,destinationRoomId,actorId);
    const [sourceRows,targetRows,original] = await Promise.all([
      this.#strictMoveSummaries(sourceRoomId),this.#strictMoveSummaries(destinationRoomId),
      this.#readOwnedSession(sessionId,actorId),
    ]);
    const source = sourceRows.find(row=>row.sessionId===sessionId);
    if (!source || !source.ownedBySelf || source.status!=="created" || !source.label ||
        original.roomId!==sourceRoomId || original.status!=="created" || original.messagingEnabled ||
        original.provider!==source.provider || original.label!==source.label ||
        targetRows.some(row=>row.sessionId===sessionId)) throw new LocalRoomClientError("http",409);
    if (await this.#strictMoveActor()!==actorId) throw new LocalRoomClientError("response");
    const unknown: VerifiedSessionMove = {status:"unknown",sourceSessionId:sessionId,workspaceId,sourceRoomId,destinationRoomId};
    const exactRecord = (record:AgentSession,roomId:string,id:string,status:SessionStatus) =>
      record.sessionId===id && record.roomId===roomId && record.ownerUserId===actorId &&
      record.provider===original.provider && record.label===original.label &&
      record.status===status && record.messagingEnabled===false;
    let postMove: SessionMove;
    try {
      postMove = await this.#transport.call(`/api/sessions/${localId(sessionId)}/move`,
        (value):value is SessionMove => isMove(value) && isSetupSession(value.sourceSession) &&
          isSetupSession(value.session) && !this.#transport.containsCredential(JSON.stringify(value)) &&
          exactRecord(value.sourceSession,sourceRoomId,sessionId,SessionStatus.STOPPED) &&
          exactRecord(value.session,destinationRoomId,value.session.sessionId,SessionStatus.CREATED) &&
          value.session.sessionId!==sessionId && !targetRows.some(row=>row.sessionId===value.session.sessionId),
        {destinationRoomId},"POST",undefined,201,parseStrictJson);
    } catch(error) {
      if(error instanceof LocalRoomClientError && error.code==="http" && error.status!==undefined &&
        [400,401,403,404,409,429].includes(error.status)) throw error;
      // Without a valid response binding a fresh target ID, concurrent creates
      // with the same label are not evidence of which move happened.
      return unknown;
    }
    try {
      const targetId=postMove.session.sessionId;
      const [oldRows,newRows,oldRecord,newRecord] = await Promise.all([
        this.#strictMoveSummaries(sourceRoomId),this.#strictMoveSummaries(destinationRoomId),
        this.#readOwnedSession(sessionId,actorId),this.#readOwnedSession(targetId,actorId),
      ]);
      const old=oldRows.find(row=>row.sessionId===sessionId),fresh=newRows.find(row=>row.sessionId===targetId);
      const after=await this.#strictMoveScope(workspaceId,sourceRoomId,destinationRoomId,actorId);
      if(await this.#strictMoveActor()!==actorId || before.some((role,i)=>role!==after[i]) ||
         !old?.ownedBySelf || old.status!=="stopped" || old.provider!==original.provider || old.label!==original.label ||
         !fresh?.ownedBySelf || fresh.status!=="created" || fresh.provider!==original.provider || fresh.label!==original.label ||
         oldRows.some(row=>row.sessionId===targetId) || newRows.some(row=>row.sessionId===sessionId) ||
         !exactRecord(oldRecord,sourceRoomId,sessionId,SessionStatus.STOPPED) ||
         !exactRecord(newRecord,destinationRoomId,targetId,SessionStatus.CREATED)) return unknown;
      return {status:"verified",sourceSession:oldRecord as SessionMove["sourceSession"],session:newRecord as SessionMove["session"]};
    } catch { return unknown; }
  }

  async #strictMoveActor():Promise<string>{
    const value=await this.#transport.call("/api/identity",
      (v):v is {actorId:string;mode:string} => only(v,"actorId","mode") &&
        setupText(v.actorId,128) && typeof v.mode==="string" && this.#transport.matchesIdentity(v.actorId,v.mode) &&
        !this.#transport.containsCredential(v.actorId),undefined,"GET",undefined,200,parseStrictJson);
    return value.actorId;
  }
  async #strictMoveScope(workspaceId:string,sourceId:string,targetId:string,actorId:string):Promise<readonly string[]>{
    const [{workspaces},{rooms}]=await Promise.all([
      this.#transport.call("/api/workspaces",(v):v is {workspaces:ListedWorkspace[]} =>
        only(v,"workspaces") && setupList(v.workspaces,isListedWorkspace,e=>e.workspaceId) &&
        v.workspaces.every(e=>(e.selfRole==="owner")===(e.ownerUserId===actorId)) &&
        !this.#transport.containsCredential(JSON.stringify(v)),undefined,"GET",undefined,200,parseStrictJson),
      this.#transport.call(`/api/workspaces/${localId(workspaceId)}/rooms`,(v):v is {rooms:ListedRoom[]} =>
        only(v,"rooms") && setupList(v.rooms,isListedRoom,e=>e.roomId) &&
        v.rooms.every(e=>e.workspaceId===workspaceId && (e.selfRole==="owner")===(e.ownerUserId===actorId)) &&
        !this.#transport.containsCredential(JSON.stringify(v)),undefined,"GET",undefined,200,parseStrictJson),
    ]);
    const ws=workspaces.find(e=>e.workspaceId===workspaceId),source=rooms.find(e=>e.roomId===sourceId),target=rooms.find(e=>e.roomId===targetId);
    if(!ws || !source || !target || ws.selfRole==="viewer" || source.selfRole==="viewer" || target.selfRole==="viewer")
      throw new LocalRoomClientError("http",403);
    return [ws.selfRole,source.selfRole,target.selfRole];
  }
  async #strictMoveSummaries(roomId:string):Promise<LocalRoomSessionSummary[]>{
    const {sessions}=await this.#transport.call(`/api/rooms/${localId(roomId)}/session-summaries`,
      (v):v is {sessions:LocalRoomSessionSummary[]} => only(v,"sessions") &&
        setupList(v.sessions,isSessionSummary,e=>e.sessionId) && v.sessions.every(e=>e.roomId===roomId) &&
        !this.#transport.containsCredential(JSON.stringify(v)),undefined,"GET",undefined,200,parseStrictJson);
    return sessions;
  }

  async #readOwnedSession(sessionId:string,actorId:string):Promise<AgentSession>{
    const {session}=await this.#transport.call(`/api/sessions/${localId(sessionId)}/configuration`,
      (v):v is {session:AgentSession} => only(v,"session") && isSetupSession(v.session) &&
        v.session.sessionId===sessionId && v.session.ownerUserId===actorId &&
        !this.#transport.containsCredential(JSON.stringify(v)),undefined,"GET",undefined,200,parseStrictJson);
    return session;
  }

  async listHandoffs(sessionId: string, { state, direction, limit = 50, offset = 0 }: HandoffQuery = {}): Promise<HandoffPage> {
    if ((state !== undefined && !choices(state, HANDOFF_STATES)) ||
        (direction !== undefined && direction !== "sent" && direction !== "received") ||
        !integer(limit, 1, 50) || !integer(offset, 0, 256)) {
      throw new LocalRoomClientError("input");
    }
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (state !== undefined) query.set("state", state);
    if (direction !== undefined) query.set("direction", direction);
    return this.#call(`/api/sessions/${localId(sessionId)}/handoffs?${query}`, (value): value is HandoffPage =>
      isHandoffPage(value) && value.tasks.length <= limit && value.tasks.every((task) =>
        (state === undefined || task.state === state) &&
        ((direction !== "received" && task.senderSessionId === sessionId.trim()) ||
         (direction !== "sent" && task.recipientSessionId === sessionId.trim()))
      ));
  }

  async listAcpProviders(): Promise<LocalAcpProvider[]> {
    const { providers } = await this.#call("/api/acp/providers", isAcpProviders);
    return providers.map(({ providerId }) => ({ providerId }));
  }

  async startAcpSession(roomId: string, provider: string, label: string): Promise<LocalAcpSession> {
    localId(roomId);
    const canonicalRoom = roomId.trim();
    if (typeof provider !== "string" || !ACP_PROVIDER.test(provider.trim().toLowerCase()) || !boundedText(label, 120)) {
      throw new LocalRoomClientError("input");
    }
    const selected = provider.trim().toLowerCase();
    const title = label.trim();
    const value = await this.#call("/api/acp/sessions",
      (reply): reply is { session: AgentSession } =>
        only(reply, "session", "acpSessionId", "provider", "workingDirectory", "processId", "simulated") &&
        reply.simulated === false && reply.provider === selected && isSession(reply.session) &&
        reply.session.roomId === canonicalRoom && reply.session.provider === selected && reply.session.label === title &&
        reply.session.status === "ready" && this.#matchesDevelopmentActor(reply.session.ownerUserId),
      { roomId: canonicalRoom, provider: selected, label: title });
    return acpSummary(value.session);
  }

  async startExistingAcpSession(sessionId: string): Promise<LocalAcpSession> {
    const value = await this.#call(`/api/acp/sessions/${localId(sessionId)}/start`,
      (reply): reply is { session: AgentSession } =>
        only(reply, "session") && isSession(reply.session) &&
        reply.session.sessionId === sessionId.trim() && reply.session.status === "ready" &&
        ACP_PROVIDER.test(reply.session.provider) && reply.session.messagingEnabled === false &&
        this.#matchesDevelopmentActor(reply.session.ownerUserId),
      {});
    return acpSummary(value.session);
  }

  async promptAcpSession(sessionId: string, input: LocalAcpPromptInput): Promise<LocalAcpPromptResult> {
    if (!input || !boundedText(input.text, 100_000) || !acpUuid(input.clientRequestId) ||
        (input.timeoutMs !== undefined && !integer(input.timeoutMs, 1, 600_000))) {
      throw new LocalRoomClientError("input");
    }
    const value = await this.#call(`/api/acp/sessions/${localId(sessionId)}/prompt`,
      (reply): reply is WireAcpPrompt => isAcpPrompt(reply) && reply.session.sessionId === sessionId.trim() &&
        this.#matchesDevelopmentActor(reply.session.ownerUserId),
      { text: input.text.trim(), clientRequestId: input.clientRequestId }, "POST", input.timeoutMs);
    const { session, response, stopReason, promptRunId, cancelRequested } = value;
    return { session: acpSummary(session), response, stopReason, promptRunId, cancelRequested };
  }

  /** One explicit, owner-private local read. No provider request is made. */
  async getAcpModelSelector(sessionId:string,roomId:string,expectedActorId:string):Promise<LocalAcpModelSelector>{
    if(![sessionId,roomId,expectedActorId].every(v=>typeof v==="string"&&LOCAL_MEMBER_ID.test(v)&&!this.#transport.containsCredential(v)))
      throw new LocalRoomClientError("input");
    const assertIdentity=async()=>{
      const identity=await this.#transport.call("/api/identity",
        (value):value is {actorId:string;mode:"local-bearer"}=>only(value,"actorId","mode")&&value.actorId===expectedActorId&&value.mode==="local-bearer",
        undefined,"GET",undefined,200,parseStrictJson);
      if(!this.#transport.matchesIdentity(identity.actorId,identity.mode))throw new LocalRoomClientError("input");
    };
    await assertIdentity();
    const model=await this.#transport.call("/api/acp/sessions/"+localId(sessionId)+"/model",
      (value):value is LocalAcpModelSelector=>only(value,"source","sessionId","roomId","modelId")&&
        value.source==="provider-reported-session-selector"&&value.sessionId===sessionId&&value.roomId===roomId&&
        (value.modelId===null||safeAcpModelSelectorId(value.modelId))&&!this.#transport.containsCredential(JSON.stringify(value)),
      undefined,"GET",undefined,200,parseStrictJson,expectedActorId);
    await assertIdentity();return model;
  }

  /** Explicit secure owner-only snapshot; not a monitor, host metric or provider operation. */
  async getLocalProcessResources(expectedActorId:string):Promise<LocalProcessResources>{
    if(typeof expectedActorId!=="string"||!LOCAL_MEMBER_ID.test(expectedActorId)||
      this.#transport.containsCredential(expectedActorId))throw new LocalRoomClientError("input");
    const assertIdentity=async()=>{
      const identity=await this.#transport.call("/api/identity",
        (value):value is {actorId:string;mode:"local-bearer"}=>only(value,"actorId","mode")&&
          value.actorId===expectedActorId&&value.mode==="local-bearer",
        undefined,"GET",undefined,200,parseStrictJson);
      if(!this.#transport.matchesIdentity(identity.actorId,identity.mode))throw new LocalRoomClientError("input");
    };
    await assertIdentity();
    const observation=await this.#transport.call("/api/local-process/resources",
      (value):value is LocalProcessResources=>isLocalProcessResources(value),
      undefined,"GET",undefined,200,parseStrictJson,expectedActorId);
    await assertIdentity();return observation;
  }

  /** Last provider-reported session checklist, not attributable to this prompt. */
  async getAcpPlanCounts(sessionId:string,roomId:string,expectedActorId:string):Promise<LocalAcpPlanCounts>{
    if(![sessionId,roomId,expectedActorId].every(v=>typeof v==="string"&&LOCAL_MEMBER_ID.test(v)&&!this.#transport.containsCredential(v)))
      throw new LocalRoomClientError("input");
    const assertIdentity=async()=>{
      const identity=await this.#transport.call("/api/identity",
        (value):value is {actorId:string;mode:"local-bearer"}=>only(value,"actorId","mode")&&value.actorId===expectedActorId&&value.mode==="local-bearer",
        undefined,"GET",undefined,200,parseStrictJson);
      if(!this.#transport.matchesIdentity(identity.actorId,identity.mode))throw new LocalRoomClientError("input");
    };
    await assertIdentity();
    const observation=await this.#transport.call("/api/acp/sessions/"+localId(sessionId)+"/plan-counts",
      (value):value is LocalAcpPlanCounts=>only(value,"source","sessionId","roomId","counts")&&
        value.source==="provider-reported-session-checklist"&&value.sessionId===sessionId&&value.roomId===roomId&&
        (value.counts===null||isAcpPlanCounts(value.counts))&&!this.#transport.containsCredential(JSON.stringify(value)),
      undefined,"GET",undefined,200,parseStrictJson,expectedActorId);
    await assertIdentity();return observation;
  }

  async activeAcpPrompt(sessionId: string, expectedClientRequestId?: string): Promise<LocalAcpActivePrompt | null> {
    if (expectedClientRequestId !== undefined && !acpUuid(expectedClientRequestId)) throw new LocalRoomClientError("input");
    const { activePrompt } = await this.#call(`/api/acp/sessions/${localId(sessionId)}/active-prompt`, isAcpActivePrompt);
    if (activePrompt && expectedClientRequestId !== undefined && activePrompt.clientRequestId !== expectedClientRequestId) {
      throw new LocalRoomClientError("response");
    }
    return activePrompt;
  }

  async cancelAcpPrompt(sessionId: string, promptRunId: string): Promise<LocalAcpCancellation> {
    if (!acpUuid(promptRunId)) throw new LocalRoomClientError("input");
    return this.#call(`/api/acp/sessions/${localId(sessionId)}/cancel-prompt`,
      (reply): reply is LocalAcpCancellation => isAcpCancellation(reply) && reply.promptRunId === promptRunId,
      { promptRunId });
  }

  async stopAcpSession(sessionId: string): Promise<LocalAcpSession> {
    const { session } = await this.#call(`/api/acp/sessions/${localId(sessionId)}/stop`,
      (reply): reply is { session: AgentSession } => only(reply, "session") && isSession(reply.session) &&
        reply.session.sessionId === sessionId.trim() && reply.session.status === "stopped" && !reply.session.messagingEnabled,
      {});
    return acpSummary(session);
  }

  /** Stop only the exact user-selected IDs in one room. This call requires an explicit confirmation flag. */
  async stopSelectedAcpSessions(roomId: string, sessionIds: string[], confirmed: true): Promise<LocalAcpBulkStopResult> {
    localId(roomId);
    const canonicalRoom = roomId.trim();
    if (confirmed !== true || !Array.isArray(sessionIds) || sessionIds.length < 1 || sessionIds.length > 50 ||
        !sessionIds.every(id => typeof id === "string" && id.length > 0 && id.length <= 128 && id.trim() === id) ||
        new Set(sessionIds).size !== sessionIds.length) throw new LocalRoomClientError("input");
    const selected = [...sessionIds];
    return this.#call(`/api/rooms/${localId(canonicalRoom)}/acp/stop-selected`,
      (reply): reply is LocalAcpBulkStopResult => isAcpBulkStopResult(reply, canonicalRoom, selected),
      { permission: "stop-selected-sessions", confirm: true, sessionIds: selected });
  }

  async listAcpEvents(sessionId: string, sinceSequence = 0): Promise<LocalAcpEvent[]> {
    if (!integer(sinceSequence)) throw new LocalRoomClientError("input");
    const { events } = await this.#call(`/api/acp/sessions/${localId(sessionId)}/events?sinceSequence=${sinceSequence}`,
      (reply): reply is { events: WireAcpEvent[] } => isAcpEvents(reply) &&
        reply.events.every((event, index) => event.sequence > (reply.events[index - 1]?.sequence ?? sinceSequence))
    );
    return events.map(({ sequence, occurredAt, update }) => ({
      sequence, occurredAt,
      kind: typeof update.sessionUpdate === "string" && ACP_EVENT_KINDS.includes(update.sessionUpdate)
        ? update.sessionUpdate : "other",
    }));
  }

  async listAcpPermissions(sessionId: string): Promise<LocalAcpPermission[]> {
    const { requests } = await this.#call(`/api/acp/sessions/${localId(sessionId)}/permissions`,
      (reply): reply is { requests: WireAcpPermission[] } => isAcpPermissions(reply) &&
        reply.requests.every((entry) => entry.sessionId === sessionId.trim()) &&
        new Set(reply.requests.map((entry) => entry.permissionId)).size === reply.requests.length
    );
    return requests.map(({ permissionId, sessionId, createdAt, toolCall: { title, name, kind }, options }) => ({
      permissionId, sessionId, createdAt, tool: { title, name, kind }, options,
    }));
  }

  async decideAcpPermission(
    sessionId: string,
    permissionId: string,
    input: LocalAcpPermissionDecision
  ): Promise<LocalAcpPermissionReceipt> {
    const pathSession = localId(sessionId);
    if (!acpUuid(permissionId) || !input) throw new LocalRoomClientError("input");
    const { decision, optionId } = input;
    if (decision === "cancel" ? optionId !== undefined :
      ((decision !== "allow-once" && decision !== "reject-once") ||
        typeof optionId !== "string" || !optionId.trim() || optionId.length > 128 || /[\u0000-\u001f\u007f]/.test(optionId))) {
      throw new LocalRoomClientError("input");
    }

    // Check current room role before fetching the permission window.
    const active = await this.activeAcpPrompt(sessionId);
    if (!active || active.cancelRequested) throw new LocalRoomClientError("conflict", 409);
    const permissions = await this.listAcpPermissions(sessionId);
    const pending = permissions.find((request) => request.permissionId === permissionId);
    if (!pending) throw new LocalRoomClientError("conflict", 409);
    if (decision !== "cancel") {
      const selections = pending.options.filter((option) => option.optionId === optionId);
      const kind = decision === "allow-once" ? "allow_once" : "reject_once";
      if (selections.length !== 1 || selections[0].kind !== kind) throw new LocalRoomClientError("conflict", 409);
    }
    // A later prompt must never inherit the earlier user's choice.
    const current = await this.activeAcpPrompt(sessionId);
    if (!current || current.cancelRequested || current.promptRunId !== active.promptRunId) {
      throw new LocalRoomClientError("conflict", 409);
    }
    await this.#call(`/api/acp/sessions/${pathSession}/permissions/${permissionId}`,
      (reply): reply is { resolved: true } => only(reply, "resolved") && reply.resolved === true,
      { optionId: decision === "cancel" ? null : optionId });
    return { permissionId, decision, recorded: true };
  }

  async readRoomAudit(roomId: string, limit = 100): Promise<LocalRoomAudit> {
    const pathRoom = localId(roomId);
    if (!integer(limit, 1, 100)) throw new LocalRoomClientError("input");
    const { events } = await this.#call(`/api/rooms/${pathRoom}/audit?limit=${limit}`,
      (reply): reply is { events: WireAuditEvent[] } => isAuditWindow(reply) &&
        reply.events.length <= limit && reply.events.every((event) => event.roomId === roomId.trim())
    );
    return summarizeAudit(roomId.trim(), events);
  }

  async listMcpServers(roomId: string): Promise<LocalMcpServer[]> {
    localId(roomId);
    const value = await this.#call(mcpServerPath(roomId.trim()),
      (reply): reply is { servers: LocalMcpServer[] } => isMcpServerList(reply) &&
        reply.servers.every((server) => server.roomId === roomId.trim()) &&
        new Set(reply.servers.map((server) => server.serverId)).size === reply.servers.length);
    return value.servers.map(({ serverId, roomId, name, state, protocolVersion, toolCount, catalogStale, createdAt }) => ({
      serverId, roomId, name, state, ...(protocolVersion === undefined ? {} : { protocolVersion }), toolCount,
      ...(catalogStale === true ? { catalogStale } : {}), createdAt,
    }));
  }

  /** Starts exactly one explicitly approved local MCP process through the
   * existing room owner/process operator route. No tools or grants are used. */
  async registerMcpServer(roomId: string, input: LocalMcpRegistrationInput): Promise<LocalMcpRegistrationReceipt> {
    const path = mcpServerPath(roomId);
    const selected = registrationInput(input);
    if (roomId !== roomId.trim() || this.#transport.containsCredential(roomId) ||
        this.#transport.containsCredential(JSON.stringify(selected))) throw new LocalRoomClientError("input");
    const list = () => this.#transport.call(path,
      (value): value is { servers: WireRegistrationRecord[] } =>
        isRegistrationList(value,roomId) && !this.#transport.containsCredential(JSON.stringify(value)),
      undefined,"GET",undefined,200,parseStrictJson);
    // The exact returned ID must be new, not an existing duplicate-looking record.
    const before = await list();
    const previousIds = new Set(before.servers.map(server=>server.serverId));
    const unknown: LocalMcpRegistrationReceipt = {roomId,status:"unknown",serverId:null,toolCount:null};
    let reply: { server: WireRegistrationRecord };
    try {
      reply = await this.#transport.call(path,
        (value): value is { server: WireRegistrationRecord } =>
          isRegistrationReply(value,roomId,selected,previousIds) && !this.#transport.containsCredential(JSON.stringify(value)),
        selected,"POST",undefined,201,parseStrictJson);
    } catch (error) {
      // The existing local registration route denies authority before spawn.
      // Later authority loss is reported as 503, not 401/403.
      if (error instanceof LocalRoomClientError && error.code === "http" &&
          (error.status === 401 || error.status === 403)) throw error;
      return unknown;
    }
    try {
      const after = await list();
      if(after.servers.some(server=>sameRegistration(reply.server,server))) {
        return {roomId,status:"verified",serverId:reply.server.serverId,toolCount:reply.server.toolCount};
      }
    } catch {
      // The process may already exist. Never automatically retry any POST,
      // including a readback denial, timeout, malformed receipt or uncertain cleanup.
    }
    return unknown;
  }

  /** Stops and removes only the explicitly selected room/server pair. The
   * boolean is a separate destructive-action acknowledgement. A DELETE is
   * never replayed; absent registration and host-confirmed process closure
   * are reported as separate facts. */
  async stopMcpServer(roomId: string, serverId: string, confirmStopLocalProcess: true): Promise<LocalMcpStopReceipt> {
    const path = mcpServerPath(roomId, serverId);
    if (typeof serverId !== "string" || roomId !== roomId.trim() ||
        this.#transport.containsCredential(roomId) || this.#transport.containsCredential(serverId) ||
        confirmStopLocalProcess !== true) throw new LocalRoomClientError("input");
    const unknown: LocalMcpStopReceipt = {roomId,serverId,status:"unknown",registrationRemoved:null,processStopped:null};
    const list = async () => (await this.#transport.call(mcpServerPath(roomId),
      (value): value is {servers:LocalMcpServer[]} => isMcpServerList(value) &&
        value.servers.every(server=>server.roomId===roomId) &&
        new Set(value.servers.map(server=>server.serverId)).size===value.servers.length &&
        !this.#transport.containsCredential(JSON.stringify(value)),
      undefined,"GET",undefined,200,parseStrictJson)).servers;
    const before = await list();
    const selected = before.find(server => server.serverId === serverId);
    if (!selected || selected.roomId !== roomId) throw new LocalRoomClientError("response");
    let acknowledged = false;
    try {
      await this.#transport.call(path, (value): value is {removed:true} =>
        only(value,"removed") && value.removed === true,
        undefined,"DELETE",undefined,200,parseStrictJson);
      acknowledged = true;
    } catch (error) {
      // Authorization is checked before the host stops a process. All other
      // outcomes may be ambiguous; do a readback, never another DELETE.
      if (error instanceof LocalRoomClientError && error.code === "http" &&
          (error.status === 401 || error.status === 403)) throw error;
    }
    try {
      const after = await list();
      const stillPresent = after.some(server => server.serverId === serverId && server.roomId === roomId);
      const registrationRemoved = !stillPresent;
      if (acknowledged && registrationRemoved) {
        return {roomId,serverId,status:"verified",registrationRemoved:true,processStopped:true};
      }
      return {roomId,serverId,status:"unknown",registrationRemoved,processStopped:null};
    } catch {
      return unknown;
    }
  }

  async readMcpCatalog(roomId: string, serverId: string): Promise<LocalMcpCatalog> {
    localId(roomId);
    if (serverId === undefined) throw new LocalRoomClientError("input");
    const { tools, catalogRevision, executionRequiresGrant } = await this.#call(
      `${mcpServerPath(roomId.trim(), serverId)}/tools`, isMcpCatalog);
    return { catalogRevision, executionRequiresGrant, toolNames: tools.map((tool) => tool.name) };
  }

  async listMcpPermissions(scope: McpPermissionScope): Promise<McpPermissionList> {
    const selected = { ...scope };
    return this.#call(permissionPath(selected),
      (value): value is McpPermissionList => isPermissionList(value, selected));
  }

  async decideMcpPermission(scope: McpPermissionScope, choice: McpPermissionChoice): Promise<McpPermissionReceipt> {
    const selected = { ...scope };
    const path = permissionPath(selected);
    if (!isMcpPermissionChoice(choice)) throw new LocalRoomClientError("input");
    const { effect, expiresAt, expectedCatalogRevision } = choice;
    return this.#call(path,
      (value): value is McpPermissionReceipt => isPermissionReceipt(value, selected) &&
        value.grant.effect === effect && value.grant.expiresAt === expiresAt && value.catalogRevision === expectedCatalogRevision,
      { effect, expiresAt, expectedCatalogRevision });
  }

  async revokeMcpPermission(scope: McpPermissionScope, grantId: string): Promise<McpPermissionRevocation> {
    const selected = { ...scope };
    const path = permissionPath(selected);
    if (!mcpPermissionId(grantId)) throw new LocalRoomClientError("input");
    return this.#call(`${path}/${grantId}`,
      (value): value is McpPermissionRevocation => isPermissionRevocation(value, selected, grantId), undefined, "DELETE");
  }

  async callMcpTool(roomId: string, serverId: string, toolName: string, input: LocalMcpCall): Promise<LocalMcpOutcome> {
    localId(roomId);
    if (serverId === undefined || !mcpToolName(toolName) || !input || !integer(input.expectedCatalogRevision) ||
        !boundedText(input.idempotencyKey, 128) ||
        (input.arguments !== undefined && !isBoundedMcpObject(input.arguments, MAX_MCP_ARGUMENT_BYTES))) {
      throw new LocalRoomClientError("input");
    }
    localId(input.sessionId);
    const path = mcpServerPath(roomId.trim(), serverId);
    let segment: string;
    try { segment = encodeURIComponent(toolName); } catch { throw new LocalRoomClientError("input"); }
    const resourceId = `${serverId}:${toolName}`;
    if (resourceId.length > 256) throw new LocalRoomClientError("input");
    const sessionId = input.sessionId.trim();
    const idempotencyKey = input.idempotencyKey.trim();
    const { action, result } = await this.#call(`${path}/tools/${segment}/call`,
      (reply): reply is WireMcpResult => isMcpResult(reply) &&
        reply.action.roomId === roomId.trim() && reply.action.principalId === sessionId &&
        reply.action.resourceId === resourceId && reply.action.idempotencyKey === idempotencyKey &&
        this.#matchesDevelopmentActor(reply.action.requestedByUserId),
      { sessionId, idempotencyKey, expectedCatalogRevision: input.expectedCatalogRevision, arguments: input.arguments });
    if (action.status === "failed") return { outcome: "failed", verified: false, actionId: action.actionId };
    return {
      outcome: "unverified",
      verified: false,
      actionId: action.actionId,
      content: result.content,
      ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
    };
  }

  async setMessaging(sessionId: string, enabled: boolean): Promise<AgentSession> {
    if (typeof enabled !== "boolean") throw new LocalRoomClientError("input");
    const reply = await this.#call(`/api/sessions/${localId(sessionId)}/messaging`,
      (value): value is { session: AgentSession } => only(value, "session") && isSession(value.session) &&
        value.session.sessionId === sessionId.trim() && this.#matchesDevelopmentActor(value.session.ownerUserId) &&
        value.session.messagingEnabled === enabled,
      { enabled }, "PATCH");
    return reply.session;
  }

  /** One explicit scoped write; no automatic retry or legacy fallback.
   * The selected room is checked by the server before storing anything. */
  async sendMessage(input: LocalAgentMessageInput): Promise<LocalAgentMessage> {
    if (!only(input, "roomId", "senderSessionId", "recipientSessionId", "body")) {
      throw new LocalRoomClientError("input");
    }
    const { roomId, senderSessionId, recipientSessionId, body: rawBody } = input;
    if (!canonicalMessageId(roomId) || !canonicalMessageId(senderSessionId) || !canonicalMessageId(recipientSessionId) ||
        senderSessionId === recipientSessionId || !boundedText(rawBody, 4000) || rawBody.length > 4000 ||
        [roomId,senderSessionId,recipientSessionId,rawBody].some(value=>this.#transport.containsCredential(value))) {
      throw new LocalRoomClientError("input");
    }
    const body = rawBody.trim();
    const reply = await this.#transport.call(`/api/rooms/${localId(roomId)}/messages`,
      (value): value is { message: LocalAgentMessage } => only(value, "message") && isAgentMessage(value.message) &&
        value.message.roomId === roomId && value.message.senderSessionId === senderSessionId &&
        value.message.recipientSessionId === recipientSessionId && value.message.body === body &&
        !this.#transport.containsCredential(JSON.stringify(value.message)),
      { senderSessionId, recipientSessionId, body }, "POST", undefined, 201, parseStrictJson);
    return reply.message;
  }

  async listMessages(sessionId: string, query: LocalAgentMessagePageQuery = {}): Promise<LocalAgentMessagePage> {
    if (!canonicalMessageId(sessionId) || !only(query, "limit", "before", "expectedRoomId", "peerSessionId")) {
      throw new LocalRoomClientError("input");
    }
    const { limit = 100, before, expectedRoomId, peerSessionId } = query;
    if (!integer(limit, 1, 100) || (before !== undefined && !canonicalMessageId(before)) ||
        (expectedRoomId !== undefined && !canonicalMessageId(expectedRoomId)) ||
        (peerSessionId !== undefined && (!canonicalMessageId(peerSessionId) || peerSessionId === sessionId)) ||
        [sessionId,before,expectedRoomId,peerSessionId].some(value=>value!==undefined && this.#transport.containsCredential(value))) {
      throw new LocalRoomClientError("input");
    }
    const params = new URLSearchParams({ limit: String(limit) });
    if (before !== undefined) params.set("before", before);
    return this.#transport.call(`/api/sessions/${localId(sessionId)}/messages?${params}`,
      (value): value is LocalAgentMessagePage => only(value, "messages", "nextBefore") && Array.isArray(value.messages) &&
        value.messages.length <= limit && value.messages.every(isAgentMessage) &&
        value.messages.every(message => message.messageId !== before &&
          (message.senderSessionId === sessionId || message.recipientSessionId === sessionId)) &&
        (expectedRoomId === undefined || value.messages.every(message => message.roomId === expectedRoomId)) &&
        (peerSessionId === undefined || value.messages.every(message =>
          (message.senderSessionId === sessionId ? message.recipientSessionId : message.senderSessionId) === peerSessionId)) &&
        new Set(value.messages.map(message => message.messageId)).size === value.messages.length &&
        (value.nextBefore === null || (canonicalMessageId(value.nextBefore) && value.messages.length === limit &&
          value.nextBefore === value.messages[0].messageId && value.nextBefore !== before)) &&
        !this.#transport.containsCredential(JSON.stringify(value)),
      undefined,"GET",undefined,200,parseStrictJson);
  }

  async offerHandoff(sessionId: string, input: HandoffOffer): Promise<HandoffTask> {
    const { recipientSessionId, body, idempotencyKey } = input;
    localId(recipientSessionId);
    if (typeof sessionId === "string" && sessionId.trim() === recipientSessionId.trim() || !boundedText(body, 4000) ||
        (idempotencyKey !== undefined && !boundedText(idempotencyKey, 128))) {
      throw new LocalRoomClientError("input");
    }
    const reply = await this.#call(`/api/sessions/${localId(sessionId)}/handoffs`,
      (value): value is { task: HandoffTask } => only(value, "task") && isTask(value.task) &&
        value.task.senderSessionId === sessionId.trim() && value.task.recipientSessionId === recipientSessionId.trim() &&
        value.task.body === body.trim(),
      { recipientSessionId, body: body.trim(), idempotencyKey: idempotencyKey?.trim() });
    return reply.task;
  }

  async decideHandoff(sessionId: string, taskId: string, input: HandoffDecision): Promise<HandoffTask> {
    const { decision, result } = input;
    if (!Object.hasOwn(DECISION_STATES, decision) ||
        (decision === "complete" ? !boundedText(result, 4000) : result !== undefined)) {
      throw new LocalRoomClientError("input");
    }
    const reply = await this.#call(`/api/sessions/${localId(sessionId)}/handoffs/${localId(taskId)}/decision`,
      (value): value is { task: HandoffTask } => only(value, "task") && isTask(value.task) &&
        value.task.taskId === taskId.trim() && value.task.state === DECISION_STATES[decision] &&
        (decision === "withdraw" ? value.task.senderSessionId : value.task.recipientSessionId) === sessionId.trim() &&
        value.task.result === result?.trim(),
      { decision, result: result?.trim() });
    return reply.task;
  }

  async runAcceptedHandoff(sessionId: string, taskId: string, input: HandoffRunInput): Promise<HandoffTask> {
    if (!input || !boundedText(input.expectedBody, 4_000) || !acpUuid(input.clientRequestId)) {
      throw new LocalRoomClientError("input");
    }
    const reply = await this.#call(`/api/sessions/${localId(sessionId)}/handoffs/${localId(taskId)}/execute`,
      (value): value is { task: HandoffTask; started: boolean } => only(value, "task", "started") &&
        isTask(value.task) && typeof value.started === "boolean" && value.task.taskId === taskId.trim() &&
        value.task.recipientSessionId === sessionId.trim() && value.task.body === input.expectedBody.trim() &&
        value.task.execution?.clientRequestId === input.clientRequestId &&
        (value.task.execution.status === "unverified" || value.task.execution.promptRunId !== undefined),
      { expectedBody: input.expectedBody.trim(), clientRequestId: input.clientRequestId });
    return reply.task;
  }

  async cancelHandoffExecution(sessionId: string, taskId: string): Promise<HandoffExecutionCancellation> {
    return this.#call(`/api/sessions/${localId(sessionId)}/handoffs/${localId(taskId)}/cancel-execution`,
      (value): value is HandoffExecutionCancellation => only(value, "taskId", "promptRunId", "cancelRequested", "verifiedCancelled") &&
        value.taskId === taskId.trim() && acpUuid(value.promptRunId) && value.cancelRequested === true && value.verifiedCancelled === false,
      {});
  }

  async readHandoffExecution(sessionId: string, taskId: string): Promise<HandoffExecutionReceipt> {
    const reply = await this.#call(`/api/sessions/${localId(sessionId)}/handoffs/${localId(taskId)}/execution`,
      (value): value is { execution: HandoffExecutionReceipt } => only(value, "execution") &&
        only(value.execution, "taskId", "status", "clientRequestId", "promptRunId", "cancelRequested", "stopReason", "expiresAt") &&
        value.execution.taskId === taskId.trim() &&
        choices(value.execution.status, ["running", "completed", "cancelled", "unverified"]) &&
        acpUuid(value.execution.clientRequestId) &&
        (value.execution.promptRunId === undefined || acpUuid(value.execution.promptRunId)) &&
        typeof value.execution.cancelRequested === "boolean" &&
        (value.execution.stopReason === undefined || boundedText(value.execution.stopReason, 256)) && integer(value.execution.expiresAt));
    return reply.execution;
  }

  #matchesDevelopmentActor(ownerUserId: string): boolean {
    return this.#transport.matchesDevelopmentActor(ownerUserId);
  }

  #call<T>(path: string, guard: (value: unknown) => value is T, input?: object, method?: string, timeoutMs?: number): Promise<T> {
    return this.#transport.call(path, guard, input, method, timeoutMs);
  }
}
