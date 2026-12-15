"""Shared, framework-independent observation and action data models."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from typing import Mapping

from .coordinates import CoordinateFrame, Rect


class EvidenceSource(str, Enum):
    STRUCTURAL = "structural"
    VISUAL = "visual"
    EVENT = "event"
    API = "api"


class ActionStatus(str, Enum):
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    UNVERIFIED = "unverified"
    DENIED = "denied"


@dataclass(frozen=True, slots=True)
class Evidence:
    source: EvidenceSource
    description: str
    reference: str | None = None
    captured_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc))

    def __post_init__(self) -> None:
        _non_empty("evidence description", self.description)
        _aware("captured_at", self.captured_at)


@dataclass(frozen=True, slots=True)
class ElementSnapshot:
    element_id: str
    role: str
    label: str | None = None
    bounds: Rect | None = None
    frame_id: str | None = None
    visible: bool | None = None
    enabled: bool | None = None
    attributes: Mapping[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        _non_empty("element_id", self.element_id)
        _non_empty("role", self.role)
        if self.bounds is not None and self.frame_id is None:
            raise ValueError("An element with bounds must identify its coordinate frame")
        if self.frame_id is not None:
            _non_empty("frame_id", self.frame_id)


@dataclass(frozen=True, slots=True)
class EnvironmentEvent:
    """Versioned event emitted by an environment adapter.

    Sequence is monotonically increasing within one source document when the
    adapter supports it. It may be None for synthesized lifecycle and overflow
    events that do not correspond to one DOM mutation record.
    """

    event_id: str
    event_type: str
    occurred_at: datetime
    payload: Mapping[str, object] = field(default_factory=dict)
    schema_version: int = 1
    sequence: int | None = None

    def __post_init__(self) -> None:
        _non_empty("event_id", self.event_id)
        _non_empty("event_type", self.event_type)
        _aware("occurred_at", self.occurred_at)
        if isinstance(self.schema_version, bool) or not isinstance(self.schema_version, int) or self.schema_version != 1:
            raise ValueError("schema_version must be the supported version 1")
        if self.sequence is not None:
            if isinstance(self.sequence, bool) or not isinstance(self.sequence, int) or self.sequence < 0:
                raise ValueError("sequence must be a non-negative integer or None")


@dataclass(frozen=True, slots=True)
class EnvironmentObservation:
    observation_id: str
    environment_id: str
    adapter_id: str
    captured_at: datetime
    frames: tuple[CoordinateFrame, ...] = ()
    elements: tuple[ElementSnapshot, ...] = ()
    events: tuple[EnvironmentEvent, ...] = ()
    evidence: tuple[Evidence, ...] = ()
    metadata: Mapping[str, object] = field(default_factory=dict)

    def __post_init__(self) -> None:
        _non_empty("observation_id", self.observation_id)
        _non_empty("environment_id", self.environment_id)
        _non_empty("adapter_id", self.adapter_id)
        _aware("captured_at", self.captured_at)

        frame_ids = [frame.frame_id for frame in self.frames]
        if len(frame_ids) != len(set(frame_ids)):
            raise ValueError("Coordinate frame IDs must be unique within an observation")

        element_ids = [element.element_id for element in self.elements]
        if len(element_ids) != len(set(element_ids)):
            raise ValueError("Element IDs must be unique within an observation")

        known_frames = set(frame_ids)
        for element in self.elements:
            if element.frame_id is not None and element.frame_id not in known_frames:
                raise ValueError(f"Element {element.element_id!r} references an unknown frame")


@dataclass(frozen=True, slots=True)
class ActionRequest:
    action_id: str
    environment_id: str
    operation: str
    requested_by: str
    parameters: Mapping[str, object] = field(default_factory=dict)

    def __post_init__(self) -> None:
        _non_empty("action_id", self.action_id)
        _non_empty("environment_id", self.environment_id)
        _non_empty("operation", self.operation)
        _non_empty("requested_by", self.requested_by)


@dataclass(frozen=True, slots=True)
class ActionExecutionResult:
    action_id: str
    environment_id: str
    status: ActionStatus
    started_at: datetime
    completed_at: datetime
    verification_evidence: tuple[Evidence, ...] = ()
    message: str | None = None

    def __post_init__(self) -> None:
        _non_empty("action_id", self.action_id)
        _non_empty("environment_id", self.environment_id)
        _aware("started_at", self.started_at)
        if self.completed_at is None:
            raise ValueError("A final action result must include completed_at")
        _aware("completed_at", self.completed_at)
        if self.completed_at < self.started_at:
            raise ValueError("completed_at cannot be earlier than started_at")
        if self.status is ActionStatus.SUCCEEDED and not self.verification_evidence:
            raise ValueError("A succeeded action must include verification evidence")


def _non_empty(name: str, value: str) -> None:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{name} must not be empty")


def _aware(name: str, value: datetime) -> None:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError(f"{name} must be timezone-aware")
