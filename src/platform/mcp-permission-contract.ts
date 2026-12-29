export const MAX_MCP_PERMISSION_MS = 24 * 60 * 60 * 1000;
export const MAX_MCP_PERMISSION_LIST = 100;

export interface McpPermissionScope {
  roomId: string;
  serverId: string;
  toolName: string;
  sessionId: string;
}

export interface McpPermissionSummary {
  grantId: string;
  effect: "allow" | "deny";
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface McpPermissionChoice {
  effect: "allow" | "deny";
  expiresAt: string;
  expectedCatalogRevision: number;
}

export interface McpPermissionList {
  scope: McpPermissionScope;
  operation: "call";
  grants: McpPermissionSummary[];
  truncated: boolean;
}

export interface McpPermissionReceipt {
  scope: McpPermissionScope;
  operation: "call";
  grant: McpPermissionSummary;
  catalogRevision: number;
}

export interface McpPermissionRevocation {
  scope: McpPermissionScope;
  operation: "call";
  grantId: string;
  revoked: boolean;
}

export function mcpPermissionId(value: unknown): value is string {
  return typeof value === "string" && /^grant_[a-f0-9]{32}$/.test(value);
}

function scopeId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && Buffer.byteLength(value) <= 128 &&
    value === value.trim() && value !== "." && value !== ".." && !/[*/\\\u0000-\u001f\u007f]/u.test(value);
}

export function isMcpPermissionScope(value: unknown): value is McpPermissionScope {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 4) return false;
  const { roomId, serverId, toolName, sessionId } = value as Partial<McpPermissionScope>;
  return scopeId(roomId) && scopeId(sessionId) &&
    typeof serverId === "string" && /^mcp_[a-f0-9]{32}$/.test(serverId) &&
    typeof toolName === "string" && toolName.length > 0 && toolName.length <= 128 &&
    toolName === toolName.trim() && toolName !== "." && toolName !== ".." &&
    !/[*\u0000-\u001f\u007f]/u.test(toolName);
}

export function isMcpPermissionTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

export function isMcpPermissionChoice(value: unknown, now = Date.now()): value is McpPermissionChoice {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 3) return false;
  const { effect, expiresAt, expectedCatalogRevision } = value as Partial<McpPermissionChoice>;
  if ((effect !== "allow" && effect !== "deny") || !isMcpPermissionTimestamp(expiresAt) ||
      typeof expectedCatalogRevision !== "number" || !Number.isSafeInteger(expectedCatalogRevision) ||
      expectedCatalogRevision < 0) return false;
  const duration = Date.parse(expiresAt) - now;
  return duration > 0 && duration <= MAX_MCP_PERMISSION_MS;
}
