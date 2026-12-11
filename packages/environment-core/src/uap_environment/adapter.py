"""Adapter protocols: concrete browser, desktop, and game drivers live elsewhere."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Mapping, Protocol, runtime_checkable

from .coordinates import CoordinateSpace
from .models import ActionExecutionResult, ActionRequest, EnvironmentObservation


@dataclass(frozen=True, slots=True)
class AdapterDescriptor:
    adapter_id: str
    display_name: str
    version: str
    supported_spaces: tuple[CoordinateSpace, ...]
    capabilities: tuple[str, ...] = ()
    metadata: Mapping[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        for field_name, value in (("adapter_id", self.adapter_id), ("display_name", self.display_name), ("version", self.version)):
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{field_name} must not be empty")
        if len(self.capabilities) != len(set(self.capabilities)):
            raise ValueError("Adapter capabilities must be unique")


@dataclass(frozen=True, slots=True)
class ObservationRequest:
    environment_id: str
    requested_by: str
    include_visual_evidence: bool = False
    since_event_id: str | None = None

    def __post_init__(self) -> None:
        if not self.environment_id.strip() or not self.requested_by.strip():
            raise ValueError("environment_id and requested_by must not be empty")


@runtime_checkable
class ReadOnlyEnvironmentAdapter(Protocol):
    """Minimal interface for an adapter that can only observe an environment."""

    @property
    def descriptor(self) -> AdapterDescriptor: ...

    async def observe(self, request: ObservationRequest) -> EnvironmentObservation: ...


@runtime_checkable
class EnvironmentAdapter(ReadOnlyEnvironmentAdapter, Protocol):
    """Full adapter interface for observing and executing approved actions.

    Permission checks belong to the platform's authorization layer and must run
    before the execute method is called. Adapters must report observed outcomes;
    they must not report success merely because a command was submitted.
    """

    async def execute(self, request: ActionRequest) -> ActionExecutionResult: ...
