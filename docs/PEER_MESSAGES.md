# Experimental message-only peer protocol

**Status:** Node.js proof of concept only. It is not plugged into the local dashboard, ACP, MCP, platform membership, or HTTP server. It opens no network listeners and creates no cloud resources. There is no working WebRTC connection, deployed signaling service, account authentication, or multi-user room yet. A separate in-process signaling contract/reference mailbox is available for offline tests. Do not use in production.

## Implemented

- A local owner generates a high-entropy, room-scoped invitation (256-bit random secret, 15-minute validity on the local clock). Share it privately out of band, never send the full invitation to a signaling service.
- Owner and guest exchange bounded hello records containing only the room identifier, roles, fresh random nonces and HMAC-SHA256 proofs of invitation possession. The invitation itself is not transmitted in these records. Both endpoints derive fresh directional keys via HKDF-SHA256, binding the room and pair of nonces.
- Plain message text is encrypted/authenticated using AES-256-GCM. Strict version, room, role, packet schema, size and ordered sequence validation reject unauthenticated, reflected, replayed, wrong-room or out-of-order frames. Failed checks do not advance receive state. A fresh handshake prevents replay of earlier-connection frames.
- The decrypted result is exactly a display-message record. No RPC, attachment, prompt forwarding, device access, or action execution exists. Command-looking strings remain inert message text.
- Tests use real Node MessageChannel ports (ordered, in-process transport) for encrypted round trips and exercise invite expiry, wrong secret, malformed packets, replay and limits.

## Offline signaling-provider reference

`src/collaboration/signaling.ts` defines asynchronous create/join/publish/poll/close operations usable as a future adapter boundary. The in-memory implementation issues an opaque connection ID, a random owner capability and **separate one-use join ticket**. Claiming the join ticket returns a distinct guest capability. Capabilities are scoped to their connection and derived role; owner can publish one offer and guest one answer (identical retries only). Only the opposite endpoint reads the other description. The mailbox stores capability hashes and at most two bounded SDP records for five minutes, with a 64-connection cap; expiry is enforced on access and close removes the connection. Expired entries are pruned on access, not by a background service.

It accepts only a narrow non-trickle, data-channel-only SDP offer/answer subset with structural/size checks; encrypted chat frames, arbitrary message objects and extra secret/credential fields are rejected. The SDP itself is untrusted text and could hide arbitrary information; this is **not** a comprehensive SDP parser or data-loss prevention system. No message payload or encryption invite is intentionally sent to this adapter. No external listeners or accounts are used.

## Future integration (not implemented)

1. Keep production local API access separate. A real room owner must explicitly create/revoke invitations and authorize peers; the local development actor header is not identity proof.
2. Implement a network signaling adapter to the tested provider contract. A Cloudflare Worker plus an atomic per-connection state coordinator may later exchange only temporary WebRTC negotiation metadata, not the room message bodies, invite secret, AI credentials or private file contents. No account/project is created by the prototype.
3. Add a WebRTC ordered/reliable DataChannel transport implementation. Use fresh handshake nonces per connection; confirm a peer by a valid encrypted frame before declaring it live. Keep keys on the endpoint. A signaling service must not be trusted as a peer identity provider. TURN relay may be necessary when direct connection fails.
4. Integrate incoming messages as **display-only** data, with explicit human consent before anything is forwarded to an AI. Never interpret a peer message as authority to call a tool, read a file or act on the device.
5. Add participant-specific identity, invitation consumption/revocation, secure group membership and key rotation, resource limits and diagnostics. Test real two-computer direct/TURN connectivity and abuse cases. Obtain security review before release.

## Limitations

Signaling capability possession is also not account authentication. A network adapter needs an actual authentication/authorization layer, rate limits, distributed atomicity, strict negotiation validation, and secure transport. An invitation proves possession of a shared secret, not the identity of an individual user or even exclusive owner/guest roles. A leaked invite lets another holder impersonate either role until a real identity/invitation lifecycle is implemented. Local clock expiry is checked at handshake only; invitations may be reused before expiry, and an established channel has no automatic timer. An attacker can replay hello messages or drop/disrupt packets; a fresh local nonce prevents recreating a prior channel, but liveness is not proved until authenticated message traffic arrives. This is a two-peer protocol, not a group key agreement. It has not been independently audited; JavaScript memory erasure is best-effort. The test transport does not exercise WebRTC, TURN, reconnect, network performance, or internet exposure.

## Run the tests

```sh
node --import tsx --test src/tests/peer-messages.test.ts src/tests/signaling.test.ts
```

The tests do not use real accounts, external servers or private data.
