"""Adapter protocol: concrete browser, desktop, and game drivers live elsewhere."""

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
            if not value.strip():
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
class EnvironmentAdapter(Protocol):
    """Contract implemented by each environment-specific adapter.

    Permission checks belong to the platform's authorization layer and must run
    before the `execute` method is called. Adapters must return observed outcomes;
    they must not report success merely because a command was submitted.
    """

    @property
    def descriptor(self) -> AdapterDescriptor: ...

    async def observe(self, request: ObservationRequest) -> EnvironmentObservation: ...

    async def execute(self, request: ActionRequest) -> ActionExecutionResult: ...
