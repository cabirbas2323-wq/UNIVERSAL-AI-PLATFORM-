import { mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { ValidationError } from "./models.js";

function inside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

/** Check each existing parent before making descendants. This is not an OS sandbox. */
export async function mkdirInside(root: string, target: string): Promise<string> {
  const resolved = resolve(root, target);
  const outside = () => new ValidationError("Working directory resolves outside the configured workspace root.");
  if (!inside(root, resolved)) throw outside();
  const canonicalRoot = await realpath(root);
  let current = canonicalRoot;
  for (const segment of relative(root, resolved).split(sep).filter(Boolean)) {
    const next = join(current, segment);
    try {
      await mkdir(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    current = await realpath(next).catch(() => { throw outside(); });
    if (!inside(canonicalRoot, current)) throw outside();
  }
  return current;
}
