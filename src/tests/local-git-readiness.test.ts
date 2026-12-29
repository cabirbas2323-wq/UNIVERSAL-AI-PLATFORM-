import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectLocalGitReadiness } from "../local-git/readiness.js";

const roots: string[] = [];
const sha1 = "0123456789abcdef0123456789abcdef01234567";
const sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const branch = "refs/heads/main";

function fixture(): { root: string; project: string; gitDir: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), "uap-local-git-readiness-"));
  roots.push(root);
  const project = path.join(root, "approved-project");
  const gitDir = path.join(project, ".git");
  mkdirSync(path.join(gitDir, "refs", "heads"), { recursive: true });
  writeFileSync(path.join(gitDir, "HEAD"), `ref: ${branch}\n`);
  return { root, project, gitDir };
}

function inspect(root: string, projectDirectory = "approved-project", includeBranch = true) {
  return inspectLocalGitReadiness({ workspaceRoot: root, projectDirectory, includeBranch });
}

function reasonOf(result: ReturnType<typeof inspectLocalGitReadiness>) {
  return "reason" in result ? result.reason : undefined;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

if(process.platform!=="linux"){
 test("unsupported non-Linux platform fails closed before any path read",()=>{
  assert.deepEqual(inspectLocalGitReadiness({workspaceRoot:"never-read",projectDirectory:"never-read"}),{
   status:"unsupported",reason:"unsupported-filesystem",claims:["bounded-metadata-read-only","object-history-not-verified"]
  });
 });
}else{
test("reads one exact conventional loose branch ref when opted in", () => {
  const { root, gitDir } = fixture();
  writeFileSync(path.join(gitDir, "refs", "heads", "main"), `${sha1}\n`);
  const result = inspect(root);
  assert.deepEqual(result, {
    status: "verified", repository: "conventional-git-dir",
    head: { kind: "branch", ref: branch, objectId: sha1 }, objectIdFormat: "sha1-40",
    claims: ["bounded-metadata-read-only", "object-history-not-verified"],
  });
});

test("redacts the branch ref unless explicitly opted in", () => {
  const { root } = fixture();
  const result = inspectLocalGitReadiness({ workspaceRoot: root, projectDirectory: "approved-project" });
  assert.equal(result.status, "verified");
  if (result.status === "verified") {
    assert.deepEqual(result.head, { kind: "branch", objectId: null });
    assert.equal(JSON.stringify(result).includes("main"), false);
  }
});

test("reports detached IDs, but rejects the all-zero object ID", () => {
  const { root, gitDir } = fixture();
  writeFileSync(path.join(gitDir, "HEAD"), `${sha256}\n`);
  const result = inspect(root);
  assert.equal(result.status, "verified");
  if (result.status === "verified") {
    assert.deepEqual(result.head, { kind: "detached", objectId: sha256 });
    assert.equal(result.objectIdFormat, "sha256-64");
    assert.ok(result.claims.includes("object-history-not-verified"));
  }
  writeFileSync(path.join(gitDir, "HEAD"), `${"0".repeat(40)}\n`);
  assert.equal(reasonOf(inspect(root)), "malformed-metadata");
});

test("resolves only the exact requested branch from bounded packed-refs", () => {
  const { root, gitDir } = fixture();
  writeFileSync(path.join(gitDir, "packed-refs"), `# pack-refs with: peeled fully-peeled\n${sha256} ${branch}\n^${sha1}\n`);
  const result = inspect(root);
  assert.equal(result.status, "verified");
  if (result.status === "verified") assert.deepEqual(result.head, { kind: "branch", ref: branch, objectId: sha256 });
});

test("rejects refs with traversal-like dots and malformed packed object IDs", () => {
  const { root, gitDir } = fixture();
  writeFileSync(path.join(gitDir, "HEAD"), "ref: refs/heads/feature..secret\n");
  assert.equal(reasonOf(inspect(root)), "malformed-metadata");
  writeFileSync(path.join(gitDir, "HEAD"), `ref: ${branch}\n`);
  writeFileSync(path.join(gitDir, "packed-refs"), `${"0".repeat(40)} ${branch}\n`);
  assert.equal(reasonOf(inspect(root)), "malformed-metadata");
});

test("missing ref remains unknown, while missing HEAD is fixed-code unknown", () => {
  const { root, gitDir } = fixture();
  assert.equal(reasonOf(inspect(root)), "metadata-missing");
  rmSync(path.join(gitDir, "HEAD"));
  const result = inspect(root);
  assert.equal(result.status, "unknown");
  assert.equal(result.reason, "metadata-missing");
});

test("requires canonical bounded paths and redacts private path text from errors", () => {
  const { root } = fixture();
  const rejected = [
    `${root}/../private-secret/workspace`,
    `${root}\\ambiguous`,
    `${root}/${"x".repeat(5000)}`,
    `${root}/bad\u0001name`,
  ];
  for (const workspaceRoot of rejected) {
    const result = inspectLocalGitReadiness({ workspaceRoot, projectDirectory: "approved-project" });
    assert.equal(result.status, "unsupported");
    assert.equal(JSON.stringify(result).includes("private-secret"), false);
    assert.equal(JSON.stringify(result).includes(workspaceRoot), false);
  }
  assert.equal(inspect(root, "../approved-project").status, "unsupported");
  assert.equal(inspect(root, path.join(root, "approved-project")).status, "unsupported");
  assert.equal(reasonOf(inspect(root, Array(129).fill("x").join("/"))), "path-too-long");
  const missingSecretPath = inspect(root, "private-secret-project");
  assert.equal(missingSecretPath.status, "unknown");
  assert.equal(reasonOf(missingSecretPath), "metadata-missing");
  assert.equal(JSON.stringify(missingSecretPath).includes("private-secret-project"), false);
});

test("rejects symlinks and hardlinked metadata", () => {
  const { root, gitDir } = fixture();
  const external = path.join(root, "outside");
  mkdirSync(external);
  symlinkSync(external, path.join(root, "link-project"), "dir");
  assert.equal(reasonOf(inspect(root, "link-project")), "symlink-rejected");

  const head = path.join(gitDir, "HEAD");
  const otherHead = path.join(root, "other-head");
  writeFileSync(otherHead, `ref: ${branch}\n`);
  rmSync(head);
  linkSync(otherHead, head);
  assert.equal(reasonOf(inspect(root)), "hardlinked-metadata");

  rmSync(head);
  symlinkSync(otherHead, head);
  assert.equal(reasonOf(inspect(root)), "symlink-rejected");
});

test("rejects a hardlinked loose ref before reading it", () => {
  const { root, gitDir } = fixture();
  const branchRef = path.join(gitDir, "refs", "heads", "main");
  const other = path.join(root, "outside-ref");
  writeFileSync(other, `${sha1}\n`);
  linkSync(other, branchRef);
  assert.equal(reasonOf(inspect(root)), "hardlinked-metadata");
});

test("rejects gitfile worktrees and malformed strict UTF-8 metadata", () => {
  const { root, project, gitDir } = fixture();
  rmSync(gitDir, { recursive: true });
  writeFileSync(path.join(project, ".git"), "gitdir: /outside/target\n");
  assert.equal(reasonOf(inspect(root)), "unexpected-file-type");
  rmSync(path.join(project, ".git"));
  mkdirSync(path.join(project, ".git"));
  writeFileSync(path.join(project, ".git", "HEAD"), Buffer.from([0xff, 0xfe]));
  assert.equal(reasonOf(inspect(root)), "invalid-utf8");
});

test("accepts only one exact line with an optional final LF", () => {
  const { root, gitDir } = fixture();
  writeFileSync(path.join(gitDir, "HEAD"), ` ${sha1}\n`);
  assert.equal(reasonOf(inspect(root)), "malformed-metadata");
  writeFileSync(path.join(gitDir, "HEAD"), `${sha1}\n\n`);
  assert.equal(reasonOf(inspect(root)), "malformed-metadata");
  writeFileSync(path.join(gitDir, "HEAD"), `${sha1}\r\n`);
  assert.equal(reasonOf(inspect(root)), "malformed-metadata");
});

test("enforces HEAD, ref, and packed-refs byte limits", () => {
  const { root, gitDir } = fixture();
  writeFileSync(path.join(gitDir, "HEAD"), "x".repeat(1025));
  assert.equal(reasonOf(inspect(root)), "size-limit");
  writeFileSync(path.join(gitDir, "HEAD"), `ref: ${branch}\n`);
  writeFileSync(path.join(gitDir, "refs", "heads", "main"), "x".repeat(1025));
  assert.equal(reasonOf(inspect(root)), "size-limit");
  rmSync(path.join(gitDir, "refs", "heads", "main"));
  writeFileSync(path.join(gitDir, "packed-refs"), `#${"x".repeat(1024 * 1024)}\n`);
  assert.equal(reasonOf(inspect(root)), "size-limit");
});

test("packed branches with conventional tags and remote tracking refs do not expose unrelated metadata",()=>{
 const {root,gitDir}=fixture();
 writeFileSync(path.join(gitDir,"packed-refs"),"# pack-refs with: peeled fully-peeled sorted \n"+sha1+" refs/heads/main\n"+sha1+" refs/remotes/origin/private-branch\n"+sha1+" refs/tags/v1\n^"+sha1+"\n");
 const result=inspect(root);assert.equal(result.status,"verified");assert.ok(!JSON.stringify(result).includes("private-branch"));assert.ok(!JSON.stringify(result).includes("refs/tags/"));
 for(const ref of ["refs/heads//main","refs/heads/main/"]){writeFileSync(path.join(gitDir,"HEAD"),"ref: "+ref+"\n");assert.equal(inspect(root).status,"unsupported");}
});
}
