import { ValidationError } from "../../platform/models.js";
import { MAX_FRAME_BYTES } from "./protocol.js";

/** Read prefixed NDJSON frames from an already-authorized local pipe.
 * Yielding each line lets the host consume it before pulling more chunks.
 */
export async function* readLocalGameLines(source: AsyncIterable<Uint8Array>, prefix: string): AsyncGenerator<string> {
  if (!/^[A-Z][A-Z0-9_]{0,62} $/.test(prefix)) throw new ValidationError("Invalid local game line prefix");
  const bytes = Buffer.alloc(MAX_FRAME_BYTES);
  const marker = Buffer.from(prefix, "ascii");
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let length = 0;
  for await (const input of source) {
    if (!(input instanceof Uint8Array)) throw new ValidationError("Local game pipe requires binary chunks");
    const chunk = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    let offset = 0;
    while (offset < chunk.length) {
      const end = chunk.indexOf(10, offset);
      const count = (end === -1 ? chunk.length : end) - offset;
      if (length + count > bytes.length) throw new ValidationError("Oversized local game line");
      chunk.copy(bytes, length, offset, offset + count);
      length += count;
      offset += count + 1;
      if (end === -1) continue;
      const line = bytes.subarray(0, bytes[length - 1] === 13 ? length - 1 : length);
      length = 0;
      if (!line.subarray(0, marker.length).equals(marker)) continue;
      let value: string;
      try { value = utf8.decode(line); } catch { throw new ValidationError("Invalid UTF-8 game line"); }
      if (value.includes("\r")) throw new ValidationError("Invalid embedded line break");
      yield value;
    }
  }
  if (length !== 0) throw new ValidationError("Incomplete local game line");
}
