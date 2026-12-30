/** Snapshot of the UAP Node server process only; not host or child usage. */
export interface LocalProcessResources {
  source: "uap-local-node-process";
  rssBytes: number;
  uptimeSeconds: number;
  cpuTotalSeconds: number;
}

/** Strict wire projection: seconds may be fractional, never rates/percentages. */
export function isLocalProcessResources(value: unknown): value is LocalProcessResources {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string,unknown>;
  const keys = ["source","rssBytes","uptimeSeconds","cpuTotalSeconds"];
  const nonnegative = (n: unknown): n is number => typeof n === "number" &&
    Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;
  return Object.keys(v).length === keys.length && keys.every(key => Object.hasOwn(v,key)) &&
    v.source === "uap-local-node-process" && typeof v.rssBytes === "number" &&
    Number.isSafeInteger(v.rssBytes) && v.rssBytes > 0 &&
    nonnegative(v.uptimeSeconds) && nonnegative(v.cpuTotalSeconds);
}
