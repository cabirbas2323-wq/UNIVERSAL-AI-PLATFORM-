"""Persistent, tenant-scoped collaboration primitives.

This module stores collaboration metadata only. Provider credentials, chat history,
and private provider sessions are deliberately not copied into shared workspace data.
An external AI agent decides what to do; this service enforces ownership and room
permissions around the resources that agent may use.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from pathlib import Path
from typing import Iterator
from uuid import uuid4

from uair.events import EventBus, RuntimeEvent
from uair.security import AccessDenied, ResourceNotFound


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _required_text(value: str, field_name: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field_name} is required.")
    return value.strip()


class WorkspaceRole(str, Enum):
    OWNER = "owner"
    ADMIN = "admin"
    MEMBER = "member"
    VIEWER = "viewer"


class RoomVisibility(str, Enum):
    WORKSPACE = "workspace"
    PRIVATE = "private"


class RoomRole(str, Enum):
    MANAGER = "manager"
    MEMBER = "member"
    VIEWER = "viewer"


class AgentVisibility(str, Enum):
    PERSONAL = "personal"
    SHARED = "shared"


class SessionStatus(str, Enum):
    CREATED = "created"
    RUNNING = "running"
    STOPPED = "stopped"
    FAILED = "failed"


class TaskStatus(str, Enum):
    TODO = "todo"
    IN_PROGRESS = "in_progress"
    BLOCKED = "blocked"
    DONE = "done"
    FAILED = "failed"
    CANCELLED = "cancelled"


@dataclass(frozen=True)
class Workspace:
    id: str
    name: str
    owner_user_id: str
    created_at: str


@dataclass(frozen=True)
class Room:
    id: str
    workspace_id: str
    name: str
    kind: str
    visibility: RoomVisibility
    created_by_user_id: str
    created_at: str


@dataclass(frozen=True)
class RegisteredAgent:
    id: str
    workspace_id: str
    owner_user_id: str
    name: str
    provider_id: str
    visibility: AgentVisibility
    shared_execution: bool
    created_at: str


@dataclass(frozen=True)
class AgentSession:
    id: str
    agent_id: str
    room_id: str
    account_owner_user_id: str
    started_by_user_id: str
    status: SessionStatus
    provider_session_id: str | None
    created_at: str
    updated_at: str
    provider_metadata: dict[str, object] = field(default_factory=dict)


@dataclass(frozen=True)
class Task:
    id: str
    workspace_id: str
    room_id: str
    title: str
    description: str
    assigned_agent_id: str | None
    status: TaskStatus
    created_by_user_id: str
    result: str | None
    created_at: str
    updated_at: str


class CollaborationService:
    """SQLite-backed workspace, room, agent metadata, session and task service.

    A single service instance serializes access to its SQLite connection. Multiple
    processes can share a file-backed database; SQLite handles cross-process write
    locking. For larger deployments, replace this storage boundary with a managed
    database and database-enforced tenant policies.
    """

    _TASK_TRANSITIONS = {
        TaskStatus.TODO: {TaskStatus.IN_PROGRESS, TaskStatus.BLOCKED, TaskStatus.CANCELLED},
        TaskStatus.IN_PROGRESS: {
            TaskStatus.BLOCKED, TaskStatus.DONE, TaskStatus.FAILED, TaskStatus.CANCELLED
        },
        TaskStatus.BLOCKED: {
            TaskStatus.TODO, TaskStatus.IN_PROGRESS, TaskStatus.CANCELLED
        },
        TaskStatus.FAILED: {TaskStatus.TODO, TaskStatus.CANCELLED},
        TaskStatus.DONE: set(),
        TaskStatus.CANCELLED: set(),
    }
    _SESSION_TRANSITIONS = {
        SessionStatus.CREATED: {SessionStatus.RUNNING, SessionStatus.FAILED},
        SessionStatus.RUNNING: {SessionStatus.STOPPED, SessionStatus.FAILED},
        SessionStatus.STOPPED: {SessionStatus.RUNNING, SessionStatus.FAILED},
        SessionStatus.FAILED: {SessionStatus.CREATED},
    }

    def __init__(
        self,
        database: str | Path = ":memory:",
        max_agents_per_workspace: int = 50,
    ) -> None:
        if (
            isinstance(max_agents_per_workspace, bool)
            or not isinstance(max_agents_per_workspace, int)
            or max_agents_per_workspace < 1
        ):
            raise ValueError("max_agents_per_workspace must be a positive integer.")
        self.database = str(database)
        self.max_agents_per_workspace = max_agents_per_workspace
        self.events = EventBus(history_limit=1_000)
        self._lock = threading.RLock()
        self._db = sqlite3.connect(
            self.database,
            check_same_thread=False,
            isolation_level=None,
            timeout=5.0,
        )
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA foreign_keys = ON")
        self._db.execute("PRAGMA busy_timeout = 5000")
        if self.database != ":memory:":
            self._db.execute("PRAGMA journal_mode = WAL")
        self._initialize_schema()

    def close(self) -> None:
        with self._lock:
            self._db.close()

    @contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                yield self._db
            except Exception:
                self._db.rollback()
                raise
            else:
                self._db.commit()

    def _initialize_schema(self) -> None:
        schema = """
        CREATE TABLE IF NOT EXISTS workspaces (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            owner_user_id TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS workspace_memberships (
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            user_id TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('owner','admin','member','viewer')),
            created_at TEXT NOT NULL,
            PRIMARY KEY(workspace_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS rooms (
            id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            kind TEXT NOT NULL,
            visibility TEXT NOT NULL CHECK(visibility IN ('workspace','private')),
            created_by_user_id TEXT NOT NULL,
            created_at TEXT NOT NULL,
            UNIQUE(workspace_id, name)
        );
        CREATE TABLE IF NOT EXISTS room_memberships (
            room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
            user_id TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('manager','member','viewer')),
            granted_by_user_id TEXT NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY(room_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS agents (
            id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            owner_user_id TEXT NOT NULL,
            name TEXT NOT NULL,
            provider_id TEXT NOT NULL,
            visibility TEXT NOT NULL CHECK(visibility IN ('personal','shared')),
            shared_execution INTEGER NOT NULL DEFAULT 0 CHECK(shared_execution IN (0,1)),
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS room_agents (
            room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
            agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
            attached_by_user_id TEXT NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY(room_id, agent_id)
        );
        CREATE TABLE IF NOT EXISTS room_plugins (
            room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
            plugin_id TEXT NOT NULL,
            manifest_json TEXT NOT NULL,
            attached_by_user_id TEXT NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY(room_id, plugin_id)
        );
        CREATE TABLE IF NOT EXISTS agent_sessions (
            id TEXT PRIMARY KEY,
            agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
            room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
            account_owner_user_id TEXT NOT NULL,
            started_by_user_id TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('created','running','stopped','failed')),
            provider_session_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            provider_metadata TEXT NOT NULL DEFAULT '{}'
        );
        CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            assigned_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
            status TEXT NOT NULL CHECK(status IN ('todo','in_progress','blocked','done','failed','cancelled')),
            created_by_user_id TEXT NOT NULL,
            result TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rooms_workspace ON rooms(workspace_id);
        CREATE INDEX IF NOT EXISTS idx_agents_workspace ON agents(workspace_id);
        CREATE INDEX IF NOT EXISTS idx_tasks_room_status ON tasks(room_id, status);
        CREATE INDEX IF NOT EXISTS idx_sessions_agent_created ON agent_sessions(agent_id, created_at);
        """
        with self._lock:
            self._db.executescript(schema)
            session_columns = {
                row["name"]
                for row in self._db.execute("PRAGMA table_info(agent_sessions)")
            }
            if "provider_metadata" not in session_columns:
                self._db.execute(
                    "ALTER TABLE agent_sessions ADD COLUMN provider_metadata TEXT NOT NULL DEFAULT '{}'"
                )

    def _workspace_role(self, user_id: str, workspace_id: str) -> WorkspaceRole:
        row = self._db.execute(
            "SELECT role FROM workspace_memberships WHERE workspace_id=? AND user_id=?",
            (workspace_id, user_id),
        ).fetchone()
        if row is None:
            exists = self._db.execute(
                "SELECT 1 FROM workspaces WHERE id=?", (workspace_id,)
            ).fetchone()
            if exists is None:
                raise ResourceNotFound(f"Workspace not found: {workspace_id}")
            raise AccessDenied("You are not a member of this workspace.")
        return WorkspaceRole(row["role"])

    def _room_row(self, room_id: str) -> sqlite3.Row:
        row = self._db.execute("SELECT * FROM rooms WHERE id=?", (room_id,)).fetchone()
        if row is None:
            raise ResourceNotFound(f"Room not found: {room_id}")
        return row

    def _room_role(self, actor_user_id: str, room: sqlite3.Row) -> RoomRole:
        workspace_role = self._workspace_role(actor_user_id, room["workspace_id"])
        if workspace_role in {WorkspaceRole.OWNER, WorkspaceRole.ADMIN}:
            return RoomRole.MANAGER
        membership = self._db.execute(
            "SELECT role FROM room_memberships WHERE room_id=? AND user_id=?",
            (room["id"], actor_user_id),
        ).fetchone()
        if membership is not None:
            return RoomRole(membership["role"])
        if room["visibility"] == RoomVisibility.WORKSPACE.value:
            if workspace_role == WorkspaceRole.VIEWER:
                return RoomRole.VIEWER
            return RoomRole.MEMBER
        raise AccessDenied("You do not have access to this private room.")

    def _require_room_write(self, actor_user_id: str, room: sqlite3.Row) -> RoomRole:
        role = self._room_role(actor_user_id, room)
        if role == RoomRole.VIEWER:
            raise AccessDenied("Viewer access is read-only.")
        return role

    def create_workspace(self, owner_user_id: str, name: str) -> Workspace:
        owner_user_id = _required_text(owner_user_id, "owner_user_id")
        name = _required_text(name, "name")
        workspace_id = str(uuid4())
        created_at = _now()
        with self._transaction() as db:
            db.execute(
                "INSERT INTO workspaces(id,name,owner_user_id,created_at) VALUES(?,?,?,?)",
                (workspace_id, name, owner_user_id, created_at),
            )
            db.execute(
                """INSERT INTO workspace_memberships(workspace_id,user_id,role,created_at)
                   VALUES(?,?,?,?)""",
                (workspace_id, owner_user_id, WorkspaceRole.OWNER.value, created_at),
            )
        return Workspace(workspace_id, name, owner_user_id, created_at)

    def list_workspaces(self, actor_user_id: str) -> tuple[Workspace, ...]:
        actor_user_id = _required_text(actor_user_id, "actor_user_id")
        with self._lock:
            rows = self._db.execute(
                """SELECT w.* FROM workspaces w
                   JOIN workspace_memberships m ON m.workspace_id=w.id
                   WHERE m.user_id=?
                   ORDER BY w.created_at,w.id""",
                (actor_user_id,),
            ).fetchall()
            return tuple(Workspace(**dict(row)) for row in rows)

    def get_workspace(self, actor_user_id: str, workspace_id: str) -> Workspace:
        with self._lock:
            self._workspace_role(actor_user_id, workspace_id)
            row = self._db.execute(
                "SELECT * FROM workspaces WHERE id=?", (workspace_id,)
            ).fetchone()
            if row is None:
                raise ResourceNotFound(f"Workspace not found: {workspace_id}")
            return Workspace(**dict(row))

    def add_workspace_member(
        self,
        actor_user_id: str,
        workspace_id: str,
        user_id: str,
        role: WorkspaceRole = WorkspaceRole.MEMBER,
    ) -> None:
        user_id = _required_text(user_id, "user_id")
        role = WorkspaceRole(role)
        if role == WorkspaceRole.OWNER:
            raise ValueError("Ownership transfer must use a dedicated workflow.")
        with self._transaction() as db:
            actor_role = self._workspace_role(actor_user_id, workspace_id)
            if actor_role not in {WorkspaceRole.OWNER, WorkspaceRole.ADMIN}:
                raise AccessDenied("Only workspace owners or admins can add members.")
            workspace = db.execute(
                "SELECT owner_user_id FROM workspaces WHERE id=?", (workspace_id,)
            ).fetchone()
            if user_id == workspace["owner_user_id"]:
                raise ValueError("The workspace owner's role cannot be changed here.")
            if role == WorkspaceRole.ADMIN and actor_role != WorkspaceRole.OWNER:
                raise AccessDenied("Only the workspace owner can grant admin privileges.")
            db.execute(
                """INSERT INTO workspace_memberships(workspace_id,user_id,role,created_at)
                   VALUES(?,?,?,?)
                   ON CONFLICT(workspace_id,user_id) DO UPDATE SET role=excluded.role""",
                (workspace_id, user_id, role.value, _now()),
            )

    def create_room(
        self,
        actor_user_id: str,
        workspace_id: str,
        name: str,
        kind: str,
        visibility: RoomVisibility = RoomVisibility.WORKSPACE,
    ) -> Room:
        name = _required_text(name, "name")
        kind = _required_text(kind, "kind").lower()
        visibility = RoomVisibility(visibility)
        room_id = str(uuid4())
        created_at = _now()
        with self._transaction() as db:
            role = self._workspace_role(actor_user_id, workspace_id)
            if role == WorkspaceRole.VIEWER:
                raise AccessDenied("Viewer role cannot create rooms.")
            db.execute(
                """INSERT INTO rooms
                   (id,workspace_id,name,kind,visibility,created_by_user_id,created_at)
                   VALUES(?,?,?,?,?,?,?)""",
                (room_id, workspace_id, name, kind, visibility.value, actor_user_id, created_at),
            )
            # The creator remains the room manager for both workspace-visible
            # and private rooms. Workspace admins/owners retain their inherited authority.
            db.execute(
                """INSERT INTO room_memberships
                   (room_id,user_id,role,granted_by_user_id,created_at)
                   VALUES(?,?,?,?,?)""",
                (room_id, actor_user_id, RoomRole.MANAGER.value, actor_user_id, created_at),
            )
        room = Room(
            room_id, workspace_id, name, kind, visibility, actor_user_id, created_at
        )
        self.events.publish(
            RuntimeEvent(
                topic="collaboration.changed",
                environment_id="collaboration",
                payload={
                    "room_id": room_id,
                    "event_type": "room.created",
                    "room_name": name,
                },
            )
        )
        return room

    def add_room_member(
        self,
        actor_user_id: str,
        room_id: str,
        user_id: str,
        role: RoomRole = RoomRole.MEMBER,
    ) -> None:
        user_id = _required_text(user_id, "user_id")
        role = RoomRole(role)
        with self._transaction() as db:
            room = self._room_row(room_id)
            actor_role = self._room_role(actor_user_id, room)
            if actor_role != RoomRole.MANAGER:
                raise AccessDenied("Only room managers can change room membership.")
            try:
                self._workspace_role(user_id, room["workspace_id"])
            except AccessDenied as exc:
                raise AccessDenied("Room members must belong to the workspace.") from exc
            db.execute(
                """INSERT INTO room_memberships
                   (room_id,user_id,role,granted_by_user_id,created_at)
                   VALUES(?,?,?,?,?)
                   ON CONFLICT(room_id,user_id) DO UPDATE SET
                   role=excluded.role,granted_by_user_id=excluded.granted_by_user_id""",
                (room_id, user_id, role.value, actor_user_id, _now()),
            )

    def list_rooms(self, actor_user_id: str, workspace_id: str) -> tuple[Room, ...]:
        with self._lock:
            workspace_role = self._workspace_role(actor_user_id, workspace_id)
            rows = self._db.execute(
                "SELECT * FROM rooms WHERE workspace_id=? ORDER BY created_at,id",
                (workspace_id,),
            ).fetchall()
            visible = []
            for row in rows:
                if workspace_role in {WorkspaceRole.OWNER, WorkspaceRole.ADMIN}:
                    visible.append(self._room_from_row(row))
                elif row["visibility"] == RoomVisibility.WORKSPACE.value:
                    visible.append(self._room_from_row(row))
                else:
                    has_access = self._db.execute(
                        "SELECT 1 FROM room_memberships WHERE room_id=? AND user_id=?",
                        (row["id"], actor_user_id),
                    ).fetchone()
                    if has_access:
                        visible.append(self._room_from_row(row))
            return tuple(visible)

    def get_room(self, actor_user_id: str, room_id: str) -> Room:
        with self._lock:
            row = self._room_row(room_id)
            self._room_role(actor_user_id, row)
            return self._room_from_row(row)

    @staticmethod
    def _room_from_row(row: sqlite3.Row) -> Room:
        return Room(
            id=row["id"],
            workspace_id=row["workspace_id"],
            name=row["name"],
            kind=row["kind"],
            visibility=RoomVisibility(row["visibility"]),
            created_by_user_id=row["created_by_user_id"],
            created_at=row["created_at"],
        )

    def register_agent(
        self,
        actor_user_id: str,
        workspace_id: str,
        name: str,
        provider_id: str,
        visibility: AgentVisibility = AgentVisibility.PERSONAL,
        shared_execution: bool = False,
    ) -> RegisteredAgent:
        name = _required_text(name, "name")
        provider_id = _required_text(provider_id, "provider_id").lower()
        visibility = AgentVisibility(visibility)
        if visibility == AgentVisibility.PERSONAL and shared_execution:
            raise ValueError("Personal agents cannot enable shared execution.")
        agent_id = str(uuid4())
        created_at = _now()
        with self._transaction() as db:
            role = self._workspace_role(actor_user_id, workspace_id)
            if role == WorkspaceRole.VIEWER:
                raise AccessDenied("Viewer role cannot register agents.")
            current_agent_count = db.execute(
                "SELECT COUNT(*) AS count FROM agents WHERE workspace_id=?",
                (workspace_id,),
            ).fetchone()["count"]
            if current_agent_count >= self.max_agents_per_workspace:
                raise ValueError(
                    f"Workspace agent limit reached ({self.max_agents_per_workspace})."
                )
            db.execute(
                """INSERT INTO agents
                   (id,workspace_id,owner_user_id,name,provider_id,visibility,shared_execution,created_at)
                   VALUES(?,?,?,?,?,?,?,?)""",
                (
                    agent_id, workspace_id, actor_user_id, name, provider_id,
                    visibility.value, int(shared_execution), created_at,
                ),
            )
        return RegisteredAgent(
            agent_id, workspace_id, actor_user_id, name, provider_id,
            visibility, shared_execution, created_at,
        )

    def get_agent(self, actor_user_id: str, agent_id: str) -> RegisteredAgent:
        with self._lock:
            row = self._db.execute("SELECT * FROM agents WHERE id=?", (agent_id,)).fetchone()
            if row is None:
                raise ResourceNotFound(f"Agent not found: {agent_id}")
            self._workspace_role(actor_user_id, row["workspace_id"])
            if (
                row["visibility"] == AgentVisibility.PERSONAL.value
                and actor_user_id != row["owner_user_id"]
            ):
                raise AccessDenied("Personal agent metadata is visible only to its owner.")
            return RegisteredAgent(
                id=row["id"],
                workspace_id=row["workspace_id"],
                owner_user_id=row["owner_user_id"],
                name=row["name"],
                provider_id=row["provider_id"],
                visibility=AgentVisibility(row["visibility"]),
                shared_execution=bool(row["shared_execution"]),
                created_at=row["created_at"],
            )

    def list_agents(
        self, actor_user_id: str, room_id: str
    ) -> tuple[RegisteredAgent, ...]:
        """List agents attached to a room without exposing other owners' personal agents."""
        with self._lock:
            room = self._room_row(room_id)
            self._room_role(actor_user_id, room)
            rows = self._db.execute(
                """SELECT a.* FROM agents a
                   JOIN room_agents ra ON ra.agent_id=a.id
                   WHERE ra.room_id=? ORDER BY a.rowid""",
                (room_id,),
            ).fetchall()
            visible = []
            for row in rows:
                if (
                    row["visibility"] == AgentVisibility.PERSONAL.value
                    and row["owner_user_id"] != actor_user_id
                ):
                    continue
                visible.append(
                    RegisteredAgent(
                        id=row["id"],
                        workspace_id=row["workspace_id"],
                        owner_user_id=row["owner_user_id"],
                        name=row["name"],
                        provider_id=row["provider_id"],
                        visibility=AgentVisibility(row["visibility"]),
                        shared_execution=bool(row["shared_execution"]),
                        created_at=row["created_at"],
                    )
                )
            return tuple(visible)

    def attach_agent_to_room(
        self, actor_user_id: str, room_id: str, agent_id: str
    ) -> None:
        with self._transaction() as db:
            room = self._room_row(room_id)
            self._require_room_write(actor_user_id, room)
            agent = db.execute("SELECT * FROM agents WHERE id=?", (agent_id,)).fetchone()
            if agent is None:
                raise ResourceNotFound(f"Agent not found: {agent_id}")
            if agent["workspace_id"] != room["workspace_id"]:
                raise ValueError("Agent and room must belong to the same workspace.")
            if actor_user_id != agent["owner_user_id"]:
                actor_role = self._workspace_role(actor_user_id, room["workspace_id"])
                if actor_role not in {WorkspaceRole.OWNER, WorkspaceRole.ADMIN}:
                    raise AccessDenied("Only the agent owner or a workspace admin can attach it.")
            db.execute(
                """INSERT OR IGNORE INTO room_agents
                   (room_id,agent_id,attached_by_user_id,created_at) VALUES(?,?,?,?)""",
                (room_id, agent_id, actor_user_id, _now()),
            )

    def attach_plugin_to_room(
        self, actor_user_id: str, room_id: str, manifest: object
    ) -> None:
        """Enable a validated plugin manifest in a room after manager approval."""
        from uair.plugins import PluginManifest

        if not isinstance(manifest, PluginManifest):
            raise TypeError("Only PluginManifest instances can be attached.")
        manifest = PluginManifest.from_dict({
            "id": manifest.id,
            "name": manifest.name,
            "category": manifest.category,
            "version": manifest.version,
            "tools": list(manifest.tools),
            "required_permissions": list(manifest.required_permissions),
        })
        with self._transaction() as db:
            room = self._room_row(room_id)
            if self._room_role(actor_user_id, room) != RoomRole.MANAGER:
                raise AccessDenied("Only room managers can enable plugin tools.")
            payload = {
                "id": manifest.id,
                "name": manifest.name,
                "category": manifest.category,
                "version": manifest.version,
                "tools": list(manifest.tools),
                "required_permissions": list(manifest.required_permissions),
            }
            db.execute(
                """INSERT INTO room_plugins
                   (room_id,plugin_id,manifest_json,attached_by_user_id,created_at)
                   VALUES(?,?,?,?,?)""",
                (room_id, manifest.id, json.dumps(payload, sort_keys=True), actor_user_id, _now()),
            )

    def list_room_plugins(self, actor_user_id: str, room_id: str) -> tuple[object, ...]:
        """Return metadata for enabled room plugins; never load plugin code."""
        from uair.plugins import PluginManifest

        with self._lock:
            room = self._room_row(room_id)
            self._room_role(actor_user_id, room)
            rows = self._db.execute(
                "SELECT manifest_json FROM room_plugins WHERE room_id=? ORDER BY plugin_id",
                (room_id,),
            ).fetchall()
            return tuple(
                PluginManifest.from_dict(json.loads(row["manifest_json"])) for row in rows
            )

    def create_session(
        self, actor_user_id: str, agent_id: str, room_id: str
    ) -> AgentSession:
        session_id = str(uuid4())
        now = _now()
        with self._transaction() as db:
            room = self._room_row(room_id)
            self._require_room_write(actor_user_id, room)
            agent = db.execute("SELECT * FROM agents WHERE id=?", (agent_id,)).fetchone()
            if agent is None:
                raise ResourceNotFound(f"Agent not found: {agent_id}")
            if agent["workspace_id"] != room["workspace_id"]:
                raise ValueError("Agent and room must belong to the same workspace.")
            attached = db.execute(
                "SELECT 1 FROM room_agents WHERE room_id=? AND agent_id=?",
                (room_id, agent_id),
            ).fetchone()
            if attached is None:
                raise ValueError("Agent must be attached to the room before starting a session.")
            if actor_user_id != agent["owner_user_id"]:
                if agent["visibility"] != AgentVisibility.SHARED.value:
                    raise AccessDenied("Personal agents can only be started by their account owner.")
                if not agent["shared_execution"]:
                    raise AccessDenied("The account owner has not enabled shared execution.")
            db.execute(
                """INSERT INTO agent_sessions
                   (id,agent_id,room_id,account_owner_user_id,started_by_user_id,status,
                    provider_session_id,created_at,updated_at)
                   VALUES(?,?,?,?,?,?,?,?,?)""",
                (
                    session_id, agent_id, room_id, agent["owner_user_id"],
                    actor_user_id, SessionStatus.CREATED.value, None, now, now,
                ),
            )
            row = db.execute(
                "SELECT * FROM agent_sessions WHERE id=?", (session_id,)
            ).fetchone()
        return self._session_from_row(row)

    def get_session(self, actor_user_id: str, session_id: str) -> AgentSession:
        with self._lock:
            row = self._db.execute(
                """SELECT s.*, a.owner_user_id, a.visibility, a.shared_execution
                   FROM agent_sessions s JOIN agents a ON a.id=s.agent_id
                   WHERE s.id=?""",
                (session_id,),
            ).fetchone()
            if row is None:
                raise ResourceNotFound(f"Session not found: {session_id}")
            room = self._room_row(row["room_id"])
            self._room_role(actor_user_id, room)
            if actor_user_id != row["owner_user_id"]:
                if row["visibility"] != AgentVisibility.SHARED.value or not row["shared_execution"]:
                    raise AccessDenied("This agent session is not shared with you.")
            return self._session_from_row(row)

    def update_session_status(
        self,
        actor_user_id: str,
        session_id: str,
        status: SessionStatus,
        provider_session_id: str | None = None,
        provider_metadata: dict[str, object] | None = None,
    ) -> AgentSession:
        status = SessionStatus(status)
        with self._transaction() as db:
            row = db.execute(
                """SELECT s.*, a.owner_user_id FROM agent_sessions s
                   JOIN agents a ON a.id=s.agent_id WHERE s.id=?""",
                (session_id,),
            ).fetchone()
            if row is None:
                raise ResourceNotFound(f"Session not found: {session_id}")
            if actor_user_id != row["owner_user_id"]:
                raise AccessDenied("Only the agent account owner can change provider session state.")
            current = SessionStatus(row["status"])
            if status not in self._SESSION_TRANSITIONS[current]:
                raise ValueError(f"Invalid session transition: {current.value} -> {status.value}")
            if provider_session_id is not None:
                provider_session_id = _required_text(provider_session_id, "provider_session_id")
            if provider_metadata is not None:
                if not isinstance(provider_metadata, dict):
                    raise ValueError("provider_metadata must be an object.")
                try:
                    encoded_metadata = json.dumps(
                        provider_metadata, ensure_ascii=False, separators=(",", ":")
                    )
                except (TypeError, ValueError) as exc:
                    raise ValueError("provider_metadata must contain JSON-compatible values.") from exc
                if len(encoded_metadata) > 8_192:
                    raise ValueError("provider_metadata exceeds the 8 KiB limit.")
            else:
                encoded_metadata = row["provider_metadata"] or "{}"
            db.execute(
                """UPDATE agent_sessions
                   SET status=?,provider_session_id=?,provider_metadata=?,updated_at=?
                   WHERE id=?""",
                (
                    status.value,
                    provider_session_id or row["provider_session_id"],
                    encoded_metadata,
                    _now(),
                    session_id,
                ),
            )
            updated = db.execute(
                "SELECT * FROM agent_sessions WHERE id=?", (session_id,)
            ).fetchone()
        session = self._session_from_row(updated)
        self.events.publish(
            RuntimeEvent(
                topic="collaboration.changed",
                environment_id="collaboration",
                payload={
                    "room_id": session.room_id,
                    "event_type": "agent.session.updated",
                    "session_id": session.id,
                    "agent_id": session.agent_id,
                    "status": session.status.value,
                    "actor_user_id": actor_user_id,
                },
            )
        )
        return session

    @staticmethod
    def _session_from_row(row: sqlite3.Row) -> AgentSession:
        return AgentSession(
            id=row["id"],
            agent_id=row["agent_id"],
            room_id=row["room_id"],
            account_owner_user_id=row["account_owner_user_id"],
            started_by_user_id=row["started_by_user_id"],
            status=SessionStatus(row["status"]),
            provider_session_id=row["provider_session_id"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            provider_metadata=json.loads(row["provider_metadata"] or "{}"),
        )

    def create_task(
        self,
        actor_user_id: str,
        room_id: str,
        title: str,
        description: str = "",
        assigned_agent_id: str | None = None,
    ) -> Task:
        title = _required_text(title, "title")
        if not isinstance(description, str):
            raise ValueError("description must be a string.")
        task_id = str(uuid4())
        now = _now()
        with self._transaction() as db:
            room = self._room_row(room_id)
            self._require_room_write(actor_user_id, room)
            if assigned_agent_id is not None:
                agent = db.execute(
                    "SELECT * FROM agents WHERE id=?", (assigned_agent_id,)
                ).fetchone()
                if agent is None:
                    raise ResourceNotFound(f"Agent not found: {assigned_agent_id}")
                if agent["workspace_id"] != room["workspace_id"]:
                    raise ValueError("Assigned agent must belong to the room workspace.")
                attached = db.execute(
                    "SELECT 1 FROM room_agents WHERE room_id=? AND agent_id=?",
                    (room_id, assigned_agent_id),
                ).fetchone()
                if attached is None:
                    raise ValueError("Assigned agent must be attached to the target room.")
                if actor_user_id != agent["owner_user_id"]:
                    if agent["visibility"] == AgentVisibility.PERSONAL.value:
                        raise AccessDenied("Personal agents can only receive tasks from their owner.")
                    if not agent["shared_execution"]:
                        raise AccessDenied("The agent owner has not enabled shared execution.")
            db.execute(
                """INSERT INTO tasks
                   (id,workspace_id,room_id,title,description,assigned_agent_id,status,
                    created_by_user_id,result,created_at,updated_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    task_id, room["workspace_id"], room_id, title, description,
                    assigned_agent_id, TaskStatus.TODO.value, actor_user_id, None, now, now,
                ),
            )
            row = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        task = self._task_from_row(row)
        self.events.publish(
            RuntimeEvent(
                topic="collaboration.changed",
                environment_id="collaboration",
                payload={
                    "room_id": task.room_id,
                    "event_type": "task.created",
                    "task_id": task.id,
                    "status": task.status.value,
                    "actor_user_id": actor_user_id,
                },
            )
        )
        return task

    def list_tasks(self, actor_user_id: str, room_id: str) -> tuple[Task, ...]:
        with self._lock:
            room = self._room_row(room_id)
            self._room_role(actor_user_id, room)
            rows = self._db.execute(
                "SELECT * FROM tasks WHERE room_id=? ORDER BY created_at,id",
                (room_id,),
            ).fetchall()
            return tuple(self._task_from_row(row) for row in rows)

    def update_task_status(
        self,
        actor_user_id: str,
        task_id: str,
        status: TaskStatus,
        result: str | None = None,
    ) -> Task:
        status = TaskStatus(status)
        with self._transaction() as db:
            row = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
            if row is None:
                raise ResourceNotFound(f"Task not found: {task_id}")
            room = self._room_row(row["room_id"])
            self._require_room_write(actor_user_id, room)
            current = TaskStatus(row["status"])
            if status not in self._TASK_TRANSITIONS[current]:
                raise ValueError(f"Invalid task transition: {current.value} -> {status.value}")
            if result is not None and not isinstance(result, str):
                raise ValueError("result must be a string or None.")
            db.execute(
                "UPDATE tasks SET status=?,result=?,updated_at=? WHERE id=?",
                (status.value, result, _now(), task_id),
            )
            updated = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        task = self._task_from_row(updated)
        self.events.publish(
            RuntimeEvent(
                topic="collaboration.changed",
                environment_id="collaboration",
                payload={
                    "room_id": task.room_id,
                    "event_type": "task.updated",
                    "task_id": task.id,
                    "status": task.status.value,
                    "actor_user_id": actor_user_id,
                },
            )
        )
        return task

    @staticmethod
    def _task_from_row(row: sqlite3.Row) -> Task:
        return Task(
            id=row["id"],
            workspace_id=row["workspace_id"],
            room_id=row["room_id"],
            title=row["title"],
            description=row["description"],
            assigned_agent_id=row["assigned_agent_id"],
            status=TaskStatus(row["status"]),
            created_by_user_id=row["created_by_user_id"],
            result=row["result"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )
