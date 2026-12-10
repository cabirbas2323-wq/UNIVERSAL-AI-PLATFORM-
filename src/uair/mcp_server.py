"""Read-only MCP tools that expose the universal environment runtime to AI hosts.

Actions are intentionally not exposed here. An AI host must not be able to
self-assert human approval by passing an approval flag to a tool. A separate
authenticated approval channel is required before write tools are added.
"""

from __future__ import annotations

import json
from typing import Any, Callable

from uair.events import EventBus
from uair.models import EnvironmentDescriptor
from uair.runtime import EnvironmentRuntime


def _json(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), default=str)


def _descriptor_data(descriptor: EnvironmentDescriptor) -> dict[str, Any]:
    return {
        "environment_id": descriptor.environment_id,
        "name": descriptor.name,
        "adapter": descriptor.adapter_name,
        "read_capability": descriptor.read_capability,
        "capabilities": [
            {
                "name": capability.name,
                "description": capability.description,
                "risk": capability.risk.value,
            }
            for capability in descriptor.capabilities
        ],
        "metadata": descriptor.metadata,
    }


def _read_permission(runtime: EnvironmentRuntime, descriptor: EnvironmentDescriptor) -> tuple[bool, str]:
    capability = descriptor.read_capability
    if capability is None:
        return False, "Adapter has not declared a read capability."
    decision = runtime.policy.authorize(descriptor, capability)
    return decision.allowed, decision.reason


def _observation_data(observation) -> dict[str, Any]:
    return {
        "evidence_id": observation.evidence_id,
        "environment_id": observation.environment_id,
        "adapter": observation.adapter_name,
        "kind": observation.kind.value,
        "observed_at": observation.observed_at.isoformat(),
        "confidence": observation.confidence,
        "source_reference": observation.source_reference,
        "visible_to_user": observation.visible_to_user,
        "data": observation.data,
    }


def create_mcp_server(
    runtime: EnvironmentRuntime,
    name: str = "Universal AI Environment Runtime",
    server_factory: Callable[[str], Any] | None = None,
):
    """Build an MCP v2 server exposing read-only environment tools.

    Install the optional dependency with: pip install -e ".[mcp]".
    server_factory is injectable for tests; normal callers should omit it.
    """
    if server_factory is None:
        try:
            from mcp.server import MCPServer
        except ImportError as exc:
            raise RuntimeError(
                "MCP support is optional. Install this project with the [mcp] extra."
            ) from exc
        server_factory = MCPServer

    server = server_factory(name)

    @server.tool()
    def list_environments() -> str:
        """List environments that the current runtime policy allows this agent to read."""
        accessible = []
        for descriptor in runtime.registry.list_descriptors():
            allowed, _reason = _read_permission(runtime, descriptor)
            if allowed:
                accessible.append(_descriptor_data(descriptor))
        return _json({"environments": accessible})

    @server.tool()
    def observe_environment(environment_id: str) -> str:
        """Read source-aware structured state from one authorized environment."""
        try:
            observations = runtime.observe(environment_id)
            return _json({
                "environment_id": environment_id,
                "observations": [_observation_data(item) for item in observations],
            })
        except KeyError:
            return _json({"error": "unknown_environment", "environment_id": environment_id})
        except PermissionError:
            return _json({"error": "permission_denied", "environment_id": environment_id})
        except Exception as exc:
            # Do not leak page contents, credentials, or arbitrary adapter error text.
            return _json({
                "error": "observation_failed",
                "environment_id": environment_id,
                "exception_type": type(exc).__name__,
            })

    @server.tool()
    def get_recent_environment_events(environment_id: str, limit: int = 20) -> str:
        """Read recent lifecycle events for an authorized environment, when supported."""
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 100:
            return _json({"error": "invalid_limit", "allowed_range": [1, 100]})
        try:
            adapter = runtime.registry.get(environment_id)
        except KeyError:
            return _json({"error": "unknown_environment", "environment_id": environment_id})

        allowed, _reason = _read_permission(runtime, adapter.descriptor)
        if not allowed:
            return _json({"error": "permission_denied", "environment_id": environment_id})

        event_bus = getattr(adapter, "events", None)
        if not isinstance(event_bus, EventBus):
            return _json({
                "environment_id": environment_id,
                "events_supported": False,
                "events": [],
            })

        events = [
            {
                "event_id": event.event_id,
                "topic": event.topic,
                "environment_id": event.environment_id,
                "created_at": event.created_at.isoformat(),
                "payload": event.payload,
            }
            for event in event_bus.recent(limit)
        ]
        return _json({
            "environment_id": environment_id,
            "events_supported": True,
            "events": events,
        })

    return server
