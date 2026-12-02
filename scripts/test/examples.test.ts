import { describe, expect, it } from "vitest";
import { pickExamples } from "../lib/examples";
import type { IndexRow } from "../lib/index-rows";

const r = (date: string, type: string, number: string, extra: Partial<IndexRow> = {}): IndexRow => ({
  date,
  type,
  number,
  reference: "",
  narration: "",
  optional: false,
  cancelled: false,
  ...extra,
});

describe("pickExamples", () => {
  it("covers every voucher type with few days, preferring busy days", () => {
    const rows = [
      r("20250401", "Sales", "1"),
      r("20250401", "Sales", "2"),
      r("20250401", "Receipt", "1"),
      r("20250401", "Payment", "1"),
      r("20250402", "Sales", "3"),
      r("20250410", "Journal", "1"),
      r("20250410", "Payment", "2"),
      r("20250415", "Sales", "9", { optional: true }),
      r("20250415", "Credit Note", "1", { cancelled: true }),
    ];
    const picks = pickExamples(rows, 1);
    expect(picks.map((p) => p.date)).toEqual(["20250401", "20250410", "20250415"]);
    const all = picks.flatMap((p) => [...p.keep]);
    for (const t of ["Sales", "Receipt", "Payment", "Journal", "Credit Note"])
      expect(all.some((k) => k.startsWith(`${t}|`))).toBe(true);
    expect(all).toContain("Sales|9"); // the optional one
    expect(picks.find((p) => p.date === "20250401")!.keep.size).toBe(3); // one per type, not both Sales
  });
  it("respects maxDays", () => {
    const rows = Array.from({ length: 10 }, (_, i) => r(`202504${String(i + 10)}`, `Type${i}`, "1"));
    expect(pickExamples(rows, 1, 3)).toHaveLength(3);
  });
});
