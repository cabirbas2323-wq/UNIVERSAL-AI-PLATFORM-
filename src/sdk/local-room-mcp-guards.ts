import { LocalRoomClientError } from "./local-room-errors.js";
import type { LocalMcpServer, LocalMcpCatalog, LocalMcpObject } from "./local-room-types.js";
import { MCP_SERVER, only, strings, choices, integer, record, localId } from "./local-room-validation.js";

const SERVER_STATES = ["connecting", "connected", "failed", "stopped"];
export const MAX_MCP_ARGUMENT_BYTES = 64_000;
const MAX_MCP_RESULT_BYTES = 128_000;

export function isMcpServerList(value: unknown): value is { servers: LocalMcpServer[] } {
  return only(value, "servers") && Array.isArray(value.servers) && value.servers.length <= 12 &&
    value.servers.every((server: unknown) =>
      only(server, "serverId", "roomId", "name", "state", "protocolVersion", "toolCount", "catalogStale", "createdAt",
        "command", "args", "workingDirectory", "envKeys", "serverInfo") &&
      strings(server, "serverId", "roomId", "name", "createdAt") &&
      typeof server.serverId === "string" && MCP_SERVER.test(server.serverId) &&
      choices(server.state, SERVER_STATES) && integer(server.toolCount, 0, 200) &&
      (server.protocolVersion === undefined || typeof server.protocolVersion === "string") &&
      (server.catalogStale === undefined || server.catalogStale === true)
    );
}

export function mcpToolName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 &&
    value === value.trim() && value !== "." && value !== ".." && !/[\u0000-\u001f\u007f]/.test(value);
}

type WireMcpCatalog = Omit<LocalMcpCatalog, "toolNames"> & { tools: { name: string }[] };

export function isMcpCatalog(value: unknown): value is WireMcpCatalog {
  return only(value, "tools", "catalogRevision", "executionRequiresGrant") && integer(value.catalogRevision) &&
    value.executionRequiresGrant === true && Array.isArray(value.tools) && value.tools.length <= 200 &&
    value.tools.every((tool: unknown) => only(tool, "name", "description", "inputSchema") &&
      mcpToolName(tool.name) && record(tool.inputSchema) &&
      (tool.description === undefined || typeof tool.description === "string")) &&
    new Set(value.tools.map((tool: { name: string }) => tool.name)).size === value.tools.length;
}

// Bound recursion and work before serializing. Validate plain JSON so a class
// instance, accessor or custom serializer cannot change the checked arguments.
export function isBoundedMcpObject(value: unknown, maximumBytes: number): value is LocalMcpObject {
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

export type WireMcpResult = {
  verified: false;
  action: {
    actionId: string; roomId: string; requestedByUserId: string; principalId: string;
    resourceId: string; idempotencyKey: string; status: "unverified" | "failed";
  };
  result: { content: LocalMcpObject[]; structuredContent?: LocalMcpObject };
};

export function isMcpResult(value: unknown): value is WireMcpResult {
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

export function mcpServerPath(roomId: string, serverId?: string): string {
  const path = `/api/rooms/${localId(roomId)}/mcp/servers`;
  if (serverId === undefined) return path;
  if (typeof serverId !== "string" || !MCP_SERVER.test(serverId)) throw new LocalRoomClientError("input");
  return `${path}/${localId(serverId)}`;
}
