"""Deterministic in-memory adapter used for examples and tests."""

from __future__ import annotations

from typing import Any

from uair.adapter import EnvironmentAdapter
from uair.models import (
    ActionExecution,
    ActionRequest,
    Capability,
    CapabilityRisk,
    EnvironmentDescriptor,
    Observation,
    ObservationKind,
    VerificationResult,
)


class MemoryAdapter(EnvironmentAdapter):
    def __init__(self, environment_id: str = "memory-demo") -> None:
        self._descriptor = EnvironmentDescriptor(
            environment_id=environment_id,
            name="In-memory demonstration environment",
            adapter_name="memory",
            read_capability="state.read",
            capabilities=(
                Capability("state.read", "Read the simulated environment state."),
                Capability(
                    "entity.create",
                    "Create a simulated entity.",
                    risk=CapabilityRisk.WRITE,
                ),
            ),
            metadata={"simulation": True},
        )
        self._entities: list[dict[str, Any]] = []

    @property
    def descriptor(self) -> EnvironmentDescriptor:
        return self._descriptor

    def observe(self) -> tuple[Observation, ...]:
        return (
            Observation(
                environment_id=self.descriptor.environment_id,
                adapter_name=self.descriptor.adapter_name,
                kind=ObservationKind.STRUCTURED_STATE,
                data={"entities": [dict(entity) for entity in self._entities]},
                source_reference="memory://world/state",
                visible_to_user=True,
            ),
        )

    def execute(self, action: ActionRequest) -> ActionExecution:
        if action.operation != "entity.create":
            return ActionExecution(False, message=f"Unsupported operation: {action.operation}")

        name = str(action.parameters.get("name", "")).strip()
        entity_type = str(action.parameters.get("type", "object")).strip()
        if not name:
            return ActionExecution(False, message="Entity name is required.")

        entity = {
            "id": f"entity-{len(self._entities) + 1}",
            "name": name,
            "type": entity_type or "object",
        }
        self._entities.append(entity)
        return ActionExecution(True, output={"entity": dict(entity)}, message="Entity created.")

    def verify(
        self, action: ActionRequest, execution: ActionExecution
    ) -> VerificationResult:
        entity = execution.output.get("entity")
        if action.operation == "entity.create" and isinstance(entity, dict):
            entity_id = entity.get("id")
            found = any(item["id"] == entity_id for item in self._entities)
            return VerificationResult(
                verified=found,
                evidence_ids=("memory://world/state",) if found else (),
                note="Created entity is present in the current state."
                if found
                else "Created entity could not be found in current state.",
            )
        return VerificationResult(False, note="No verifier is registered for this operation.")
