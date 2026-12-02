/**
 * Split an ISO date range into calendar-month chunks, clipped to the range.
 * Used so heavy exports (all vouchers, Day Book) are requested one month at a time —
 * asking Tally for a whole year at once can exhaust memory on the machine running Tally.
 */
export interface MonthRange {
  /** e.g. "2025-04" */
  label: string;
  from: string;
  to: string;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function monthRanges(fromIso: string, toIso: string): MonthRange[] {
  const f = ISO.exec(fromIso);
  const t = ISO.exec(toIso);
  if (!f || !t) throw new Error(`Dates must be YYYY-MM-DD, got ${fromIso} .. ${toIso}`);
  if (fromIso > toIso) throw new Error(`--from (${fromIso}) is after --to (${toIso})`);
  const out: MonthRange[] = [];
  let y = Number(f[1]);
  let m = Number(f[2]);
  for (;;) {
    const label = `${y}-${String(m).padStart(2, "0")}`;
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const monthStart = `${label}-01`;
    const monthEnd = `${label}-${String(lastDay).padStart(2, "0")}`;
    if (monthStart > toIso) break;
    out.push({
      label,
      from: monthStart < fromIso ? fromIso : monthStart,
      to: monthEnd > toIso ? toIso : monthEnd,
    });
    m++;
    if (m === 13) {
      m = 1;
      y++;
    }
  }
  return out;
}
