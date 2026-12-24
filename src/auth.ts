/** Bearer-token authentication. The acting user is derived only from the token. */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const digest = (value: string) => createHash("sha256").update(value).digest();

/** `API_TOKENS` format: "userId:token,userId2:token2". Without it, one owner token is generated. */
export function createAuth(spec: string | undefined, ownerUserId: string) {
  const entries: Array<{ userId: string; hash: Buffer }> = [];
  let generatedToken: string | undefined;

  if (spec?.trim()) {
    for (const item of spec.split(",")) {
      const [userId = "", token = "", ...rest] = item.trim().split(":");
      if (!userId || token.length < 16 || rest.length) {
        throw new Error("API_TOKENS entries must be userId:token with tokens of 16+ characters");
      }
      entries.push({ userId, hash: digest(token) });
    }
  } else {
    generatedToken = randomBytes(24).toString("base64url");
    entries.push({ userId: ownerUserId, hash: digest(generatedToken) });
  }

  function middleware(req: Request, res: Response, next: NextFunction): void {
    const match = /^Bearer (.+)$/.exec(req.header("authorization") ?? "");
    const hash = match ? digest(match[1]!) : undefined;
    const entry = hash && entries.find((e) => timingSafeEqual(e.hash, hash));
    if (!entry) {
      res.status(401).json({ error: "Valid bearer token required" });
      return;
    }
    res.locals.userId = entry.userId;
    next();
  }

  return { middleware, generatedToken };
}
