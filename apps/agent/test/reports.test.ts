/**
 * Phase 4: reports worked out by the agent from what Tally computes. The pretend Tally serves
 * balances that agree with each other and a June 2026 Day Book (one cancelled voucher).
 */
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FIXTURES_DIR, startMockTally, type MockTally } from "@tally-bridge/mock-tally";
import { DEFAULT_CONNECTION } from "@tally-bridge/tally-client";
import type { ReadQueryInput } from "@tally-bridge/protocol";
import { ReadQuerySchema } from "@tally-bridge/protocol";
import { TallyService } from "../src";

const COMPANY = "Charliee TEST (Synthetic)";
const REPORT_FIXTURES = fileURLToPath(new URL("./fixtures/reports", import.meta.url));
let tally: MockTally;
let service: TallyService;

beforeEach(async () => {
  tally = await startMockTally({ fixturesDirs: [REPORT_FIXTURES, DEFAULT_FIXTURES_DIR] });
  service = new TallyService({
    tally: { ...DEFAULT_CONNECTION, port: tally.port, timeoutMs: 3000, readRetries: 0 },
    defaultCompany: COMPANY,
    educational: false,
  });
});
afterEach(async () => {
  await tally.close();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose report JSON in tests
type Loose = Record<string, any>;
const report = async (q: Omit<Extract<ReadQueryInput, { query: "report" }>, "query">): Promise<Loose> =>
  service.read(ReadQuerySchema.parse({ query: "report", ...q }));

describe("balances", () => {
  it("trial balance: by primary group, debits equal credits", async () => {
    const tb = await report({ report: "trialBalance", to: "2026-12-05", detailed: true });
    expect(tb.totalDebit).toBe("₹50,59,112.40");
    expect(tb.totalCredit).toBe("₹50,59,112.40");
    expect(tb.difference).toBeUndefined();
    const ca = tb.groups.find((g: { group: string }) => g.group === "Current Assets");
    expect(ca).toMatchObject({ debit: "₹15,40,600.00", credit: "" });
    expect(ca.ledgers).toContainEqual({ ledger: "HDFC Bank", balance: "₹12,50,000.00 Dr" });
    const req = tally.requests.find((r) => r.key.id === "TBLedgerBalances")!;
    expect(req.body).toContain("SVTODATE");
  });

  it("profit and loss from the books' start, with stock; balance sheet ties up", async () => {
    const pl = await report({ report: "profitAndLoss", to: "2026-12-05" });
    expect(pl).toMatchObject({
      from: "2026-04-01",
      openingStock: "₹0.00",
      closingStock: "₹1,50,000.00",
      grossProfit: "₹11,50,000.00",
      netProfit: "₹11,31,487.60",
    });
    const bs = await report({ report: "balanceSheet", to: "2026-12-05" });
    expect(bs.totalAssets).toBe("₹16,90,600.00");
    expect(bs.totalLiabilities).toBe("₹16,90,600.00");
    expect(bs.difference).toBeUndefined();
    expect(bs.liabilities).toContainEqual({ group: "Profit & Loss A/c", amount: "₹11,31,487.60" });
  });

  it("stock summary flags items below zero", async () => {
    const s = await report({ report: "stockSummary", to: "2026-12-05" });
    expect(s.totalValue).toBe("₹1,50,000.00");
    expect(s.negativeStock).toEqual(["MASALA PEANUT 200 g"]);
    expect(s.groups.map((g: { group: string }) => g.group)).toEqual(["Finished Goods", "Raw Material"]);
  });

  it("outstanding bills with ageing, receivable and payable", async () => {
    const r = await report({ report: "outstanding", to: "2026-12-05" });
    expect(r.total).toBe("₹2,48,600.00");
    expect(r.ageing).toMatchObject({ "31–60 days": "₹1,00,000.00", "over 180 days": "₹1,48,600.00" });
    expect(r.bills[0]).toMatchObject({ bill: "INV-101", due: "2026-05-10", overdueDays: 209 });
    const p = await report({ report: "outstanding", side: "payable", to: "2026-12-05" });
    expect(p).toMatchObject({ total: "₹36,540.00" });
    expect(p.bills[0]).toMatchObject({ bill: "SUP-9", ageDays: 46, overdueDays: 31 });
  });

  it("refuses dates before the books start", async () => {
    await expect(report({ report: "trialBalance", to: "2025-01-01" })).rejects.toThrow(
      /books .* start on 2026-04-01/,
    );
  });
});

describe("from the period's vouchers", () => {
  it("ledger statement with a running balance; cancelled vouchers are left out", async () => {
    const st = await report({
      report: "ledgerStatement",
      ledger: "Shree Ram Traders",
      from: "2026-06-01",
      to: "2026-06-30",
    });
    expect(st.opening).toBe("₹2,48,600.00 Dr");
    expect(st.rows.map((r: { number: string; balance: string }) => [r.number, r.balance])).toEqual([
      ["101", "₹2,49,650.00 Dr"],
      ["9", "₹2,48,650.00 Dr"],
      ["102", "₹2,49,098.00 Dr"],
      ["7", "₹2,48,993.00 Dr"],
    ]);
    expect(st.rows[1]).toMatchObject({ credit: "₹1,000.00", particulars: "HDFC Bank" });
    expect(st.closing).toBe("₹2,48,993.00 Dr");
    // The Day Book is read a month at a time.
    expect(tally.requests.filter((r) => r.key.id === "Day Book")).toHaveLength(1);
    await expect(
      report({ report: "ledgerStatement", ledger: "Shree Ram Tradrs", from: "2026-06-01", to: "2026-06-30" }),
    ).rejects.toThrow(/Shree Ram Traders/);
  });

  it("sales and purchase registers, returns deducted", async () => {
    const s = await report({ report: "register", register: "sales", from: "2026-06-01", to: "2026-06-30" });
    expect(s.rows.map((r: { number: string; total: string }) => [r.number, r.total])).toEqual([
      ["101", "₹1,050.00"],
      ["102", "₹448.00"],
      ["7", "-₹105.00"],
    ]);
    expect(s).toMatchObject({ taxable: "₹1,300.00", tax: "₹93.00", total: "₹1,393.00" });
    expect(s.months).toEqual([
      { month: "2026-06", vouchers: 3, taxable: "₹1,300.00", tax: "₹93.00", total: "₹1,393.00" },
    ]);
    const p = await report({
      report: "register",
      register: "purchase",
      from: "2026-06-01",
      to: "2026-06-30",
    });
    expect(p).toMatchObject({ taxable: "₹5,000.00", tax: "₹250.00", total: "₹5,250.00" });
  });

  it("GST summary: output less credit notes, input, net per head", async () => {
    const g = await report({ report: "gstSummary", from: "2026-06-01", to: "2026-06-30" });
    expect(g.outputTax).toEqual({ cgst: "₹46.50", sgst: "₹46.50", igst: "₹0.00" });
    expect(g.inputTax).toEqual({ cgst: "₹125.00", sgst: "₹125.00", igst: "₹0.00" });
    expect(g.net).toEqual({ cgst: "-₹78.50", sgst: "-₹78.50", igst: "₹0.00" });
    expect(g.summary).toContain("net credit ₹157.00");
    expect(g.caution).toContain("Not a GST return");
  });

  it("at most 92 days of vouchers at a time", async () => {
    await expect(
      report({ report: "register", register: "sales", from: "2026-04-01", to: "2026-09-30" }),
    ).rejects.toThrow(/at most 92 days/);
  });
});
