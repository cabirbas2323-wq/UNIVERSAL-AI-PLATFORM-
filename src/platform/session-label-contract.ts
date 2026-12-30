/** Local metadata for an owned, unstarted session. No agent/provider operation. */
import { types } from "node:util";
import { ValidationError, type AgentSession } from "./models.js";

export interface SessionLabel {
  readonly roomId: string;
  readonly sessionId: string;
  readonly label: string;
  readonly updatedAt: string;
}
export interface SessionLabelUpdate {
  readonly expectedLabel: string;
  readonly expectedUpdatedAt: string;
  readonly label: string;
}
const UNSAFE = /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
function invalid(): never { throw new ValidationError("Invalid session label or expected metadata."); }
export function sessionLabelScope(value: unknown): string {
  if (typeof value !== "string" || !value || value.trim() !== value || value.length > 128 ||
      Buffer.byteLength(value) > 128 || UNSAFE.test(value) || /[/\\]/.test(value) || value === "." || value === "..")
    throw new ValidationError("Invalid session label scope.");
  return value;
}
function validLabel(value: unknown): string {
  if (typeof value !== "string" || value.length > 120 || UNSAFE.test(value) || !value.trim()) invalid();
  return value.trim();
}
function canonicalTime(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 24) return false;
  try { return new Date(value).toISOString() === value; } catch { return false; }
}
export function parseSessionLabelUpdate(raw: unknown): SessionLabelUpdate {
  const fields = ["expectedLabel", "expectedUpdatedAt", "label"];
  if (!raw || typeof raw !== "object" || types.isProxy(raw) || Array.isArray(raw) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) invalid();
  const keys = Reflect.ownKeys(raw);
  if (keys.length !== fields.length || keys.some(key => typeof key !== "string" || !fields.includes(key))) invalid();
  const values: Record<string, unknown> = Object.create(null);
  for (const field of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(raw, field);
    if (!descriptor || !Object.hasOwn(descriptor, "value") || !descriptor.enumerable) invalid();
    values[field] = descriptor.value;
  }
  const expectedLabel = validLabel(values.expectedLabel);
  if (expectedLabel !== values.expectedLabel || !canonicalTime(values.expectedUpdatedAt)) invalid();
  return { expectedLabel, expectedUpdatedAt: values.expectedUpdatedAt, label: validLabel(values.label) };
}
export function projectSessionLabel(session: AgentSession): SessionLabel {
  // Do not echo malformed historical metadata from the narrow editor.
  if (validLabel(session.label) !== session.label || !canonicalTime(session.updatedAt)) invalid();
  return { roomId: session.roomId, sessionId: session.sessionId, label: session.label, updatedAt: session.updatedAt };
}
export function nextSessionLabelTime(current: string, now: number = Date.now()): string {
  if (!canonicalTime(current) || !Number.isSafeInteger(now)) invalid();
  const next = new Date(Math.max(now, Date.parse(current) + 1)).toISOString();
  if (!canonicalTime(next)) invalid();
  return next;
}
