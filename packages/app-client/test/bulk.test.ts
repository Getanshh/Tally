import { describe, expect, it } from "vitest";
import { BULK_TEMPLATES, batches, parseCsv, parseDate, rowsToEntries } from "../src/bulk";

const sheet = (kind: keyof typeof BULK_TEMPLATES, ...rows: string[][]) => {
  const t = BULK_TEMPLATES[kind];
  return [t.columns.map((c) => c.name), t.columns.map((c) => c.help), ...rows];
};

describe("CSV and dates", () => {
  it("reads quotes, commas, CRLF and a BOM", () => {
    expect(parseCsv('﻿a,"b, c","d ""e"""\r\n1,2,3\n')).toEqual([
      ["a", "b, c", 'd "e"'],
      ["1", "2", "3"],
    ]);
  });
  it("accepts Indian date styles and refuses impossible dates", () => {
    expect(parseDate("15-06-2026")).toBe("2026-06-15");
    expect(parseDate("5/6/2026")).toBe("2026-06-05");
    expect(parseDate("15-Jun-2026")).toBe("2026-06-15");
    expect(parseDate("2026-06-15")).toBe("2026-06-15");
    expect(parseDate("31-02-2026")).toBeNull();
    expect(parseDate("06/15/2026")).toBeNull();
  });
});

describe("rows to entries", () => {
  it("receipts: bank Dr / party Cr with the bill; payments the other way", () => {
    const r = rowsToEntries(
      "receiptsPayments",
      sheet(
        "receiptsPayments",
        [
          "15-06-2026",
          "Receipt",
          "Receipt",
          "Sample Traders",
          "Sample Bank",
          "1,000",
          "Against",
          "INV-1",
          "",
        ],
        ["16-06-2026", "payment", "Payment", "Sample Supplier", "Cash", "250.50", "", "", "Freight"],
        ["", "", "", "", "", "", "", "", ""],
      ),
    );
    expect(r.problems).toEqual([]);
    expect(r.entries).toEqual([
      {
        rows: "3",
        proposal: {
          kind: "accountingVoucher",
          voucherClass: "receipt",
          voucherType: "Receipt",
          date: "2026-06-15",
          entries: [
            { ledger: "Sample Bank", side: "Dr", amount: "1,000" },
            {
              ledger: "Sample Traders",
              side: "Cr",
              amount: "1,000",
              billRef: { type: "against", name: "INV-1" },
            },
          ],
        },
      },
      {
        rows: "4",
        proposal: expect.objectContaining({
          voucherClass: "payment",
          narration: "Freight",
          entries: [
            { ledger: "Sample Supplier", side: "Dr", amount: "250.50" },
            { ledger: "Cash", side: "Cr", amount: "250.50" },
          ],
        }),
      },
    ]);
  });

  it("sales invoices: rows with the same entry no. make one invoice; a differing header is refused", () => {
    const row = (no: string, party: string, item: string, qty: string) => [
      no,
      "15-06-2026",
      "Sales",
      "Sales",
      party,
      "Sample Sales",
      item,
      qty,
      "Main Location",
      "",
      "",
      "",
    ];
    const r = rowsToEntries(
      "salesInvoices",
      sheet(
        "salesInvoices",
        row("1", "A", "X", "10"),
        row("1", "A", "Y", "5"),
        row("2", "B", "X", "1"),
        row("2", "C", "X", "1"),
      ),
    );
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0]!.rows).toBe("3–4");
    expect(r.entries[0]!.proposal).toMatchObject({
      kind: "itemVoucher",
      party: "A",
      items: [
        { item: "X", quantity: "10", godown: "Main Location" },
        { item: "Y", quantity: "5", godown: "Main Location" },
      ],
    });
    expect(r.problems).toEqual([
      { rows: "5–6", message: "Entry 2: Party ledger on row 6 differs from its first row." },
    ]);
  });

  it("parties, missing columns and bad values are reported by row", () => {
    const p = rowsToEntries(
      "parties",
      sheet(
        "parties",
        ["Sample Traders", "Sundry Debtors", "", "Unregistered", "Gujarat", "1 Road", "", "", "380001"],
        ["X", "Sundry Debtors", "", "", "", "", "", "", "12"],
      ),
    );
    expect(p.entries[0]!.proposal).toMatchObject({ kind: "party", address: ["1 Road"], pincode: "380001" });
    expect(p.problems[0]).toMatchObject({ rows: "4" });
    expect(p.problems[0]!.message).toContain("name");
    expect(rowsToEntries("parties", [["Name"]]).problems[0]!.message).toContain("Missing column(s): Group");
    const bad = rowsToEntries(
      "receiptsPayments",
      sheet("receiptsPayments", ["31-02-2026", "Refund", "Receipt", "P", "B", "1", "", "", ""]),
    );
    expect(bad.problems.map((x) => x.message).join(" ")).toMatch(/isn't a date|Kind must be/);
  });

  it("splits into batches of 25", () => {
    expect(batches(Array.from({ length: 60 }, (_, i) => i)).map((b) => b.length)).toEqual([25, 25, 10]);
  });
});
