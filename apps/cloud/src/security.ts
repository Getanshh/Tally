import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { argon2id, argon2Verify } from "hash-wasm";

/** Prefixed random id, e.g. "usr_k3J…" (16 url-safe chars; fits the protocol's id rules). */
export const newId = (prefix: "cmp" | "usr" | "agt" | "evt" | "cli"): string =>
  `${prefix}_${randomBytes(12).toString("base64url")}`;

/** A secret token for a client; only its hash is stored. */
export const newToken = (bytes = 32): string => randomBytes(bytes).toString("base64url");

export const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

/** Human-friendly one-time enrolment code, e.g. "TB-7KQ4-M2XH" (no 0/O/1/I). */
export function newEnrolmentCode(): string {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const b = randomBytes(8);
  const chars = [...b].map((x) => alphabet[x % alphabet.length]).join("");
  return `TB-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}
export const normaliseCode = (code: string): string => code.trim().toUpperCase().replace(/\s+/g, "");

/** Argon2id with OWASP's baseline parameters (19 MiB, 2 iterations). */
export async function hashPassword(password: string): Promise<string> {
  return argon2id({
    password,
    salt: randomBytes(16),
    parallelism: 1,
    iterations: 2,
    memorySize: 19_456,
    hashLength: 32,
    outputType: "encoded",
  });
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  try {
    return await argon2Verify({ password, hash: encoded });
  } catch {
    return false;
  }
}

export const safeEqual = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Simple fixed-window rate limiter (per process). */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}
  allow(key: string): boolean {
    const now = Date.now();
    const h = this.hits.get(key);
    if (!h || now > h.reset) {
      this.hits.set(key, { n: 1, reset: now + this.windowMs });
      return true;
    }
    h.n++;
    return h.n <= this.max;
  }
}
