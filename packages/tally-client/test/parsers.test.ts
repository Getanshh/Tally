import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseExportResponse, parseLedgers, parseStockItems, parseVoucherIndex, parseVouchers } from "../src";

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
    expect(l).toHaveLength(9);
    expect(l[0]).toEqual({
      name: "Shree Ram Traders",
      guid: "syn-led-0001",
      group: "Distributors",
      gstin: "24AAAAA0000A1Z5",
      state: "Gujarat",
      priceLevel: "GUJ-SAMPLE",
      closingBalancePaise: -24860000,
      billWise: true,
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
    });
    expect(receipt).toMatchObject({
      voucherType: "Receipt",
      party: "Ram & Shyam's Foods",
      totalPaise: 5000000,
    });
  });
});
