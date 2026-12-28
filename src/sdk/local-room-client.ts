import { request, type IncomingMessage } from "node:http";
import type { AgentSession, Room, RoomRole, SessionStatus } from "../platform/models.js";
import type { RoomTemplate } from "../platform/room-templates.js";

import type { McpCapabilityDeclaration, McpRoomCapabilityCandidate } from "../platform/mcp-room-classification.js";
import type { RoomRecommendationInput, RoomRecommendations } from "../platform/room-recommendations.js";

export type { RoomRecommendationInput, RoomRecommendations } from "../platform/room-recommendations.js";

export interface LocalAcpProvider {
  providerId: string;
}

export interface LocalAcpSession {
  sessionId: string;
  roomId: string;
  provider: string;
  label: string;
  status: SessionStatus;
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

export interface LocalMcpServer {
  serverId: string;
  roomId: string;
  name: string;
  state: "connecting" | "connected" | "failed" | "stopped";
  protocolVersion?: string;
  toolCount: number;
  createdAt: string;
}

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
}

export interface McpRoomRecommendations extends Omit<RoomRecommendations, "source" | "unmatchedDeclaredCapabilities"> {
  source: "mcp-tools-list-metadata";
  rulesetVersion: 1;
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

export type { RoomTemplate } from "../platform/room-templates.js";

export type LocalRoomAuth =
  | { mode: "bearer"; token: string }
  | { mode: "development"; actorId: string };

export interface LocalRoomClientOptions {
  baseUrl: string;
  auth: LocalRoomAuth;
  timeoutMs?: number;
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

const HANDOFF_STATES = ["offered", "accepted", "completed", "declined", "withdrawn"] as const;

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

const MESSAGES = {
  input: "Invalid local room client input.",
  http: "Local room server rejected the request.",
  redirect: "Local room server returned a redirect.",
  timeout: "Local room request timed out.",
  transport: "Local room server connection failed.",
  response: "Invalid local room server JSON response.",
  response_size: "Local room server response exceeded the size limit.",
} as const;

export class LocalRoomClientError extends Error {
  constructor(readonly code: keyof typeof MESSAGES, readonly status?: number) {
    super(MESSAGES[code]);
    this.name = "LocalRoomClientError";
  }
}

const TOOL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
const CAPABILITY = /^[a-z][a-z0-9-]{0,30}(?:\.[a-z][a-z0-9-]{0,30}){1,3}$/;
const RESOURCE = /^[a-z][a-z0-9-]{0,63}$/;
const MCP_SERVER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const MCP_EVIDENCE_ID = /^mcp\.[0-9a-f]{64}$/;
const DECISION_STATES = { accept: "accepted", decline: "declined", withdraw: "withdrawn", complete: "completed" } as const;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const SESSION_STATUSES = ["created", "connecting", "ready", "busy", "failed", "stopped"];
const ROOM_ROLES = ["owner", "editor", "viewer"];

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function only(value: unknown, ...allowed: string[]): value is Record<string, unknown> {
  return record(value) && Object.keys(value).every((key) => allowed.includes(key));
}
function strings(value: unknown, ...keys: string[]): boolean {
  return record(value) && keys.every((key) => typeof value[key] === "string");
}
function texts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}
function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}
function choices(value: unknown, allowed: readonly string[]): boolean {
  return typeof value === "string" && allowed.includes(value);
}
function nullableText(value: unknown): boolean {
  return value === null || typeof value === "string";
}
function localId(value: string): string {
  if (typeof value !== "string" || !value.trim() || Buffer.byteLength(value) > 128 ||
      /[\/\\\u0000-\u001f\u007f]/.test(value) || value.trim() === "." || value.trim() === "..") {
    throw new LocalRoomClientError("input");
  }
  try { return encodeURIComponent(value); } catch { throw new LocalRoomClientError("input"); }
}

