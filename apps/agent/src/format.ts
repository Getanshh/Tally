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
