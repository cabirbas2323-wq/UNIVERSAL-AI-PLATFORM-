import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  statfsSync,
  type BigIntStats,
} from "node:fs";
import path from "node:path";

const HEAD_LIMIT = 1024;
const REF_LIMIT = 1024;
const PACKED_REFS_LIMIT = 1024 * 1024;
const MAX_PATH_LENGTH = 4096;
const MAX_COMPONENTS = 128;
const MAX_COMPONENT_BYTES = 255;

export type ReadinessReason =
  | "root-not-canonical"
  | "path-not-approved"
  | "path-too-long"
  | "path-ambiguous"
  | "parent-not-verifiable"
  | "unsupported-filesystem"
  | "cross-device-path"
  | "symlink-rejected"
  | "unexpected-file-type"
  | "hardlinked-metadata"
  | "metadata-missing"
  | "access-denied"
  | "size-limit"
  | "file-changed"
  | "invalid-utf8"
  | "malformed-metadata"
  | "unsupported-repo-layout"
  | "metadata-read-failed";

type Claims = readonly ["bounded-metadata-read-only", "object-history-not-verified"];
type BranchHead =
  | { kind: "branch"; objectId: null }
  | { kind: "branch"; ref: string; objectId: string | null };

export type LocalGitReadiness =
  | {
      status: "verified";
      repository: "conventional-git-dir";
      head: { kind: "detached"; objectId: string } | BranchHead;
      objectIdFormat: "sha1-40" | "sha256-64" | "unknown";
      claims: Claims;
    }
  | { status: "unknown" | "unsupported"; reason: ReadinessReason; claims: Claims };

export interface LocalGitReadinessOptions {
  /** Trusted, explicit, canonical absolute local directory. Never inferred. */
  workspaceRoot: string;
  /** Explicit approved path relative to workspaceRoot. */
  projectDirectory: string;
  /** Resolve and return a conventional refs/heads ref. Defaults to false. */
  includeBranch?: boolean;
}

const claims: Claims = ["bounded-metadata-read-only", "object-history-not-verified"];
const noFollow = constants.O_NOFOLLOW;
const knownLocalFsTypes = new Set([0x0000ef53, 0x58465342, 0x9123683e, 0x01021994, 0x794c7630, 0x00004d44]);

class ReadinessFailure extends Error {
  constructor(readonly reason: ReadinessReason, readonly status: "unknown" | "unsupported") {
    super(reason);
  }
}

function fail(reason: ReadinessReason, status: "unknown" | "unsupported" = "unsupported"): never {
  throw new ReadinessFailure(reason, status);
}

function resultFailure(reason: ReadinessReason, status: "unknown" | "unsupported"): LocalGitReadiness {
  return { status, reason, claims };
}

function isControl(value: string): boolean {
  return /[\x00-\x1f\x7f]/.test(value);
}

function validateComponents(parts: string[]): boolean {
  return parts.length <= MAX_COMPONENTS && parts.every((part) =>
    part.length > 0 && Buffer.byteLength(part, "utf8") <= MAX_COMPONENT_BYTES && !isControl(part));
}

function validateRoot(root: unknown): string {
  if (typeof root !== "string" || !root || root.length > MAX_PATH_LENGTH || !path.isAbsolute(root)) fail("root-not-canonical");
  if (isControl(root) || root.includes("\\") || root.startsWith("//")) fail("path-ambiguous");
  if (path.resolve(root) !== root) fail("root-not-canonical");
  if (/^(?:\/dev|\/proc|\/sys)(?:\/|$)/.test(root)) fail("unsupported-filesystem");
  const parsed = path.parse(root);
  const parts = root.slice(parsed.root.length).split(path.sep).filter(Boolean);
  if (!validateComponents(parts)) fail("path-too-long");
  return root;
}

function validateProjectPath(value: unknown): string[] {
  if (typeof value !== "string" || !value || value.length > MAX_PATH_LENGTH || path.isAbsolute(value) || path.win32.isAbsolute(value)) fail("path-not-approved");
  if (value.includes("\\") || value.includes(":") || isControl(value)) fail("path-ambiguous");
  const parts = value.split("/");
  if (!validateComponents(parts)) fail("path-too-long");
  if (parts.some((part) => part === "." || part === "..")) fail("path-not-approved");
  return parts;
}

type Trust = { dev: bigint; fsType: number };
type Snapshot = BigIntStats;

function fsTypeAt(target: string): number {
  if (process.platform !== "linux") fail("unsupported-filesystem");
  const kind = Number(statfsSync(target).type) >>> 0;
  if (!knownLocalFsTypes.has(kind)) fail("unsupported-filesystem");
  return kind;
}