function isCatalog(value: unknown): value is { templates: RoomTemplate[] } {
  return only(value, "templates") && Array.isArray(value.templates) && value.templates.every((template: unknown) =>
    only(template, "templateId", "version", "name", "description", "requiredResources", "rooms") &&
    strings(template, "templateId", "name", "description") &&
    integer(template.version, 1) && texts(template.requiredResources) &&
    Array.isArray(template.rooms) && template.rooms.every((room: unknown) =>
      only(room, "key", "name", "purpose", "recommendedAgentRole", "capabilityHints") &&
      strings(room, "key", "name", "purpose", "recommendedAgentRole") && texts(room.capabilityHints)
    )
  );
}

function isInstantiation(value: unknown): value is RoomInstantiation {
  return only(value, "templateId", "requiredResources", "rooms", "capabilityHints", "resourcesBound", "agentSessionsCreated", "permissionsGranted") &&
    strings(value, "templateId") && texts(value.requiredResources) &&
    Array.isArray(value.rooms) && value.rooms.every((room: unknown) =>
      only(room, "roomId", "workspaceId", "name", "ownerUserId", "createdAt", "templateId") &&
      strings(room, "roomId", "workspaceId", "name", "ownerUserId", "createdAt") &&
      nullableText(room.templateId)
    ) &&
    Array.isArray(value.capabilityHints) && value.capabilityHints.every((hint: unknown) =>
      only(hint, "roomKey", "recommendedAgentRole", "capabilities") && strings(hint, "roomKey", "recommendedAgentRole") && texts(hint.capabilities)
    ) && value.resourcesBound === false && value.agentSessionsCreated === false && value.permissionsGranted === false;
}

function isOverview(value: unknown): value is RoomOverviewPage {
  return only(value, "workspaceId", "source", "rooms", "nextOffset") && strings(value, "workspaceId") && value.source === "local-platform-registry" &&
    (value.nextOffset === null || integer(value.nextOffset, 1)) &&
    Array.isArray(value.rooms) && value.rooms.length <= 20 && value.rooms.every((room: unknown) =>
      only(room, "roomId", "name", "selfRole", "templateId", "templateInCatalog", "sessionCount", "sessions", "sessionsTruncated") &&
      strings(room, "roomId", "name") && choices(room.selfRole, ROOM_ROLES) &&
      nullableText(room.templateId) && (room.templateInCatalog === null || typeof room.templateInCatalog === "boolean") &&
      integer(room.sessionCount) && typeof room.sessionsTruncated === "boolean" &&
      Array.isArray(room.sessions) && room.sessions.length <= 10 && room.sessions.every((session: unknown) =>
        only(session, "sessionId", "provider", "status") && strings(session, "sessionId", "provider") && choices(session.status, SESSION_STATUSES)
      )
    );
}

function isSession(value: unknown): value is AgentSession {
  return only(value, "sessionId", "roomId", "ownerUserId", "provider", "label", "createdAt", "updatedAt", "status", "messagingEnabled") &&
    strings(value, "sessionId", "roomId", "ownerUserId", "provider", "label", "createdAt", "updatedAt") &&
    choices(value.status, SESSION_STATUSES) && typeof value.messagingEnabled === "boolean";
}
function isMove(value: unknown): value is SessionMove {
  return only(value, "sourceSession", "session") && isSession(value.sourceSession) && isSession(value.session) &&
    value.sourceSession.status === "stopped" && value.session.status === "created" &&
    !value.sourceSession.messagingEnabled && !value.session.messagingEnabled;
}
function isTask(task: unknown): task is HandoffTask {
  return only(task, "taskId", "roomId", "senderSessionId", "recipientSessionId", "body", "result", "state", "expiresAt") &&
    strings(task, "taskId", "roomId", "senderSessionId", "recipientSessionId", "body") &&
    task.senderSessionId !== task.recipientSessionId &&
    choices(task.state, HANDOFF_STATES) && integer(task.expiresAt) &&
    (task.state === "completed" ? typeof task.result === "string" : task.result === undefined);
}
function isHandoffPage(value: unknown): value is HandoffPage {
  return only(value, "tasks", "nextOffset") && (value.nextOffset === null || integer(value.nextOffset, 1, 256)) &&
    Array.isArray(value.tasks) && value.tasks.length <= 50 && value.tasks.every(isTask);
}

