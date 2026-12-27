# Additional local WebRTC / TLS TURN fixture verification

The source checkpoint is unchanged. The following separate fixture scripts were tested on one local machine in Node 22.13.0 and 24.24.0. Neither physical-device connectivity nor external WAN/NAT/TURN or a live Cloudflare deployment was established.

## Native-WebRTC
Source archive SHA-256: 2573216be4c137ed3691865dec5ba0289f474300a64f4fbe526abc6e43b1be19

- PASS actual native WebRTC with host-local ICE candidates, UAP WebCrypto messaging, SDP-only signaling and owner closure.
- PASS actual native WebRTC with host-local ICE candidates, UAP WebCrypto messaging, SDP-only signaling and owner closure.

## Chromium-TLS-TURN
Source archive SHA-256: 1166515df88690240be303d181930ba372f85d992bba541c1b392fe3ec75c36f

- PASS real local Chromium two-context TLS TURN (relay-only) and RTC/WebCrypto, bidirectional messages, signaling-only SDP, owner closure through real local workerd/SQLite DO HTTP adapter
- PASS real local Chromium two-context TLS TURN (relay-only) and RTC/WebCrypto, bidirectional messages, signaling-only SDP, owner closure

## Multiroom-TURN
Source archive SHA-256: af8afd15eac80097848ce0efed249fb8c09055d3e6472cb057fa119ec73f8b36

- PASS Chromium TLS TURN: two concurrent rooms, four contexts, cross-room isolation, consumed invitation rejected, owner closure scoped to one room with real local workerd/SQLite DO
- PASS Chromium TLS TURN: two concurrent rooms, four contexts, cross-room isolation, consumed invitation rejected, owner closure scoped to one room with local in-memory signaling

