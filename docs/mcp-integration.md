# MCP integration

The runtime can be exposed to MCP-compatible AI hosts through the optional official Python MCP SDK.

## Install and launch

    python -m pip install -e ".[mcp]"
    python examples/mcp_memory_server.py

The example uses an in-memory environment and the stdio transport. It makes no network calls and requires no model credentials. It can also be inspected with the MCP Inspector:

    mcp dev examples/mcp_memory_server.py

## Exposed tools

- list_environments: returns only environments for which the runtime policy grants the declared read capability.
- observe_environment: returns source-aware observations, including evidence ID, evidence kind, adapter, time, source reference, confidence, and data.
- get_recent_environment_events: returns recent event-bus entries when the adapter supports them, with a bounded limit.

Tool responses are JSON strings so they work consistently across MCP hosts. The runtime still enforces read permissions; the MCP layer does not bypass the policy.

## Why this first version is read-only

The MCP server intentionally exposes no click, write, delete, shell, or game-control tool. An AI model must not be allowed to self-approve a destructive action by calling a tool with an approval flag.

Before adding action tools, the platform needs a separate authenticated approval channel controlled by the user, plus an audit record linking the user, environment, capability, action, and approval. Approval must not be represented by a parameter the model can freely set.

## SDK and transports

This integration targets the official Python MCP SDK v2. The SDK's default transport is stdio for local hosts; Streamable HTTP is the path for deployed services. SSE is retained by the SDK for compatibility but is not the preferred transport for new deployments.

References:
- Official Python SDK: https://github.com/modelcontextprotocol/python-sdk
- SDK server running guide: https://github.com/modelcontextprotocol/python-sdk/blob/main/docs/run/index.md
