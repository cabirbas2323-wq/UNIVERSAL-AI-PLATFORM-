from __future__ import annotations

import json
import unittest

from uair.adapters import MemoryAdapter
from uair.events import EventBus, RuntimeEvent
from uair.mcp_server import create_mcp_server
from uair.policy import PermissionPolicy
from uair.registry import AdapterRegistry
from uair.runtime import EnvironmentRuntime


class FakeMCPServer:
    def __init__(self, name):
        self.name = name
        self.tools = {}

    def tool(self):
        def register(function):
            self.tools[function.__name__] = function
            return function
        return register


def build_runtime(allowed=("state.read",)):
    adapter = MemoryAdapter(environment_id="demo")
    registry = AdapterRegistry()
    registry.register(adapter)
    runtime = EnvironmentRuntime(
        registry=registry,
        policy=PermissionPolicy(allowed_capabilities=frozenset(allowed)),
    )
    return runtime, adapter


class MCPServerTests(unittest.TestCase):
    def test_default_factory_constructs_official_mcp_server(self):
        try:
            from mcp.server import MCPServer
        except ImportError:
            self.skipTest("Optional MCP dependency is not installed.")

        runtime, _adapter = build_runtime()
        server = create_mcp_server(runtime)

        self.assertIsInstance(server, MCPServer)

    def test_server_registers_read_only_tools(self):
        runtime, _adapter = build_runtime()
        server = create_mcp_server(runtime, server_factory=FakeMCPServer)

        self.assertEqual(
            set(server.tools),
            {"list_environments", "observe_environment", "get_recent_environment_events"},
        )
        self.assertEqual(server.name, "Universal AI Environment Runtime")

    def test_list_environments_filters_by_read_permission(self):
        runtime, _adapter = build_runtime(allowed=())
        server = create_mcp_server(runtime, server_factory=FakeMCPServer)

        result = json.loads(server.tools["list_environments"]())

        self.assertEqual(result["environments"], [])

    def test_list_environments_reports_authorized_capabilities(self):
        runtime, _adapter = build_runtime()
        server = create_mcp_server(runtime, server_factory=FakeMCPServer)

        result = json.loads(server.tools["list_environments"]())

        self.assertEqual(result["environments"][0]["environment_id"], "demo")
        self.assertEqual(result["environments"][0]["read_capability"], "state.read")

    def test_observe_returns_evidence_provenance(self):
        runtime, _adapter = build_runtime()
        server = create_mcp_server(runtime, server_factory=FakeMCPServer)

        result = json.loads(server.tools["observe_environment"]("demo"))

        observation = result["observations"][0]
        self.assertEqual(observation["kind"], "structured_state")
        self.assertEqual(observation["adapter"], "memory")
        self.assertEqual(observation["source_reference"], "memory://world/state")
        self.assertTrue(observation["evidence_id"])

    def test_observe_denies_environment_without_read_permission(self):
        runtime, _adapter = build_runtime(allowed=())
        server = create_mcp_server(runtime, server_factory=FakeMCPServer)

        result = json.loads(server.tools["observe_environment"]("demo"))

        self.assertEqual(result["error"], "permission_denied")

    def test_recent_events_are_available_from_adapter_event_bus(self):
        runtime, adapter = build_runtime()
        adapter.events = EventBus()
        adapter.events.publish(
            RuntimeEvent("environment.changed", "demo", {"revision": 2})
        )
        server = create_mcp_server(runtime, server_factory=FakeMCPServer)

        result = json.loads(server.tools["get_recent_environment_events"]("demo", 10))

        self.assertTrue(result["events_supported"])
        self.assertEqual(result["events"][0]["topic"], "environment.changed")
        self.assertEqual(result["events"][0]["payload"]["revision"], 2)

    def test_recent_event_limit_is_bounded(self):
        runtime, _adapter = build_runtime()
        server = create_mcp_server(runtime, server_factory=FakeMCPServer)

        result = json.loads(server.tools["get_recent_environment_events"]("demo", 500))

        self.assertEqual(result["error"], "invalid_limit")

    def test_unknown_environment_is_reported_without_traceback(self):
        runtime, _adapter = build_runtime()
        server = create_mcp_server(runtime, server_factory=FakeMCPServer)

        result = json.loads(server.tools["observe_environment"]("missing"))

        self.assertEqual(result["error"], "unknown_environment")
        self.assertNotIn("traceback", result)


if __name__ == "__main__":
    unittest.main()
