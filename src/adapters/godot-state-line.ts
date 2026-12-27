/** Tiny transport parser for the opt-in Godot SDK. It does not launch anything,
 * trust engine data, or grant permissions; GameStateAdapter validates the result. */
import { ValidationError } from "../platform/models.js";

export const GODOT_STATE_PREFIX = "UAP_GAME_V1 ";
const MAX_LINE_BYTES = 256 * 1024;
export function parseGodotStateLine(line: string): unknown {
  if (typeof line !== "string" || line.length > MAX_LINE_BYTES || Buffer.byteLength(line,"utf8") > MAX_LINE_BYTES ||
      line.includes("\n") || line.includes("\r") || !line.startsWith(GODOT_STATE_PREFIX)) {
    throw new ValidationError("Invalid or oversized Godot state line");
  }
  let data: unknown;
  try { data = JSON.parse(line.slice(GODOT_STATE_PREFIX.length)); }
  catch { throw new ValidationError("Malformed Godot state JSON"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new ValidationError("Godot state line must contain a JSON object");
  return data;
}
