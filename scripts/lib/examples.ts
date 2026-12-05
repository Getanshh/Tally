import type { IndexRow } from "./index-rows";

/**
 * Choose a few real example vouchers of every voucher type (plus optional and cancelled
 * ones), concentrated on as FEW days as possible, so each chosen day can be fetched in full
 * with one bounded Day Book request.
 *
 * Greedy: repeatedly take the day that still adds the most needed examples.
 */
export interface ExamplePick {
  date: string;
  /** Keys "type|number" of the vouchers to keep from that day. */
  keep: Set<string>;
  /** Human-readable reason per kept voucher. */
  why: string[];
}

export const voucherKey = (type: string, number: string): string => `${type}|${number}`;

export function pickExamples(rows: readonly IndexRow[], perType = 2, maxDays = 25): ExamplePick[] {
  const want = new Map<string, number>(); // bucket -> examples still needed
  const bucketsOf = (r: IndexRow): string[] => [
    `type:${r.type}`,
    ...(r.optional ? ["optional"] : []),
    ...(r.cancelled ? ["cancelled"] : []),
  ];
  for (const r of rows) for (const b of bucketsOf(r)) if (!want.has(b)) want.set(b, perType);

  const byDay = new Map<string, IndexRow[]>();
  for (const r of rows) {
    if (!/^\d{8}$/.test(r.date)) continue;
    const list = byDay.get(r.date) ?? [];
    list.push(r);
    byDay.set(r.date, list);
  }

  const picks: ExamplePick[] = [];
  const used = new Set<string>();
  while (picks.length < maxDays) {
    let best: { date: string; chosen: IndexRow[]; why: string[] } | null = null;
    for (const [date, list] of byDay) {
      if (used.has(date)) continue;
      const need = new Map(want);
      const chosen: IndexRow[] = [];
      const why: string[] = [];
      for (const r of list) {
        const helps = bucketsOf(r).filter((b) => (need.get(b) ?? 0) > 0);
        if (!helps.length) continue;
        for (const b of helps) need.set(b, need.get(b)! - 1);
        chosen.push(r);
        why.push(
          `${r.type} ${r.number}${r.optional ? " (optional)" : ""}${r.cancelled ? " (cancelled)" : ""}`,
        );
      }
      if (
        chosen.length &&
        (!best ||
          chosen.length > best.chosen.length ||
          (chosen.length === best.chosen.length && date < best.date))
      ) {
        best = { date, chosen, why };
      }
    }
    if (!best) break;
    used.add(best.date);
    for (const r of best.chosen)
      for (const b of bucketsOf(r)) if ((want.get(b) ?? 0) > 0) want.set(b, want.get(b)! - 1);
    picks.push({
      date: best.date,
      keep: new Set(best.chosen.map((r) => voucherKey(r.type, r.number))),
      why: best.why,
    });
  }
  return picks.sort((a, b) => a.date.localeCompare(b.date));
}
