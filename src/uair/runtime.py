"""Coordinates adapter observation, authorization, execution, and verification."""

from __future__ import annotations

from uair.models import (
    ActionRequest,
    ActionResult,
    ActionStatus,
    Observation,
)
from uair.policy import PermissionPolicy
from uair.registry import AdapterRegistry


class EnvironmentRuntime:
    def __init__(
        self,
        registry: AdapterRegistry | None = None,
        policy: PermissionPolicy | None = None,
    ) -> None:
        self.registry = registry or AdapterRegistry()
        self.policy = policy or PermissionPolicy()

    def observe(self, environment_id: str) -> tuple[Observation, ...]:
        adapter = self.registry.get(environment_id)
        descriptor = adapter.descriptor
        if descriptor.read_capability is None:
            raise PermissionError("Adapter has not declared a read capability.")
        decision = self.policy.authorize(descriptor, descriptor.read_capability)
        if not decision.allowed:
            raise PermissionError(decision.reason)
        observations = tuple(adapter.observe())
        for observation in observations:
            if not isinstance(observation, Observation):
                raise TypeError("Adapters must return Observation instances.")
            if observation.environment_id != environment_id:
                raise ValueError("Adapter returned evidence for a different environment.")
            if observation.adapter_name != adapter.descriptor.adapter_name:
                raise ValueError("Observation provenance does not match the adapter.")
        return observations

    def perform(self, action: ActionRequest, approved: bool = False) -> ActionResult:
        adapter = self.registry.get(action.environment_id)
        decision = self.policy.authorize(
            adapter.descriptor,
            action.required_capability,
            approved=approved,
        )
        if not decision.allowed:
            return ActionResult(
                action_id=action.action_id,
                environment_id=action.environment_id,
                status=ActionStatus.BLOCKED,
                message=decision.reason,
            )

        try:
            execution = adapter.execute(action)
        except Exception as exc:  # Adapter failures must be surfaced, not hidden.
            return ActionResult(
                action_id=action.action_id,
                environment_id=action.environment_id,
                status=ActionStatus.FAILED,
                message=f"Adapter execution failed: {exc}",
            )

        if not execution.success:
            return ActionResult(
                action_id=action.action_id,
                environment_id=action.environment_id,
                status=ActionStatus.FAILED,
                message=execution.message or "The adapter reported an execution failure.",
                execution=execution,
            )

        read_capability = adapter.descriptor.read_capability
        if read_capability is None:
            return ActionResult(
                action_id=action.action_id,
                environment_id=action.environment_id,
                status=ActionStatus.EXECUTED_UNVERIFIED,
                message="Action executed, but verification was skipped because the adapter has no declared read capability.",
                execution=execution,
            )
        read_decision = self.policy.authorize(adapter.descriptor, read_capability)
        if not read_decision.allowed:
            return ActionResult(
                action_id=action.action_id,
                environment_id=action.environment_id,
                status=ActionStatus.EXECUTED_UNVERIFIED,
                message=f"Action executed, but verification was skipped: {read_decision.reason}",
                execution=execution,
            )

        try:
            verification = adapter.verify(action, execution)
        except Exception as exc:  # Execution may have happened; never claim it failed.
            return ActionResult(
                action_id=action.action_id,
                environment_id=action.environment_id,
                status=ActionStatus.EXECUTED_UNVERIFIED,
                message=f"Action executed, but verification raised an error: {exc}",
                execution=execution,
            )

        if verification.verified:
            return ActionResult(
                action_id=action.action_id,
                environment_id=action.environment_id,
                status=ActionStatus.VERIFIED,
                message=verification.note or "Action result verified by the adapter.",
                execution=execution,
                verification=verification,
            )

        return ActionResult(
            action_id=action.action_id,
            environment_id=action.environment_id,
            status=ActionStatus.EXECUTED_UNVERIFIED,
            message=verification.note or "Action executed; resulting state was not verified.",
            execution=execution,
            verification=verification,
        )
