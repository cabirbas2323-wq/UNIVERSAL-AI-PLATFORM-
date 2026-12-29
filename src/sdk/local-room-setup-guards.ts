import type { AgentSession, Room, RoomRole, Workspace, WorkspaceRole } from "../platform/models.js";
import type { LocalRoomSessionSummary } from "./local-room-types.js";
import { ACP_PROVIDER } from "./local-room-acp-guards.js";
import { isSession } from "./local-room-projections.js";
import { boundedText, choices, localId, only } from "./local-room-validation.js";

export const MAX_SETUP_RECORDS = 1000;
export const SETUP_ROLES = ["owner", "editor", "viewer"] as const;

export function setupText(value: unknown, max: number): value is string {
  return boundedText(value, max) && !/[\u0000-\u001f\u007f]/.test(value);
}

function validId(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() !== value) return false;
  try { localId(value); return true; } catch { return false; }
}

function timestamp(value: unknown): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}
function canonicalText(value: unknown, max: number): value is string {
  return setupText(value,max) && value === value.trim();
}

function ownedRecord(value: Record<string, unknown>): boolean {
  return canonicalText(value.name, 120) && canonicalText(value.ownerUserId, 128) && timestamp(value.createdAt);
}

export function isWorkspace(value: unknown): value is Workspace {
  return only(value, "workspaceId", "name", "ownerUserId", "createdAt") &&
    validId(value.workspaceId) && ownedRecord(value);
}

export function isRoom(value: unknown): value is Room {
  return only(value, "roomId", "workspaceId", "name", "ownerUserId", "templateId", "createdAt") &&
    validId(value.roomId) && validId(value.workspaceId) && ownedRecord(value) &&
    (value.templateId === null || setupText(value.templateId, 128));
}

export function isSetupSession(value: unknown): value is AgentSession {
  return isSession(value) && validId(value.sessionId) && validId(value.roomId) &&
    canonicalText(value.ownerUserId, 128) && canonicalText(value.label, 120) && ACP_PROVIDER.test(value.provider) &&
    timestamp(value.createdAt) && timestamp(value.updatedAt);
}

export type ListedWorkspace = Workspace & { selfRole: WorkspaceRole };
export type ListedRoom = Room & { selfRole: RoomRole };
export type ListedSetupSession = AgentSession & { canResume: boolean };

export function isListedWorkspace(value: unknown): value is ListedWorkspace {
  if (!only(value, "workspaceId", "name", "ownerUserId", "createdAt", "selfRole")) return false;
  const { selfRole, ...workspace } = value;
  return choices(selfRole, SETUP_ROLES) && isWorkspace(workspace);
}

export function isListedRoom(value: unknown): value is ListedRoom {
  if (!only(value, "roomId", "workspaceId", "name", "ownerUserId", "templateId", "createdAt", "selfRole")) return false;
  const { selfRole, ...room } = value;
  return choices(selfRole, SETUP_ROLES) && isRoom(room);
}

export function isListedSetupSession(value: unknown): value is ListedSetupSession {
  if (!only(value, "sessionId", "roomId", "ownerUserId", "provider", "label", "status",
    "messagingEnabled", "createdAt", "updatedAt", "canResume")) return false;
  const { canResume, ...session } = value;
  return typeof canResume === "boolean" && isSetupSession(session);
}

export function setupList<T>(items: unknown, guard: (value: unknown) => value is T, id: (value: T) => string): items is T[] {
  return Array.isArray(items) && items.length <= MAX_SETUP_RECORDS && items.every(guard) &&
    new Set(items.map(id)).size === items.length;
}


export function isSessionSummary(value: unknown): value is LocalRoomSessionSummary {
  return only(value, "sessionId", "roomId", "provider", "status", "ownedBySelf", "label") &&
    validId(value.sessionId) && validId(value.roomId) &&
    typeof value.provider === "string" && ACP_PROVIDER.test(value.provider) &&
    choices(value.status, ["created", "connecting", "ready", "busy", "failed", "stopped"]) &&
    typeof value.ownedBySelf === "boolean" &&
    (value.ownedBySelf ? canonicalText(value.label,120) : !Object.hasOwn(value,"label"));
}
