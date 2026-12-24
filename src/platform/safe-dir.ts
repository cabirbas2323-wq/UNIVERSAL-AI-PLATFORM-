import { mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { ValidationError } from "./models.js";

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Creates `target` one segment at a time under `root`. Each parent is
 * resolved and checked before anything is created in it, so a symlink cannot make
 * the server create directories outside the root.
 */
export async function mkdirInside(root: string, target: string): Promise<string> {
  const fail = () => new ValidationError("working directory resolves outside UAP_WORKSPACE_ROOT");
  const wanted = resolve(root, target);
  if (!inside(root, wanted)) throw fail();
  // Windows can spell one directory two ways (8.3 short names), so compare real paths.
  const realRoot = await realpath(root);
  let current = realRoot;
  for (const segment of relative(root, wanted).split(sep).filter(Boolean)) {
    const next = join(current, segment);
    try {
      await mkdir(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    try {
      current = await realpath(next);
    } catch {
      throw fail(); // dangling symlink
    }
    if (!inside(realRoot, current)) throw fail();
  }
  return current;
}
