/**
 * Phase 2 step 2, end to end inside the agent: sales invoices, credit notes and sales orders with
 * items, against the pretend Tally. Rates come from the party's price level or the standard rate
 * (D2), GST from the item and the states (D5), godown on every line (D3); Claude's rate is only
 * compared (rule 2); every post is read back line by line (rule 7).
 */
import { testChannel } from "./helpers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FIXTURES_DIR, startMockTally, type MockTally } from "@tally-bridge/mock-tally";
import { DEFAULT_CONNECTION } from "@tally-bridge/tally-client";
import { DEFAULT_WRITE_POLICY, type WritePolicy } from "@tally-bridge/core";
import { Poster } from "@tally-bridge/poster";
import type { ItemVoucherProposal, Request, Response } from "@tally-bridge/protocol";
import { EntryStore, History, RequestHandler, TallyService, Writer } from "../src";

const COMPANY = "Charliee TEST (Synthetic)";
const USER = "usr_member01";
const ON: WritePolicy = {
  ...DEFAULT_WRITE_POLICY,
  writeEnabled: true,
  writeAllowedCompanies: [COMPANY],
  allowedVoucherTypes: ["Sales", "GST Sales - Local", "Credit Note", "Sales Order"],
};

let tally: MockTally;
let handler: RequestHandler;
let history: History;
let n = 0;

beforeEach(async () => {
  tally = await startMockTally({ fixturesDirs: [DEFAULT_FIXTURES_DIR] });
  const service = new TallyService({
    tally: { ...DEFAULT_CONNECTION, port: tally.port, timeoutMs: 3000, readRetries: 0 },
    defaultCompany: COMPANY,
    educational: false,
  });
  history = await History.open(":memory:");
  const entries = await EntryStore.open(":memory:");
  handler = new RequestHandler(
    service,
    history,
    new Writer(service, entries, ON, new Poster(service.transport)),
    (await testChannel(ON)).channel,
  );
});
afterEach(async () => {
  await tally?.close();
});

const send = (operation: Request["operation"], userId = USER): Promise<Response> =>
  handler.handle({
    type: "request",
    id: `req_${String(++n).padStart(8, "0")}`,
    sentAt: new Date().toISOString(),
    actor: { userId, via: "claude", source: "test" },
    operation,
  });

type Ready = Record<string, unknown> & {
  status: string;
  previewId: string;
  previewHash: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose preview JSON in tests
  preview: Record<string, any>;
  warnings: string[];
  issues?: { field: string; message: string; candidates?: string[] }[];
};

const prepare = async (over: Partial<ItemVoucherProposal> = {}) => {
  const proposal: ItemVoucherProposal = {
    kind: "itemVoucher",
    voucherClass: "sales",
    voucherType: "Sales",
    date: "2026-06-15",
    party: "Shree Ram Traders",
    salesLedger: "Domestic",
    items: [
      { item: "1030 PEANUT CHIKKI 10/-", quantity: 50, godown: "Main Location" },
      { item: "MASALA PEANUT 200 g", quantity: "10", godown: "Ahmedabad Depot", rate: 40 },
    ],
    narration: "Order by phone",
    ...over,
  };
  const r = await send({
    op: "prepare",
    params: { requestId: `req_p${++n}xxxxx`, requestedBy: USER, proposal },
  });
  expect(r.ok, JSON.stringify(r.error)).toBe(true);
  return r.data as Ready;
};
const post = (p: Ready) =>
  send({
    op: "post",
    params: {
      requestId: `req_q${++n}xxxxx`,
      requestedBy: USER,
      previewId: p.previewId,
      previewHash: p.previewHash,
    },
  });

