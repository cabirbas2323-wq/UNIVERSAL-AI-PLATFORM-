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

### Yerel dashboard üzerinden

Alt odanın menüsündeki **Eklenti Ekle** veya **Yerel MCP ekle / kaldır**
ile güvenilir, önceden kurulmuş yerel stdio sunucusunu bağlayabilirsiniz.
Eklenti adı, mutlak yerel çalıştırılabilir dosya yolu ve JSON argüman dizisini
belirtin. Windows'ta `node.exe` gibi yerel executable kullanın; `.cmd` ve
`.bat` kabuk sarmalayıcıları kabul edilmez. Bu basit arayüz ek ortam değişkeni
adlarını devretmez (bunlar gerekirse aşağıdaki ayrı yerel API rehberini inceleyin).
Gizli anahtarları argümanlara yazmayın; yalnız güvendiğiniz kurulu programı
seçin. Bu işlem, yerel OS hesabının izinlerini taşıyan gerçek bir süreç
başlatır; sandbox veya otomatik paket kurma değildir. Onay kutusu ve
**Bağla ve başlat** eylemi gerekir. Başarı ancak kayıt, bağlantı ve güncel oda
listesi eşleşirse gösterilir; AI araç izinleri ayrıca ve açıkça verilir.

**Seçili sunucuyu durdur ve kaldır** yalnız açık onayla işler. Yanıt kaybolur
veya kayıt doğrulanamazsa arayüz otomatik tekrar göndermez; **Kayıtları yenile**
ile durum kontrol edilir. Önceki ekleme ile eşleşen yeni bir kayıt bulunamazsa
belirsizlik korunur; diğer yerel çalışmalarınızı tamamladıktan sonra güvenli
biçimde runtime'ı yeniden başlatmak gerekebilir. Arayüz komut/argümanları veya
ham sağlayıcı hatalarını sonuç olarak ekrana yazmaz. Bu geçici arayüz engeli
sayfa belleğindedir, güvenilir işletim sistemi izolasyonu değildir.

### Yerel API (ileri seviye)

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

The process starts immediately. A successful registration means the child process completed MCP initialization and returned a valid tool catalog. It does not mean any tool has permission to execute.

### Stop the selected process through the Node SDK

`stopMcpServer` requires the room and server ID selected by the caller plus a
separate literal stop confirmation. It reads the server list before DELETE,
uses the existing owner-only route once, and reads the list again. A verified
receipt distinguishes an absent room registration from process closure: the
closure flag is true only when the DELETE endpoint acknowledged success (the
host sends that response after awaiting the child exit) and the exact record is
absent on readback. An absent record after a timeout or malformed response
proves removal only; process closure remains unknown. Unknown results must not
be retried automatically. Raw launch arguments and environment values are not
returned.

~~~js
import { LocalRoomClient } from "./dist/sdk/index.js";

const client = new LocalRoomClient({
  baseUrl: "http://127.0.0.1:3000",
  auth: { mode: "development", actorId: "user_owner" },
});
const result = await client.stopMcpServer(
  "room_default",
  selectedServerId,
  true, // explicit confirmation to stop this local process
);
if (result.status !== "verified") {
  // Inspect fresh local state before deciding what to do. Do not replay DELETE.
  console.log(result.registrationRemoved, result.processStopped);
}
~~~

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

A grant can be time-limited with expiresAt (an ISO 8601 timestamp). Revoke it with:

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
  idempotencyKey = "demo-search-001"
} | ConvertTo-Json -Depth 10

$call = Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:3000/api/rooms/room_default/mcp/servers/$serverId/tools/$toolName/call" `
  -Headers $headers -Body $callBody

$call.action
$call.result
~~~

Each new call creates an action and audit record before dispatch. Supply and retain a unique idempotencyKey (up to 128 characters) for each intended operation; the same room/key returns HTTP 409 and does not invoke the tool again, even if the prior request is still running or returned an error. A same-key request with different arguments is not a new operation. If omitted, the server generates a key, so resubmitting without one can dispatch a new call. A result without isError = true is marked **unverified**, not succeeded: a successful tool response alone does not prove that an external side effect was completed or that the requested state now exists. The platform does not mark MCP actions verified. If the request times out or its response is lost after invocation, the platform sends a best-effort notifications/cancelled message and marks the outcome **unverified** because the server may already have performed the operation. Verify the external state before retrying; cancellation is not a rollback guarantee.

