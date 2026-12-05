/**
 * Money is integer paise everywhere. These helpers turn what Claude or a person typed into paise,
 * without floating-point arithmetic, and format paise for people.
 */
import { parseScaledDecimal } from "@tally-bridge/tally-client";

export class MoneyError extends Error {}

/**
 * "1,00,000", "100000.5", "₹ 2,500.00" or a number → paise. Refuses zero, negatives, more than
 * two decimals and anything that isn't a plain number.
 */
export function parseRupees(input: string | number): number {
  let text: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) throw new MoneyError(`Not a number: ${input}`);
    // Numbers arrive from JSON; their shortest decimal form is what the sender meant.
    text = String(input);
    if (/e/i.test(text)) throw new MoneyError(`Write the amount out in full, not as ${text}`);
  } else {
    text = input.trim().replace(/^(rs\.?|inr)\s*/i, "");
  }
  let paise: number;
  try {
    paise = parseScaledDecimal(text, 2);
  } catch (err) {
    throw new MoneyError(err instanceof Error ? err.message : String(err));
  }
  if (paise <= 0) throw new MoneyError(`The amount must be more than zero (got "${input}")`);
  return paise;
}

/** Indian-style rupee formatting from paise, e.g. 24860000 → "₹2,48,600.00". */
export function formatRupees(paise: number): string {
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100).toString();
  const p = (abs % 100).toString().padStart(2, "0");
  const last3 = rupees.slice(-3);
  const rest = rupees.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}₹${rest ? `${rest},` : ""}${last3}.${p}`;
}

/** A Tally balance in words: negative = Dr, positive = Cr. */
export function balanceText(paise: number): string {
  if (paise === 0) return "₹0.00 (nil)";
  return `${formatRupees(Math.abs(paise))} ${paise < 0 ? "Dr" : "Cr"}`;
}
