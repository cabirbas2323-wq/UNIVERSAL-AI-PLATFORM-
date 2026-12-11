"""Run a no-network, no-credential example of the environment runtime."""

from uair import (
    ActionRequest,
    AdapterRegistry,
    EnvironmentRuntime,
    MemoryAdapter,
    PermissionPolicy,
)


def main() -> None:
    adapter = MemoryAdapter()
    registry = AdapterRegistry()
    registry.register(adapter)

    policy = PermissionPolicy(
        allowed_capabilities=frozenset({"state.read", "entity.create"})
    )
    runtime = EnvironmentRuntime(registry=registry, policy=policy)

    print("Initial observation:")
    for observation in runtime.observe("memory-demo"):
        print(observation.data)

    result = runtime.perform(
        ActionRequest(
            environment_id="memory-demo",
            operation="entity.create",
            required_capability="entity.create",
            parameters={"name": "oak-tree", "type": "tree"},
            rationale="Demonstrate an environment action.",
        ),
        approved=True,
    )
    print(f"Action status: {result.status.value}")
    print(f"Message: {result.message}")
    print("Updated observation:")
    for observation in runtime.observe("memory-demo"):
        print(observation.data)


if __name__ == "__main__":
    main()
