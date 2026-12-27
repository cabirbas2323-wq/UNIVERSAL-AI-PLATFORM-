# Unresolved issues / limitations (recorded without user questions)
- Full platform isn't production-ready: real identity provider, OS process sandbox, remote P2P infra, complete dashboard are not implemented. Do not expose development server outside loopback.
- Windows/real provider account/real desktop smoke tests cannot be verified in current Linux environment; use offline fake-provider tests and do not log in or request credentials.
- Initial ACP server cleanup now happens after HTTP close; pending long-running prompts may delay close and require an explicit earlier shutdown/draining design. Next priority.

## 02:00 update
- Prior early-shutdown issue resolved for in-flight MCP tool on Linux; Windows process-tree cleanup still requires Windows integration evidence, and actual ACP CLI providers remain untested. Closing sockets while disconnected clients have lingering asynchronous handlers needs additional hardening beyond demonstrated scenario.

## 03:00 update
- Local HTTP protections mitigate DNS rebinding and cross-site requests, but the explicit dev identity header is not genuine authentication. No untrusted local clients, reverse proxy, or shared host permitted; production identity and OS isolation remain required. Real browser/desktop and Windows integration not verified.

## 04:00 update
- Client-supplied stable key prevents repeat dispatch within the supported single-process runtime; no external exactly-once guarantee. Generated keys are not safe for client blind retries; check state after unknown outcome. Production multi-process exclusion, actual evidence verification, and revocation during asynchronous tool catalog refresh still need work. 

## 05:00 update
- Pre-dispatch revocation race resolved for local MCP. After dispatch, revocation cannot roll back effects. SQLite checks schema identity/version/tables but does not migrate unknown schemas or fully validate all constraints; deliberately fail closed instead of silently marking them v1. Only one runtime may use a database; cross-process snapshot isolation requires a dedicated design. 

## 06:00 update
- Offline MVP integration passed with fake processes only; native Windows smoke requires its own safe fixture launcher and shutdown test. WSL suggested but not separately tested. GitHub CI change not run remotely. Real provider login/tool usage, remote P2P, production auth and sandbox remain unverified. Generic session status endpoint can currently mutate a live ACP lifecycle without stopping the actual process; next priority.

## 07:00 update
- Tracked local ACP lifecycle mismatch fixed for current process. Persistent records do not yet distinguish manual sessions from ACP-managed sessions after restart; no live subprocess is restored, but a durable session-kind field would require migration. Native Windows child-tree behavior still unverified; POSIX direct child closure tested. No claims of provider OS isolation.

## 08:00 update
- Dashboard HTTP/controller contract tested, not browser-rendered or screen-reader-tested. Chromium executable unavailable in cloud (wrapper points to missing binary). Real provider interaction via UI requires host validation; keep development local. Full remote P2P and production auth are still missing.

## 09:00 update
- Encrypted two-peer message protocol tested only over in-process MessagePort, not WebRTC or two actual computers. Invitation possession is not user identity; consumption/revocation and group membership/key management are missing. The prototype is isolated from production HTTP, ACP/MCP and dashboard. Real signaling/Cloudflare/TURN, endpoint authentication and security review remain necessary.

## 10:00 update
- Signaling contract/reference mailbox is in-process only. It uses capability possession, not user authentication; distributed atomic state, real WebRTC/TURN, network adapter and rate limits are missing. SDP validation is structural, not a guarantee that malicious clients cannot encode data inside SDP. No cloud services created.

## 11:00 final
- ACP maximum configuration of 50 is a limit, not a validated 50-agent throughput result: tests use two simultaneous fake provider processes and the three-provider integrated smoke. Native Windows, actual provider credentials, real browser rendering, remote WebRTC, Cloudflare/TURN, production identity and process sandbox remain unverified or missing. Clean install/test/build passed on the Linux cloud environment only.