function checkDeviceAndFilesystem(info: Snapshot, target: string, trust: Trust): void {
  if (info.dev !== trust.dev) fail("cross-device-path");
  if (fsTypeAt(target) !== trust.fsType) fail("unsupported-filesystem");
}

function sameSnapshot(a: Snapshot, b: Snapshot): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.nlink === b.nlink &&
    a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function rootAndParents(root: string): Trust {
  const parsed = path.parse(root);
  let cursor = parsed.root;
  const parts = root.slice(parsed.root.length).split(path.sep).filter(Boolean);
  for (const component of parts) {
    cursor = path.join(cursor, component);
    const info = lstatSync(cursor, { bigint: true });
    if (info.isSymbolicLink()) fail("symlink-rejected");
    if (!info.isDirectory()) fail("parent-not-verifiable");
  }
  const rootInfo = lstatSync(root, { bigint: true });
  const fsType = fsTypeAt(root);
  return { dev: rootInfo.dev, fsType };
}

function checkedChild(parent: string, name: string, expected: "directory" | "file", trust: Trust): string {
  const target = path.join(parent, name);
  const parsed = path.parse(target);
  const componentCount = target.slice(parsed.root.length).split(path.sep).filter(Boolean).length;
  if (target.length > MAX_PATH_LENGTH || componentCount > MAX_COMPONENTS) fail("path-too-long");
  const info = lstatSync(target, { bigint: true });
  if (info.isSymbolicLink()) fail("symlink-rejected");
  if (expected === "directory" ? !info.isDirectory() : !info.isFile()) fail("unexpected-file-type");
  checkDeviceAndFilesystem(info, target, trust);
  if (expected === "file" && info.nlink !== 1n) fail("hardlinked-metadata");
  return target;
}

function readSmallRegularFile(file: string, limit: number, trust: Trust): Buffer {
  if (noFollow === undefined) fail("unsupported-filesystem");
  const fd = openSync(file, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
  try {
    const before = fstatSync(fd, { bigint: true });
    const pathBefore = lstatSync(file, { bigint: true });
    if (!before.isFile() || !sameSnapshot(before, pathBefore)) fail("file-changed");
    checkDeviceAndFilesystem(before, file, trust);
    if (before.nlink !== 1n) fail("hardlinked-metadata");
    if (before.size > BigInt(limit)) fail("size-limit");

    const chunks: Buffer[] = [];
    const buffer = Buffer.alloc(Math.min(4096, limit + 1));
    let total = 0;
    while (true) {
      const amount = Math.min(buffer.length, limit + 1 - total);
      const count = readSync(fd, buffer, 0, amount, null);
      if (count === 0) break;
      total += count;
      if (total > limit) fail("size-limit");
      chunks.push(Buffer.from(buffer.subarray(0, count)));
    }
    const after = fstatSync(fd, { bigint: true });
    const pathAfter = lstatSync(file, { bigint: true });
    if (!sameSnapshot(before, after) || !sameSnapshot(after, pathAfter) || after.size !== BigInt(total)) fail("file-changed");
    return Buffer.concat(chunks, total);
  } finally {
    closeSync(fd);
  }
}

function decodeUtf8(bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("invalid-utf8");
  }
}

function decodeSingleLine(bytes: Buffer): string {
  let text = decodeUtf8(bytes);
  if (text.endsWith("\n")) text = text.slice(0, -1);
  if (!text || text.includes("\n") || text.includes("\r") || isControl(text)) fail("malformed-metadata");
  return text;
}

function parseObjectId(text: string): { id: string; format: "sha1-40" | "sha256-64" } | undefined {
  if (/^0+$/.test(text)) return undefined;
  if (/^[0-9a-f]{40}$/.test(text)) return { id: text, format: "sha1-40" };
  if (/^[0-9a-f]{64}$/.test(text)) return { id: text, format: "sha256-64" };
  return undefined;
}

function validRefName(ref: string): boolean {
  if (!ref.startsWith("refs/") || ref.includes("..") || ref.includes("//") || ref.endsWith("/") || /[^A-Za-z0-9._/-]/.test(ref)) return false;
  const parts=ref.split("/");
  return parts.length>=3 && parts.every(part=>!!part&&!part.startsWith(".")&&!part.endsWith(".")&&!part.endsWith(".lock"));
}
function validHeadRef(ref: string): boolean {
  return ref.startsWith("refs/heads/") && validRefName(ref);
}

