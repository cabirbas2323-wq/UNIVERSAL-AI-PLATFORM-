from __future__ import annotations

import unittest

from uair.adapters import MemoryAdapter
from uair.models import (
    ActionRequest,
    ActionStatus,
    Observation,
    ObservationKind,
    VerificationResult,
)
from uair.policy import PermissionPolicy
from uair.registry import AdapterRegistry
from uair.runtime import EnvironmentRuntime


def build_runtime(adapter=None, allowed=()):
    selected_adapter = adapter or MemoryAdapter()
    registry = AdapterRegistry()
    registry.register(selected_adapter)
    policy = PermissionPolicy(allowed_capabilities=frozenset(allowed))
    return EnvironmentRuntime(registry=registry, policy=policy)


def create_action():
    return ActionRequest(
        environment_id="memory-demo",
        operation="entity.create",
        required_capability="entity.create",
        parameters={"name": "tree", "type": "plant"},
    )


class RuntimeTests(unittest.TestCase):
    def test_policy_denies_by_default(self):
        runtime = build_runtime(allowed={"state.read"})
        result = runtime.perform(create_action(), approved=True)
        self.assertEqual(result.status, ActionStatus.BLOCKED)
        self.assertEqual(runtime.observe("memory-demo")[0].data["entities"], [])

    def test_write_requires_explicit_approval(self):
        runtime = build_runtime(allowed={"entity.create", "state.read"})
        result = runtime.perform(create_action(), approved=False)
        self.assertEqual(result.status, ActionStatus.BLOCKED)
        self.assertEqual(runtime.observe("memory-demo")[0].data["entities"], [])

    def test_approved_action_is_verified_against_state(self):
        runtime = build_runtime(allowed={"entity.create", "state.read"})
        result = runtime.perform(create_action(), approved=True)
        self.assertEqual(result.status, ActionStatus.VERIFIED)
        self.assertTrue(result.verification.verified)
        self.assertEqual(runtime.observe("memory-demo")[0].data["entities"][0]["name"], "tree")

    def test_execution_without_verification_is_not_reported_as_verified(self):
        class UnverifiableAdapter(MemoryAdapter):
            def verify(self, action, execution):
                return VerificationResult(False, note="State could not be checked.")

        runtime = build_runtime(UnverifiableAdapter(), allowed={"entity.create", "state.read"})
        result = runtime.perform(create_action(), approved=True)
        self.assertEqual(result.status, ActionStatus.EXECUTED_UNVERIFIED)
        self.assertIn("could not be checked", result.message)

    def test_undeclared_capability_is_blocked(self):
        runtime = build_runtime(allowed={"filesystem.root_access"})
        action = ActionRequest(
            environment_id="memory-demo",
            operation="filesystem.root_access",
            required_capability="filesystem.root_access",
        )
        result = runtime.perform(action, approved=True)
        self.assertEqual(result.status, ActionStatus.BLOCKED)

    def test_observation_provenance_is_preserved(self):
        runtime = build_runtime(allowed={"state.read"})
        observation = runtime.observe("memory-demo")[0]
        self.assertEqual(observation.kind, ObservationKind.STRUCTURED_STATE)
        self.assertEqual(observation.adapter_name, "memory")
        self.assertEqual(observation.source_reference, "memory://world/state")

    def test_observation_requires_read_permission(self):
        runtime = build_runtime(allowed=())
        with self.assertRaises(PermissionError):
            runtime.observe("memory-demo")

    def test_action_without_read_permission_is_not_reported_as_verified(self):
        runtime = build_runtime(allowed={"entity.create"})
        result = runtime.perform(create_action(), approved=True)
        self.assertEqual(result.status, ActionStatus.EXECUTED_UNVERIFIED)
        self.assertIn("verification was skipped", result.message)

    def test_invalid_observation_confidence_is_rejected(self):
        with self.assertRaises(ValueError):
            Observation(
                environment_id="memory-demo",
                adapter_name="memory",
                kind=ObservationKind.INFERENCE,
                data={"guess": "tree"},
                confidence=1.2,
            )


if __name__ == "__main__":
    unittest.main()
