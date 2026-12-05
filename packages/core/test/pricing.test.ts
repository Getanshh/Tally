import { describe, expect, it } from "vitest";
import {
  divRound,
  formatQuantity,
  formatRate,
  gstRateFor,
  hsnFor,
  hsnSummaryOf,
  isGstLedgerFor,
  lineAmountPaise,
  parseQuantity,
  percentOf,
  rateFor,
  type ItemLine,
  type StockItemMaster,
} from "../src";

const item: StockItemMaster = {
  name: "CHIKKI",
  baseUnit: "UNIT",
  batchWise: false,
  gst: [
    { from: "2017-07-01", taxability: "Taxable", igstE2: 1200 },
    { from: "2025-04-01", taxability: "Taxable", igstE2: 500 },
  ],
  standardPrices: [
    { from: "2025-04-01", rateE4: 80_000, unit: "UNIT" },
    { from: "2026-04-01", rateE4: 85_000, unit: "UNIT" },
  ],
  standardCosts: [{ from: "2026-04-01", rateE4: 60_000, unit: "UNIT" }],
  priceLists: [
    {
      priceLevel: "Dealer",
      from: "2026-04-01",
      slabs: [
        { fromE4: null, belowE4: 1_000_000, rateE4: 78_000, unit: "UNIT", discountE2: 0 },
        { fromE4: 1_000_000, belowE4: null, rateE4: 75_000, unit: "UNIT", discountE2: 200 },
      ],
    },
  ],
};

describe("exact quantities and amounts", () => {
  it("rounds half away from zero", () => {
    expect(divRound(5n, 2n)).toBe(3n);
    expect(divRound(-5n, 2n)).toBe(-3n);
    expect(divRound(4n, 3n)).toBe(1n);
  });
  it("parses quantities with up to 4 decimals and refuses the rest", () => {
    expect(parseQuantity("12.5")).toBe(125_000);
    expect(parseQuantity(3)).toBe(30_000);
    expect(() => parseQuantity("0")).toThrow();
    expect(() => parseQuantity("1.23456")).toThrow();
    expect(() => parseQuantity("1e3")).toThrow();
    expect(formatQuantity(125_000)).toBe("12.5");
  });
  it("line amount = qty × rate × (1 − discount), rounded once to the paisa", () => {
    expect(lineAmountPaise(500_000, 78_000)).toBe(39_000); // 50 × 7.80
    expect(lineAmountPaise(1_500_000, 75_000, 200)).toBe(110_250); // 150 × 7.50 − 2%
    expect(lineAmountPaise(30_000, 33_333)).toBe(1_000); // 3 × 3.3333 = 9.9999 → ₹10.00
    expect(percentOf(39_000, 500, 2)).toBe(975); // 2.5% of 390
    expect(formatRate(78_000)).toBe("₹7.80");
    expect(formatRate(33_333)).toBe("₹3.3333");
  });
});

describe("rates (D2)", () => {
  it("price level, by date and quantity slab", () => {
    expect(rateFor(item, "Dealer", "2026-06-15", 500_000)).toMatchObject({
      ok: true,
      rateE4: 78_000,
      discountE2: 0,
    });
    expect(rateFor(item, "Dealer", "2026-06-15", 1_000_000)).toMatchObject({
      ok: true,
      rateE4: 75_000,
      discountE2: 200,
    });
  });
  it("before the price list starts, or for another level: the standard rate as of that date", () => {
    expect(rateFor(item, "Dealer", "2026-03-31", 500_000)).toMatchObject({
      ok: true,
      rateE4: 80_000,
      fallback: true,
    });
    expect(rateFor(item, null, "2026-06-15", 10_000)).toMatchObject({
      ok: true,
      rateE4: 85_000,
      fallback: false,
    });
  });
  it("no rate at all: refused", () => {
    const r = rateFor({ ...item, standardPrices: [], priceLists: [] }, null, "2026-06-15", 10_000);
    expect(r.ok).toBe(false);
  });
});

describe("GST (D5)", () => {
  it("the rate applicable on the voucher date", () => {
    expect(gstRateFor(item, "2025-03-31")).toEqual({ ok: true, rateE2: 1200, taxable: true });
    expect(gstRateFor(item, "2026-06-15")).toEqual({ ok: true, rateE2: 500, taxable: true });
    expect(
      gstRateFor(
        { ...item, gst: [{ from: "2017-07-01", taxability: "Exempt", igstE2: null }] },
        "2026-06-15",
      ),
    ).toEqual({
      ok: true,
      rateE2: 0,
      taxable: false,
    });
    expect(gstRateFor({ ...item, gst: [] }, "2026-06-15").ok).toBe(false);
  });
  it("tax ledgers are found by their GST duty head", () => {
    const cgst = {
      name: "Output CGST",
      group: "Duties & Taxes",
      gstin: null,
      state: null,
      billWise: null,
      taxType: "GST",
      gstDutyHead: "Central Tax",
    };
    expect(isGstLedgerFor(cgst, "central")).toBe(true);
    expect(isGstLedgerFor(cgst, "state")).toBe(false);
    expect(isGstLedgerFor({ ...cgst, gstDutyHead: "IGST" }, "integrated")).toBe(true);
  });
});

describe("HSN/SAC (Phase 4)", () => {
  it("takes the code applicable on the voucher date, or none", () => {
    const withHsn = {
      ...item,
      hsn: [
        { from: "2017-07-01", code: "1704" },
        { from: "2025-04-01", code: "17049020" },
      ],
    };
    expect(hsnFor(withHsn, "2024-01-01")).toBe("1704");
    expect(hsnFor(withHsn, "2026-06-15")).toBe("17049020");
    expect(hsnFor(item, "2026-06-15")).toBeNull();
  });

  it("sums the taxable value per HSN and rate, with tax rounded per row", () => {
    const line = (hsn: string | null, gstRateE2: number, amountPaise: number): ItemLine => ({
      item: "X",
      unit: "UNIT",
      qtyE4: 10_000,
      rateE4: 10_000,
      discountE2: 0,
      amountPaise,
      godown: "Main Location",
      gstRateE2,
      hsn,
      rateSource: "test",
    });
    const items = [
      line("1704", 500, 10_001),
      line("1704", 500, 20_000),
      line("2008", 1200, 5_000),
      line(null, 0, 700),
    ];
    expect(hsnSummaryOf(items, false)).toEqual([
      {
        hsn: "1704",
        gstRateE2: 500,
        taxablePaise: 30_001,
        integratedPaise: 0,
        centralPaise: 750,
        statePaise: 750,
      },
      {
        hsn: "2008",
        gstRateE2: 1200,
        taxablePaise: 5_000,
        integratedPaise: 0,
        centralPaise: 300,
        statePaise: 300,
      },
      { hsn: null, gstRateE2: 0, taxablePaise: 700, integratedPaise: 0, centralPaise: 0, statePaise: 0 },
    ]);
    expect(hsnSummaryOf(items, true)[0]).toMatchObject({ integratedPaise: 1_500, centralPaise: 0 });
  });
});
