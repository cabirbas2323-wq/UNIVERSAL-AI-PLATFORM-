import { request, type IncomingMessage } from "node:http";
import type { LocalRoomClientOptions } from "./local-room-types.js";
import { LocalRoomClientError } from "./local-room-errors.js";
import { integer } from "./local-room-validation.js";

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

async function readJson(reply: IncomingMessage, expectedStatus?: number): Promise<unknown> {
  const status = reply.statusCode ?? 0;
  if (status >= 300 && status < 400) throw new LocalRoomClientError("redirect", status);
  if (status < 200 || status >= 300) throw new LocalRoomClientError("http", status);
  if (expectedStatus !== undefined && status !== expectedStatus) throw new LocalRoomClientError("response", status);
  if (expectedStatus === 204) {
    if ((reply.headers["content-length"] !== undefined && reply.headers["content-length"] !== "0") ||
        reply.headers["transfer-encoding"] !== undefined) throw new LocalRoomClientError("response", status);
    for await (const chunk of reply) if (chunk.length > 0) throw new LocalRoomClientError("response", status);
    return undefined;
  }
  if (!/^application\/json(?:\s*;|$)/i.test(reply.headers["content-type"] ?? "")) {
    throw new LocalRoomClientError("response");
  }
  if (Number(reply.headers["content-length"]) > MAX_RESPONSE_BYTES) {
    throw new LocalRoomClientError("response_size");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of reply) {
    size += chunk.length;
    if (size > MAX_RESPONSE_BYTES) throw new LocalRoomClientError("response_size");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size))) as unknown;
  } catch {
    throw new LocalRoomClientError("response");
  }
}

/** HTTP boundary: credentials, numeric loopback, limits, timeout and response validation. */
export class LocalRoomTransport {
  readonly #origin: string;
  readonly #headers: Record<string, string>;
  readonly #timeoutMs: number;

  constructor({ baseUrl, auth, timeoutMs = 5_000 }: LocalRoomClientOptions) {
    if (typeof baseUrl !== "string" || !/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?\/?$/.test(baseUrl) ||
        !integer(timeoutMs, 1, 30_000)) {
      throw new LocalRoomClientError("input");
    }
    try { this.#origin = new URL(baseUrl).origin; } catch { throw new LocalRoomClientError("input"); }
    this.#timeoutMs = timeoutMs;
    this.#headers = { accept: "application/json" };
    if (auth?.mode === "bearer" && typeof auth.token === "string" && /^[A-Za-z0-9_-]{43}$/.test(auth.token)) {
      this.#headers.authorization = `Bearer ${auth.token}`;
    } else if (auth?.mode === "development" && typeof auth.actorId === "string" &&
        auth.actorId.trim() && /^[ -~]{1,128}$/.test(auth.actorId)) {
      this.#headers["x-actor-user-id"] = auth.actorId.trim();
    } else {
      throw new LocalRoomClientError("input");
    }
  }

  matchesDevelopmentActor(ownerUserId: string): boolean {
    return this.#headers["x-actor-user-id"] === undefined || this.#headers["x-actor-user-id"] === ownerUserId;
  }

  matchesIdentity(actorId: string, mode: unknown): boolean {
    return this.#headers.authorization === undefined
      ? mode === "development-header" && this.matchesDevelopmentActor(actorId)
      : mode === "local-bearer";
  }

  async call<T>(path: string, guard: (value: unknown) => value is T, input?: object, method = input === undefined ? "GET" : "POST", timeoutMs = this.#timeoutMs, expectedStatus?: number): Promise<T> {
    const body = input === undefined ? undefined : JSON.stringify(input);
    if (body !== undefined && Buffer.byteLength(body) > 256 * 1024) throw new LocalRoomClientError("input");
    const headers = body === undefined ? this.#headers : {
      ...this.#headers, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)),
    };
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const value = await new Promise<unknown>((resolve, reject) => {
        const outgoing = request(new URL(path, this.#origin), {
          agent: false, method, headers, signal,
        }, (reply) => {
          readJson(reply, expectedStatus).then(resolve, (error: unknown) => {
            reply.destroy();
            reject(error);
          });
        });
        outgoing.once("error", reject);
        outgoing.end(body);
      });
      const bearer = this.#headers.authorization?.slice("Bearer ".length);
      if (!guard(value) || (bearer !== undefined && JSON.stringify(value)?.includes(bearer))) {
        throw new LocalRoomClientError("response");
      }
      return value;
    } catch (error) {
      if (error instanceof LocalRoomClientError) throw error;
      throw new LocalRoomClientError(signal.aborted ? "timeout" : "transport");
    }
  }
}
