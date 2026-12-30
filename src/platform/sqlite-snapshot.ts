/**
 * Explicit local SQLite snapshot/restore to NEW files only. No server route,
 * no implicit DB path or overwrite. Source is opened read-only; VACUUM INTO
 * captures a consistent SQLite snapshot even if committed data remains in WAL.
 */
import {
  chmodSync, closeSync, fsyncSync, linkSync, lstatSync, mkdtempSync,
  openSync, realpathSync, rmSync, statSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { matchesPlatformSchema, platformSchemaVersion, validateRoomRepositoryCatalog, validateRoomTaskCatalog, validateRoomNoteCatalog, validateRoomReferenceCatalog, type PlatformSchemaVersion } from "./sqlite.js";

type SnapshotErrorCode = "source" | "destination" | "schema" | "integrity" | "copy";
const messages: Record<SnapshotErrorCode, string> = {
  source: "Source must be an existing regular SQLite file.",
  destination: "Destination must be a new file in an existing directory; existing file or SQLite sidecar is not allowed.",
  schema: "Unsupported or incomplete UAP SQLite schema.",
  integrity: "SQLite integrity or foreign-key validation failed.",
  copy: "Could not create and publish a verified SQLite snapshot.",
};
export class SQLiteSnapshotError extends Error {
  readonly code: SnapshotErrorCode;
  constructor(code: SnapshotErrorCode) {
    super(messages[code]);
    this.name = "SQLiteSnapshotError";
    this.code = code;
  }
}
function fail(code: SnapshotErrorCode): never { throw new SQLiteSnapshotError(code); }
function validPath(input: unknown): input is string {
  return typeof input === "string" && Boolean(input.trim()) && !input.includes("\0") && input !== ":memory:";
}
function sourceFile(path: string): string {
  if (!validPath(path)) fail("source");
  try {
    const absolute = resolve(path);
    if (!lstatSync(absolute).isFile()) fail("source"); // no source-final symlink/device/dir
    const canonical = realpathSync(absolute);
    if (!statSync(canonical).isFile()) fail("source");
    return canonical;
  } catch { fail("source"); }
}
function absent(path: string): boolean {
  try { lstatSync(path); return false; }
  catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return true;
    fail("destination");
  }
}
function verifyAbsent(path: string): void {
  for (const candidate of [path, path + "-wal", path + "-shm", path + "-journal"]) {
    if (!absent(candidate)) fail("destination");
  }
}
function destinationFile(path: string): string {
  if (!validPath(path)) fail("destination");
  try {
    const absolute = resolve(path);
    const directory = realpathSync(dirname(absolute));
    if (!statSync(directory).isDirectory()) fail("destination");
    const canonical = join(directory, basename(absolute));
    verifyAbsent(canonical);
    return canonical;
  } catch { fail("destination"); }
}
function openReadOnly(path: string): DatabaseSync {
  try {
    const database = new DatabaseSync(path, { readOnly: true, allowExtension: false });
    try {
      database.exec("PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 5000;");
      return database;
    } catch {
      database.close();
      fail("integrity");
    }
  } catch { fail("integrity"); }
}
function validateDatabase(database: DatabaseSync): PlatformSchemaVersion {
  let schemaVersion: PlatformSchemaVersion | undefined;
  try {
    const result = database.prepare("PRAGMA integrity_check(1)").all();
    if (result.length !== 1 || Object.values(result[0])[0] !== "ok") fail("integrity");
  } catch { fail("integrity"); }
  try {
    // Exact canonical schema is intentional: don't copy unknown tables,
    // triggers, views, missing constraints or migrations with the same version.
    schemaVersion = platformSchemaVersion(database);
    if (schemaVersion === undefined || !matchesPlatformSchema(database, schemaVersion)) fail("schema");
  } catch { fail("schema"); }
  try {
    if (database.prepare("PRAGMA foreign_key_check").get() !== undefined) fail("integrity");
    if (schemaVersion! >= 5) validateRoomRepositoryCatalog(database);
    if (schemaVersion! >= 6) validateRoomTaskCatalog(database);
    if (schemaVersion! >= 7) validateRoomNoteCatalog(database);
    if (schemaVersion! >= 8) validateRoomReferenceCatalog(database);
  } catch { fail("integrity"); }
  return schemaVersion!;
}
export interface SQLiteSnapshotValidation {
  readonly schemaVersion: PlatformSchemaVersion;
  readonly integrity: "ok";
  readonly foreignKeys: "ok";
}
/** Validate without returning row contents, file paths, secrets or SQL errors. */
export function validateLocalSQLiteSnapshot(path: string): SQLiteSnapshotValidation {
  const source = sourceFile(path);
  const database = openReadOnly(source);
  try {
    const schemaVersion = validateDatabase(database);
    return { schemaVersion, integrity: "ok", foreignKeys: "ok" };
  } finally { database.close(); }
}
export interface SQLiteSnapshotResult extends SQLiteSnapshotValidation {
  readonly bytes: number;
}
/**
 * Create a consistent standalone database with a new pathname.
 * Staging is private, in the destination directory. Publication uses an atomic
 * same-filesystem hard link: no TOCTOU overwrite, no destructive restore.
 * A filesystem without hard-link support fails closed.
 */
export function createLocalSQLiteSnapshot(sourcePath: string, destinationPath: string): SQLiteSnapshotResult {
  const source = sourceFile(sourcePath);
  const destination = destinationFile(destinationPath);
  const database = openReadOnly(source);
  let staging: string | undefined;
  try {
    const schemaVersion = validateDatabase(database);
    staging = mkdtempSync(join(dirname(destination), ".uap-snapshot-"));
    if (process.platform !== "win32") chmodSync(staging, 0o700);
    const temporary = join(staging, "snapshot.sqlite");
    // Parameterized path, never raw SQL from user. VACUUM INTO generates a
    // transactionally consistent copy (including committed WAL), not byte-copy.
    database.prepare("VACUUM INTO ?").run(temporary);
    if (process.platform !== "win32") chmodSync(temporary, 0o600);
    const snapshot = openReadOnly(temporary);
    try { if (validateDatabase(snapshot) !== schemaVersion) fail("schema"); }
    finally { snapshot.close(); }
    // SQLite documentation requires caller fsync if the snapshot should be
    // durable; fsync the complete staged file before publishing.
    // Windows FlushFileBuffers requires a writable handle. Only the private staging file is opened for writing.
    const fd = openSync(temporary, "r+");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    const bytes = statSync(temporary).size;
    verifyAbsent(destination);
    try { linkSync(temporary, destination); }
    catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "EEXIST") fail("destination");
      fail("copy");
    }
    return { schemaVersion, integrity: "ok", foreignKeys: "ok", bytes };
  } catch (error) {
    if (error instanceof SQLiteSnapshotError) throw error;
    return fail("copy"); // don't expose SQLite internals/contents or paths
  } finally {
    try { database.close(); }
    finally {
      if (staging) {
        try { rmSync(staging, { recursive: true, force: true }); }
        catch { fail("copy"); }
      }
    }
  }
}
/** Restore creates another verified independent file, never replaces source. */
export function restoreLocalSQLiteSnapshot(backupPath: string, newDatabasePath: string): SQLiteSnapshotResult {
  return createLocalSQLiteSnapshot(backupPath, newDatabasePath);
}
