import type { Express, Request, Response } from "express";
import type { McpPlatformManager } from "../adapters/mcp-stdio.js";
import { AccessDeniedError, ConflictError, NotFoundError, RoomRole, SessionStatus, ValidationError } from "./models.js";
import {
  isMcpPermissionChoice, isMcpPermissionScope, MAX_MCP_PERMISSION_LIST, mcpPermissionId,
  type McpPermissionScope, type McpPermissionSummary,
} from "./mcp-permission-contract.js";
import { PermissionEffect, PrincipalType, type ActionPermissionGrant, type ActionPolicy } from "./security.js";
import type { InMemoryPlatformStore } from "./store.js";

const OWNER = new Set([RoomRole.OWNER]);
const OPERATORS = new Set([RoomRole.OWNER, RoomRole.EDITOR]);
const PATH = "/api/rooms/:roomId/mcp/servers/:serverId/tools/:toolName/session-permissions/:sessionId";

function permissionSummary({ grantId, effect, expiresAt, revokedAt }: ActionPermissionGrant): McpPermissionSummary {
  return { grantId, effect, expiresAt, revokedAt };
}

export function registerMcpPermissionApi(
  app: Pick<Express, "get" | "post" | "delete">,
  { actorFrom, store, policy, manager }: {
    actorFrom: (req: Request) => string;
    store: InMemoryPlatformStore;
    policy: ActionPolicy;
    manager: McpPlatformManager;
  },
): void {
  function authorized(req: Request): { actor: string; scope: McpPermissionScope; resourceId: string } {
    const actor = actorFrom(req);
    const { roomId, serverId, toolName, sessionId } = req.params;
    const scope = { roomId, serverId, toolName, sessionId };
    if (!isMcpPermissionScope(scope)) throw new ValidationError("Invalid exact MCP permission scope.");
    store.requireRoomRole(scope.roomId, actor, OWNER);
    const session = store.getSessionInternal(scope.sessionId);
    if (!session || session.roomId !== scope.roomId) throw new AccessDeniedError("Session is outside this room.");
    return { actor, scope, resourceId: `${scope.serverId}:${scope.toolName}` };
  }

  function listExact({ actor, scope, resourceId }: ReturnType<typeof authorized>): ActionPermissionGrant[] {
    return policy.listActionPermissionGrants(scope.roomId, actor).filter((grant) =>
      grant.principalType === PrincipalType.SESSION && grant.principalId === scope.sessionId &&
      grant.resourceType === "mcp_tool" && grant.resourceId === resourceId && grant.operation === "call");
  }

  app.get(PATH, (req: Request, res: Response) => {
    const auth = authorized(req);
    const grants = listExact(auth);
    res.set("Cache-Control", "no-store").json({
      scope: auth.scope, operation: "call",
      grants: grants.slice(-MAX_MCP_PERMISSION_LIST).map(permissionSummary),
      truncated: grants.length > MAX_MCP_PERMISSION_LIST,
    });
  });

  function eligibleTarget(scope: McpPermissionScope) {
    const session = store.getSessionInternal(scope.sessionId);
    if (!session || session.roomId !== scope.roomId ||
        session.status === SessionStatus.FAILED || session.status === SessionStatus.STOPPED) {
      throw new AccessDeniedError("Session configuration is unavailable for a new permission decision.");
    }
    store.requireRoomRole(scope.roomId, session.ownerUserId, OPERATORS);
    return session;
  }

  app.post(PATH, async (req: Request, res: Response) => {
    const { actor, scope, resourceId } = authorized(req);
    const choice: unknown = req.body;
    if (!isMcpPermissionChoice(choice)) throw new ValidationError("Choose an effect, an expiry within 24 hours and a catalog revision.");
    const { effect, expiresAt, expectedCatalogRevision } = choice;
    const before = eligibleTarget(scope);
    const ownerFence = store.captureActionAuthorityRevision(scope.roomId, actor);
    const targetFence = store.captureActionAuthorityRevision(scope.roomId, before.ownerUserId, before.sessionId);
    await manager.readCatalog(scope.roomId, scope.serverId, actor);

    // No await between the authoritative revision/role checks and persistence.
    // The existing catalog-notification and tool-dispatch checks still apply.
    store.requireRoomRole(scope.roomId, actor, OWNER);
    const session = eligibleTarget(scope);
    if (session.ownerUserId !== before.ownerUserId ||
        store.captureActionAuthorityRevision(scope.roomId, actor) !== ownerFence ||
        store.captureActionAuthorityRevision(scope.roomId, session.ownerUserId, session.sessionId) !== targetFence) {
      throw new AccessDeniedError("Session authorization changed during catalog review.");
    }
    manager.assertCatalogToolRevision(scope.roomId, scope.serverId, scope.toolName, actor, expectedCatalogRevision);
    if (!isMcpPermissionChoice(choice)) throw new ValidationError("The selected expiry is no longer valid.");
    const existing = listExact({ actor, scope, resourceId }).filter((grant) => grant.effect === effect &&
      grant.revokedAt === null && (grant.expiresAt === null || Date.parse(grant.expiresAt) > Date.now()));
    if (existing.length > 1 || (existing.length === 1 && existing[0].expiresAt !== expiresAt)) {
      throw new ConflictError("An active decision of this effect has a different or ambiguous expiry.");
    }
    const grant = existing[0] ?? policy.grantActionPermission({
      roomId: scope.roomId, actorUserId: actor, principalType: PrincipalType.SESSION, principalId: scope.sessionId,
      resourceType: "mcp_tool", resourceId, operation: "call",
      effect: effect === "allow" ? PermissionEffect.ALLOW : PermissionEffect.DENY, expiresAt,
    });
    res.set("Cache-Control", "no-store").status(existing.length ? 200 : 201).json({
      scope, operation: "call", grant: permissionSummary(grant), catalogRevision: expectedCatalogRevision,
    });
  });

  app.delete(`${PATH}/:grantId`, (req: Request, res: Response) => {
    const auth = authorized(req);
    const { grantId } = req.params;
    if (!mcpPermissionId(grantId)) throw new ValidationError("Invalid MCP permission ID.");
    const matches = listExact(auth).filter((grant) => grant.grantId === grantId);
    if (matches.length !== 1) throw new NotFoundError("The MCP permission was not found in this exact scope.");
    res.set("Cache-Control", "no-store").json({
      scope: auth.scope, operation: "call", grantId, revoked: policy.revokeActionPermission(grantId, auth.actor),
    });
  });
}
