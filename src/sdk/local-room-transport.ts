import { request, type IncomingMessage } from "node:http";
import { createHash } from "node:crypto";
import type { LocalRoomClientOptions } from "./local-room-types.js";
import { LocalRoomClientError } from "./local-room-errors.js";
import { integer } from "./local-room-validation.js";

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

async function readJson(reply: IncomingMessage, expectedStatus?: number | readonly number[], decodeJson:(text:string)=>unknown=JSON.parse): Promise<unknown> {
  const status = reply.statusCode ?? 0;
  if (status >= 300 && status < 400) throw new LocalRoomClientError("redirect", status);
  if (status < 200 || status >= 300) throw new LocalRoomClientError("http", status);
  if (expectedStatus !== undefined && (typeof expectedStatus === "number" ? status !== expectedStatus : !expectedStatus.includes(status)))
    throw new LocalRoomClientError("response", status);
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
    return decodeJson(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
  } catch {
    throw new LocalRoomClientError("response");
  }
}

/** HTTP boundary: credentials, numeric loopback, limits, timeout and response validation. */
export class LocalRoomTransport {
  readonly #origin: string;
  readonly #headers: Record<string, string>;
  readonly #timeoutMs: number;
  readonly #fingerprint?: string;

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
      this.#fingerprint = createHash("sha256").update(auth.token,"utf8").digest("hex");
    } else if (auth?.mode === "development" && typeof auth.actorId === "string" &&
        auth.actorId.trim() && /^[ -~]{1,128}$/.test(auth.actorId)) {
      this.#headers["x-actor-user-id"] = auth.actorId.trim();
    } else {
      throw new LocalRoomClientError("input");
    }
  }

  /** Repository URLs are canonicalized to lower case. Reject both literal
   * and case-normalized credential/fingerprint echoes for that DTO boundary. */
  containsCredential(value:string):boolean {
    const bearer=this.#headers.authorization?.slice("Bearer ".length);
    return bearer!==undefined&&(value.toLowerCase().includes(bearer.toLowerCase())||
      (this.#fingerprint!==undefined&&value.toLowerCase().includes(this.#fingerprint)));
  }

  matchesDevelopmentActor(ownerUserId: string): boolean {
    return this.#headers["x-actor-user-id"] === undefined || this.#headers["x-actor-user-id"] === ownerUserId;
  }

  matchesIdentity(actorId: string, mode: unknown): boolean {
    return this.#headers.authorization === undefined
      ? mode === "development-header" && this.matchesDevelopmentActor(actorId)
      : mode === "local-bearer";
  }

  async call<T>(path: string, guard: (value: unknown, status: number) => value is T, input?: object, method = input === undefined ? "GET" : "POST", timeoutMs = this.#timeoutMs, expectedStatus?: number | readonly number[], decodeJson?:(text:string)=>unknown, expectedActorId?: string): Promise<T> {
    const body = input === undefined ? undefined : JSON.stringify(input);
    if (body !== undefined && Buffer.byteLength(body) > 256 * 1024) throw new LocalRoomClientError("input");
    const headers = { ...this.#headers, ...(expectedActorId === undefined ? {} : {"x-uap-expected-actor": expectedActorId}), ...(body === undefined ? {} : {
      "content-type": "application/json", "content-length": String(Buffer.byteLength(body)),
    }) };
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const { value, status } = await new Promise<{ value: unknown; status: number }>((resolve, reject) => {
        const outgoing = request(new URL(path, this.#origin), {
          agent: false, method, headers, signal,
        }, (reply) => {
          readJson(reply, expectedStatus, decodeJson).then(value => resolve({value,status:reply.statusCode ?? 0}), (error: unknown) => {
            reply.destroy();
            reject(error);
          });
        });
        outgoing.once("error", reject);
        outgoing.end(body);
      });
      const bearer = this.#headers.authorization?.slice("Bearer ".length);
      if (!guard(value,status) || (bearer !== undefined && JSON.stringify(value)?.includes(bearer))) {
        throw new LocalRoomClientError("response");
      }
      return value;
    } catch (error) {
      if (error instanceof LocalRoomClientError) throw error;
      throw new LocalRoomClientError(signal.aborted ? "timeout" : "transport");
    }
  }
}
