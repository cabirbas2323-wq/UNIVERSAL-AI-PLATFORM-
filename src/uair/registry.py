"""Registry for adapters attached to the runtime."""

from __future__ import annotations

from uair.adapter import EnvironmentAdapter


class AdapterRegistry:
    def __init__(self) -> None:
        self._adapters: dict[str, EnvironmentAdapter] = {}

    def register(self, adapter: EnvironmentAdapter) -> None:
        environment_id = adapter.descriptor.environment_id
        if environment_id in self._adapters:
            raise ValueError(f"Environment already registered: {environment_id}")
        self._adapters[environment_id] = adapter

    def get(self, environment_id: str) -> EnvironmentAdapter:
        try:
            return self._adapters[environment_id]
        except KeyError as exc:
            raise KeyError(f"Unknown environment: {environment_id}") from exc

    def list_descriptors(self):
        return tuple(adapter.descriptor for adapter in self._adapters.values())
