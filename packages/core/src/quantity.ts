/**
 * Quantities and rates as integers with 4 decimals (×10⁴), and line amounts in paise computed
 * from them exactly (BigInt, half-up rounding). No floating point anywhere (CLAUDE.md: money).
 */
import { QTY_SCALE, parseScaledDecimal } from "@tally-bridge/tally-client";
import { MoneyError, formatRupees } from "./money";

/** Integer division of BigInts rounded half away from zero. */
export function divRound(n: bigint, d: bigint): bigint {
  const neg = n < 0n !== d < 0n;
  const an = n < 0n ? -n : n;
  const ad = d < 0n ? -d : d;
  const q = (an * 2n + ad) / (ad * 2n);
  return neg ? -q : q;
}

const toSafe = (b: bigint): number => {
  const n = Number(b);
  if (!Number.isSafeInteger(n)) throw new MoneyError("Amount too large.");
  return n;
};

/** "10", "2.5", 12 → quantity ×10⁴. Refuses zero, negatives and more than 4 decimals. */
export function parseQuantity(input: string | number): number {
  const text = typeof input === "number" ? String(input) : input.trim();
  if (/e/i.test(text)) throw new MoneyError(`Write the quantity out in full, not as ${text}`);
  let e4: number;
  try {
    e4 = parseScaledDecimal(text, QTY_SCALE);
  } catch (err) {
    throw new MoneyError(err instanceof Error ? err.message : String(err));
  }
  if (e4 <= 0) throw new MoneyError(`The quantity must be more than zero (got "${input}")`);
  return e4;
}

/** Rupees (string or number, as Claude sent it) → rate ×10⁴, for comparison only. */
export function parseRateInput(input: string | number): number {
  const text = typeof input === "number" ? String(input) : input.trim().replace(/^(rs\.?|inr|₹)\s*/i, "");
  try {
    return parseScaledDecimal(text, 4);
  } catch (err) {
    throw new MoneyError(err instanceof Error ? err.message : String(err));
  }
}

/** Line amount in paise: qty × rate × (1 − discount%), rounded once, half-up. */
export function lineAmountPaise(qtyE4: number, rateE4: number, discountE2 = 0): number {
  // qtyE4 × rateE4 is rupees ×10⁸; paise = rupees ×10². Discount: × (10000 − d) / 10000.
  const n = BigInt(qtyE4) * BigInt(rateE4) * BigInt(10_000 - discountE2);
  return toSafe(divRound(n, 10n ** 6n * 10_000n));
}

/** paise × percent×100 / 10000, half-up (tax on a taxable value). */
export function percentOf(paise: number, percentE2: number, divisor = 1): number {
  return toSafe(divRound(BigInt(paise) * BigInt(percentE2), 10_000n * BigInt(divisor)));
}

const trimmed = (e: number, scale: number, min: number): string => {
  const neg = e < 0;
  const digits = String(Math.abs(e)).padStart(scale + 1, "0");
  const int = digits.slice(0, -scale);
  let frac = digits.slice(-scale);
  while (frac.length > min && frac.endsWith("0")) frac = frac.slice(0, -1);
  return `${neg ? "-" : ""}${int}${frac ? `.${frac}` : ""}`;
};

/** 125000 → "12.5". */
export const formatQuantity = (e4: number): string => trimmed(e4, 4, 0);
/** 85000 (₹8.50 ×10⁴) → "₹8.50"; keeps up to 4 decimals when they matter. */
export const formatRate = (e4: number): string => {
  const s = trimmed(e4, 4, 2);
  if (Number.isSafeInteger(e4) && e4 % 100 === 0) return formatRupees(e4 / 100);
  return `₹${s}`;
};
/** 250 → "2.5%". */
export const formatPercent = (e2: number): string => `${trimmed(e2, 2, 0)}%`;
