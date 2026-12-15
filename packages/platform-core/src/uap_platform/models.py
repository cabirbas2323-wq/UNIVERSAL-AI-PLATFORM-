"""Domain records for independent AI sessions and collaborative rooms."""

from __future__ import annotations
from dataclasses import dataclass
from datetime import datetime
from enum import Enum


class WorkspaceRole(str, Enum):
    OWNER = "owner"
    EDITOR = "editor"
    VIEWER = "viewer"


class RoomRole(str, Enum):
    OWNER = "owner"
    EDITOR = "editor"
    VIEWER = "viewer"


class SessionStatus(str, Enum):
    CREATED = "created"
    CONNECTING = "connecting"
    READY = "ready"
    BUSY = "busy"
    FAILED = "failed"
    STOPPED = "stopped"


class PlatformError(Exception):
    """Base error for platform-core operations."""


class NotFoundError(PlatformError):
    """A requested workspace, room, or session does not exist."""


class ConflictError(PlatformError):
    """A requested identity conflicts with an existing record."""


class AccessDeniedError(PlatformError, PermissionError):
    """The authenticated user does not have the required room/workspace role."""


class InvalidTransitionError(PlatformError):
    """An agent session status transition is not allowed."""


@dataclass(frozen=True, slots=True)
class Workspace:
    workspace_id: str
    name: str
    owner_user_id: str
    created_at: datetime


@dataclass(frozen=True, slots=True)
class Room:
    room_id: str
    workspace_id: str
    name: str
    owner_user_id: str
    template_id: str | None
    created_at: datetime


@dataclass(frozen=True, slots=True)
class AgentSession:
    session_id: str
    room_id: str
    owner_user_id: str
    provider: str
    label: str
    status: SessionStatus
    messaging_enabled: bool
    created_at: datetime
    updated_at: datetime


@dataclass(frozen=True, slots=True)
class AgentMessage:
    message_id: str
    room_id: str
    sender_session_id: str
    recipient_session_id: str
    body: str
    created_at: datetime
