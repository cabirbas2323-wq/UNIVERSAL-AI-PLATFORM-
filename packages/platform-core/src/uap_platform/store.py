"""SQLite-backed reference store for workspaces, rooms, sessions, and messages.

The store persists platform metadata, not model prompts, provider credentials,
or private conversation transcripts. Authentication is supplied by the host;
all methods take an authenticated user ID and enforce workspace/room roles.
"""

from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
import re
import sqlite3
from threading import RLock
from typing import Iterator
from uuid import uuid4

from .models import (
    AccessDeniedError,
    AgentMessage,
    AgentSession,
    ConflictError,
    InvalidTransitionError,
    NotFoundError,
    Room,
    RoomRole,
    SessionStatus,
    Workspace,
    WorkspaceRole,
)


_PROVIDER_RE = re.compile(r"^[a-z][a-z0-9_-]{0,63}$")
_ACTIVE_SESSION_STATES = {SessionStatus.READY, SessionStatus.BUSY}
_ALLOWED_TRANSITIONS = {
    SessionStatus.CREATED: {SessionStatus.CONNECTING, SessionStatus.STOPPED},
    SessionStatus.CONNECTING: {SessionStatus.READY, SessionStatus.FAILED, SessionStatus.STOPPED},
    SessionStatus.READY: {SessionStatus.BUSY, SessionStatus.FAILED, SessionStatus.STOPPED},
    SessionStatus.BUSY: {SessionStatus.READY, SessionStatus.FAILED, SessionStatus.STOPPED},
    SessionStatus.FAILED: {SessionStatus.CONNECTING, SessionStatus.STOPPED},
    SessionStatus.STOPPED: set(),
}


class SQLitePlatformStore:
    """Thread-safe SQLite persistence for the first room/session vertical slice.

    Every operation uses a transaction where state changes. This class does
    not authenticate users, launch external agents, or decide tasks. Callers
    must pass the user ID from a trusted authentication layer.
    """

    SCHEMA_VERSION = 1

    def __init__(self, database: str | Path = ":memory:") -> None:
        self._lock = RLock()
        self._connection = sqlite3.connect(
            str(database), timeout=10, isolation_level=None, check_same_thread=False
        )
        self._connection.row_factory = sqlite3.Row
        self._connection.execute("PRAGMA foreign_keys = ON")
        self._initialize_schema()

    def _initialize_schema(self) -> None:
        current_version = self._connection.execute("PRAGMA user_version").fetchone()[0]
        if current_version > self.SCHEMA_VERSION:
            raise RuntimeError(
                f"Database schema {current_version} is newer than supported schema {self.SCHEMA_VERSION}"
            )
        self._connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS workspaces (
                workspace_id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                owner_user_id TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS workspace_members (
                workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
                user_id TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
                PRIMARY KEY (workspace_id, user_id)
            );
            CREATE TABLE IF NOT EXISTS rooms (
                room_id TEXT PRIMARY KEY,
                workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                owner_user_id TEXT NOT NULL,
                template_id TEXT,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS room_members (
                room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
                user_id TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
                PRIMARY KEY (room_id, user_id)
            );
            CREATE TABLE IF NOT EXISTS agent_sessions (
                session_id TEXT PRIMARY KEY,
                room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
                owner_user_id TEXT NOT NULL,
                provider TEXT NOT NULL,
                label TEXT NOT NULL,
                status TEXT NOT NULL CHECK (
                    status IN ('created', 'connecting', 'ready', 'busy', 'failed', 'stopped')
                ),
                messaging_enabled INTEGER NOT NULL DEFAULT 0 CHECK (messaging_enabled IN (0, 1)),
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE (session_id, room_id)
            );
            CREATE TABLE IF NOT EXISTS agent_messages (
                message_id TEXT PRIMARY KEY,
                room_id TEXT NOT NULL,
                sender_session_id TEXT NOT NULL,
                recipient_session_id TEXT NOT NULL,
                body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
                created_at TEXT NOT NULL,
                FOREIGN KEY (sender_session_id, room_id)
                    REFERENCES agent_sessions(session_id, room_id) ON DELETE CASCADE,
                FOREIGN KEY (recipient_session_id, room_id)
                    REFERENCES agent_sessions(session_id, room_id) ON DELETE CASCADE,
                CHECK (sender_session_id <> recipient_session_id)
            );
            CREATE INDEX IF NOT EXISTS idx_rooms_workspace ON rooms(workspace_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_sessions_room ON agent_sessions(room_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_messages_recipient
                ON agent_messages(recipient_session_id, created_at);
            """
        )
        self._connection.execute(f"PRAGMA user_version = {self.SCHEMA_VERSION}")

    @contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                yield self._connection
            except Exception:
                self._connection.execute("ROLLBACK")
                raise
            else:
                self._connection.execute("COMMIT")

    def create_workspace(
        self, name: str, owner_user_id: str, *, workspace_id: str | None = None
    ) -> Workspace:
        name = _required_text("name", name, 120)
        owner_user_id = _required_text("owner_user_id", owner_user_id, 128)
        workspace_id = _required_text("workspace_id", workspace_id or _new_id("ws"), 128)
        created_at = _now()
        try:
            with self._transaction() as connection:
                connection.execute(
                    "INSERT INTO workspaces VALUES (?, ?, ?, ?)",
                    (workspace_id, name, owner_user_id, _to_db(created_at)),
                )
                connection.execute(
                    "INSERT INTO workspace_members VALUES (?, ?, ?)",
                    (workspace_id, owner_user_id, WorkspaceRole.OWNER.value),
                )
        except sqlite3.IntegrityError as exc:
            raise ConflictError(f"workspace {workspace_id!r} already exists") from exc
        return Workspace(workspace_id, name, owner_user_id, created_at)

    def add_workspace_member(
        self, workspace_id: str, actor_user_id: str, member_user_id: str, role: WorkspaceRole
    ) -> None:
        workspace_id = _required_text("workspace_id", workspace_id, 128)
        actor_user_id = _required_text("actor_user_id", actor_user_id, 128)
        member_user_id = _required_text("member_user_id", member_user_id, 128)
        if not isinstance(role, WorkspaceRole) or role is WorkspaceRole.OWNER:
            raise ValueError("new workspace members must have editor or viewer role")
        with self._transaction() as connection:
            self._require_workspace_role(
                connection, workspace_id, actor_user_id, {WorkspaceRole.OWNER}
            )
            owner = connection.execute(
                "SELECT owner_user_id FROM workspaces WHERE workspace_id = ?",
                (workspace_id,),
            ).fetchone()["owner_user_id"]
            if member_user_id == owner:
                raise ValueError("workspace owner role cannot be changed")
            connection.execute(
                """
                INSERT INTO workspace_members (workspace_id, user_id, role)
                VALUES (?, ?, ?)
                ON CONFLICT(workspace_id, user_id) DO UPDATE SET role = excluded.role
                """,
                (workspace_id, member_user_id, role.value),
            )

    def create_room(
        self, workspace_id: str, actor_user_id: str, name: str,
        *, template_id: str | None = None, room_id: str | None = None,
    ) -> Room:
        workspace_id = _required_text("workspace_id", workspace_id, 128)
        actor_user_id = _required_text("actor_user_id", actor_user_id, 128)
        name = _required_text("name", name, 120)
        if template_id is not None:
            template_id = _required_text("template_id", template_id, 128)
        room_id = _required_text("room_id", room_id or _new_id("room"), 128)
        created_at = _now()
        try:
            with self._transaction() as connection:
                self._require_workspace_role(
                    connection, workspace_id, actor_user_id,
                    {WorkspaceRole.OWNER, WorkspaceRole.EDITOR},
                )
                connection.execute(
                    "INSERT INTO rooms VALUES (?, ?, ?, ?, ?, ?)",
                    (room_id, workspace_id, name, actor_user_id, template_id, _to_db(created_at)),
                )
                connection.execute(
                    "INSERT INTO room_members VALUES (?, ?, ?)",
                    (room_id, actor_user_id, RoomRole.OWNER.value),
                )
        except sqlite3.IntegrityError as exc:
            raise ConflictError(f"room {room_id!r} already exists") from exc
        return Room(room_id, workspace_id, name, actor_user_id, template_id, created_at)

    def add_room_member(
        self, room_id: str, actor_user_id: str, member_user_id: str, role: RoomRole
    ) -> None:
        room_id = _required_text("room_id", room_id, 128)
        actor_user_id = _required_text("actor_user_id", actor_user_id, 128)
        member_user_id = _required_text("member_user_id", member_user_id, 128)
        if not isinstance(role, RoomRole) or role is RoomRole.OWNER:
            raise ValueError("new room members must have editor or viewer role")
        with self._transaction() as connection:
            self._require_room_role(connection, room_id, actor_user_id, {RoomRole.OWNER})
            room = connection.execute(
                "SELECT workspace_id, owner_user_id FROM rooms WHERE room_id = ?",
                (room_id,),
            ).fetchone()
            if member_user_id == room["owner_user_id"]:
                raise ValueError("room owner role cannot be changed")
            workspace_member = connection.execute(
                "SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?",
                (room["workspace_id"], member_user_id),
            ).fetchone()
            if workspace_member is None:
                raise AccessDeniedError("room members must first belong to the workspace")
            connection.execute(
                """
                INSERT INTO room_members (room_id, user_id, role)
                VALUES (?, ?, ?)
                ON CONFLICT(room_id, user_id) DO UPDATE SET role = excluded.role
                """,
                (room_id, member_user_id, role.value),
            )

    def get_room(self, room_id: str, requested_by: str) -> Room:
        room_id = _required_text("room_id", room_id, 128)
        requested_by = _required_text("requested_by", requested_by, 128)
        with self._lock:
            self._require_room_role(
                self._connection, room_id, requested_by,
                {RoomRole.OWNER, RoomRole.EDITOR, RoomRole.VIEWER},
            )
            row = self._connection.execute(
                "SELECT * FROM rooms WHERE room_id = ?", (room_id,)
            ).fetchone()
        return _room_from_row(row)

    def list_rooms(self, workspace_id: str, requested_by: str) -> tuple[Room, ...]:
        workspace_id = _required_text("workspace_id", workspace_id, 128)
        requested_by = _required_text("requested_by", requested_by, 128)
        with self._lock:
            self._require_workspace_role(
                self._connection, workspace_id, requested_by,
                {WorkspaceRole.OWNER, WorkspaceRole.EDITOR, WorkspaceRole.VIEWER},
            )
            rows = self._connection.execute(
                """
                SELECT r.* FROM rooms r
                JOIN room_members rm ON rm.room_id = r.room_id
                WHERE r.workspace_id = ? AND rm.user_id = ?
                ORDER BY r.created_at, r.room_id
                """,
                (workspace_id, requested_by),
            ).fetchall()
        return tuple(_room_from_row(row) for row in rows)

    def create_agent_session(
        self, room_id: str, actor_user_id: str, provider: str, label: str,
        *, session_id: str | None = None,
    ) -> AgentSession:
        room_id = _required_text("room_id", room_id, 128)
        actor_user_id = _required_text("actor_user_id", actor_user_id, 128)
        provider = _required_text("provider", provider, 64).lower()
        if not _PROVIDER_RE.fullmatch(provider):
            raise ValueError("provider must be a lowercase provider identifier")
        label = _required_text("label", label, 120)
        session_id = _required_text("session_id", session_id or _new_id("session"), 128)
        created_at = _now()
        try:
            with self._transaction() as connection:
                self._require_room_role(
                    connection, room_id, actor_user_id,
                    {RoomRole.OWNER, RoomRole.EDITOR},
                )
                connection.execute(
                    """
                    INSERT INTO agent_sessions (
                        session_id, room_id, owner_user_id, provider, label,
                        status, messaging_enabled, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
                    """,
                    (
                        session_id, room_id, actor_user_id, provider, label,
                        SessionStatus.CREATED.value, _to_db(created_at), _to_db(created_at),
                    ),
                )
        except sqlite3.IntegrityError as exc:
            raise ConflictError(f"agent session {session_id!r} already exists") from exc
        return AgentSession(
            session_id, room_id, actor_user_id, provider, label,
            SessionStatus.CREATED, False, created_at, created_at,
        )

    def get_agent_session(self, session_id: str, requested_by: str) -> AgentSession:
        session_id = _required_text("session_id", session_id, 128)
        requested_by = _required_text("requested_by", requested_by, 128)
        with self._lock:
            row = self._session_row(self._connection, session_id)
            if row is None:
                raise NotFoundError(f"agent session {session_id!r} was not found")
            if row["owner_user_id"] != requested_by:
                raise AccessDeniedError("agent session details are private to its owner")
        return _session_from_row(row)

    def list_room_sessions(self, room_id: str, requested_by: str) -> tuple[AgentSession, ...]:
        room_id = _required_text("room_id", room_id, 128)
        requested_by = _required_text("requested_by", requested_by, 128)
        with self._lock:
            self._require_room_role(
                self._connection, room_id, requested_by,
                {RoomRole.OWNER, RoomRole.EDITOR, RoomRole.VIEWER},
            )
            rows = self._connection.execute(
                "SELECT * FROM agent_sessions WHERE room_id = ? ORDER BY created_at, session_id",
                (room_id,),
            ).fetchall()
        return tuple(_session_from_row(row) for row in rows)

    def update_agent_session_status(
        self, session_id: str, actor_user_id: str, status: SessionStatus
    ) -> AgentSession:
        session_id = _required_text("session_id", session_id, 128)
        actor_user_id = _required_text("actor_user_id", actor_user_id, 128)
        if not isinstance(status, SessionStatus):
            raise ValueError("status must be a SessionStatus value")
        with self._transaction() as connection:
            row = self._session_row(connection, session_id)
            if row is None:
                raise NotFoundError(f"agent session {session_id!r} was not found")
            if row["owner_user_id"] != actor_user_id:
                self._require_room_role(connection, row["room_id"], actor_user_id, {RoomRole.OWNER})
                if status is not SessionStatus.STOPPED:
                    raise AccessDeniedError(
                        "room owners may stop another user's session but cannot impersonate its lifecycle"
                    )
            current = SessionStatus(row["status"])
            if status not in _ALLOWED_TRANSITIONS[current]:
                raise InvalidTransitionError(
                    f"cannot change session status from {current.value} to {status.value}"
                )
            updated_at = _now()
            messaging_enabled = (
                0 if status in {SessionStatus.FAILED, SessionStatus.STOPPED}
                else row["messaging_enabled"]
            )
            connection.execute(
                """
                UPDATE agent_sessions
                SET status = ?, messaging_enabled = ?, updated_at = ?
                WHERE session_id = ?
                """,
                (status.value, messaging_enabled, _to_db(updated_at), session_id),
            )
            updated = self._session_row(connection, session_id)
        return _session_from_row(updated)

    def set_agent_messaging(
        self, session_id: str, actor_user_id: str, enabled: bool
    ) -> AgentSession:
        session_id = _required_text("session_id", session_id, 128)
        actor_user_id = _required_text("actor_user_id", actor_user_id, 128)
        if not isinstance(enabled, bool):
            raise ValueError("enabled must be a boolean")
        with self._transaction() as connection:
            row = self._session_row(connection, session_id)
            if row is None:
                raise NotFoundError(f"agent session {session_id!r} was not found")
            if row["owner_user_id"] != actor_user_id:
                raise AccessDeniedError("only the session owner may change messaging consent")
            status = SessionStatus(row["status"])
            if enabled and status not in _ACTIVE_SESSION_STATES:
                raise ConflictError("messaging can only be enabled for a ready or busy session")
            connection.execute(
                """
                UPDATE agent_sessions SET messaging_enabled = ?, updated_at = ?
                WHERE session_id = ?
                """,
                (1 if enabled else 0, _to_db(_now()), session_id),
            )
            updated = self._session_row(connection, session_id)
        return _session_from_row(updated)

    def send_agent_message(
        self, sender_session_id: str, recipient_session_id: str,
        actor_user_id: str, body: str,
    ) -> AgentMessage:
        sender_session_id = _required_text("sender_session_id", sender_session_id, 128)
        recipient_session_id = _required_text("recipient_session_id", recipient_session_id, 128)
        actor_user_id = _required_text("actor_user_id", actor_user_id, 128)
        body = _required_text("body", body, 4000)
        if sender_session_id == recipient_session_id:
            raise ValueError("sender and recipient sessions must be different")
        created_at = _now()
        message_id = _new_id("msg")
        with self._transaction() as connection:
            sender = self._session_row(connection, sender_session_id)
            recipient = self._session_row(connection, recipient_session_id)
            if sender is None or recipient is None:
                raise NotFoundError("sender or recipient agent session was not found")
            if sender["owner_user_id"] != actor_user_id:
                raise AccessDeniedError("only the sender session owner may send a message")
            if sender["room_id"] != recipient["room_id"]:
                raise AccessDeniedError("agents may only message sessions in the same room")
            if not sender["messaging_enabled"] or not recipient["messaging_enabled"]:
                raise AccessDeniedError("both agent sessions must opt in to messaging")
            if (
                SessionStatus(sender["status"]) not in _ACTIVE_SESSION_STATES
                or SessionStatus(recipient["status"]) not in _ACTIVE_SESSION_STATES
            ):
                raise ConflictError("both agent sessions must be ready or busy")
            connection.execute(
                """
                INSERT INTO agent_messages (
                    message_id, room_id, sender_session_id,
                    recipient_session_id, body, created_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    message_id, sender["room_id"], sender_session_id,
                    recipient_session_id, body, _to_db(created_at),
                ),
            )
        return AgentMessage(
            message_id, sender["room_id"], sender_session_id,
            recipient_session_id, body, created_at,
        )

    def list_agent_messages(
        self, session_id: str, requested_by: str
    ) -> tuple[AgentMessage, ...]:
        session_id = _required_text("session_id", session_id, 128)
        requested_by = _required_text("requested_by", requested_by, 128)
        with self._lock:
            row = self._session_row(self._connection, session_id)
            if row is None:
                raise NotFoundError(f"agent session {session_id!r} was not found")
            if row["owner_user_id"] != requested_by:
                raise AccessDeniedError("message history is private to the session owner")
            rows = self._connection.execute(
                """
                SELECT * FROM agent_messages
                WHERE sender_session_id = ? OR recipient_session_id = ?
                ORDER BY created_at, message_id
                """,
                (session_id, session_id),
            ).fetchall()
        return tuple(_message_from_row(item) for item in rows)

    def close(self) -> None:
        with self._lock:
            self._connection.close()

    def __enter__(self) -> "SQLitePlatformStore":
        return self

    def __exit__(self, exc_type, exc, traceback) -> None:
        self.close()

    @staticmethod
    def _require_workspace_role(
        connection: sqlite3.Connection, workspace_id: str, user_id: str,
        allowed: set[WorkspaceRole],
    ) -> WorkspaceRole:
        row = connection.execute(
            "SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?",
            (workspace_id, user_id),
        ).fetchone()
        if row is None:
            exists = connection.execute(
                "SELECT 1 FROM workspaces WHERE workspace_id = ?", (workspace_id,)
            ).fetchone()
            if exists is None:
                raise NotFoundError(f"workspace {workspace_id!r} was not found")
            raise AccessDeniedError("user is not a member of this workspace")
        role = WorkspaceRole(row["role"])
        if role not in allowed:
            raise AccessDeniedError("workspace role does not allow this operation")
        return role

    @staticmethod
    def _require_room_role(
        connection: sqlite3.Connection, room_id: str, user_id: str,
        allowed: set[RoomRole],
    ) -> RoomRole:
        row = connection.execute(
            "SELECT role FROM room_members WHERE room_id = ? AND user_id = ?",
            (room_id, user_id),
        ).fetchone()
        if row is None:
            exists = connection.execute(
                "SELECT 1 FROM rooms WHERE room_id = ?", (room_id,)
            ).fetchone()
            if exists is None:
                raise NotFoundError(f"room {room_id!r} was not found")
            raise AccessDeniedError("user is not a member of this room")
        role = RoomRole(row["role"])
        if role not in allowed:
            raise AccessDeniedError("room role does not allow this operation")
        return role

    @staticmethod
    def _session_row(connection: sqlite3.Connection, session_id: str) -> sqlite3.Row | None:
        return connection.execute(
            "SELECT * FROM agent_sessions WHERE session_id = ?", (session_id,)
        ).fetchone()


def _required_text(name: str, value: object, max_length: int) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{name} must not be empty")
    result = value.strip()
    if len(result) > max_length:
        raise ValueError(f"{name} must be at most {max_length} characters")
    return result


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid4().hex}"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _to_db(value: datetime) -> str:
    return value.isoformat(timespec="microseconds")


def _from_db(value: str) -> datetime:
    return datetime.fromisoformat(value)


def _room_from_row(row: sqlite3.Row) -> Room:
    return Room(
        row["room_id"], row["workspace_id"], row["name"],
        row["owner_user_id"], row["template_id"], _from_db(row["created_at"]),
    )


def _session_from_row(row: sqlite3.Row) -> AgentSession:
    return AgentSession(
        row["session_id"], row["room_id"], row["owner_user_id"],
        row["provider"], row["label"], SessionStatus(row["status"]),
        bool(row["messaging_enabled"]), _from_db(row["created_at"]),
        _from_db(row["updated_at"]),
    )


def _message_from_row(row: sqlite3.Row) -> AgentMessage:
    return AgentMessage(
        row["message_id"], row["room_id"], row["sender_session_id"],
        row["recipient_session_id"], row["body"], _from_db(row["created_at"]),
    )
