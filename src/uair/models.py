"""Shared, source-aware data contracts used by every environment adapter."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from typing import Any
from uuid import uuid4


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class ObservationKind(str, Enum):
    """The evidence channel; never infer one channel from another."""

    STRUCTURED_STATE = "structured_state"
    EVENT = "event"
    VISUAL = "visual"
    INFERENCE = "inference"


class CapabilityRisk(str, Enum):
    READ = "read"
    WRITE = "write"
    DESTRUCTIVE = "destructive"


class ActionStatus(str, Enum):
    BLOCKED = "blocked"
    FAILED = "failed"
    EXECUTED_UNVERIFIED = "executed_unverified"
    VERIFIED = "verified"


@dataclass(frozen=True)
class Capability:
    name: str
    description: str
    risk: CapabilityRisk = CapabilityRisk.READ

    def __post_init__(self) -> None:
        if not self.name.strip():
            raise ValueError("Capability name cannot be empty.")


@dataclass(frozen=True)
class EnvironmentDescriptor:
    environment_id: str
    name: str
    adapter_name: str
    capabilities: tuple[Capability, ...] = ()
    metadata: dict[str, Any] = field(default_factory=dict)
    read_capability: str | None = None

    def __post_init__(self) -> None:
        if not self.environment_id.strip():
            raise ValueError("Environment ID cannot be empty.")
        if not self.adapter_name.strip():
            raise ValueError("Adapter name cannot be empty.")
        names = [capability.name for capability in self.capabilities]
        if len(names) != len(set(names)):
            raise ValueError("Capability names must be unique per environment.")
        if self.read_capability is not None:
            if not self.read_capability.strip():
                raise ValueError("Read capability cannot be empty.")
            read_capability = self.capability(self.read_capability)
            if read_capability is None or read_capability.risk != CapabilityRisk.READ:
                raise ValueError("Read capability must name a declared READ capability.")

    def capability(self, name: str) -> Capability | None:
        return next((item for item in self.capabilities if item.name == name), None)


@dataclass(frozen=True)
class Observation:
    environment_id: str
    adapter_name: str
    kind: ObservationKind
    data: dict[str, Any]
    confidence: float = 1.0
    evidence_id: str = field(default_factory=lambda: str(uuid4()))
    observed_at: datetime = field(default_factory=utc_now)
    source_reference: str | None = None
    visible_to_user: bool | None = None

    def __post_init__(self) -> None:
        if not 0.0 <= self.confidence <= 1.0:
            raise ValueError("Observation confidence must be between 0 and 1.")
        if self.observed_at.tzinfo is None:
            raise ValueError("Observation timestamps must be timezone-aware.")
        if not self.environment_id.strip() or not self.adapter_name.strip():
            raise ValueError("Observation environment and adapter are required.")
        if not self.evidence_id.strip():
            raise ValueError("Evidence ID cannot be empty.")


@dataclass(frozen=True)
class ActionRequest:
    environment_id: str
    operation: str
    required_capability: str
    parameters: dict[str, Any] = field(default_factory=dict)
    target: str | None = None
    rationale: str = ""
    action_id: str = field(default_factory=lambda: str(uuid4()))

    def __post_init__(self) -> None:
        if not self.environment_id.strip():
            raise ValueError("Action environment ID cannot be empty.")
        if not self.operation.strip() or not self.required_capability.strip():
            raise ValueError("Action operation and required capability are required.")


@dataclass(frozen=True)
class ActionExecution:
    success: bool
    output: dict[str, Any] = field(default_factory=dict)
    message: str = ""


@dataclass(frozen=True)
class VerificationResult:
    verified: bool
    evidence_ids: tuple[str, ...] = ()
    note: str = ""


@dataclass(frozen=True)
class ActionResult:
    action_id: str
    environment_id: str
    status: ActionStatus
    message: str
    execution: ActionExecution | None = None
    verification: VerificationResult | None = None
