import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { History } from "../src";
import { balanceText, formatRupees } from "../src/format";

const entry = (op: string) => ({
  userId: "usr_1",
  via: "claude" as const,
  source: "t",
  summary: null,
  op,
  detail: {},
  status: "ok" as const,
  durationMs: 1,
  error: null,
});

describe("agent history (safety rule 9)", () => {
  it("is append-only and hash-linked", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "hist-")), "h.sqlite");
    const h = await History.open(path);
    h.append(entry("read:status"));
    h.append(entry("read:searchLedgers"));
    expect(h.list({ limit: 10 }).map((e) => e.seq)).toEqual([2, 1]);
    expect(h.verify()).toBeNull();
    h.close();

    // Edits through SQL are refused by triggers…
    const raw = new DatabaseSync(path);
    expect(() => raw.exec("UPDATE history SET op = 'forged' WHERE seq = 1")).toThrow(/append-only/);
    expect(() => raw.exec("DELETE FROM history")).toThrow(/append-only/);
    // …and if someone drops the triggers and edits anyway, the chain shows it.
    raw.exec("DROP TRIGGER history_no_update");
    raw.exec("UPDATE history SET op = 'forged' WHERE seq = 1");
    raw.close();
    const again = await History.open(path);
    expect(again.verify()).toBe(1);
    again.close();
  });

  it("filters by user", async () => {
    const h = await History.open(":memory:");
    h.append(entry("a"));
    h.append({ ...entry("b"), userId: "usr_2" });
    expect(h.list({ limit: 10, userId: "usr_2" }).map((e) => e.op)).toEqual(["b"]);
  });
});

describe("rupee formatting", () => {
  it("uses Indian digit grouping and Dr/Cr", () => {
    expect(formatRupees(24860000)).toBe("₹2,48,600.00");
    expect(formatRupees(123456789012)).toBe("₹1,23,45,67,890.12");
    expect(formatRupees(5)).toBe("₹0.05");
    expect(balanceText(-24860000)).toBe("₹2,48,600.00 Dr");
    expect(balanceText(3654000)).toBe("₹36,540.00 Cr");
    expect(balanceText(0)).toBe("₹0.00 (nil)");
  });
});
