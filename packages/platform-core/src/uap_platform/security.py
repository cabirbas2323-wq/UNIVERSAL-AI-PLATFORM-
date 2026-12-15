"""Room-scoped action authorization, action records, and audit events.

This policy layer records decisions; it does not itself execute external actions.
The caller must authenticate users and provide the verified actor user ID.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from enum import Enum
import json
import re
import sqlite3
from typing import Any

from .models import (
    AccessDeniedError,
    ConflictError,
    NotFoundError,
    RoomRole,
    SessionStatus,
)
from .store import SQLitePlatformStore, _from_db, _new_id, _now, _required_text, _to_db


_TOKEN_RE = re.compile(r"^[a-z][a-z0-9_.:-]{0,127}$")


class PrincipalType(str, Enum):
    USER = "user"
    SESSION = "session"


class PermissionEffect(str, Enum):
    ALLOW = "allow"
    DENY = "deny"


class ActionStatus(str, Enum):
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    UNVERIFIED = "unverified"
    CANCELLED = "cancelled"
    DENIED = "denied"


@dataclass(frozen=True, slots=True)
class ActionPermissionGrant:
    grant_id: str
    room_id: str
    principal_type: PrincipalType
    principal_id: str
    resource_type: str
    resource_id: str
    operation: str
    effect: PermissionEffect
    granted_by_user_id: str
    created_at: datetime
    expires_at: datetime | None
    revoked_at: datetime | None


@dataclass(frozen=True, slots=True)
class ActionDecision:
    allowed: bool
    reason: str
    audit_event_id: str


@dataclass(frozen=True, slots=True)
class ActionRecord:
    action_id: str
    room_id: str
    requested_by_user_id: str
    principal_type: PrincipalType
    principal_id: str
    resource_type: str
    resource_id: str
    operation: str
    idempotency_key: str
    status: ActionStatus
    created_at: datetime
    updated_at: datetime
    evidence_ref: str | None
    error_code: str | None


@dataclass(frozen=True, slots=True)
class AuditEvent:
    event_id: str
    room_id: str
    actor_user_id: str
    event_type: str
    details_json: str
    created_at: datetime


class ActionPolicy:
    """Persistent, deny-by-default permission evaluation for room actions.

    Permission scope is room + principal + resource type/id + exact operation.
    A resource_id of '*' can match any resource of that type. Operation
    wildcards are deliberately not supported. Explicit DENY beats ALLOW.

    Grant management and audit viewing are restricted to room owners. User
    principals must be the authenticated actor; session principals must be
    owned by that actor, belong to the same room, and be READY or BUSY.
    """

    def __init__(self, store: SQLitePlatformStore) -> None:
        if not isinstance(store, SQLitePlatformStore):
            raise TypeError("store must be a SQLitePlatformStore")
        self.store = store
        with self.store._lock:
            self.store._connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS action_permission_grants (
                    grant_id TEXT PRIMARY KEY,
                    room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
                    principal_type TEXT NOT NULL CHECK (principal_type IN ('user', 'session')),
                    principal_id TEXT NOT NULL,
                    resource_type TEXT NOT NULL,
                    resource_id TEXT NOT NULL,
                    operation TEXT NOT NULL,
                    effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
                    granted_by_user_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    expires_at TEXT,
                    revoked_at TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_action_grants_scope
                    ON action_permission_grants(
                        room_id, principal_type, principal_id, resource_type, operation
                    );
                CREATE TABLE IF NOT EXISTS action_records (
                    action_id TEXT PRIMARY KEY,
                    room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
                    requested_by_user_id TEXT NOT NULL,
                    principal_type TEXT NOT NULL CHECK (principal_type IN ('user', 'session')),
                    principal_id TEXT NOT NULL,
                    resource_type TEXT NOT NULL,
                    resource_id TEXT NOT NULL,
                    operation TEXT NOT NULL,
                    idempotency_key TEXT NOT NULL,
                    status TEXT NOT NULL CHECK (
                        status IN ('running', 'succeeded', 'failed', 'unverified', 'cancelled', 'denied')
                    ),
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    evidence_ref TEXT,
                    error_code TEXT,
                    UNIQUE (room_id, idempotency_key)
                );
                CREATE INDEX IF NOT EXISTS idx_action_records_room
                    ON action_records(room_id, created_at);
                CREATE TABLE IF NOT EXISTS audit_events (
                    event_id TEXT PRIMARY KEY,
                    room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
                    actor_user_id TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    details_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_audit_events_room
                    ON audit_events(room_id, created_at);
                """
            )

    def grant_action_permission(
        self,
        room_id: str,
        actor_user_id: str,
        principal_type: PrincipalType,
        principal_id: str,
        resource_type: str,
        resource_id: str,
        operation: str,
        *,
        effect: PermissionEffect = PermissionEffect.ALLOW,
        expires_at: datetime | None = None,
    ) -> ActionPermissionGrant:
        room_id = _required_text("room_id", room_id, 128)
        actor_user_id = _required_text("actor_user_id", actor_user_id, 128)
        _validate_enum("principal_type", principal_type, PrincipalType)
        _validate_enum("effect", effect, PermissionEffect)
        principal_id = _required_text("principal_id", principal_id, 128)
        resource_type = _token("resource_type", resource_type)
        resource_id = _required_text("resource_id", resource_id, 256)
        operation = _token("operation", operation)

        if expires_at is not None:
            _aware_datetime("expires_at", expires_at)
            if expires_at <= _now():
                raise ValueError("expires_at must be in the future")

        now = _now()
        with self.store._transaction() as connection:
            self.store._require_room_role(
                connection, room_id, actor_user_id, {RoomRole.OWNER}
            )
            self._validate_grant_principal(
                connection, room_id, principal_type, principal_id
            )
            duplicate = connection.execute(
                """
                SELECT * FROM action_permission_grants
                WHERE room_id = ? AND principal_type = ? AND principal_id = ?
                  AND resource_type = ? AND resource_id = ? AND operation = ?
                  AND effect = ? AND revoked_at IS NULL
                  AND (expires_at IS NULL OR expires_at > ?)
                ORDER BY created_at DESC LIMIT 1
                """,
                (
                    room_id, principal_type.value, principal_id,
                    resource_type, resource_id, operation, effect.value, _to_db(now),
                ),
            ).fetchone()
            if duplicate is not None:
                return _grant_from_row(duplicate)

            grant_id = _new_id("grant")
            connection.execute(
                """
                INSERT INTO action_permission_grants (
                    grant_id, room_id, principal_type, principal_id,
                    resource_type, resource_id, operation, effect,
                    granted_by_user_id, created_at, expires_at, revoked_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
                """,
                (
                    grant_id, room_id, principal_type.value, principal_id,
                    resource_type, resource_id, operation, effect.value,
                    actor_user_id, _to_db(now), _to_db(expires_at) if expires_at else None,
                ),
            )
            self._audit(
                connection, room_id, actor_user_id, "permission.granted",
                {
                    "grant_id": grant_id,
                    "principal_type": principal_type.value,
                    "principal_id": principal_id,
                    "resource_type": resource_type,
                    "resource_id": resource_id,
                    "operation": operation,
                    "effect": effect.value,
                    "expires_at": _to_db(expires_at) if expires_at else None,
                },
                now,
            )
            row = connection.execute(
                "SELECT * FROM action_permission_grants WHERE grant_id = ?",
                (grant_id,),
            ).fetchone()
        return _grant_from_row(row)

    def revoke_action_permission(self, grant_id: str, actor_user_id: str) -> bool:
        grant_id = _required_text("grant_id", grant_id, 128)
        actor_user_id = _required_text("actor_user_id", actor_user_id, 128)
        with self.store._transaction() as connection:
            row = connection.execute(
                "SELECT * FROM action_permission_grants WHERE grant_id = ?",
                (grant_id,),
            ).fetchone()
            if row is None:
                raise NotFoundError(f"permission grant {grant_id!r} was not found")
            self.store._require_room_role(
                connection, row["room_id"], actor_user_id, {RoomRole.OWNER}
            )
            if row["revoked_at"] is not None:
                return False
            now = _now()
            connection.execute(
                "UPDATE action_permission_grants SET revoked_at = ? WHERE grant_id = ?",
                (_to_db(now), grant_id),
            )
            self._audit(
                connection, row["room_id"], actor_user_id, "permission.revoked",
                {"grant_id": grant_id}, now,
            )
        return True

    def list_action_permission_grants(
        self, room_id: str, requested_by: str
    ) -> tuple[ActionPermissionGrant, ...]:
        room_id = _required_text("room_id", room_id, 128)
        requested_by = _required_text("requested_by", requested_by, 128)
        with self.store._lock:
            self.store._require_room_role(
                self.store._connection, room_id, requested_by, {RoomRole.OWNER}
            )
            rows = self.store._connection.execute(
                "SELECT * FROM action_permission_grants WHERE room_id = ? ORDER BY created_at, grant_id",
                (room_id,),
            ).fetchall()
        return tuple(_grant_from_row(row) for row in rows)

    def authorize_action(
        self,
        room_id: str,
        actor_user_id: str,
        principal_type: PrincipalType,
        principal_id: str,
        resource_type: str,
        resource_id: str,
        operation: str,
    ) -> ActionDecision:
        request = _validate_action_request(
            room_id, actor_user_id, principal_type, principal_id,
            resource_type, resource_id, operation,
        )
        room_id, actor_user_id, principal_type, principal_id, resource_type, resource_id, operation = request
        now = _now()
        with self.store._transaction() as connection:
            self._validate_action_actor(
                connection, room_id, actor_user_id, principal_type, principal_id
            )
            allowed, reason = self._evaluate(
                connection, room_id, principal_type, principal_id,
                resource_type, resource_id, operation, now,
            )
            event_id = self._audit(
                connection, room_id, actor_user_id,
                "action.authorized" if allowed else "action.denied",
                {
                    "principal_type": principal_type.value,
                    "principal_id": principal_id,
                    "resource_type": resource_type,
                    "resource_id": resource_id,
                    "operation": operation,
                    "allowed": allowed,
                    "reason": reason,
                },
                now,
            )
        return ActionDecision(allowed, reason, event_id)

    def begin_action(
        self,
        room_id: str,
        actor_user_id: str,
        principal_type: PrincipalType,
        principal_id: str,
        resource_type: str,
        resource_id: str,
        operation: str,
        idempotency_key: str,
    ) -> ActionRecord:
        request = _validate_action_request(
            room_id, actor_user_id, principal_type, principal_id,
            resource_type, resource_id, operation,
        )
        room_id, actor_user_id, principal_type, principal_id, resource_type, resource_id, operation = request
        idempotency_key = _required_text("idempotency_key", idempotency_key, 128)
        now = _now()
        with self.store._transaction() as connection:
            self._validate_action_actor(
                connection, room_id, actor_user_id, principal_type, principal_id
            )
            existing = connection.execute(
                "SELECT * FROM action_records WHERE room_id = ? AND idempotency_key = ?",
                (room_id, idempotency_key),
            ).fetchone()
            if existing is not None:
                same_request = (
                    existing["requested_by_user_id"] == actor_user_id
                    and existing["principal_type"] == principal_type.value
                    and existing["principal_id"] == principal_id
                    and existing["resource_type"] == resource_type
                    and existing["resource_id"] == resource_id
                    and existing["operation"] == operation
                )
                if not same_request:
                    raise ConflictError("idempotency key was already used for a different request")
                return _action_from_row(existing)

            allowed, reason = self._evaluate(
                connection, room_id, principal_type, principal_id,
                resource_type, resource_id, operation, now,
            )
            action_id = _new_id("action")
            status = ActionStatus.RUNNING if allowed else ActionStatus.DENIED
            connection.execute(
                """
                INSERT INTO action_records (
                    action_id, room_id, requested_by_user_id, principal_type,
                    principal_id, resource_type, resource_id, operation,
                    idempotency_key, status, created_at, updated_at,
                    evidence_ref, error_code
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
                """,
                (
                    action_id, room_id, actor_user_id, principal_type.value,
                    principal_id, resource_type, resource_id, operation,
                    idempotency_key, status.value, _to_db(now), _to_db(now),
                ),
            )
            self._audit(
                connection, room_id, actor_user_id,
                "action.started" if allowed else "action.denied",
                {
                    "action_id": action_id,
                    "principal_type": principal_type.value,
                    "principal_id": principal_id,
                    "resource_type": resource_type,
                    "resource_id": resource_id,
                    "operation": operation,
                    "status": status.value,
                    "reason": reason,
                    "idempotency_key": idempotency_key,
                },
                now,
            )
            row = connection.execute(
                "SELECT * FROM action_records WHERE action_id = ?", (action_id,)
            ).fetchone()
        return _action_from_row(row)

    def finish_action(
        self,
        action_id: str,
        actor_user_id: str,
        status: ActionStatus,
        *,
        evidence_ref: str | None = None,
        error_code: str | None = None,
    ) -> ActionRecord:
        action_id = _required_text("action_id", action_id, 128)
        actor_user_id = _required_text("actor_user_id", actor_user_id, 128)
        _validate_enum("status", status, ActionStatus)
        if status not in {
            ActionStatus.SUCCEEDED, ActionStatus.FAILED,
            ActionStatus.UNVERIFIED, ActionStatus.CANCELLED,
        }:
            raise ValueError("status must be a terminal action status")
        if status is ActionStatus.SUCCEEDED:
            evidence_ref = _required_text("evidence_ref", evidence_ref, 256)
        elif evidence_ref is not None:
            evidence_ref = _required_text("evidence_ref", evidence_ref, 256)
        if error_code is not None:
            error_code = _token("error_code", error_code)

        now = _now()
        with self.store._transaction() as connection:
            row = connection.execute(
                "SELECT * FROM action_records WHERE action_id = ?", (action_id,)
            ).fetchone()
            if row is None:
                raise NotFoundError(f"action {action_id!r} was not found")
            if row["requested_by_user_id"] != actor_user_id:
                self.store._require_room_role(
                    connection, row["room_id"], actor_user_id, {RoomRole.OWNER}
                )
            current = ActionStatus(row["status"])
            if current is not ActionStatus.RUNNING:
                if (
                    current is status
                    and row["evidence_ref"] == evidence_ref
                    and row["error_code"] == error_code
                ):
                    return _action_from_row(row)
                raise ConflictError(f"action is already terminal: {current.value}")
            connection.execute(
                """
                UPDATE action_records
                SET status = ?, updated_at = ?, evidence_ref = ?, error_code = ?
                WHERE action_id = ?
                """,
                (status.value, _to_db(now), evidence_ref, error_code, action_id),
            )
            self._audit(
                connection, row["room_id"], actor_user_id,
                f"action.{status.value}",
                {
                    "action_id": action_id,
                    "status": status.value,
                    "evidence_ref": evidence_ref,
                    "error_code": error_code,
                },
                now,
            )
            updated = connection.execute(
                "SELECT * FROM action_records WHERE action_id = ?", (action_id,)
            ).fetchone()
        return _action_from_row(updated)

    def get_action_record(self, action_id: str, requested_by: str) -> ActionRecord:
        action_id = _required_text("action_id", action_id, 128)
        requested_by = _required_text("requested_by", requested_by, 128)
        with self.store._lock:
            row = self.store._connection.execute(
                "SELECT * FROM action_records WHERE action_id = ?", (action_id,)
            ).fetchone()
            if row is None:
                raise NotFoundError(f"action {action_id!r} was not found")
            if row["requested_by_user_id"] != requested_by:
                self.store._require_room_role(
                    self.store._connection, row["room_id"], requested_by, {RoomRole.OWNER}
                )
        return _action_from_row(row)

    def list_audit_events(
        self, room_id: str, requested_by: str, *, limit: int = 100
    ) -> tuple[AuditEvent, ...]:
        room_id = _required_text("room_id", room_id, 128)
        requested_by = _required_text("requested_by", requested_by, 128)
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 1000:
            raise ValueError("limit must be an integer from 1 to 1000")
        with self.store._lock:
            self.store._require_room_role(
                self.store._connection, room_id, requested_by, {RoomRole.OWNER}
            )
            rows = self.store._connection.execute(
                """
                SELECT * FROM audit_events WHERE room_id = ?
                ORDER BY created_at, event_id LIMIT ?
                """,
                (room_id, limit),
            ).fetchall()
        return tuple(_audit_from_row(row) for row in rows)

    def _validate_grant_principal(
        self,
        connection: sqlite3.Connection,
        room_id: str,
        principal_type: PrincipalType,
        principal_id: str,
    ) -> None:
        if principal_type is PrincipalType.USER:
            row = connection.execute(
                "SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?",
                (room_id, principal_id),
            ).fetchone()
            if row is None:
                raise AccessDeniedError("permission principal must be a member of the room")
            return
        row = self.store._session_row(connection, principal_id)
        if row is None:
            raise NotFoundError(f"agent session {principal_id!r} was not found")
        if row["room_id"] != room_id:
            raise AccessDeniedError("agent session does not belong to this room")

    def _validate_action_actor(
        self,
        connection: sqlite3.Connection,
        room_id: str,
        actor_user_id: str,
        principal_type: PrincipalType,
        principal_id: str,
    ) -> None:
        self.store._require_room_role(
            connection, room_id, actor_user_id, {RoomRole.OWNER, RoomRole.EDITOR}
        )
        if principal_type is PrincipalType.USER:
            if principal_id != actor_user_id:
                raise AccessDeniedError("user principal must match the authenticated user")
            return
        row = self.store._session_row(connection, principal_id)
        if row is None:
            raise NotFoundError(f"agent session {principal_id!r} was not found")
        if row["room_id"] != room_id or row["owner_user_id"] != actor_user_id:
            raise AccessDeniedError("agent session must be owned by the authenticated user in this room")
        if SessionStatus(row["status"]) not in {SessionStatus.READY, SessionStatus.BUSY}:
            raise ConflictError("agent session must be ready or busy to request an action")

    @staticmethod
    def _evaluate(
        connection: sqlite3.Connection,
        room_id: str,
        principal_type: PrincipalType,
        principal_id: str,
        resource_type: str,
        resource_id: str,
        operation: str,
        at: datetime,
    ) -> tuple[bool, str]:
        rows = connection.execute(
            """
            SELECT effect FROM action_permission_grants
            WHERE room_id = ? AND principal_type = ? AND principal_id = ?
              AND resource_type IN (?, '*') AND resource_id IN (?, '*')
              AND operation = ? AND revoked_at IS NULL
              AND (expires_at IS NULL OR expires_at > ?)
            """,
            (
                room_id, principal_type.value, principal_id,
                resource_type, resource_id, operation, _to_db(at),
            ),
        ).fetchall()
        if any(row["effect"] == PermissionEffect.DENY.value for row in rows):
            return False, "explicit_deny"
        if any(row["effect"] == PermissionEffect.ALLOW.value for row in rows):
            return True, "matching_allow_grant"
        return False, "no_matching_grant"

    @staticmethod
    def _audit(
        connection: sqlite3.Connection,
        room_id: str,
        actor_user_id: str,
        event_type: str,
        details: dict[str, object],
        created_at: datetime,
    ) -> str:
        event_id = _new_id("audit")
        details_json = json.dumps(details, sort_keys=True, separators=(",", ":"))
        connection.execute(
            """
            INSERT INTO audit_events (
                event_id, room_id, actor_user_id, event_type, details_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                event_id, room_id, actor_user_id, event_type,
                details_json, _to_db(created_at),
            ),
        )
        return event_id


def _validate_action_request(
    room_id: str,
    actor_user_id: str,
    principal_type: PrincipalType,
    principal_id: str,
    resource_type: str,
    resource_id: str,
    operation: str,
) -> tuple[str, str, PrincipalType, str, str, str, str]:
    room_id = _required_text("room_id", room_id, 128)
    actor_user_id = _required_text("actor_user_id", actor_user_id, 128)
    _validate_enum("principal_type", principal_type, PrincipalType)
    return (
        room_id,
        actor_user_id,
        principal_type,
        _required_text("principal_id", principal_id, 128),
        _token("resource_type", resource_type),
        _required_text("resource_id", resource_id, 256),
        _token("operation", operation),
    )


def _validate_enum(name: str, value: object, enum_type: type[Enum]) -> None:
    if not isinstance(value, enum_type):
        raise ValueError(f"{name} must be a {enum_type.__name__}")


def _token(name: str, value: object) -> str:
    result = _required_text(name, value, 128)
    if not _TOKEN_RE.fullmatch(result):
        raise ValueError(f"{name} must be a lowercase identifier")
    return result


def _aware_datetime(name: str, value: datetime) -> None:
    if not isinstance(value, datetime) or value.tzinfo is None or value.utcoffset() is None:
        raise ValueError(f"{name} must be timezone-aware")


def _grant_from_row(row: sqlite3.Row) -> ActionPermissionGrant:
    return ActionPermissionGrant(
        row["grant_id"], row["room_id"], PrincipalType(row["principal_type"]),
        row["principal_id"], row["resource_type"], row["resource_id"],
        row["operation"], PermissionEffect(row["effect"]),
        row["granted_by_user_id"], _from_db(row["created_at"]),
        _from_db(row["expires_at"]) if row["expires_at"] else None,
        _from_db(row["revoked_at"]) if row["revoked_at"] else None,
    )


def _action_from_row(row: sqlite3.Row) -> ActionRecord:
    return ActionRecord(
        row["action_id"], row["room_id"], row["requested_by_user_id"],
        PrincipalType(row["principal_type"]), row["principal_id"],
        row["resource_type"], row["resource_id"], row["operation"],
        row["idempotency_key"], ActionStatus(row["status"]),
        _from_db(row["created_at"]), _from_db(row["updated_at"]),
        row["evidence_ref"], row["error_code"],
    )


def _audit_from_row(row: sqlite3.Row) -> AuditEvent:
    return AuditEvent(
        row["event_id"], row["room_id"], row["actor_user_id"],
        row["event_type"], row["details_json"], _from_db(row["created_at"]),
    )
