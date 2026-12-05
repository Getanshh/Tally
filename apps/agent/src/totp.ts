/**
 * Authenticator codes (RFC 6238 TOTP: HMAC-SHA1, 6 digits, 30-second steps), checked only here in
 * the agent against secrets only the agent holds (safety rule 12). Works with Google Authenticator,
 * Microsoft Authenticator and similar apps.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Codes from one step before or after are accepted too (phone clocks drift). */
export const TOTP_WINDOW = 1;

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("Not base32.");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new secret: 20 random bytes, base32 (what the authenticator app stores). */
export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function hotp(secretB32: string, counter: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", base32Decode(secretB32)).update(msg).digest();
  const off = h[h.length - 1]! & 0x0f;
  const bin = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(bin % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

export const stepAt = (ms: number): number => Math.floor(ms / 1000 / TOTP_STEP_SECONDS);

/** The code an authenticator app shows at `ms` (for tests and the mock tools). */
export function totpAt(secretB32: string, ms: number): string {
  return hotp(secretB32, stepAt(ms));
}

/**
 * The time step `code` belongs to, or null. Steps at or before `lastStep` are refused, so each code
 * is accepted once and an older code can't be used after a newer one.
 */
export function matchTotp(
  secretB32: string,
  code: string,
  ms: number,
  lastStep: number | null,
): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const now = stepAt(ms);
  for (let d = -TOTP_WINDOW; d <= TOTP_WINDOW; d++) {
    const step = now + d;
    if (lastStep !== null && step <= lastStep) continue;
    if (timingSafeEqual(Buffer.from(hotp(secretB32, step)), Buffer.from(code))) return step;
  }
  return null;
}

/** otpauth:// link for the QR code the authenticator app scans. */
export function otpauthUri(secretB32: string, issuer: string, account: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const q = new URLSearchParams({
    secret: secretB32,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${q.toString()}`;
}

/* ------------------------------------------------------------------ backup codes */

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A one-time backup code, e.g. "7KQ2-M9XD" (40 bits). */
export function newBackupCode(): string {
  const s = Array.from(randomBytes(8), (b) => CROCKFORD[b % 32]).join("");
  return `${s.slice(0, 4)}-${s.slice(4, 8)}`;
}

export function normalizeBackupCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1")
    .replace(/U/g, "V");
}

export function hashBackupCode(code: string, salt: string): string {
  return createHash("sha256")
    .update(`${salt}|${normalizeBackupCode(code)}`)
    .digest("hex");
}