function identifiers(value: unknown, maximum: number, pattern: RegExp): value is string[] {
  return Array.isArray(value) && value.length <= maximum &&
    value.every((entry) => typeof entry === "string" && pattern.test(entry));
}
function boundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && !!value.trim() && value.trim().length <= maximum;
}
function evidence(value: unknown, toolId: RegExp): boolean {
  return Array.isArray(value) && value.every((entry: unknown) =>
    only(entry, "capability", "declaredToolIds") && typeof entry.capability === "string" && CAPABILITY.test(entry.capability) &&
    identifiers(entry.declaredToolIds, 128, toolId)
  );
}
function recommendationBase(value: Record<string, unknown>, toolId: RegExp): boolean {
  return value.verified === false && value.permissionsGranted === false && value.toolsExecuted === false &&
    value.roomsCreated === false && value.agentSessionsCreated === false && value.resourcesBound === false &&
    Array.isArray(value.recommendations) && value.recommendations.every((entry: unknown) =>
      only(entry, "templateId", "templateVersion", "templateVersionId", "templateName", "matches", "matchedCapabilityCount",
        "totalCapabilityHints", "missingCapabilityHints", "missingDeclaredResources", "rooms") &&
      strings(entry, "templateId", "templateVersionId", "templateName") &&
      integer(entry.templateVersion, 1) && entry.templateVersionId === `${entry.templateId}@${entry.templateVersion}` &&
      integer(entry.matchedCapabilityCount, 1) && integer(entry.totalCapabilityHints, entry.matchedCapabilityCount) &&
      identifiers(entry.missingCapabilityHints, 128, CAPABILITY) && identifiers(entry.missingDeclaredResources, 64, RESOURCE) &&
      evidence(entry.matches, toolId) && Array.isArray(entry.rooms) && entry.rooms.every((room: unknown) =>
        only(room, "roomKey", "name", "purpose", "recommendedAgentRole", "missingCapabilityHints", "matches") &&
        strings(room, "roomKey", "name", "purpose", "recommendedAgentRole") &&
        identifiers(room.missingCapabilityHints, 128, CAPABILITY) && evidence(room.matches, toolId)
      )
    );
}

const RECOMMENDATION_KEYS = ["source", "verified", "recommendations", "permissionsGranted", "toolsExecuted",
  "roomsCreated", "agentSessionsCreated", "resourcesBound"] as const;

function isMetadataRecommendation(value: unknown): value is RoomRecommendations {
  return only(value, ...RECOMMENDATION_KEYS, "unmatchedDeclaredCapabilities") && value.source === "caller-declared-metadata" &&
    identifiers(value.unmatchedDeclaredCapabilities, 4096, CAPABILITY) && recommendationBase(value, TOOL_ID);
}
function isMcpRecommendation(value: unknown): value is McpRoomRecommendations {
  return only(value, ...RECOMMENDATION_KEYS, "rulesetVersion", "catalogRevision", "candidates", "permissionReview",
    "unclassifiedToolCount", "unknownDeclaredCapabilities") && value.source === "mcp-tools-list-metadata" && value.rulesetVersion === 1 &&
    integer(value.catalogRevision) && integer(value.unclassifiedToolCount, 0, 200) &&
    identifiers(value.unknownDeclaredCapabilities, 6400, CAPABILITY) && recommendationBase(value, MCP_EVIDENCE_ID) &&
    Array.isArray(value.candidates) && value.candidates.every((entry: unknown) =>
      only(entry, "toolId", "capability", "source", "supportedByRoomCatalog", "verified") &&
      typeof entry.toolId === "string" && MCP_EVIDENCE_ID.test(entry.toolId) && typeof entry.capability === "string" && CAPABILITY.test(entry.capability) &&
      choices(entry.source, ["exact-canonical-name", "exact-known-alias", "caller-declaration"]) &&
      typeof entry.supportedByRoomCatalog === "boolean" && entry.verified === false
    ) &&
    Array.isArray(value.permissionReview) && value.permissionReview.every((entry: unknown) =>
      only(entry, "toolId", "capabilities", "effectHint", "requiresSeparateAuthorization", "verified") &&
      typeof entry.toolId === "string" && MCP_EVIDENCE_ID.test(entry.toolId) && identifiers(entry.capabilities, 64, CAPABILITY) &&
      choices(entry.effectHint, ["possible_write_or_execution", "read_like_unverified", "unknown"]) &&
      entry.requiresSeparateAuthorization === true && entry.verified === false
    );
}