function readRefPath(gitDir: string, ref: string, trust: Trust): string | undefined {
  let current = gitDir;
  const parts = ref.split("/");
  for (let index = 0; index < parts.length; index++) {
    const expected = index === parts.length - 1 ? "file" : "directory";
    try {
      current = checkedChild(current, parts[index], expected, trust);
    } catch (error) {
      if (error instanceof ReadinessFailure && error.reason === "metadata-missing" || errnoCode(error) === "ENOENT") return undefined;
      throw error;
    }
  }
  return current;
}

function readPackedRef(gitDir: string, ref: string, trust: Trust): string | undefined {
  let packedPath: string;
  try {
    packedPath = checkedChild(gitDir, "packed-refs", "file", trust);
  } catch (error) {
    if (error instanceof ReadinessFailure && error.reason === "metadata-missing" || errnoCode(error) === "ENOENT") return undefined;
    throw error;
  }
  const text = decodeUtf8(readSmallRegularFile(packedPath, PACKED_REFS_LIMIT, trust));
  if (isControl(text.replace(/\n/g, ""))) fail("malformed-metadata");
  let found: string | undefined;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    if (line.startsWith("#")) continue;
    if (line.startsWith("^")) {
      if(!parseObjectId(line.slice(1)))fail("malformed-metadata");continue;
    }
    const match = /^([0-9a-f]{40}|[0-9a-f]{64}) (refs\/[A-Za-z0-9._/-]+)$/.exec(line);
    // Real packed-refs commonly also contains tags and remote-tracking refs.
    // Validate bounded syntax, but never return or inspect those ref paths.
    if (!match || /^0+$/.test(match[1]) || !validRefName(match[2])) fail("malformed-metadata");
    if (match[2] === ref) {
      if (found) fail("malformed-metadata");
      found = match[1];
    }
  }
  return found;
}

function errnoReason(error: unknown): { reason: ReadinessReason; status: "unknown" | "unsupported" } {
  if (error instanceof ReadinessFailure) return { reason: error.reason, status: error.status };
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "";
  if (code === "ENOENT") return { reason: "metadata-missing", status: "unknown" };
  if (code === "EACCES" || code === "EPERM") return { reason: "access-denied", status: "unsupported" };
  if (code === "ELOOP") return { reason: "symlink-rejected", status: "unsupported" };
  if (code === "ENOTDIR") return { reason: "unexpected-file-type", status: "unsupported" };
  return { reason: "metadata-read-failed", status: "unknown" };
}

function errnoCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "";
}

/** Inspect only the explicitly approved conventional .git metadata paths. */
export function inspectLocalGitReadiness(options: LocalGitReadinessOptions): LocalGitReadiness {
  try {
    if(process.platform!=="linux")fail("unsupported-filesystem");
    const root = validateRoot(options?.workspaceRoot);
    const projectParts = validateProjectPath(options?.projectDirectory);
    const includeBranch = options.includeBranch === true;
    const trust = rootAndParents(root);
    let project = root;
    for (const component of projectParts) project = checkedChild(project, component, "directory", trust);
    const gitDir = checkedChild(project, ".git", "directory", trust);
    const headPath = checkedChild(gitDir, "HEAD", "file", trust);
    const headText = decodeSingleLine(readSmallRegularFile(headPath, HEAD_LIMIT, trust));
    const direct = parseObjectId(headText);
    if (direct) {
      return { status: "verified", repository: "conventional-git-dir", head: { kind: "detached", objectId: direct.id }, objectIdFormat: direct.format, claims };
    }
    const symbolic = /^ref: (refs\/heads\/.+)$/.exec(headText);
    if (!symbolic || !validHeadRef(symbolic[1])) fail("malformed-metadata");
    if (!includeBranch) {
      return { status: "verified", repository: "conventional-git-dir", head: { kind: "branch", objectId: null }, objectIdFormat: "unknown", claims };
    }
    const ref = symbolic[1];
    const loosePath = readRefPath(gitDir, ref, trust);
    const oidText = loosePath
      ? decodeSingleLine(readSmallRegularFile(loosePath, REF_LIMIT, trust))
      : readPackedRef(gitDir, ref, trust);
    if (oidText === undefined) fail("metadata-missing", "unknown");
    const oid = parseObjectId(oidText);
    if (!oid) fail("malformed-metadata");
    return {
      status: "verified", repository: "conventional-git-dir",
      head: { kind: "branch", ref, objectId: oid.id }, objectIdFormat: oid.format, claims,
    };
  } catch (error) {
    const failure = errnoReason(error);
    return resultFailure(failure.reason, failure.status);
  }
}