describe("sales invoice: rates and GST from Tally", () => {
  it("prices from the party's price level, falls back to the standard rate, CGST + SGST in-state", async () => {
    const p = await prepare();
    expect(p.status, JSON.stringify(p.issues)).toBe("ready");
    expect(p.preview).toMatchObject({
      what: "Sales invoice",
      party: "Shree Ram Traders",
      gst: "CGST + SGST (Gujarat)",
      taxable: "₹790.00",
      total: "₹857.50",
      bill: `New Ref ${String(p.preview.reference)}`,
    });
    expect(p.preview.items).toEqual([
      expect.objectContaining({
        item: "1030 PEANUT CHIKKI 10/-",
        quantity: "50 UNIT",
        rate: "₹7.80",
        amount: "₹390.00",
        godown: "Main Location",
        gstRate: "2.5% + 2.5%",
      }),
      expect.objectContaining({
        item: "MASALA PEANUT 200 g",
        rate: "₹40.00",
        amount: "₹400.00",
        gstRate: "6% + 6%",
      }),
    ]);
    expect(p.preview.taxes).toEqual([
      { ledger: "CGST", tax: "CGST", amount: "₹33.75" },
      { ledger: "SGST", tax: "SGST", amount: "₹33.75" },
    ]);
    expect(p.warnings.join(" ")).toContain("isn't in Shree Ram Traders's price level GUJ-SAMPLE");
    expect(tally.imports.vouchers).toHaveLength(0);
  });

  it("carries the HSN code per line, an HSN summary and both GSTINs (Phase 4)", async () => {
    const p = await prepare();
    expect(p.preview.partyGstin).toBe("24AAAAA0000A1Z5");
    expect(p.preview.companyGstin).toBe("24ZZZZZ9999Z1Z9");
    expect(p.preview.items.map((i: { hsn: string }) => i.hsn)).toEqual(["17049020", "20081910"]);
    expect(p.preview.hsnSummary).toEqual([
      { hsn: "17049020", gstRate: "5%", taxable: "₹390.00", cgst: "₹9.75", sgst: "₹9.75" },
      { hsn: "20081910", gstRate: "12%", taxable: "₹400.00", cgst: "₹24.00", sgst: "₹24.00" },
    ]);
    const r = await post(p);
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    const xml = tally.requests.find((x) => x.key.tallyRequest === "Import")!.body;
    expect(xml).toContain("<GSTHSNNAME>17049020</GSTHSNNAME>");
    expect(xml).toContain("<PARTYGSTIN>24AAAAA0000A1Z5</PARTYGSTIN>");
    expect(xml).toContain("<GSTREGISTRATIONTYPE>Regular</GSTREGISTRATIONTYPE>");
    expect(xml).toContain("<CMPGSTSTATE>Gujarat</CMPGSTSTATE>");
    expect(xml).toContain("<CMPGSTIN>24ZZZZZ9999Z1Z9</CMPGSTIN>");
  });

  it("uses the quantity slab and its discount", async () => {
    const p = await prepare({
      items: [{ item: "1030 PEANUT CHIKKI 10/-", quantity: 150, godown: "Main Location" }],
    });
    expect(p.preview.items[0]).toMatchObject({ rate: "₹7.50", discount: "2%", amount: "₹1,102.50" });
  });

  it("other state: IGST; no price level: standard rate; party without bill-wise: no bill", async () => {
    const p = await prepare({
      party: "Ram & Shyam's Foods",
      items: [{ item: "1030 PEANUT CHIKKI 10/-", quantity: 10, godown: "Main Location" }],
    });
    expect(p.status, JSON.stringify(p.issues)).toBe("ready");
    expect(p.preview).toMatchObject({
      gst: "IGST (Maharashtra ≠ Gujarat)",
      taxable: "₹85.00",
      total: "₹89.25",
    });
    expect(p.preview.taxes).toEqual([{ ledger: "IGST", tax: "IGST", amount: "₹4.25" }]);
    expect(p.preview.bill).toBeUndefined();
  });

  it("rounds off to the rupee only when a round-off ledger is named", async () => {
    const p = await prepare({ roundOffLedger: "Round Off" });
    expect(p.preview).toMatchObject({ roundOff: { ledger: "Round Off", amount: "₹0.50" }, total: "₹858.00" });
  });

  it("Claude's rate is only compared: a different rate gives a warning, Tally's rate is used", async () => {
    const p = await prepare({
      items: [{ item: "1030 PEANUT CHIKKI 10/-", quantity: 50, godown: "Main Location", rate: "9" }],
    });
    expect(p.preview.items[0].rate).toBe("₹7.80");
    expect(p.warnings.join(" ")).toContain("differs from Tally's (₹7.80");
  });
});

describe("sales invoice: no guessing", () => {
  it("wrong item, godown, unit and sales ledger names give candidates", async () => {
    const p = await prepare({
      salesLedger: "Domestic Sales",
      items: [
        { item: "peanut chikki", quantity: 5, godown: "Main Location" },
        { item: "MASALA PEANUT 200 g", quantity: 5, godown: "Ahmedabad", unit: "KG" },
      ],
    });
    expect(p.status).toBe("invalid");
    const by = (f: string) => p.issues!.find((i) => i.field === f);
    expect(by("salesLedger")?.candidates).toContain("Domestic");
    expect(by("items[0].item")?.candidates).toContain("1030 PEANUT CHIKKI 10/-");
    expect(by("items[1].godown")?.candidates).toContain("Ahmedabad Depot");
    expect(by("items[1].unit")?.message).toContain("counted in UNIT");
  });

  it("an item with no rate in Tally, or one that tracks batches, is refused", async () => {
    const p = await prepare({
      items: [
        { item: "SUGAR", quantity: 5, godown: "Main Location" },
        { item: "CHIKKI GIFT BOX", quantity: 1, godown: "Main Location" },
      ],
    });
    expect(p.status).toBe("invalid");
    const text = JSON.stringify(p.issues);
    expect(text).toContain("SUGAR has no selling rate in Tally");
    expect(text).toContain("tracks batches");
  });

  it("a voucher type of the wrong kind is refused", async () => {
    const p = await prepare({ voucherType: "Receipt" });
    expect(p.status).toBe("invalid");
    expect(JSON.stringify(p.issues)).toContain("not a Sales type");
  });
});

