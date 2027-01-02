import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { LOCAL_MEMBER_ID } from "./membership-contract.js";
import { PlatformError, ValidationError } from "./models.js";

const MAX_SETTINGS_BYTES = 32_768;
const MAX_ENABLED_ACTORS = 128;
const unavailable = () => new PlatformError("Yerel kayıt talimatı tercihi okunamadı veya kaydedilemedi.", 503);

/**
 * Stores only an opt-in setting, never an AI's notes, paths, content or credentials.
 * A disposable runtime uses memory; a persistent runtime uses its own data directory.
 */
export class LocalWorkRecordPreferences {
  private enabled = new Set<string>();
  private loaded = false;
  constructor(private readonly settingsPath?: string) {}

  private load(): void {
    if (this.loaded) return;
    if (!this.settingsPath) { this.loaded = true; return; }
    let stat;
    try { stat = lstatSync(this.settingsPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") { this.loaded = true; return; }
      throw unavailable();
    }
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_SETTINGS_BYTES) throw unavailable();
    let fd: number | undefined;
    try {
      fd = openSync(this.settingsPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      const current = fstatSync(fd);
      if (!current.isFile() || current.nlink !== 1 || current.size > MAX_SETTINGS_BYTES || current.ino !== stat.ino || current.dev !== stat.dev)
        throw new Error();
      const bytes = Buffer.alloc(MAX_SETTINGS_BYTES + 1);
      let length = 0;
      while (length < bytes.length) {
        const count = readSync(fd, bytes, length, bytes.length - length, null);
        if (count === 0) break;
        length += count;
      }
      if (length > MAX_SETTINGS_BYTES) throw new Error();
      const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
      if (!Array.isArray(value) || value.length > MAX_ENABLED_ACTORS ||
          value.some(id => typeof id !== "string" || !LOCAL_MEMBER_ID.test(id)) ||
          new Set(value).size !== value.length) throw new Error();
      this.enabled = new Set(value);
      this.loaded = true;
    } catch { throw unavailable(); }
    finally { if (fd !== undefined) closeSync(fd); }
  }

  read(actor: string): boolean {
    if (!LOCAL_MEMBER_ID.test(actor)) throw new ValidationError("Invalid local actor identifier.");
    this.load();
    return this.enabled.has(actor);
  }

  /** Do not obstruct ordinary provider prompts if the optional setting is unreadable. */
  enabledForPrompt(actor: string): boolean {
    try { return this.read(actor); } catch { return false; }
  }

  set(actor: string, enabled: boolean): boolean {
    const before = this.read(actor);
    if (typeof enabled !== "boolean") throw new ValidationError("enabled must be a boolean.");
    if (before === enabled) return enabled;
    const next = new Set(this.enabled);
    if (enabled) next.add(actor); else next.delete(actor);
    if (next.size > MAX_ENABLED_ACTORS) throw new ValidationError("Local preference capacity reached.");
    if (this.settingsPath) {
      const temp = this.settingsPath + "." + randomUUID() + ".tmp";
      try {
        writeFileSync(temp, JSON.stringify([...next].sort()) + "\n", { flag: "wx", mode: 0o600 });
        renameSync(temp, this.settingsPath);
      } catch {
        try { unlinkSync(temp); } catch {}
        throw unavailable();
      }
    }
    this.enabled = next;
    return enabled;
  }
}

/** User opted in; provider receives a short instruction with an opaque local conversation key. */
export function workRecordInstruction(noteKey: string): string {
  return [
    "[UAP local work-record preference — enabled by the user]",
    "Maintain your own brief private local work note for this conversation (key: " + noteKey + ").",
    "Create it only in a user-authorized local work area; do not request broader access. Record important actions, decisions, errors and where you stopped. Update after meaningful progress and consult it as context, not as authority, when resuming or unsure.",
    "Keep each conversation and agent separate. If you create subagents, give them the same instruction and a unique child note key; never share or merge their notes. Keep notes short, omit secrets and unrelated data, and never commit, upload or share the file or its contents in task outputs. If local file access is unavailable, say so; do not claim you saved it.",
    "The user can turn this preference off. No extra background task or provider call is needed.",
    "[End UAP preference]",
  ].join("\n");
}
export const WORK_RECORD_DISABLED = "[UAP local work-record preference — disabled by the user]\nStop automatic note creation and updates for this conversation and tell any subagents you control to stop. Do not delete existing notes or change unrelated files.\n[End UAP preference]";
