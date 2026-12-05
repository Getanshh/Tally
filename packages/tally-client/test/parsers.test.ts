import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatTallyQuantity,
  formatTallyRate,
  parseCompanyDetails,
  parseExportResponse,
  parseGodowns,
  parseLedgers,
  parseStockItemDetails,
  parseStockItems,
  parseTallyQuantity,
  parseTallyRate,
  parseVoucherIndex,
  parseVouchers,
} from "../src";

const fx = (name: string) =>
  parseExportResponse(
    readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../apps/mock-tally/fixtures/synthetic",
        `${name}.response.xml`,
      ),
      "utf8",
    ),
  );

describe("parsers (shapes observed on real TallyPrime 6)", () => {
  it("ledgers: name from attribute, latest GSTIN, legacy PARTYGSTIN, empty balance = 0", () => {
    const l = parseLedgers(fx("ledgers-lite"));
    expect(l).toHaveLength(14);
    expect(l.find((x) => x.name === "SGST")).toMatchObject({ taxType: "GST", gstDutyHead: "State Tax" });
    expect(l[0]).toEqual({
      name: "Shree Ram Traders",
      guid: "syn-led-0001",
      group: "Distributors",
      gstin: "24AAAAA0000A1Z5",
      state: "Gujarat",
      priceLevel: "GUJ-SAMPLE",
      taxType: null,
      gstDutyHead: null,
      closingBalancePaise: -24860000,
      billWise: true,
      alterId: null,
      gstRegistrationType: "Regular",
    });
    expect(l[1]).toMatchObject({ name: "Ram & Shyam's Foods", gstin: "27BBBBB1111B1Z2", priceLevel: null });
    expect(l[2]).toMatchObject({ name: "Ram Traders", closingBalancePaise: 0, gstin: null });
    expect(l[5]!.group).toBe("Duties & Taxes");
    expect(l[5]!.billWise).toBeNull();
    expect(l.find((x) => x.name === "HDFC Bank")?.billWise).toBe(false);
  });

  it("stock items: latest HSN and IGST rate, closing quantity as written", () => {
    const items = parseStockItems(fx("stock-items-lite"));
    expect(items[0]).toEqual({
      name: "1030 PEANUT CHIKKI 10/-",
      guid: "syn-itm-0001",
      group: "CHIKKI",
      baseUnit: "UNIT",
      hsn: "17049020",
      gstRatePercent: 5,
      closingQuantity: "1200 UNIT",
      closingValuePaise: -457200,
    });
    expect(items[2]).toMatchObject({ name: "SUGAR", hsn: null, gstRatePercent: null, closingValuePaise: 0 });
  });

  it("voucher index: dates, cancelled flag, references", () => {
    const v = parseVoucherIndex(fx("voucher-index"));
    expect(v).toHaveLength(5);
    expect(v[0]).toMatchObject({
      date: "2026-01-31",
      voucherType: "Sales",
      voucherNumber: "4970",
      party: "Shree Ram Traders",
      cancelled: false,
    });
    expect(v[2]!.reference).toBe("INV/889");
    expect(v[3]!.cancelled).toBe(true);
  });

  it("full vouchers from the Day Book: lines, signs, items, godown, total", () => {
    const [sale, receipt] = parseVouchers(fx("day-book"));
    expect(sale).toMatchObject({ voucherNumber: "4970", totalPaise: 16000 });
    expect(sale!.ledgerLines.map((l) => [l.ledger, l.amountPaise])).toEqual([
      ["Shree Ram Traders", -16000],
      ["CGST", 381],
      ["SGST", 381],
      ["Round Off", -2],
    ]);
    expect(sale!.ledgerLines.reduce((a, l) => a + l.amountPaise, 0)).toBe(-15240 + 0); // party+tax+roundoff = -sales line
    expect(sale!.itemLines[0]).toEqual({
      item: "1030 PEANUT CHIKKI 10/-",
      quantity: "40 UNIT",
      rate: "3.81/UNIT",
      amountPaise: 15240,
      godown: "FG LOOSE",
      ledger: "Domestic",
      discount: null,
      orderNo: null,
    });
    expect(receipt).toMatchObject({
      voucherType: "Receipt",
      party: "Ram & Shyam's Foods",
      totalPaise: 5000000,
    });
  });

  it("stock item details: dated GST, standard rates and price list slabs (W12)", () => {
    const items = parseStockItemDetails(fx("stock-item-details"));
    const chikki = items.find((i) => i.name === "1030 PEANUT CHIKKI 10/-")!;
    expect(chikki.gst).toEqual([
      { from: "2017-07-01", taxability: "Taxable", igstE2: 1200 },
      { from: "2025-04-01", taxability: "Taxable", igstE2: 500 },
    ]);
    expect(chikki.standardPrices).toEqual([
      { from: "2025-04-01", rateE4: 80000, unit: "UNIT" },
      { from: "2026-04-01", rateE4: 85000, unit: "UNIT" },
    ]);
    expect(chikki.priceLists[0]).toEqual({
      priceLevel: "GUJ-SAMPLE",
      from: "2026-04-01",
      slabs: [
        { fromE4: null, belowE4: 1000000, rateE4: 78000, unit: "UNIT", discountE2: 0 },
        { fromE4: 1000000, belowE4: null, rateE4: 75000, unit: "UNIT", discountE2: 200 },
      ],
    });
    expect(items.find((i) => i.name === "CHIKKI GIFT BOX")!.batchWise).toBe(true);
  });

  it("godowns and the company's state", () => {
    expect(parseGodowns(fx("godowns"))).toEqual(["Main Location", "Ahmedabad Depot"]);
    expect(parseCompanyDetails(fx("company-details"))[0]).toMatchObject({
      name: "Charliee TEST (Synthetic)",
      state: "Gujarat",
      booksFrom: "2026-04-01",
    });
  });

  it("quantities and rates as written by Tally, exactly", () => {
    expect(parseTallyQuantity(" 850.5000 KGS")).toEqual({ e4: 8505000, unit: "KGS" });
    expect(parseTallyQuantity("-8 UNIT")).toEqual({ e4: -80000, unit: "UNIT" });
    expect(parseTallyRate("3.81/UNIT")).toEqual({ e4: 38100, unit: "UNIT" });
    expect(formatTallyQuantity(125000, "KGS")).toBe("12.5 KGS");
    expect(formatTallyRate(78000, "UNIT")).toBe("7.80/UNIT");
    expect(formatTallyRate(33333, "UNIT")).toBe("3.3333/UNIT");
  });
});
