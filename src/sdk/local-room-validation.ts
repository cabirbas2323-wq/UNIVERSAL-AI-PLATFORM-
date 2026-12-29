import { LocalRoomClientError } from "./local-room-errors.js";

export const TOOL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
export const CAPABILITY = /^[a-z][a-z0-9-]{0,30}(?:\.[a-z][a-z0-9-]{0,30}){1,3}$/;
export const RESOURCE = /^[a-z][a-z0-9-]{0,63}$/;
export const MCP_SERVER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
export const MCP_EVIDENCE_ID = /^mcp\.[0-9a-f]{64}$/;
export const HANDOFF_STATES = ["offered", "accepted", "completed", "declined", "withdrawn", "cancelled", "unverified"] as const;
export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function only(value: unknown, ...allowed: string[]): value is Record<string, unknown> {
  return record(value) && Object.keys(value).every((key) => allowed.includes(key));
}
export function strings(value: unknown, ...keys: string[]): boolean {
  return record(value) && keys.every((key) => typeof value[key] === "string");
}
export function texts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}
export function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}
export function choices(value: unknown, allowed: readonly string[]): boolean {
  return typeof value === "string" && allowed.includes(value);
}
export function nullableText(value: unknown): boolean {
  return value === null || typeof value === "string";
}
export function localId(value: string): string {
  if (typeof value !== "string" || !value.trim() || Buffer.byteLength(value) > 128 ||
      /[\/\\\u0000-\u001f\u007f]/.test(value) || value.trim() === "." || value.trim() === "..") {
    throw new LocalRoomClientError("input");
  }
  try { return encodeURIComponent(value); } catch { throw new LocalRoomClientError("input"); }
}

export function identifiers(value: unknown, maximum: number, pattern: RegExp): value is string[] {
  return Array.isArray(value) && value.length <= maximum &&
    value.every((entry) => typeof entry === "string" && pattern.test(entry));
}
export function boundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && !!value.trim() && value.trim().length <= maximum;
}