const ACP_PROVIDER = /^[a-z][a-z0-9_-]{0,63}$/;
const ACP_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACP_EVENT_KINDS = [
  "agent_message_chunk", "agent_thought_chunk", "user_message_chunk", "tool_call", "tool_call_update",
  "plan", "current_mode_update", "available_commands_update", "config_option_update",
];

function acpUuid(value: unknown): value is string {
  return typeof value === "string" && ACP_UUID.test(value);
}

function acpSummary({ sessionId, roomId, provider, label, status }: AgentSession): LocalAcpSession {
  return { sessionId, roomId, provider, label, status };
}

function isAcpProviders(value: unknown): value is { providers: LocalAcpProvider[] } {
  return only(value, "providers") && Array.isArray(value.providers) && value.providers.length <= 64 &&
    value.providers.every((provider: unknown) => only(provider, "providerId", "executable", "args", "installHint") &&
      typeof provider.providerId === "string" && ACP_PROVIDER.test(provider.providerId)) &&
    new Set(value.providers.map((provider: LocalAcpProvider) => provider.providerId)).size === value.providers.length;
}

function isAcpActivePrompt(value: unknown): value is { activePrompt: LocalAcpActivePrompt | null } {
  return only(value, "activePrompt") && (value.activePrompt === null ||
    (only(value.activePrompt, "promptRunId", "cancelRequested", "clientRequestId") &&
      acpUuid(value.activePrompt.promptRunId) && typeof value.activePrompt.cancelRequested === "boolean" &&
      (value.activePrompt.clientRequestId === null || acpUuid(value.activePrompt.clientRequestId))));
}

function isAcpCancellation(value: unknown): value is LocalAcpCancellation {
  return only(value, "promptRunId", "cancelRequested", "verifiedCancelled") &&
    acpUuid(value.promptRunId) && value.cancelRequested === true && value.verifiedCancelled === false;
}

type WireAcpPrompt = Omit<LocalAcpPromptResult, "session"> & { session: AgentSession };

function isAcpPrompt(value: unknown): value is WireAcpPrompt {
  return only(value, "session", "response", "stopReason", "promptRunId", "cancelRequested", "acpSessionId", "simulated") &&
    value.simulated === false && isSession(value.session) && value.session.status === "ready" &&
    typeof value.response === "string" && value.response.length <= 100_000 &&
    boundedText(value.stopReason, 256) && acpUuid(value.promptRunId) && typeof value.cancelRequested === "boolean";
}

type WireAcpEvent = Omit<LocalAcpEvent, "kind"> & { update: Record<string, unknown> };

function isAcpEvents(value: unknown): value is { events: WireAcpEvent[] } {
  return only(value, "events") && Array.isArray(value.events) && value.events.length <= 200 &&
    value.events.every((event: unknown) => only(event, "sequence", "occurredAt", "update") &&
      integer(event.sequence, 1) && boundedText(event.occurredAt, 64) && record(event.update));
}

