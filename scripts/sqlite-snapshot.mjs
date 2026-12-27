/** Explicit offline local snapshot CLI. npm run build first. */
import { createLocalSQLiteSnapshot, restoreLocalSQLiteSnapshot, validateLocalSQLiteSnapshot, SQLiteSnapshotError } from "../dist/platform/sqlite-snapshot.js";
const [command, source, destination, ...extra] = process.argv.slice(2);
try {
  if (extra.length || !source || (command === "validate" ? destination !== undefined :
      !["backup", "restore"].includes(command) || !destination)) {
    console.error("Usage: node scripts/sqlite-snapshot.mjs validate <source> | backup <source> <new-destination> | restore <backup> <new-destination>");
    process.exitCode = 2;
  } else {
    const result = command === "validate" ? validateLocalSQLiteSnapshot(source) :
      command === "backup" ? createLocalSQLiteSnapshot(source, destination) :
      restoreLocalSQLiteSnapshot(source, destination);
    console.log(JSON.stringify(result));
  }
} catch (error) {
  // Do not echo arguments, paths, SQL values or raw errors.
  console.error(error instanceof SQLiteSnapshotError ? error.message : "SQLite snapshot operation failed.");
  process.exitCode = 1;
}
