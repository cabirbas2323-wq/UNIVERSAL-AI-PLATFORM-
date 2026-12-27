import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { mkdirInside } from "../platform/safe-dir.js";

test("canonical workspace aliases work and escaping links cause no outside writes", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "uap-safe-dir-"));
  try {
    const root = join(fixture, "workspace");
    const outside = join(fixture, "outside");
    const alias = join(fixture, "alias");
    await mkdir(root);
    await mkdir(outside);
    await symlink(root, alias, "junction");
    await symlink(outside, join(root, "external"), "junction");
    assert.equal(await mkdirInside(alias, "nested/child"), join(await realpath(root), "nested", "child"));
    await assert.rejects(mkdirInside(alias, "external/new"), /outside/);
    await assert.rejects(stat(join(outside, "new")), { code: "ENOENT" });
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
