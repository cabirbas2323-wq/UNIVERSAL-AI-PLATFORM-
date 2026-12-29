import { isDeepStrictEqual } from "node:util";
import type { LocalPluginManifestPreview } from "./local-room-types.js";

export function isPluginManifestPreview(value: unknown, expected: LocalPluginManifestPreview): value is LocalPluginManifestPreview {
  return isDeepStrictEqual(value, expected);
}
