import { describe, expect, it } from "vitest";
import { monthRanges, weekRanges } from "../lib/month-ranges";

describe("monthRanges", () => {
  it("splits a financial year into clipped months", () => {
    const r = monthRanges("2025-04-01", "2026-03-06");
    expect(r).toHaveLength(12);
    expect(r[0]).toEqual({ label: "2025-04", from: "2025-04-01", to: "2025-04-30" });
    expect(r[10]).toEqual({ label: "2026-02", from: "2026-02-01", to: "2026-02-28" });
    expect(r[11]).toEqual({ label: "2026-03", from: "2026-03-01", to: "2026-03-06" });
  });
  it("handles a range inside one month and leap years", () => {
    expect(monthRanges("2028-02-10", "2028-02-29")).toEqual([
      { label: "2028-02", from: "2028-02-10", to: "2028-02-29" },
    ]);
  });
  it("splits months into 7-day chunks without gaps or overlaps", () => {
    const w = weekRanges("2025-04-01", "2025-05-03");
    expect(w.map((x) => `${x.label}:${x.from}..${x.to}`)).toEqual([
      "2025-04-w1:2025-04-01..2025-04-07",
      "2025-04-w2:2025-04-08..2025-04-14",
      "2025-04-w3:2025-04-15..2025-04-21",
      "2025-04-w4:2025-04-22..2025-04-28",
      "2025-04-w5:2025-04-29..2025-04-30",
      "2025-05-w1:2025-05-01..2025-05-03",
    ]);
  });
  it("rejects reversed or malformed ranges", () => {
    expect(() => monthRanges("2026-03-01", "2025-04-01")).toThrow();
    expect(() => monthRanges("1-4-2025", "2026-03-01")).toThrow();
  });
});