describe("posting invoices", () => {
  it("posts the invoice and reads back every item, tax and the total", async () => {
    const p = await prepare({ roundOffLedger: "Round Off" });
    const r = await post(p);
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect(r.data).toMatchObject({
      status: "posted",
      verified: true,
      voucherType: "Sales",
      total: "₹858.00",
    });
    const v = tally.imports.vouchers[0]!;
    expect(v.items.map((i) => [i.item, i.rate, i.amount, i.godown, i.ledger])).toEqual([
      ["1030 PEANUT CHIKKI 10/-", "7.80/UNIT", "390.00", "Main Location", "Domestic"],
      ["MASALA PEANUT 200 g", "40.00/UNIT", "400.00", "Ahmedabad Depot", "Domestic"],
    ]);
    expect(v.lines.map((l) => [l.ledger, l.amount])).toEqual([
      ["Shree Ram Traders", "-858.00"],
      ["CGST", "33.75"],
      ["SGST", "33.75"],
      ["Round Off", "0.50"],
    ]);
    const xml = tally.requests.find((x) => x.key.tallyRequest === "Import")!.body;
    expect(xml).toContain('OBJVIEW="Invoice Voucher View"');
    expect(xml).toContain("<BILLTYPE>New Ref</BILLTYPE>");
    // Posting again never duplicates.
    expect((await post(p)).data).toMatchObject({ alreadyPosted: true });
    expect(tally.imports.vouchers).toHaveLength(1);
    expect(history.verify()).toBeNull();
  });

  it("a read-back with a different rate is FAILED_VERIFY and never reposted", async () => {
    const p = await prepare();
    tally.failNextImport("tamperRate");
    const r = await post(p);
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("FAILED_VERIFY");
    expect(r.error?.message).toContain("item");
    expect((await post(p)).error?.code).toBe("FAILED_VERIFY");
    expect(tally.imports.vouchers).toHaveLength(1);
  });

  it("credit note (sales return): items and tax debited, party credited, On Account by default", async () => {
    const p = await prepare({
      voucherClass: "creditNote",
      voucherType: "Credit Note",
      items: [{ item: "1030 PEANUT CHIKKI 10/-", quantity: 10, godown: "Main Location" }],
    });
    expect(p.status, JSON.stringify(p.issues)).toBe("ready");
    expect(p.preview).toMatchObject({
      what: "Credit note (sales return)",
      total: "₹81.90",
      bill: "On Account",
    });
    const r = await post(p);
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    const v = tally.imports.vouchers[0]!;
    expect(v.items[0]).toMatchObject({ amount: "-78.00", deemedPositive: true });
    expect(v.lines.map((l) => [l.ledger, l.amount])).toEqual([
      ["Shree Ram Traders", "81.90"],
      ["CGST", "-1.95"],
      ["SGST", "-1.95"],
    ]);
  });

  it("sales order: posted with items and no bill reference", async () => {
    const p = await prepare({ voucherClass: "salesOrder", voucherType: "Sales Order" });
    expect(p.status, JSON.stringify(p.issues)).toBe("ready");
    expect(p.preview.bill).toBeUndefined();
    const r = await post(p);
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect(tally.imports.vouchers[0]!.type).toBe("Sales Order");
  });

  it("a sales type not on the agent's allow-list is blocked", async () => {
    await tally.close();
    tally = await startMockTally({ fixturesDirs: [DEFAULT_FIXTURES_DIR] });
    const service = new TallyService({
      tally: { ...DEFAULT_CONNECTION, port: tally.port, timeoutMs: 3000, readRetries: 0 },
      defaultCompany: COMPANY,
      educational: false,
    });
    handler = new RequestHandler(
      service,
      history,
      new Writer(
        service,
        await EntryStore.open(":memory:"),
        { ...ON, allowedVoucherTypes: ["GST Sales - Local"] },
        new Poster(service.transport),
      ),
      (await testChannel(ON)).channel,
    );
    expect((await prepare()).status).toBe("blocked");
    expect((await prepare({ voucherType: "GST Sales - Local" })).status).toBe("ready");
  });
});
