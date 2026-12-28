/** Room-scoped action authorization, action records, and audit events. */

import { createHash } from "node:crypto";
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  RoomRole,
  SessionStatus,
  ValidationError,
} from "./models.js";
import { InMemoryPlatformStore, newId, nowIso, requiredText } from "./store.js";

const TOKEN_RE = /^[a-z][a-z0-9_.:-]{0,127}$/;

export enum PrincipalType {
  USER = "user",
  SESSION = "session",
}

export enum PermissionEffect {
  ALLOW = "allow",
  DENY = "deny",
}

export enum ActionStatus {
  RUNNING = "running",
  SUCCEEDED = "succeeded",
  FAILED = "failed",
  UNVERIFIED = "unverified",
  CANCELLED = "cancelled",
  DENIED = "denied",
}

export interface ActionPermissionGrant {
  readonly grantId: string;
  readonly roomId: string;
  readonly principalType: PrincipalType;
  readonly principalId: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly operation: string;
  readonly effect: PermissionEffect;
  readonly grantedByUserId: string;
  readonly createdAt: string;
  readonly expiresAt: string | null;
  revokedAt: string | null;
}

export interface ActionDecision {
  readonly allowed: boolean;
  readonly reason: string;
  readonly auditEventId: string;
}

export interface ActionRecord {
  readonly actionId: string;
  readonly roomId: string;
  readonly requestedByUserId: string;
  readonly principalType: PrincipalType;
  readonly principalId: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly operation: string;
  readonly idempotencyKey: string;
  status: ActionStatus;
  readonly createdAt: string;
  updatedAt: string;
  evidenceRef: string | null;
  errorCode: string | null;
}

export interface BeginActionInput {
  roomId: string;
  actorUserId: string;
  principalType: PrincipalType;
  principalId: string;
  resourceType: string;
  resourceId: string;
  operation: string;
  idempotencyKey: string;
}

export interface BeginActionResult {
  action: ActionRecord;
  /** True only for the request that created the record and may dispatch it. */
  created: boolean;
}

export interface AuditEvent {
  readonly eventId: string;
  readonly roomId: string;
  readonly actorUserId: string;
  readonly eventType: string;
  readonly details: Record<string, unknown>;
  readonly createdAt: string;
}

export interface ActionPolicySnapshot {
  grants: ActionPermissionGrant[];
  actions: ActionRecord[];
  auditEvents: AuditEvent[];
}

function token(name: string, value: unknown): string {
  const result = requiredText(name, value, 128);
  if (!TOKEN_RE.test(result)) {
    throw new ValidationError(`${name} must be a lowercase identifier`);
  }
  return result;
}

function validatePrincipalType(value: unknown): PrincipalType {
  if (value !== PrincipalType.USER && value !== PrincipalType.SESSION) {
    throw new ValidationError("principal_type must be 'user' or 'session'");
  }
  return value;
}

function validateEffect(value: unknown): PermissionEffect {
  if (value !== PermissionEffect.ALLOW && value !== PermissionEffect.DENY) {
    throw new ValidationError("effect must be 'allow' or 'deny'");
  }
  return value;
}

export class ActionPolicy {
  private readonly grants = new Map<string, ActionPermissionGrant>();
  private readonly actions = new Map<string, ActionRecord>();
  private readonly auditEvents: AuditEvent[] = [];

  constructor(private readonly store: InMemoryPlatformStore) {
    // SQLite commits the equivalent targeted revocation before this
    // notification; in-memory policy cannot later overwrite it with old grants.
    store.observeRoomMemberRemoval(({roomId,memberUserId,affectedSessionIds,revokedAt,auditEvent}) => {
      const sessions=new Set(affectedSessionIds);
      for (const grant of this.grants.values()) {
        if (grant.roomId===roomId && grant.revokedAt===null &&
          (grant.principalType===PrincipalType.USER && grant.principalId===memberUserId ||
           grant.principalType===PrincipalType.SESSION && sessions.has(grant.principalId))) {
          grant.revokedAt=revokedAt;
        }
      }
      // The SQLite event shares the membership transaction; memory sees
      // the identical immutable receipt only after the commit. Absent-member
      // cleanup retries carry no audit event.
      if(auditEvent)this.auditEvents.push({...auditEvent,details:{...auditEvent.details}});
    });
  }