type WireAcpPermission = Omit<LocalAcpPermission, "tool"> & { toolCall: LocalAcpPermission["tool"] };

function isAcpPermissions(value: unknown): value is { requests: WireAcpPermission[] } {
  return only(value, "requests") && Array.isArray(value.requests) && value.requests.length <= 200 &&
    value.requests.every((permission: unknown) =>
      only(permission, "permissionId", "sessionId", "createdAt", "toolCall", "options") && acpUuid(permission.permissionId) &&
      strings(permission, "sessionId", "createdAt") &&
      only(permission.toolCall, "toolCallId", "title", "name", "kind", "status", "rawInput", "locations") &&
      typeof permission.toolCall.title === "string" && permission.toolCall.title.length <= 500 &&
      typeof permission.toolCall.name === "string" && permission.toolCall.name.length <= 128 &&
      typeof permission.toolCall.kind === "string" && permission.toolCall.kind.length <= 64 &&
      Array.isArray(permission.options) && permission.options.length > 0 && permission.options.length <= 128 &&
      permission.options.every((option: unknown) => only(option, "optionId", "name", "kind") &&
        typeof option.optionId === "string" && option.optionId.length <= 128 &&
        typeof option.name === "string" && option.name.length <= 200 && choices(option.kind, ["allow_once", "reject_once"]))
    );
}

const SERVER_STATES = ["connecting", "connected", "failed", "stopped"];
const MAX_MCP_ARGUMENT_BYTES = 64_000;
const MAX_MCP_RESULT_BYTES = 128_000;

function isMcpServerList(value: unknown): value is { servers: LocalMcpServer[] } {
  return only(value, "servers") && Array.isArray(value.servers) && value.servers.length <= 12 &&
    value.servers.every((server: unknown) =>
      only(server, "serverId", "roomId", "name", "state", "protocolVersion", "toolCount", "createdAt",
        "command", "args", "workingDirectory", "envKeys", "serverInfo") &&
      strings(server, "serverId", "roomId", "name", "createdAt") &&
      typeof server.serverId === "string" && MCP_SERVER.test(server.serverId) &&
      choices(server.state, SERVER_STATES) && integer(server.toolCount, 0, 200) &&
      (server.protocolVersion === undefined || typeof server.protocolVersion === "string")
    );
}

function mcpToolName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 &&
    value === value.trim() && value !== "." && value !== ".." && !/[\u0000-\u001f\u007f]/.test(value);
}

type WireMcpCatalog = Omit<LocalMcpCatalog, "toolNames"> & { tools: { name: string }[] };

function isMcpCatalog(value: unknown): value is WireMcpCatalog {
  return only(value, "tools", "catalogRevision", "executionRequiresGrant") && integer(value.catalogRevision) &&
    value.executionRequiresGrant === true && Array.isArray(value.tools) && value.tools.length <= 200 &&
    value.tools.every((tool: unknown) => only(tool, "name", "description", "inputSchema") &&
      mcpToolName(tool.name) && record(tool.inputSchema) &&
      (tool.description === undefined || typeof tool.description === "string")) &&
    new Set(value.tools.map((tool: { name: string }) => tool.name)).size === value.tools.length;
}

