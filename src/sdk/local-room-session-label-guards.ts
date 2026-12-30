import { parseSessionLabelUpdate, sessionLabelScope, type SessionLabel, type SessionLabelUpdate } from "../platform/session-label-contract.js";
import { LocalRoomClientError } from "./local-room-errors.js";
import { localId, only } from "./local-room-validation.js";

function input<T>(parse: (value: unknown) => T, value: unknown): T {
  try { return parse(value); } catch { throw new LocalRoomClientError("input"); }
}
export function sessionLabelPath(roomId: unknown, sessionId: unknown): string {
  return "/api/rooms/" + localId(input(sessionLabelScope, roomId)) + "/sessions/" +
    localId(input(sessionLabelScope, sessionId)) + "/label";
}
export const sessionLabelInput = (value: unknown): SessionLabelUpdate => input(parseSessionLabelUpdate,value);
export function isSessionLabel(value: unknown, roomId: string, sessionId: string): value is SessionLabel {
  if (!only(value,"roomId","sessionId","label","updatedAt") || value.roomId !== roomId ||
      value.sessionId !== sessionId || typeof value.label !== "string") return false;
  try {
    // Reuse exact canonical text and ISO timestamp validation from the backend.
    const canonical = parseSessionLabelUpdate({
      expectedLabel:value.label, expectedUpdatedAt:value.updatedAt, label:value.label,
    });
    return canonical.label === value.label;
  } catch { return false; }
}
export function sameSessionLabel(a: SessionLabel, b: SessionLabel): boolean {
  return a.roomId === b.roomId && a.sessionId === b.sessionId && a.label === b.label && a.updatedAt === b.updatedAt;
}
export function matchesSessionLabelEdit(record: SessionLabel, previous: SessionLabel, selected: SessionLabelUpdate): boolean {
  if (record.roomId !== previous.roomId || record.sessionId !== previous.sessionId || record.label !== selected.label) return false;
  return selected.label === previous.label ? sameSessionLabel(record,previous) : record.updatedAt > previous.updatedAt;
}
