import type { AgentSession } from "../platform/models.js";
import type { RoomTemplate } from "../platform/room-templates.js";
import type { RoomRecommendations } from "../platform/room-recommendations.js";
import type { RoomInstantiation, RoomOverviewPage, SessionMove, HandoffTask, HandoffPage, LocalRoomAudit, LocalAuditActionObservation, LocalAuditCategory, McpRoomRecommendations } from "./local-room-types.js";
import { TOOL_ID, CAPABILITY, RESOURCE, MCP_EVIDENCE_ID, HANDOFF_STATES, record, only, strings, texts, integer, choices, nullableText, identifiers } from "./local-room-validation.js";

export const DECISION_STATES = { accept: "accepted", decline: "declined", withdraw: "withdrawn", complete: "completed" } as const;
const SESSION_STATUSES = ["created", "connecting", "ready", "busy", "failed", "stopped"];
const ROOM_ROLES = ["owner", "editor", "viewer"];

export function isCatalog(value: unknown): value is { templates: RoomTemplate[] } {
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

export function isInstantiation(value: unknown): value is RoomInstantiation {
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

export function isOverview(value: unknown): value is RoomOverviewPage {
  return only(value, "workspaceId", "source", "rooms", "nextOffset") && strings(value, "workspaceId") && value.source === "local-platform-registry" &&
    (value.nextOffset === null || integer(value.nextOffset, 1)) &&
    Array.isArray(value.rooms) && value.rooms.length <= 20 && value.rooms.every((room: unknown) =>
      only(room, "roomId", "name", "selfRole", "templateId", "templateInCatalog", "taskCount", "completedTaskCount", "sessionCount", "sessions", "sessionsTruncated") &&
      strings(room, "roomId", "name") && choices(room.selfRole, ROOM_ROLES) &&
      nullableText(room.templateId) && (room.templateInCatalog === null || typeof room.templateInCatalog === "boolean") &&
      integer(room.taskCount,0,100) && integer(room.completedTaskCount,0,room.taskCount) &&
      integer(room.sessionCount) && typeof room.sessionsTruncated === "boolean" &&
      Array.isArray(room.sessions) && room.sessions.length <= 10 && room.sessions.every((session: unknown) =>
        only(session, "sessionId", "provider", "status") && strings(session, "sessionId", "provider") && choices(session.status, SESSION_STATUSES)
      )
    );
}

export function isSession(value: unknown): value is AgentSession {
  return only(value, "sessionId", "roomId", "ownerUserId", "provider", "label", "createdAt", "updatedAt", "status", "messagingEnabled") &&
    strings(value, "sessionId", "roomId", "ownerUserId", "provider", "label", "createdAt", "updatedAt") &&
    choices(value.status, SESSION_STATUSES) && typeof value.messagingEnabled === "boolean";
}
export function isMove(value: unknown): value is SessionMove {
  return only(value, "sourceSession", "session") && isSession(value.sourceSession) && isSession(value.session) &&
    value.sourceSession.status === "stopped" && value.session.status === "created" &&
    !value.sourceSession.messagingEnabled && !value.session.messagingEnabled;
}
export function isTask(task: unknown): task is HandoffTask {
  const uuid = (value: unknown) => typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  const execution = task !== null && typeof task === "object" && "execution" in task
    ? (task as Record<string, unknown>).execution : undefined;
  const validExecution = execution === undefined || (only(execution, "clientRequestId", "status", "promptRunId", "cancelRequested", "stopReason", "resultTruncated") &&
    uuid(execution.clientRequestId) && choices(execution.status, ["running", "completed", "cancelled", "unverified"]) &&
    (execution.promptRunId === undefined || uuid(execution.promptRunId)) &&
    (execution.cancelRequested === undefined || typeof execution.cancelRequested === "boolean") &&
    (execution.resultTruncated === undefined || execution.resultTruncated === true) &&
    (execution.stopReason === undefined || (typeof execution.stopReason === "string" && execution.stopReason.length > 0 && execution.stopReason.length <= 256)));
  return only(task, "taskId", "roomId", "senderSessionId", "recipientSessionId", "body", "result", "state", "expiresAt", "execution") &&
    strings(task, "taskId", "roomId", "senderSessionId", "recipientSessionId", "body") &&
    task.senderSessionId !== task.recipientSessionId &&
    choices(task.state, HANDOFF_STATES) && integer(task.expiresAt) &&
    validExecution &&
    (task.state === "completed" ? typeof task.result === "string" : task.result === undefined) &&
    (execution === undefined ||
      (execution.status === "running" && task.state === "accepted" && typeof execution.promptRunId === "string") ||
      (execution.status === "completed" && task.state === "completed" && typeof execution.promptRunId === "string" && typeof execution.stopReason === "string") ||
      (execution.status === "cancelled" && task.state === "cancelled" && typeof execution.promptRunId === "string" && execution.stopReason === "cancelled") ||
      (execution.status === "unverified" && task.state === "unverified"));
}
export function isHandoffPage(value: unknown): value is HandoffPage {
  return only(value, "tasks", "nextOffset") && (value.nextOffset === null || integer(value.nextOffset, 1, 256)) &&
    Array.isArray(value.tasks) && value.tasks.length <= 50 && value.tasks.every(isTask);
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

export function isMetadataRecommendation(value: unknown): value is RoomRecommendations {
  return only(value, ...RECOMMENDATION_KEYS, "unmatchedDeclaredCapabilities") && value.source === "caller-declared-metadata" &&
    identifiers(value.unmatchedDeclaredCapabilities, 4096, CAPABILITY) && recommendationBase(value, TOOL_ID);
}
export function isMcpRecommendation(value: unknown): value is McpRoomRecommendations {
  return only(value, ...RECOMMENDATION_KEYS, "rulesetVersion", "catalogRevision", "candidates", "permissionReview",
    "unclassifiedToolCount", "unknownDeclaredCapabilities") && value.source === "mcp-tools-list-metadata" && (value.rulesetVersion === 1 || value.rulesetVersion === 2) &&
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

const AUDIT_ACTION_STATES = {
  "action.started": "running", "action.denied": "denied", "action.succeeded": "succeeded",
  "action.failed": "failed", "action.unverified": "unverified", "action.cancelled": "cancelled",
} as const;
const AUDIT_OTHER_CATEGORIES = ["permission.granted", "permission.revoked", "action.authorized", "room.member_removed"] as const;

export interface WireAuditEvent {
  eventId: string;
  roomId: string;
  eventType: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export function isAuditWindow(value: unknown): value is { events: WireAuditEvent[] } {
  return only(value, "events") && Array.isArray(value.events) && value.events.length <= 100 &&
    value.events.every((event: unknown) => only(event, "eventId", "roomId", "eventType", "actorUserId", "details", "createdAt") &&
      typeof event.eventId === "string" && /^audit_[0-9a-f]{32}$/.test(event.eventId) &&
      strings(event, "roomId", "actorUserId", "eventType") && record(event.details) &&
      typeof event.createdAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(event.createdAt)) &&
    new Set(value.events.map((event: WireAuditEvent) => event.eventId)).size === value.events.length;
}

export function summarizeAudit(roomId: string, window: WireAuditEvent[]): LocalRoomAudit {
  const observed = new Map<string, LocalAuditActionObservation>();
  const events = window.map(({ eventId, eventType, details, createdAt }) => {
    let category: LocalAuditCategory = "other";
    let actionId: string | undefined;
    if (Object.hasOwn(AUDIT_ACTION_STATES, eventType)) {
      category = eventType as keyof typeof AUDIT_ACTION_STATES;
      const status = AUDIT_ACTION_STATES[category];
      if (typeof details.action_id === "string" && /^action_[0-9a-f]{32}$/.test(details.action_id) &&
          details.status === status) {
        actionId = details.action_id;
        observed.set(actionId, { actionId, status, observedAt: createdAt });
      }
    } else if (choices(eventType, AUDIT_OTHER_CATEGORIES)) {
      category = eventType as (typeof AUDIT_OTHER_CATEGORIES)[number];
    }
    return { eventId, category, occurredAt: createdAt, ...(actionId === undefined ? {} : { actionId }) };
  });
  return { roomId, source: "room-audit-window", events, observedActions: [...observed.values()] };
}
