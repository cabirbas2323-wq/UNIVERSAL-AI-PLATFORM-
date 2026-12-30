# Verified local session configuration move

`LocalRoomClient.moveCreatedSession` remains unchanged for compatibility. New
integrations that need a readback result can call
`moveCreatedSessionVerified({ workspaceId, sourceRoomId, destinationRoomId,
sessionId })`.

The verified method requires the caller to name the workspace, both rooms, and
the source session. It checks current workspace and room write roles, confirms
that the selected source is the caller's own `created` configuration, and
records the destination's existing session IDs before sending exactly one
move request. The operation is configuration metadata only: it copies the
provider and label into a fresh ID, disables messaging consent on both records,
and does not start an agent process or establish any provider grant.

After the POST, the SDK independently reads current workspace/room scope,
minimal room session summaries, and the exact old/new records through the
session-owner-only `/api/sessions/:sessionId/configuration` route, which also requires current workspace and room write access. `verified` means
those immediate local records match the selected ID, owner, provider, label,
room, status, and disabled-consent expectations. `unknown` means the POST may
have committed but the authorized readback could not prove the result. If the response does not establish an exact fresh target ID, the SDK does not infer success from similarly labelled records. Neither result causes an automatic second POST. Explicit authorization failures are
returned as errors before or at the write boundary.

This is a local metadata verification receipt. It does not claim that a
provider process was terminated, that a remote grant was created, or that a
provider account is connected.
