"""Run a local stdio MCP server exposing the in-memory demo environment.

Install first: python -m pip install -e ".[mcp]"
Then launch this file from an MCP host configuration or inspect it with
the MCP Inspector.
"""

from uair.adapters import MemoryAdapter
from uair.mcp_server import create_mcp_server
from uair.policy import PermissionPolicy
from uair.registry import AdapterRegistry
from uair.runtime import EnvironmentRuntime

adapter = MemoryAdapter(environment_id="demo")
registry = AdapterRegistry()
registry.register(adapter)

runtime = EnvironmentRuntime(
    registry=registry,
    policy=PermissionPolicy(
        allowed_capabilities=frozenset({"state.read"})
    ),
)

mcp = create_mcp_server(runtime)

if __name__ == "__main__":
    # The official SDK defaults to stdio for local hosts.
    mcp.run()
