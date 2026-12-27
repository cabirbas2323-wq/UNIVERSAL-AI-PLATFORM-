/** Registration helper for the existing authenticated, loopback-only API. */
import type { Express, Request, Response } from "express";
import type { McpToolDefinition } from "../adapters/mcp-stdio.js";
import { classifyMcpToolCatalog, type McpCapabilityDeclaration } from "./mcp-room-classification.js";
import { recommendRoomTemplates } from "./room-recommendations.js";
import { AccessDeniedError, PlatformError, RoomRole, ValidationError } from "./models.js";

export interface McpRoomRecommendationDependencies {
  /** Existing application authentication gate; must throw on rejected identity. */
  readonly actorFrom: (request: Request) => string;
  /** Existing same-room membership check, synchronously returns an allowed role. */
  readonly requireRoomRole: (roomId: string, actor: string, allowed: ReadonlySet<RoomRole>) => RoomRole;
  /** Existing manager's checked listTools: room membership + registered room/server lookup. */
  readonly listTools: (roomId: string, serverId: string, actor: string) => Promise<McpToolDefinition[]>;
}

const SERVER_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const CAPABILITY = /^[a-z][a-z0-9-]{0,30}(?:\.[a-z][a-z0-9-]{0,30}){1,3}$/;
const RESOURCE = /^[a-z][a-z0-9-]{0,63}$/;
const ALL_ROOM_ROLES = new Set([RoomRole.OWNER, RoomRole.EDITOR, RoomRole.VIEWER]);

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new ValidationError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}
function onlyKeys(input: Record<string, unknown>, allowed: readonly string[], label: string): void {
  if (Object.keys(input).some(key => !allowed.includes(key))) {
    throw new ValidationError(`${label} contains unsupported fields`);
  }
}
function list(value:unknown, max:number, pattern:RegExp, label:string): string[] {
  if (!Array.isArray(value) || value.length > max ||
      value.some(item => typeof item !== "string" || !pattern.test(item))) {
    throw new ValidationError(`${label} must contain at most ${max} valid identifiers`);
  }
  return [...new Set(value as string[])].sort();
}
function parseBody(raw: unknown): {
  declarations: readonly McpCapabilityDeclaration[];
  resources: readonly string[];
} {
  // An empty POST is allowed; no caller-supplied catalog, server or room IDs,
  // actor identity, execution argument, permission or arbitrary fields.
  const body = record(raw === undefined ? {} : raw, "recommendation body");
  onlyKeys(body, ["declarations", "resources"], "recommendation body");
  const rawDeclarations = body.declarations === undefined ? [] : body.declarations;
  if (!Array.isArray(rawDeclarations) || rawDeclarations.length > 200) {
    throw new ValidationError("declarations must contain at most 200 entries");
  }
  const names = new Set<string>();
  const declarations: McpCapabilityDeclaration[] = rawDeclarations.map(item => {
    const declaration = record(item, "capability declaration");
    onlyKeys(declaration, ["toolName", "capabilities"], "capability declaration");
    const name = declaration.toolName;
    if (typeof name !== "string" || !name || name.length > 128 ||
        name.trim() !== name || /[\u0000-\u001f\u007f]/u.test(name) || names.has(name)) {
      throw new ValidationError("tool declaration must contain a unique valid tool name");
    }
    names.add(name);
    return { toolName: name, capabilities: list(declaration.capabilities, 32, CAPABILITY, "capabilities") };
  });
  const resources = list(body.resources === undefined ? [] : body.resources, 64, RESOURCE, "resources");
  return { declarations, resources };
}

export function registerMcpRoomRecommendationApi(
  app: Pick<Express, "post">,
  deps: McpRoomRecommendationDependencies
): void {
  if (!deps || typeof deps.actorFrom !== "function" || typeof deps.requireRoomRole !== "function" ||
      typeof deps.listTools !== "function") {
    throw new TypeError("authenticated MCP room recommendation dependencies are required");
  }

  function authorize(roomId:string, actor:string): void {
    // Require the actual synchronous role; a miswired no-op/async function
    // cannot accidentally authorize this endpoint.
    const role = deps.requireRoomRole(roomId, actor, new Set(ALL_ROOM_ROLES));
    if (!ALL_ROOM_ROLES.has(role)) throw new AccessDeniedError("room membership required");
  }

  app.post("/api/rooms/:roomId/mcp/servers/:serverId/room-template-recommendations",
    async (req: Request, res: Response) => {
      const actor = deps.actorFrom(req);
      if (typeof actor !== "string" || !actor.trim() || actor.length > 128) {
        throw new PlatformError("explicit authenticated actor is required", 401);
      }
      const roomId = req.params.roomId;
      const serverId = req.params.serverId;
      if (typeof roomId !== "string" || !roomId || roomId.length > 128 || roomId.trim() !== roomId ||
          /[\u0000-\u001f\u007f]/u.test(roomId) || typeof serverId !== "string" || !SERVER_ID.test(serverId)) {
        throw new ValidationError("invalid room or registered MCP server identifier");
      }
      authorize(roomId, actor);
      const input = parseBody(req.body);
      let tools: McpToolDefinition[];
      try {
        // Existing registered server lookup must use these exact route IDs
        // and authenticated actor, not a caller's supplied catalog.
        tools = await deps.listTools(roomId, serverId, actor);
      } catch (error) {
        // Avoid exposing underlying server errors/descriptions in this API.
        const status = error instanceof PlatformError && [403,404,503].includes(error.statusCode) ? error.statusCode : 502;
        throw new PlatformError("registered MCP catalog unavailable", status);
      }
      // Recheck membership after the async catalog read before exposing
      // candidate evidence; no stale authorization is reused.
      authorize(roomId, actor);
      try {
        classifyMcpToolCatalog({ serverId, tools }); // validate trusted route/catalog shape
      } catch {
        throw new PlatformError("registered MCP catalog cannot be classified safely", 502);
      }
      const classified = classifyMcpToolCatalog({ serverId, tools, ...input });
      const recommendation = recommendRoomTemplates(classified.recommendationInput);

      // Do not return raw tools, their descriptions, schema, annotations,
      // tool names or arbitrary server-side values. Candidate IDs are
      // hashed, display-only evidence, not usable MCP execution IDs.
      res.set("Cache-Control", "no-store");
      res.json({
        source: classified.source,
        rulesetVersion: classified.rulesetVersion,
        verified: false,
        candidates: classified.candidates.map(candidate => ({
          toolId: candidate.toolId,
          capability: candidate.capability,
          source: candidate.source,
          supportedByRoomCatalog: candidate.supportedByRoomCatalog,
          verified: false,
        })),
        unclassifiedToolCount: classified.unclassifiedToolNames.length,
        unknownDeclaredCapabilities: classified.unknownDeclaredCapabilities,
        recommendations: recommendation.recommendations,
        toolsExecuted: false,
        permissionsGranted: false,
        roomsCreated: false,
        resourcesBound: false,
        agentSessionsCreated: false,
      });
    }
  );
}
