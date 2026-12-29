/** Registration helper for the existing authenticated, loopback-only API. */
import type { Express, Request, Response } from "express";
import type { McpToolDefinition } from "../adapters/mcp-stdio.js";
import { classifyMcpToolCatalog, type McpCapabilityDeclaration, type McpRoomCapabilityCandidate } from "./mcp-room-classification.js";
import { recommendRoomTemplates } from "./room-recommendations.js";
import { AccessDeniedError, PlatformError, RoomRole, ValidationError } from "./models.js";

export interface McpRoomRecommendationDependencies {
  /** Existing application authentication gate; must throw on rejected identity. */
  readonly actorFrom: (request: Request) => string;
  /** Existing same-room membership check, synchronously returns an allowed role. */
  readonly requireRoomRole: (roomId: string, actor: string, allowed: ReadonlySet<RoomRole>) => RoomRole;
  /** Existing manager's checked revisioned readCatalog: room membership + registered room/server lookup. */
  readonly readCatalog: (roomId: string, serverId: string, actor: string) => Promise<{tools: McpToolDefinition[]; catalogRevision: number}>;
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
// Hints describe the proposed capability, never the tool's verified effects.
const READ_LIKE = new Set(["repository.read","diff.review","issue.read","diagnostics.read","logs.read","web.search","document.read","citation.verify","media.read","media.inspect","video.preview","design.inspect","accessibility.review","task.read"]);
const EFFECTFUL = new Set(["repository.write","test.run","video.edit","video.render","audio.edit","design.create","image.edit","test.plan","test.report","task.plan","report.prepare"]);
function permissionReview(candidates:readonly McpRoomCapabilityCandidate[]) {
  const byTool = new Map<string, Set<string>>();
  for (const c of candidates) {
    const caps = byTool.get(c.toolId) ?? new Set<string>();
    caps.add(c.capability); byTool.set(c.toolId,caps);
  }
  return [...byTool].map(([toolId,caps]) => {
    const capabilities=[...caps].sort();
    // Known possible effects take priority, unknowns never become read-like.
    const effectHint=capabilities.some(c=>EFFECTFUL.has(c)) ? "possible_write_or_execution" :
      capabilities.every(c=>READ_LIKE.has(c)) ? "read_like_unverified" : "unknown";
    return {toolId, capabilities,effectHint,requiresSeparateAuthorization:true,verified:false};
  });
}
function parseBody(raw: unknown): {
  declarations: readonly McpCapabilityDeclaration[];
  resources: readonly string[];
  expectedCatalogRevision?: number;
  rulesetVersion?: 1 | 2;
} {
  // An empty POST is allowed; no caller-supplied catalog, server or room IDs,
  // actor identity, execution argument, permission or arbitrary fields.
  const body = record(raw === undefined ? {} : raw, "recommendation body");
  onlyKeys(body, ["declarations", "resources", "expectedCatalogRevision", "rulesetVersion"], "recommendation body");
  const rulesetVersion = body.rulesetVersion;
  if (rulesetVersion !== undefined && rulesetVersion !== 1 && rulesetVersion !== 2) {
    throw new ValidationError("unsupported MCP classification ruleset version");
  }
  const expected = body.expectedCatalogRevision;
  if (expected !== undefined && (typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < 0)) {
    throw new ValidationError("expectedCatalogRevision must be a nonnegative safe integer");
  }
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
  return { declarations, resources, expectedCatalogRevision: expected, rulesetVersion };
}

export function registerMcpRoomRecommendationApi(
  app: Pick<Express, "post">,
  deps: McpRoomRecommendationDependencies
): void {
  if (!deps || typeof deps.actorFrom !== "function" || typeof deps.requireRoomRole !== "function" ||
      typeof deps.readCatalog !== "function") {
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
      let catalog: {tools: McpToolDefinition[]; catalogRevision: number};
      try {
        // Existing registered server lookup must use these exact route IDs
        // and authenticated actor, not a caller's supplied catalog.
        catalog = await deps.readCatalog(roomId, serverId, actor);
      } catch (error) {
        // Avoid exposing underlying server errors/descriptions in this API.
        const status = error instanceof PlatformError && [403,404,503].includes(error.statusCode) ? error.statusCode : 502;
        throw new PlatformError("registered MCP catalog unavailable", status);
      }
      // Recheck membership after the async catalog read before exposing
      // candidate evidence; no stale authorization is reused.
      authorize(roomId, actor);
      if (!catalog || !Number.isSafeInteger(catalog.catalogRevision) || catalog.catalogRevision < 0) {
        throw new PlatformError("registered MCP catalog revision unavailable", 502);
      }
      const {tools,catalogRevision} = catalog;
      if (input.expectedCatalogRevision !== undefined && input.expectedCatalogRevision !== catalogRevision) {
        throw new PlatformError("MCP catalog changed; review the current catalog", 409);
      }
      try {
        classifyMcpToolCatalog({ serverId, tools }); // validate trusted route/catalog shape
      } catch {
        throw new PlatformError("registered MCP catalog cannot be classified safely", 502);
      }
      const classified = classifyMcpToolCatalog({ serverId, tools, declarations:input.declarations, resources:input.resources, rulesetVersion:input.rulesetVersion });
      const recommendation = recommendRoomTemplates(classified.recommendationInput);

      // Do not return raw tools, their descriptions, schema, annotations,
      // tool names or arbitrary server-side values. Candidate IDs are
      // hashed, display-only evidence, not usable MCP execution IDs.
      res.set("Cache-Control", "no-store");
      res.json({
        source: classified.source,
        rulesetVersion: classified.rulesetVersion,
        catalogRevision,
        permissionReview: permissionReview(classified.candidates),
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
