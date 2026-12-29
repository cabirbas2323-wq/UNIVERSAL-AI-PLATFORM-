/** Bounded caller supplies the bytes. Native JSON parser validates syntax;
 * this additional linear scan rejects duplicate decoded keys and deep
 * nesting, so ambiguous envelopes are never interpreted last-key-wins. */
export function parseStrictJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  const levels: Array<Set<string> | null> = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "{") levels.push(new Set());
    else if (char === "[") levels.push(null);
    else if (char === "}" || char === "]") levels.pop();
    else if (char === '"') {
      const start = i;
      for (i++; i < text.length; i++) {
        if (text[i] === "\\") i++;
        else if (text[i] === '"') break;
      }
      let next = i + 1;
      while (next < text.length && /[ \t\r\n]/.test(text[next])) next++;
      if (text[next] === ":") {
        const keys = levels.at(-1);
        if (!keys) throw new Error("Invalid JSON member.");
        const key: string = JSON.parse(text.slice(start, i + 1));
        if (keys.has(key)) throw new Error("Duplicate JSON member.");
        keys.add(key);
      }
    }
    if (levels.length > 32) throw new Error("JSON nesting limit exceeded.");
  }
  return parsed;
}
