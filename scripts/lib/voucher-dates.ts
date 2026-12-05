/**
 * Count vouchers per date in a Day Book / voucher export, using each voucher's own <DATE>
 * (the first <DATE> after its <VOUCHER ...> tag). Used to check whether Tally honoured
 * the date range we asked for.
 */
export function voucherDates(xml: string): Map<string, number> {
  const counts = new Map<string, number>();
  const open = /<VOUCHER\b[^>]*>/g;
  const date = /<DATE\b[^>]*>\s*(\d{8})\s*<\/DATE>/g;
  for (let m = open.exec(xml); m; m = open.exec(xml)) {
    date.lastIndex = m.index;
    const d = date.exec(xml);
    const key = d ? d[1]! : "unknown";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function describeDates(counts: Map<string, number>): string {
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  if (total === 0) return "0 vouchers";
  const keys = [...counts.keys()].sort();
  return `${total} vouchers on ${keys.length} date(s), ${keys[0]}..${keys[keys.length - 1]}`;
}