  exportSnapshot(): ActionPolicySnapshot {
    return {
      grants: Array.from(this.grants.values()).map((item) => ({ ...item })),
      actions: Array.from(this.actions.values()).map((item) => ({ ...item })),
      auditEvents: this.auditEvents.map((item) => ({
        ...item,
        details: { ...item.details },
      })),
    };
  }

  restoreSnapshot(snapshot: ActionPolicySnapshot): void {
    this.grants.clear();
    this.actions.clear();
    this.auditEvents.splice(0, this.auditEvents.length);
    for (const item of snapshot.grants) {
      this.grants.set(item.grantId, { ...item });
    }
    for (const item of snapshot.actions) {
      this.actions.set(item.actionId, { ...item });
    }
    this.auditEvents.push(
      ...snapshot.auditEvents.map((item) => ({
        ...item,
        details: { ...item.details },
      }))
    );
  }

  grantActionPermission(params: {
    roomId: string;
    actorUserId: string;
    principalType: PrincipalType;
    principalId: string;
    resourceType: string;
    resourceId: string;
    operation: string;
    effect?: PermissionEffect;
    expiresAt?: string | null;
  }): ActionPermissionGrant {
    const roomId = requiredText("room_id", params.roomId, 128);
    const actorUserId = requiredText("actor_user_id", params.actorUserId, 128);
    const principalType = validatePrincipalType(params.principalType);
    const effect = validateEffect(params.effect ?? PermissionEffect.ALLOW);
    const principalId = requiredText("principal_id", params.principalId, 128);
    const resourceType =
      params.resourceType === "*" ? "*" : token("resource_type", params.resourceType);
    const resourceId = requiredText("resource_id", params.resourceId, 256);
    const operation = token("operation", params.operation);

    let expiresAtIso: string | null = null;
    if (params.expiresAt !== undefined && params.expiresAt !== null) {
      const parsed = Date.parse(params.expiresAt);
      if (Number.isNaN(parsed)) {
        throw new ValidationError("expires_at must be a valid ISO timestamp");
      }
      if (parsed <= Date.now()) {
        throw new ValidationError("expires_at must be in the future");
      }
      expiresAtIso = new Date(parsed).toISOString();
    }

    this.store.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER]));
    this.validateGrantPrincipal(roomId, principalType, principalId);

    const now = nowIso();
    for (const existing of this.grants.values()) {
      if (
        existing.roomId === roomId &&
        existing.principalType === principalType &&
        existing.principalId === principalId &&
        existing.resourceType === resourceType &&
        existing.resourceId === resourceId &&
        existing.operation === operation &&
        existing.effect === effect &&
        existing.revokedAt === null &&
        (existing.expiresAt === null || existing.expiresAt > now)
      ) {
        return { ...existing };
      }
    }

    const grant: ActionPermissionGrant = {
      grantId: newId("grant"),
      roomId,
      principalType,
      principalId,
      resourceType,
      resourceId,
      operation,
      effect,
      grantedByUserId: actorUserId,
      createdAt: now,
      expiresAt: expiresAtIso,
      revokedAt: null,
    };
    this.grants.set(grant.grantId, grant);
    this.audit(roomId, actorUserId, "permission.granted", {
      grant_id: grant.grantId,
      principal_type: principalType,
      principal_id: principalId,
      resource_type: resourceType,
      resource_id: resourceId,
      operation,
      effect,
      expires_at: expiresAtIso,
    });
    return { ...grant };
  }

  revokeActionPermission(grantId: string, actorUserId: string): boolean {
    const cleanGrantId = requiredText("grant_id", grantId, 128);
    const cleanActor = requiredText("actor_user_id", actorUserId, 128);
    const grant = this.grants.get(cleanGrantId);
    if (!grant) {
      throw new NotFoundError(`permission grant '${cleanGrantId}' was not found`);
    }
    this.store.requireRoomRole(grant.roomId, cleanActor, new Set([RoomRole.OWNER]));
    if (grant.revokedAt !== null) {
      return false;
    }
    grant.revokedAt = nowIso();
    this.audit(grant.roomId, cleanActor, "permission.revoked", {
      grant_id: cleanGrantId,
    });
    return true;
  }

  listActionPermissionGrants(roomId: string, requestedBy: string): ActionPermissionGrant[] {
    const cleanRoom = requiredText("room_id", roomId, 128);
    const cleanUser = requiredText("requested_by", requestedBy, 128);
    this.store.requireRoomRole(cleanRoom, cleanUser, new Set([RoomRole.OWNER]));
    return Array.from(this.grants.values())
      .filter((g) => g.roomId === cleanRoom)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.grantId.localeCompare(b.grantId))
      .map((g) => ({ ...g }));
  }

  authorizeAction(params: {
    roomId: string;
    actorUserId: string;
    principalType: PrincipalType;
    principalId: string;
    resourceType: string;
    resourceId: string;
    operation: string;
  }): ActionDecision {
    const roomId = requiredText("room_id", params.roomId, 128);
    const actorUserId = requiredText("actor_user_id", params.actorUserId, 128);
    const principalType = validatePrincipalType(params.principalType);
    const principalId = requiredText("principal_id", params.principalId, 128);
    const resourceType = token("resource_type", params.resourceType);
    const resourceId = requiredText("resource_id", params.resourceId, 256);
    const operation = token("operation", params.operation);

    this.validateActionActor(roomId, actorUserId, principalType, principalId);
    const { allowed, reason } = this.evaluate(
      roomId,
      principalType,
      principalId,
      resourceType,
      resourceId,
      operation
    );
    const event = this.createAuditEvent(
      roomId,
      actorUserId,
      allowed ? "action.authorized" : "action.denied",
      {
        principal_type: principalType,
        principal_id: principalId,
        resource_type: resourceType,
        resource_id: resourceId,
        operation,
        allowed,
        reason,
      }
    );
    // This decision has no grant/action mutation. Commit its one audit event
    // before publishing to memory or returning, so persistence failure leaves
    // the existing policy state and audit history untouched.
    this.persistAuthorizationAudit(event);
    this.auditEvents.push(event);
    return { allowed, reason, auditEventId: event.eventId };
  }

  /** Durable adapters may commit only this freshly constructed decision audit.
   * Implementations must be synchronous and must not mutate the event or policy.
   * Other mutation paths continue through their existing transaction boundaries.
   */
  protected persistAuthorizationAudit(_event: Readonly<AuditEvent>): void {}

  /**
   * Internal opaque snapshot of the relevant grant history for a dispatched
   * operation. Include role/activity continuity, revoked grants and expiry state so temporary
   * deny/re-allow or revoke/regrant cannot resurrect an in-flight result.
   * Unrelated rooms, principals, resources and operations do not affect it.
   * Not returned via the public authorization API.
   */
  capturePermissionFence(params: Omit<BeginActionInput, "idempotencyKey">): string {
    const roomId = requiredText("room_id", params.roomId, 128);
    const actorUserId = requiredText("actor_user_id", params.actorUserId, 128);
    const principalType = validatePrincipalType(params.principalType);
    const principalId = requiredText("principal_id", params.principalId, 128);
    const resourceType = token("resource_type", params.resourceType);
    const resourceId = requiredText("resource_id", params.resourceId, 256);
    const operation = token("operation", params.operation);
    this.validateActionActor(roomId, actorUserId, principalType, principalId);
    const now = nowIso();
    const relevant = this.relevantGrants(roomId, principalType, principalId, resourceType, resourceId, operation);
    const active = relevant.filter(g => g.revokedAt === null && (g.expiresAt === null || g.expiresAt > now));
    if (active.some(g => g.effect === PermissionEffect.DENY) || !active.some(g => g.effect === PermissionEffect.ALLOW)) {
      throw new AccessDeniedError("Current action permission is not available.");
    }
    const fingerprint = relevant.sort((a,b) => a.grantId.localeCompare(b.grantId)).map(g => [
      g.grantId, g.effect, g.revokedAt, g.expiresAt, g.expiresAt === null || g.expiresAt > now,
    ]);
    const authorityRevision=this.store.captureActionAuthorityRevision(roomId,actorUserId,
      principalType===PrincipalType.SESSION ? principalId : undefined);
    return createHash("sha256").update(JSON.stringify([authorityRevision,fingerprint])).digest("hex");
  }

  beginAction(params: BeginActionInput): ActionRecord {
    return this.beginActionOnce(params).action;
  }

  beginActionOnce(params: BeginActionInput): BeginActionResult {
    const roomId = requiredText("room_id", params.roomId, 128);
    const actorUserId = requiredText("actor_user_id", params.actorUserId, 128);
    const principalType = validatePrincipalType(params.principalType);
    const principalId = requiredText("principal_id", params.principalId, 128);
    const resourceType = token("resource_type", params.resourceType);
    const resourceId = requiredText("resource_id", params.resourceId, 256);
    const operation = token("operation", params.operation);
    const idempotencyKey = requiredText("idempotency_key", params.idempotencyKey, 128);

    this.validateActionActor(roomId, actorUserId, principalType, principalId);

    for (const existing of this.actions.values()) {
      if (existing.roomId === roomId && existing.idempotencyKey === idempotencyKey) {
        const sameRequest =
          existing.requestedByUserId === actorUserId &&
          existing.principalType === principalType &&
          existing.principalId === principalId &&
          existing.resourceType === resourceType &&
          existing.resourceId === resourceId &&
          existing.operation === operation;
        if (!sameRequest) {
          throw new ConflictError("idempotency key was already used for a different request");
        }
        return { action: { ...existing }, created: false };
      }
    }

    const { allowed, reason } = this.evaluate(
      roomId,
      principalType,
      principalId,
      resourceType,
      resourceId,
      operation
    );
    const now = nowIso();
    const record: ActionRecord = {
      actionId: newId("action"),
      roomId,
      requestedByUserId: actorUserId,
      principalType,
      principalId,
      resourceType,
      resourceId,
      operation,
      idempotencyKey,
      status: allowed ? ActionStatus.RUNNING : ActionStatus.DENIED,
      createdAt: now,
      updatedAt: now,
      evidenceRef: null,
      errorCode: null,
    };
    this.actions.set(record.actionId, record);
    this.audit(roomId, actorUserId, allowed ? "action.started" : "action.denied", {
      action_id: record.actionId,
      principal_type: principalType,
      principal_id: principalId,
      resource_type: resourceType,
      resource_id: resourceId,
      operation,
      status: record.status,
      reason,
      idempotency_key: idempotencyKey,
    });
    return { action: { ...record }, created: true };
  }

  finishAction(params: {
    actionId: string;
    actorUserId: string;
    status: ActionStatus;
    evidenceRef?: string | null;
    errorCode?: string | null;
    /** The generic HTTP endpoint cannot finalize runtime-managed actions. */
    clientReported?: boolean;
  }): ActionRecord {
    const actionId = requiredText("action_id", params.actionId, 128);
    const actorUserId = requiredText("actor_user_id", params.actorUserId, 128);
    const terminalStatuses = new Set([
      ActionStatus.SUCCEEDED,
      ActionStatus.FAILED,
      ActionStatus.UNVERIFIED,
      ActionStatus.CANCELLED,
    ]);
    if (!terminalStatuses.has(params.status)) {
      throw new ValidationError("status must be a terminal action status");
    }
    let evidenceRef: string | null = null;
    if (params.status === ActionStatus.SUCCEEDED) {
      evidenceRef = requiredText("evidence_ref", params.evidenceRef, 256);
    } else if (params.evidenceRef !== undefined && params.evidenceRef !== null) {
      evidenceRef = requiredText("evidence_ref", params.evidenceRef, 256);
    }
    const errorCode =
      params.errorCode !== undefined && params.errorCode !== null
        ? token("error_code", params.errorCode)
        : null;

    const record = this.actions.get(actionId);
    if (!record) {
      throw new NotFoundError(`action '${actionId}' was not found`);
    }
    if (params.clientReported && record.requestedByUserId === actorUserId) {
      this.store.requireRoomRole(record.roomId, actorUserId, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
    } else if (record.requestedByUserId !== actorUserId) {
      this.store.requireRoomRole(record.roomId, actorUserId, new Set([RoomRole.OWNER]));
    }
    if (params.clientReported && record.resourceType === "mcp_tool") {
      throw new AccessDeniedError("MCP tool actions can only be finalized by the local runtime.");
    }
    if (params.clientReported && record.resourceType === "structural_action") {
      throw new AccessDeniedError("Structural actions can only be finalized by the local host runtime.");
    }
    if (record.status !== ActionStatus.RUNNING) {
      if (
        record.status === params.status &&
        record.evidenceRef === evidenceRef &&
        record.errorCode === errorCode
      ) {
        return { ...record };
      }
      throw new ConflictError(`action is already terminal: ${record.status}`);
    }
    record.status = params.status;
    record.updatedAt = nowIso();
    record.evidenceRef = evidenceRef;
    record.errorCode = errorCode;
    this.audit(record.roomId, actorUserId, `action.${params.status}`, {
      action_id: actionId,
      status: params.status,
      evidence_ref: evidenceRef,
      error_code: errorCode,
    });
    return { ...record };
  }

  listAuditEvents(roomId: string, requestedBy: string, limit = 100): AuditEvent[] {
    const cleanRoom = requiredText("room_id", roomId, 128);
    const cleanUser = requiredText("requested_by", requestedBy, 128);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new ValidationError("limit must be an integer from 1 to 1000");
    }
    this.store.requireRoomRole(cleanRoom, cleanUser, new Set([RoomRole.OWNER]));
    return this.auditEvents
      .filter((e) => e.roomId === cleanRoom)
      .slice(-limit);
  }

  private validateGrantPrincipal(
    roomId: string,
    principalType: PrincipalType,
    principalId: string
  ): void {
    if (principalType === PrincipalType.USER) {
      if (!this.store.isRoomMember(roomId, principalId)) {
        throw new AccessDeniedError("permission principal must be a member of the room");
      }
      return;
    }
    const session = this.store.getSessionInternal(principalId);
    if (!session) {
      throw new NotFoundError(`agent session '${principalId}' was not found`);
    }
    if (session.roomId !== roomId) {
      throw new AccessDeniedError("agent session does not belong to this room");
    }
  }

  private validateActionActor(
    roomId: string,
    actorUserId: string,
    principalType: PrincipalType,
    principalId: string
  ): void {
    this.store.requireRoomRole(
      roomId,
      actorUserId,
      new Set([RoomRole.OWNER, RoomRole.EDITOR])
    );
    if (principalType === PrincipalType.USER) {
      if (principalId !== actorUserId) {
        throw new AccessDeniedError("user principal must match the authenticated user");
      }
      return;
    }
    const session = this.store.getSessionInternal(principalId);
    if (!session) {
      throw new NotFoundError(`agent session '${principalId}' was not found`);
    }
    if (session.roomId !== roomId || session.ownerUserId !== actorUserId) {
      throw new AccessDeniedError(
        "agent session must be owned by the authenticated user in this room"
      );
    }
    if (
      session.status !== SessionStatus.READY &&
      session.status !== SessionStatus.BUSY
    ) {
      throw new ConflictError("agent session must be ready or busy to request an action");
    }
  }

  private relevantGrants(
    roomId: string,
    principalType: PrincipalType,
    principalId: string,
    resourceType: string,
    resourceId: string,
    operation: string,
  ): ActionPermissionGrant[] {
    return Array.from(this.grants.values()).filter(g =>
      g.roomId === roomId &&
      g.principalType === principalType &&
      g.principalId === principalId &&
      (g.resourceType === resourceType || g.resourceType === "*") &&
      (g.resourceId === resourceId || g.resourceId === "*") &&
      g.operation === operation
    );
  }

  private evaluate(
    roomId: string,
    principalType: PrincipalType,
    principalId: string,
    resourceType: string,
    resourceId: string,
    operation: string
  ): { allowed: boolean; reason: string } {
    const now = nowIso();
    const matching = this.relevantGrants(roomId, principalType, principalId, resourceType, resourceId, operation)
      .filter(g => g.revokedAt === null && (g.expiresAt === null || g.expiresAt > now));
    if (matching.some((g) => g.effect === PermissionEffect.DENY)) {
      return { allowed: false, reason: "explicit_deny" };
    }
    if (matching.some((g) => g.effect === PermissionEffect.ALLOW)) {
      return { allowed: true, reason: "matching_allow_grant" };
    }
    return { allowed: false, reason: "no_matching_grant" };
  }

  private createAuditEvent(
    roomId: string,
    actorUserId: string,
    eventType: string,
    details: Record<string, unknown>
  ): AuditEvent {
    return {
      eventId: newId("audit"),
      roomId,
      actorUserId,
      eventType,
      details,
      createdAt: nowIso(),
    };
  }

  private audit(
    roomId: string,
    actorUserId: string,
    eventType: string,
    details: Record<string, unknown>
  ): string {
    const event = this.createAuditEvent(roomId, actorUserId, eventType, details);
    this.auditEvents.push(event);
    return event.eventId;
  }
}
