# Local MCP Server Setup (stdio)

This guide connects a user-selected local MCP server to one room. The first implementation supports **local stdio servers** using the legacy MCP lifecycle (2025-11-25 and earlier supported revisions). It does not yet implement remote Streamable HTTP or the opt-in stateless 2026-07-28 protocol era.

> **Security warning:** registering a server starts an executable chosen by the room owner. It runs with the same operating-system account as the platform. This is not a sandbox. Use only trusted MCP servers, a disposable test workspace, and a local-only platform instance. Production authentication is not implemented.

## 1. Start the platform

From the repository root in PowerShell:

~~~powershell
$env:UAP_ENABLE_INSECURE_DEV_AUTH = "true"
$env:UAP_WORKSPACE_ROOT = ".\workspaces"
npm run dev
~~~

Keep the server bound to 127.0.0.1. Do not expose insecure development identity mode on a LAN or the public internet.

## 2. Prepare a local MCP executable

The server command is launched with shell disabled; command and arguments are passed as separate values. No shell command string is constructed.

For a Node.js MCP server, use the actual Node executable and the server's JavaScript entry file:

~~~powershell
$node = (Get-Command node.exe -ErrorAction Stop).Source
$serverScript = "C:\path\to\your-mcp-server\dist\index.js"
~~~

On Windows, .cmd and .bat wrappers such as npx.cmd are deliberately rejected by this no-shell transport. Use node.exe with the installed server's JavaScript entry point, or another native executable such as python.exe, bun.exe, or uv.exe with its arguments. On Linux/macOS, use the native executable directly.

If the server needs a token, configure that variable in the platform process environment using your operating system's secure environment-variable mechanism. Do not put secret values in the request body or source control.

## 3. Register the MCP server in a room

Only the room owner may register or remove a server. The envKeys array contains environment-variable **names**, not values.

~~~powershell
$headers = @{
  "x-actor-user-id" = "user_owner"
  "content-type" = "application/json"
}
$body = @{
  name = "My local MCP server"
  command = $node
  args = @($serverScript)
  workingDirectory = "."
  envKeys = @("GITHUB_PERSONAL_ACCESS_TOKEN")
} | ConvertTo-Json -Depth 10

$registered = Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:3000/api/rooms/room_default/mcp/servers" `
  -Headers $headers -Body $body

$registered.server
$serverId = $registered.server.serverId
~~~

The process starts immediately. A successful registration means the child process completed MCP initialization and returned a valid tool catalog. It does not mean any tool has permission to execute. The configuration is saved in SQLite after initialization. On restart, the server appears as stopped and never launches automatically; the room owner can explicitly start it from the dashboard.

The working directory must resolve inside UAP_WORKSPACE_ROOT. Absolute paths, parent traversal, and symlinks that resolve outside that root are rejected.

## 4. Discover tools

Any room member may inspect the registered server and its tool definitions:

~~~powershell
Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/rooms/room_default/mcp/servers" -Headers $headers

$tools = Invoke-RestMethod `
  -Uri "http://127.0.0.1:3000/api/rooms/room_default/mcp/servers/$serverId/tools" `
  -Headers $headers

$tools.tools | Select-Object name, description, inputSchema
~~~

Tool discovery does not grant execution permission. Tool names, descriptions, schemas, and results come from an external program and must be treated as untrusted content.

## 5. Grant one agent session access to one tool

Use an existing agent session in the same room that belongs to the requesting user and is ready or busy. The room owner grants only the required server/tool pair:

~~~powershell
$sessionId = "<your-ready-agent-session-id>"
$toolName = "search_repositories"
$resourceId = "$($serverId):$($toolName)"

$grantBody = @{
  principalType = "session"
  principalId = $sessionId
  resourceType = "mcp_tool"
  resourceId = $resourceId
  operation = "call"
  effect = "allow"
} | ConvertTo-Json

$grant = Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:3000/api/rooms/room_default/grants" `
  -Headers $headers -Body $grantBody

$grant.grant
~~~

A grant can be time-limited with expiresAt (an ISO 8601 timestamp). In the dashboard, one hour is the default; the room owner can choose 8 hours, 24 hours, or no expiry. Active grants can be revoked in the dashboard or through the API:

~~~powershell
Invoke-RestMethod -Method Delete `
  -Uri "http://127.0.0.1:3000/api/grants/$($grant.grant.grantId)" `
  -Headers $headers
~~~

The platform's existing deny-by-default action policy applies. A grant for one tool does not grant every tool on that server.

## 6. Invoke the tool through the agent session

~~~powershell
$callBody = @{
  sessionId = $sessionId
  arguments = @{ query = "MCP example" }
} | ConvertTo-Json -Depth 10

$call = Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:3000/api/rooms/room_default/mcp/servers/$serverId/tools/$toolName/call" `
  -Headers $headers -Body $callBody

$call.action
$call.result
~~~

Every call creates an action and audit record. A result without isError = true is marked **unverified**, not succeeded: a successful tool response alone does not prove that an external side effect was completed or that the requested state now exists. The platform does not mark MCP actions verified. If the request times out or its response is lost after invocation, the platform sends a best-effort notifications/cancelled message and marks the outcome **unverified** because the server may already have performed the operation. Verify the external state before retrying; cancellation is not a rollback guarantee.

Without a matching session grant, the call is denied and the MCP server is not invoked.

## 7. Stop or remove the server

To stop the child process while keeping its SQLite configuration for a later manual start:

~~~powershell
Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:3000/api/rooms/room_default/mcp/servers/$serverId/stop" `
  -Headers $headers -Body "{}"
~~~

To stop and permanently remove its configuration:

~~~powershell
Invoke-RestMethod -Method Delete `
  -Uri "http://127.0.0.1:3000/api/rooms/room_default/mcp/servers/$serverId" `
  -Headers $headers
~~~

The platform also attempts to stop all registered MCP child processes when its HTTP server closes. POSIX servers are launched in a dedicated process group so shutdown can terminate helper processes in that group; Windows uses taskkill /T for the child process tree.

## Current limits

- Server configurations persist in SQLite. After restart, their status is stopped and their processes are not launched automatically; a room owner can start each server from the dashboard.
- Only local stdio transport is implemented. Remote Streamable HTTP, OAuth, and URL-based MCP registration are not implemented.
- The client implements the legacy initialize, notifications/initialized, tools/list, tools/call, and notifications/tools/list_changed flow. The opt-in 2026-07-28 stateless server/discover and subscriptions/listen flow is not implemented yet.
- Sampling, elicitation, roots, prompts, and resources are not exposed yet. Unsupported server-initiated requests receive JSON-RPC Method Not Found.
- Tool catalogs are limited to 200 tools / 512 KB; tool schemas to 32 KB each; arguments to 64 KB; results to 128 KB; protocol messages to 1 MB.
- A room can register at most 12 local MCP servers; the platform-wide limit is 64. Requests time out after 15 seconds. There is no independent CPU/memory quota or OS/container sandbox.
- Windows .cmd / .bat launchers are not executed. Use native .exe commands with explicit arguments.
- A fake MCP subprocess is used in CI. A third-party MCP server and its real credentials must be smoke-tested locally before relying on it.
