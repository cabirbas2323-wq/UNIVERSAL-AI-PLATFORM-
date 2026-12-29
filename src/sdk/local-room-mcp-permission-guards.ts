import {
  isMcpPermissionScope, isMcpPermissionTimestamp, MAX_MCP_PERMISSION_LIST, mcpPermissionId,
  type McpPermissionList, type McpPermissionReceipt, type McpPermissionRevocation, type McpPermissionScope,
  type McpPermissionSummary,
} from "../platform/mcp-permission-contract.js";
import { LocalRoomClientError } from "./local-room-errors.js";
import { integer, localId, only } from "./local-room-validation.js";
import { mcpServerPath } from "./local-room-mcp-guards.js";

export function permissionPath(scope: McpPermissionScope): string {
  if (!isMcpPermissionScope(scope)) throw new LocalRoomClientError("input");
  let tool: string;
  try { tool = encodeURIComponent(scope.toolName); } catch { throw new LocalRoomClientError("input"); }
  return `${mcpServerPath(scope.roomId, scope.serverId)}/tools/${tool}/session-permissions/${localId(scope.sessionId)}`;
}

function matchedScope(value: unknown, scope: McpPermissionScope): boolean {
  return isMcpPermissionScope(value) && value.roomId === scope.roomId && value.serverId === scope.serverId &&
    value.toolName === scope.toolName && value.sessionId === scope.sessionId;
}

function isSummary(value: unknown): value is McpPermissionSummary {
  return only(value, "grantId", "effect", "expiresAt", "revokedAt") && mcpPermissionId(value.grantId) &&
    (value.effect === "allow" || value.effect === "deny") &&
    (value.expiresAt === null || isMcpPermissionTimestamp(value.expiresAt)) &&
    (value.revokedAt === null || isMcpPermissionTimestamp(value.revokedAt));
}

export function isPermissionList(value: unknown, scope: McpPermissionScope): value is McpPermissionList {
  return only(value, "scope", "operation", "grants", "truncated") && matchedScope(value.scope, scope) &&
    value.operation === "call" && typeof value.truncated === "boolean" &&
    Array.isArray(value.grants) && value.grants.length <= MAX_MCP_PERMISSION_LIST &&
    (!value.truncated || value.grants.length === MAX_MCP_PERMISSION_LIST) && value.grants.every(isSummary) &&
    new Set(value.grants.map((grant: McpPermissionSummary) => grant.grantId)).size === value.grants.length;
}

export function isPermissionReceipt(value: unknown, scope: McpPermissionScope): value is McpPermissionReceipt {
  return only(value, "scope", "operation", "grant", "catalogRevision") && matchedScope(value.scope, scope) &&
    value.operation === "call" && integer(value.catalogRevision) && isSummary(value.grant) && value.grant.revokedAt === null;
}

export function isPermissionRevocation(value: unknown, scope: McpPermissionScope, grantId: string): value is McpPermissionRevocation {
  return only(value, "scope", "operation", "grantId", "revoked") && matchedScope(value.scope, scope) &&
    value.operation === "call" && value.grantId === grantId && typeof value.revoked === "boolean";
}
