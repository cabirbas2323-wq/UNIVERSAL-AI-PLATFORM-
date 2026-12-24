# P2P collaboration — proposed architecture

## Scope
Each participant runs their own local agent runtime and uses their own AI account. A shared room exchanges messages only. Joining a room does not grant access to another participant's filesystem, credentials, private sessions or computer. Local tools and execution remain under the local owner's control. Results can be shared as messages; the service does not persist results or conversation history.

## First version
1. The host creates a room and receives a short-lived, unguessable invite code.
2. The host shares the code through a channel of their choice.
3. A guest submits the code. A Cloudflare Worker signaling service validates it and exchanges connection information (SDP/ICE) between authorized peers.
4. Peers establish a WebRTC data channel and exchange messages directly.
5. If direct connectivity fails, an optional TURN relay can forward encrypted WebRTC traffic. TURN is separate from the signaling Worker and may incur bandwidth costs. If no relay is configured, report connection failure rather than claiming delivery.
6. In the first version, the room closes when the host leaves. Define a heartbeat and expiry timeout for unexpected disconnects; notify peers when possible.

## Boundaries
- Cloudflare is used for rendezvous/signaling, not AI inference or result storage. Signaling necessarily handles connection metadata; document retention and logging settings.
- A TURN relay, if enabled, forwards encrypted traffic and can observe connection metadata. WebRTC transport encryption does not by itself authenticate a peer's real-world identity.
- No automatic remote execution, shared credentials, filesystem access or account access. Treat received messages as untrusted data; require local permission for tool use.
- A local agent may send or receive room messages only with its owner's authorization. Do not automatically forward private conversations.
- Initial scope: two peers; multi-peer rooms and 50-agent capacity require separate load testing and design.

## Security and reliability
Use TLS for signaling, high-entropy expiring codes, rate limits, room membership checks, replay protection and bounded message sizes. Do not log message content or secrets. Define signaling state expiry and disconnect behavior. Verify peer identity or provide a fingerprint comparison mechanism before sensitive exchanges. Never treat an invite code as authorization to access local resources.

## Cost and deployment
Cloudflare Workers free quotas may be sufficient for a small pilot, but verify current limits and measure actual signaling traffic, reconnects, polling and abuse. The commonly cited 100,000 requests/day is not a guarantee of total free operation. Durable Objects, TURN, storage, egress and other services have separate limits or charges. Configure usage monitoring and a budget before deployment.

## Implementation checklist
- [ ] Define signaling protocol and room lifecycle.
- [ ] Implement authenticated room membership, expiry and rate limiting.
- [ ] Implement local WebRTC data channel and explicit agent-message opt-in.
- [ ] Test direct connections across networks and report failures.
- [ ] Evaluate TURN separately, including cost and credentials.
- [ ] Test host disconnect, invite reuse, unauthorized joins and message limits.
- [ ] Verify no private local data or result history is stored by the signaling service.
- [ ] Document deployment, quota monitoring and limitations.

Status: proposal only; not implemented or tested by this document.