// Bound recursion and work before serializing. Validate plain JSON so a class
// instance, accessor or custom serializer cannot change the checked arguments.
function isBoundedMcpObject(value: unknown, maximumBytes: number): value is LocalMcpObject {
  let nodes = 0;
  let textBytes = 0;
  function json(item: unknown, depth: number): boolean {
    if (++nodes > 16_384 || depth > 32) return false;
    if (item === null || typeof item === "boolean") return true;
    if (typeof item === "string") {
      textBytes += Buffer.byteLength(item);
      return textBytes <= maximumBytes;
    }
    if (typeof item === "number") return Number.isFinite(item);
    if (!item || typeof item !== "object") return false;
    const array = Array.isArray(item);
    const prototype = Object.getPrototypeOf(item);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false;
    if (Object.hasOwn(item, "toJSON")) return false;
    const entries = Object.keys(item);
    if (entries.length > 16_384 || (array && (item.length !== entries.length || entries.some((key, i) => key !== String(i))))) {
      return false;
    }
    return entries.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      textBytes += Buffer.byteLength(key);
      return textBytes <= maximumBytes && descriptor !== undefined && Object.hasOwn(descriptor, "value") && json(descriptor.value, depth + 1);
    });
  }
  return record(value) && json(value, 0) && Buffer.byteLength(JSON.stringify(value)) <= maximumBytes;
}

type WireMcpResult = {
  verified: false;
  action: {
    actionId: string; roomId: string; requestedByUserId: string; principalId: string;
    resourceId: string; idempotencyKey: string; status: "unverified" | "failed";
  };
  result: { content: LocalMcpObject[]; structuredContent?: LocalMcpObject };
};

function isMcpResult(value: unknown): value is WireMcpResult {
  if (!only(value, "action", "result", "verified") || value.verified !== false) return false;
  const { action, result } = value;
  return only(action, "actionId", "roomId", "requestedByUserId", "principalType", "principalId", "resourceType",
      "resourceId", "operation", "idempotencyKey", "status", "createdAt", "updatedAt", "evidenceRef", "errorCode") &&
    strings(action, "actionId", "roomId", "requestedByUserId", "principalId", "resourceId", "idempotencyKey", "createdAt", "updatedAt") &&
    action.principalType === "session" && action.resourceType === "mcp_tool" && action.operation === "call" &&
    action.evidenceRef === null && isBoundedMcpObject(result, MAX_MCP_RESULT_BYTES) &&
    Array.isArray(result.content) && result.content.every((entry) => record(entry) && typeof entry.type === "string") &&
    (result.structuredContent === undefined || record(result.structuredContent)) &&
    ((action.status === "unverified" && action.errorCode === null && (result.isError === undefined || result.isError === false)) ||
      (action.status === "failed" && action.errorCode === "mcp_tool_error" && result.isError === true));
}

function mcpServerPath(roomId: string, serverId?: string): string {
  const path = `/api/rooms/${localId(roomId)}/mcp/servers`;
  if (serverId === undefined) return path;
  if (typeof serverId !== "string" || !MCP_SERVER.test(serverId)) throw new LocalRoomClientError("input");
  return `${path}/${localId(serverId)}`;
}

async function readJson(reply: IncomingMessage): Promise<unknown> {
  const status = reply.statusCode ?? 0;
  if (status >= 300 && status < 400) throw new LocalRoomClientError("redirect", status);
  if (status < 200 || status >= 300) throw new LocalRoomClientError("http", status);
  if (!/^application\/json(?:\s*;|$)/i.test(reply.headers["content-type"] ?? "")) {
    throw new LocalRoomClientError("response");
  }
  if (Number(reply.headers["content-length"]) > MAX_RESPONSE_BYTES) {
    throw new LocalRoomClientError("response_size");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of reply) {
    size += chunk.length;
    if (size > MAX_RESPONSE_BYTES) throw new LocalRoomClientError("response_size");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size))) as unknown;
  } catch {
    throw new LocalRoomClientError("response");
  }
}

/** Direct Node.js HTTP client for an explicitly configured numeric loopback listener. */
export class LocalRoomClient {
  readonly #origin: string;
  readonly #headers: Record<string, string>;
  readonly #timeoutMs: number;

