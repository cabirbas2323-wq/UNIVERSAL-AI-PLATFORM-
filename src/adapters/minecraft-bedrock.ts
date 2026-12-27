import { GameStateAdapter, type GameStateAdapterOptions } from "./game-state.js";
import { ValidationError } from "../platform/models.js";

export const MINECRAFT_BEDROCK_PREFIX = "UAP_MINECRAFT_BEDROCK_V1 ";
const MAX_LINE_BYTES = 256 * 1024;

type MinecraftBedrockOptions = Pick<GameStateAdapterOptions, "environmentId" | "authorize" | "now"> & {
  /** Read exactly one frame from a trusted, room-scoped local publisher. */
  readonly readLine: () => Promise<string>;
};

export function createMinecraftBedrockAdapter(options: MinecraftBedrockOptions): GameStateAdapter {
  return new GameStateAdapter({
    environmentId: options.environmentId,
    authorize: options.authorize,
    now: options.now,
    dimension: "3d",
    async readState() {
      const line = await options.readLine();
      if (typeof line !== "string" || line.length > MAX_LINE_BYTES ||
          Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES ||
          !line.startsWith(MINECRAFT_BEDROCK_PREFIX) || /[\r\n]/.test(line)) {
        throw new ValidationError("Invalid or oversized Minecraft Bedrock frame");
      }
      try {
        return JSON.parse(line.slice(MINECRAFT_BEDROCK_PREFIX.length));
      } catch {
        throw new ValidationError("Malformed Minecraft Bedrock state JSON");
      }
    },
  });
}