Without a matching session grant, the call is denied and the MCP server is not invoked. The runtime checks again immediately before dispatch (after any asynchronous catalog lookup); revocation before dispatch cancels the action, but revocation after dispatch cannot undo a tool effect. A denied key remains consumed; after an explicit new grant, use a new key only for a consciously new operation. Do not retry unknown effects with a fresh key until external state is checked. The generic action begin/finish API cannot create or finalize MCP tool actions; only the runtime may do so.

## 7. Stop and remove the server

~~~powershell
Invoke-RestMethod -Method Delete `
  -Uri "http://127.0.0.1:3000/api/rooms/room_default/mcp/servers/$serverId" `
  -Headers $headers
~~~

The platform also attempts to stop all registered MCP child processes when its HTTP server closes. POSIX servers are launched in a dedicated process group so shutdown can terminate helper processes in that group; Windows uses taskkill /T for the child process tree.

## Current limits

- Server registrations live in memory and must be registered again after a platform restart.
- Only local stdio transport is implemented. Remote Streamable HTTP, OAuth, and URL-based MCP registration are not implemented.
- The client implements the legacy initialize, notifications/initialized, tools/list, tools/call, and notifications/tools/list_changed flow. The opt-in 2026-07-28 stateless server/discover and subscriptions/listen flow is not implemented yet.
- Sampling, elicitation, roots, prompts, and resources are not exposed yet. Unsupported server-initiated requests receive JSON-RPC Method Not Found.
- Tool catalogs are limited to 200 tools / 512 KB; tool schemas to 32 KB each; arguments to 64 KB; results to 128 KB; protocol messages to 1 MB.
- A room can register at most 12 local MCP servers; the platform-wide limit is 64. Requests time out after 15 seconds. There is no independent CPU/memory quota or OS/container sandbox.
- Windows .cmd / .bat launchers are not executed. Use native .exe commands with explicit arguments.
- A fake MCP subprocess is used in CI. A third-party MCP server and its real credentials must be smoke-tested locally before relying on it.

### Catalog consistency (local stdio)

A tool catalog is advisory discovery, not proof of authorization or execution.
The manager tracks each `notifications/tools/list_changed` revision. If a
notification arrives during any page of discovery, the entire result is
discarded and discovery restarts (at most three full attempts per refresh).
Unstable catalogs fail closed with HTTP 503; no tool call is dispatched from
the obsolete listing. The manager rechecks the room and live server after
awaiting discovery, rejects duplicate names across pages and ambiguous
whitespace/control characters, and returns copies of the catalog so a local
SDK caller cannot mutate the manager's cache.

This does not guarantee a remote provider cannot silently change behavior
without a notification. An exact named-tool grant and authorization at
dispatch remain required; a catalog listing is not a grant. The local server
must be trusted; subprocess launch is not an OS sandbox. Registrations are
still in memory, and modern remote MCP transports are not yet implemented.

### Local registration limits and failed startup cleanup

Room identifiers are normalized consistently before a server is allocated, discovered, invoked or removed; whitespace variants cannot create separate 12-server room quotas. Failed startup reserves its slot until the process actually closes. If cleanup cannot be confirmed, the failed entry remains visible to the room owner and can be removed explicitly. These are local process controls, not an operating-system sandbox or a production multi-process resource guarantee.

### Optional real Filesystem MCP preset and smoke

The separately installed pinned Filesystem MCP process is covered by an opt-in synthetic fixture with real legacy stdio discovery and scoped read authorization. See [the Turkish preset, upstream provenance and license notes](MCP_FORK_PRESETS_TR.md). It requires Node 24 for that external package, does not automatically install any dependency, and is not an OS sandbox or a real account test.