  constructor({ baseUrl, auth, timeoutMs = 5_000 }: LocalRoomClientOptions) {
    if (typeof baseUrl !== "string" || !/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?\/?$/.test(baseUrl) ||
        !integer(timeoutMs, 1, 30_000)) {
      throw new LocalRoomClientError("input");
    }
    try { this.#origin = new URL(baseUrl).origin; } catch { throw new LocalRoomClientError("input"); }
    this.#timeoutMs = timeoutMs;
    this.#headers = { accept: "application/json" };
    if (auth?.mode === "bearer" && typeof auth.token === "string" && /^[A-Za-z0-9_-]{43}$/.test(auth.token)) {
      this.#headers.authorization = `Bearer ${auth.token}`;
    } else if (auth?.mode === "development" && typeof auth.actorId === "string" &&
        auth.actorId.trim() && /^[ -~]{1,128}$/.test(auth.actorId)) {
      this.#headers["x-actor-user-id"] = auth.actorId.trim();
    } else {
      throw new LocalRoomClientError("input");
    }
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
    const { declarations = [], resources, expectedCatalogRevision } = input;
    if (typeof serverId !== "string" || !MCP_SERVER.test(serverId) ||
        !Array.isArray(declarations) || declarations.length > 200 ||
        (resources !== undefined && !identifiers(resources, 64, RESOURCE)) ||
        (expectedCatalogRevision !== undefined && !integer(expectedCatalogRevision))) {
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
        (expectedCatalogRevision === undefined || value.catalogRevision === expectedCatalogRevision),
      { declarations: entries, resources, expectedCatalogRevision });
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

  async listMcpServers(roomId: string): Promise<LocalMcpServer[]> {
    localId(roomId);
    const value = await this.#call(mcpServerPath(roomId.trim()),
      (reply): reply is { servers: LocalMcpServer[] } => isMcpServerList(reply) &&
        reply.servers.every((server) => server.roomId === roomId.trim()) &&
        new Set(reply.servers.map((server) => server.serverId)).size === reply.servers.length);
    return value.servers.map(({ serverId, roomId, name, state, protocolVersion, toolCount, createdAt }) => ({
      serverId, roomId, name, state, ...(protocolVersion === undefined ? {} : { protocolVersion }), toolCount, createdAt,
    }));
  }

  async readMcpCatalog(roomId: string, serverId: string): Promise<LocalMcpCatalog> {
    localId(roomId);
    if (serverId === undefined) throw new LocalRoomClientError("input");
    const { tools, catalogRevision, executionRequiresGrant } = await this.#call(
      `${mcpServerPath(roomId.trim(), serverId)}/tools`, isMcpCatalog);
    return { catalogRevision, executionRequiresGrant, toolNames: tools.map((tool) => tool.name) };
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

  #matchesDevelopmentActor(ownerUserId: string): boolean {
    return this.#headers["x-actor-user-id"] === undefined || this.#headers["x-actor-user-id"] === ownerUserId;
  }

  async #call<T>(path: string, guard: (value: unknown) => value is T, input?: object, method = input === undefined ? "GET" : "POST", timeoutMs = this.#timeoutMs): Promise<T> {
    const body = input === undefined ? undefined : JSON.stringify(input);
    if (body !== undefined && Buffer.byteLength(body) > 256 * 1024) throw new LocalRoomClientError("input");
    const headers = body === undefined ? this.#headers : {
      ...this.#headers, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)),
    };
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const value = await new Promise<unknown>((resolve, reject) => {
        const outgoing = request(new URL(path, this.#origin), {
          agent: false, method, headers, signal,
        }, (reply) => {
          readJson(reply).then(resolve, (error: unknown) => {
            reply.destroy();
            reject(error);
          });
        });
        outgoing.once("error", reject);
        outgoing.end(body);
      });
      const bearer = this.#headers.authorization?.slice("Bearer ".length);
      if ((bearer !== undefined && JSON.stringify(value).includes(bearer)) || !guard(value)) {
        throw new LocalRoomClientError("response");
      }
      return value;
    } catch (error) {
      if (error instanceof LocalRoomClientError) throw error;
      throw new LocalRoomClientError(signal.aborted ? "timeout" : "transport");
    }
  }
}
