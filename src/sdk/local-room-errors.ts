const MESSAGES = {
  input: "Invalid local room client input.",
  private_note_actor_mismatch: "Confirmed local actor does not match the authenticated note identity.",
  private_note_conflict: "Private room note revision changed or reached its limit; refresh before saving.",
  session_label_conflict: "Session label metadata changed before editing; refresh it.",
  task_conflict: "Room task revision changed or reached its limit; refresh the checklist.",
  task_missing: "Room task was not found in the selected room checklist.",
  profile_conflict: "Room profile revision changed before update.",
  conflict: "That ACP permission or option is no longer available for this session.",
  http: "Local room server rejected the request.",
  redirect: "Local room server returned a redirect.",
  timeout: "Local room request timed out.",
  transport: "Local room server connection failed.",
  response: "Invalid local room server JSON response.",
  response_size: "Local room server response exceeded the size limit.",
} as const;

export class LocalRoomClientError extends Error {
  constructor(readonly code: keyof typeof MESSAGES, readonly status?: number) {
    super(MESSAGES[code]);
    this.name = "LocalRoomClientError";
  }
}
