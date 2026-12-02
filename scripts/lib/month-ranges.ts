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

/** Split each month further into 7-day chunks (labels like "2025-04-w1"). */
export function weekRanges(fromIso: string, toIso: string): MonthRange[] {
  const out: MonthRange[] = [];
  for (const mo of monthRanges(fromIso, toIso)) {
    let start = mo.from;
    let n = 1;
    while (start <= mo.to) {
      const d = new Date(`${start}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 6);
      const endCandidate = d.toISOString().slice(0, 10);
      const end = endCandidate > mo.to ? mo.to : endCandidate;
      out.push({ label: `${mo.label}-w${n}`, from: start, to: end });
      const next = new Date(`${end}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      start = next.toISOString().slice(0, 10);
      n++;
    }
  }
  return out;
}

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
