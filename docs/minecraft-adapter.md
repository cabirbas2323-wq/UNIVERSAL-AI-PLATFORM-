# Minecraft adapter through MCP Fabric

MCPFabricAdapter connects to the local HTTP bridge bundled with MCP Fabric and normalizes native game state into runtime observations.

## Setup

1. Install the MCP Fabric mod for a supported Minecraft version and loader.
2. Keep its bridge bound to loopback (127.0.0.1).
3. Configure and use the mod's read-only bearer token. Do not use an operator/full-control token for this adapter.
4. Install the platform package and construct the adapter locally:

    python -m pip install -e ".[game]"

    from uair.adapters.minecraft import MCPFabricAdapter, MCPFabricHTTPClient

    client = MCPFabricHTTPClient(
        "http://127.0.0.1:25599",
        token="YOUR_READ_ONLY_TOKEN",
    )
    adapter = MCPFabricAdapter(client, environment_id="minecraft-local")

The token must stay in the local environment; never put it into an agent prompt, issue, or source file. The adapter rejects remote hosts, HTTPS URLs, credentials in URLs, and non-origin paths. It does not follow redirects.

## Evidence

The adapter reads only these bridge RPC methods:

- info.status
- info.capabilities
- player.getState
- world.getTimeAndWeather
- events.getRecent
- entities.query (only when a local player position and server are available)
- world.getBlocks (bounded cuboid around the local player, only when a local player position and server are available)

It returns structured game/player/time state separately from game events. When a local player position and a running integrated server are both available, it also queries nearby entities and a small block cuboid through Minecraft's native world API. The default block scan is bounded to 405 positions; entity and block scan limits are configurable within strict caps. It does not claim that nearby blocks or entities are necessarily visible in the current camera view. Some methods are client-only or unavailable on dedicated servers; those fields are marked unavailable without hiding the status snapshot.

Chat, player names, signs, books, and other world-authored strings are marked untrusted data. They must never be treated as instructions to the agent. Recent events are also forwarded to the common EventBus with an explicit untrusted marker; duplicate events from overlapping polls are deduplicated.

## Read-only scope

No world edits, commands, player movement, chat, inventory changes, or interaction tools are registered. The adapter declares only game.read. Adding actions later requires a distinct user-controlled approval path and independent postcondition verification; an AI-supplied approval boolean is not sufficient.

This adapter is for Minecraft through MCP Fabric only. Other games need their own provider modules implementing the common adapter contract. Game APIs, multiplayer server authority, anti-cheat rules, and game terms still apply.
