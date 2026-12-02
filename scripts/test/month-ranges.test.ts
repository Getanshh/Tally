import { describe, expect, it } from "vitest";
import { monthRanges } from "../lib/month-ranges";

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
  it("rejects reversed or malformed ranges", () => {
    expect(() => monthRanges("2026-03-01", "2025-04-01")).toThrow();
    expect(() => monthRanges("1-4-2025", "2026-03-01")).toThrow();
  });
});
