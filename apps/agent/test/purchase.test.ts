/**
 * Phase 2 step 4, end to end inside the agent: purchase orders, purchase invoices against a PO
 * (D7) and debit notes, against the pretend Tally.
 * - PO rate = the item's standard cost in Tally (W18).
 * - Purchase invoice: rate from the PO, quantity at most what is still pending on it, supplier's
 *   invoice number in Tally's Reference and never entered twice; our reference in the narration.
 * - Debit note: rate from the purchase invoice, against its bill.
 */
import { testChannel } from "./helpers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FIXTURES_DIR, startMockTally, type MockTally } from "@tally-bridge/mock-tally";
import { DEFAULT_CONNECTION } from "@tally-bridge/tally-client";
import { DEFAULT_WRITE_POLICY, type WritePolicy } from "@tally-bridge/core";
import { Poster } from "@tally-bridge/poster";
import type { PurchaseVoucherProposal, Request, Response } from "@tally-bridge/protocol";
import { EntryStore, History, RequestHandler, TallyService, Writer } from "../src";

const COMPANY = "Charliee TEST (Synthetic)";
const USER = "usr_member01";
const ON: WritePolicy = {
  ...DEFAULT_WRITE_POLICY,
  writeEnabled: true,
  writeAllowedCompanies: [COMPANY],
  allowedVoucherTypes: ["Purchase Order", "Purchase", "Debit Note"],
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

const BASE: PurchaseVoucherProposal = {
  kind: "purchaseVoucher",
  voucherClass: "purchaseOrder",
  voucherType: "Purchase Order",
  date: "2026-06-10",
  party: "Sample Sugar Supplier",
  purchaseLedger: "Purchase - Raw Material",
  items: [{ item: "SUGAR", quantity: 100, godown: "Main Location" }],
};

const prepare = async (over: Partial<PurchaseVoucherProposal> = {}) => {
  const proposal: PurchaseVoucherProposal = { ...BASE, ...over };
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
const posted = async (over: Partial<PurchaseVoucherProposal> = {}) => {
  const p = await prepare(over);
  expect(p.status, JSON.stringify(p.issues)).toBe("ready");
  const r = await post(p);
  expect(r.ok, JSON.stringify(r.error)).toBe(true);
  expect(r.data).toMatchObject({ status: "posted", verified: true });
  return p;
};

const INVOICE: Partial<PurchaseVoucherProposal> = {
  voucherClass: "purchase",
  voucherType: "Purchase",
  date: "2026-06-20",
  purchaseOrder: { voucherNumber: "1", date: "2026-06-10" },
  supplierInvoice: { number: "SS/101", date: "2026-06-18" },
  items: [{ item: "SUGAR", quantity: 60, godown: "Main Location" }],
};

describe("purchase order", () => {
  it("prices from the item's standard cost on the date and posts with items debited", async () => {
    const p = await prepare();
    expect(p.status, JSON.stringify(p.issues)).toBe("ready");
    expect(p.preview).toMatchObject({
      what: "Purchase order",
      party: "Sample Sugar Supplier",
      purchaseLedger: "Purchase - Raw Material",
      gst: "CGST + SGST (Gujarat)",
      taxable: "₹4,200.00",
      total: "₹4,410.00",
    });
    expect(p.preview.bill).toBeUndefined();
    expect(p.preview.items[0]).toMatchObject({
      rate: "₹42.00",
      rateFrom: expect.stringContaining("standard cost"),
    });
    const r = await post(p);
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    const v = tally.imports.vouchers[0]!;
    expect(v.type).toBe("Purchase Order");
    expect(v.reference).toBe(p.preview.reference);
    expect(v.items.map((i) => [i.item, i.amount, i.deemedPositive])).toEqual([["SUGAR", "-4200.00", true]]);
    expect(v.lines.map((l) => [l.ledger, l.amount])).toEqual([
      ["Sample Sugar Supplier", "4410.00"],
      ["CGST", "-105.00"],
      ["SGST", "-105.00"],
    ]);
  });

  it("out of state: IGST; an item with no cost in Tally is refused", async () => {
    const p = await prepare({
      party: "Sample Packaging Supplier",
      items: [{ item: "MASALA PEANUT 200 g", quantity: 10, godown: "Main Location" }],
    });
    expect(p.status, JSON.stringify(p.issues)).toBe("ready");
    expect(p.preview).toMatchObject({ gst: "IGST (Maharashtra ≠ Gujarat)", total: "₹336.00" });
    const bad = await prepare({
      items: [{ item: "1030 PEANUT CHIKKI 10/-", quantity: 10, godown: "Main Location" }],
    });
    expect(bad.status).toBe("invalid");
    expect(JSON.stringify(bad.issues)).toContain("no standard cost");
  });

  it("a sales ledger or a customer can't be used; PO-only fields are refused", async () => {
    const p = await prepare({
      purchaseLedger: "Domestic",
      supplierInvoice: { number: "X1", date: "2026-06-09" },
    });
    expect(p.status).toBe("invalid");
    const fields = p.issues!.map((i) => i.field);
    expect(fields).toContain("purchaseLedger");
    expect(fields).toContain("supplierInvoice");
    expect(p.issues!.find((i) => i.field === "purchaseLedger")!.candidates).toEqual([
      "Purchase - Raw Material",
    ]);
  });
});

describe("purchase invoice against a purchase order (D7)", () => {
  it("rate from the PO, supplier's invoice in Reference, our reference in the narration, order linked", async () => {
    await posted();
    const p = await prepare(INVOICE);
    expect(p.status, JSON.stringify(p.issues)).toBe("ready");
    expect(p.preview).toMatchObject({
      what: "Purchase invoice",
      supplierInvoice: "SS/101 of 2026-06-18",
      againstPurchaseOrder: "1 of 2026-06-10",
      taxable: "₹2,520.00",
      total: "₹2,646.00",
      bill: "New Ref SS/101",
    });
    expect(p.preview.items[0]).toMatchObject({ rate: "₹42.00", rateFrom: "purchase order 1 of 2026-06-10" });
    const r = await post(p);
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect(r.data).toMatchObject({ status: "posted", verified: true });
    const v = tally.imports.vouchers[1]!;
    expect(v.reference).toBe("SS/101");
    expect(v.referenceDate).toBe("20260618");
    expect(v.narration).toBe(`[${String(p.preview.reference)}]`);
    expect(v.items[0]).toMatchObject({ orderNo: "1", amount: "-2520.00" });
    const xml = tally.requests.filter((x) => x.key.tallyRequest === "Import")[1]!.body;
    expect(xml).toContain("<BASICPURCHASEORDERNO>1</BASICPURCHASEORDERNO>");
    expect(xml).toContain("<BILLTYPE>New Ref</BILLTYPE>");
    // Found again by the narration: posting twice never duplicates.
    expect((await post(p)).data).toMatchObject({ alreadyPosted: true });
    expect(tally.imports.vouchers).toHaveLength(2);
    expect(history.verify()).toBeNull();
  });

  it("only the pending quantity can be invoiced; the same supplier invoice is never entered twice", async () => {
    await posted();
    await posted(INVOICE);
    const more = await prepare({
      ...INVOICE,
      supplierInvoice: { number: "SS/102", date: "2026-06-21" },
      date: "2026-06-22",
      items: [{ item: "SUGAR", quantity: 50, godown: "Main Location" }],
    });
    expect(more.status).toBe("invalid");
    expect(JSON.stringify(more.issues)).toContain("only 40 KGS left on purchase order 1");
    const again = await prepare({ ...INVOICE, date: "2026-06-22" });
    expect(again.status).toBe("invalid");
    expect(JSON.stringify(again.issues)).toContain(
      "Supplier invoice SS/101 from Sample Sugar Supplier is already in Tally",
    );
    const rest = await prepare({
      ...INVOICE,
      supplierInvoice: { number: "SS/102", date: "2026-06-21" },
      date: "2026-06-22",
      items: [{ item: "SUGAR", quantity: 40, godown: "Main Location" }],
    });
    expect(rest.status, JSON.stringify(rest.issues)).toBe("ready");
  });

  it("needs a PO that exists, is for this supplier and has the item; Claude's rate is only compared", async () => {
    const none = await prepare({ ...INVOICE, purchaseOrder: undefined });
    expect(none.status).toBe("invalid");
    expect(none.issues!.map((i) => i.field)).toContain("purchaseOrder");
    const missing = await prepare(INVOICE);
    expect(JSON.stringify(missing.issues)).toContain("There is no purchase order number 1 dated 2026-06-10");
    await posted();
    const other = await prepare({ ...INVOICE, party: "Sample Packaging Supplier" });
    expect(JSON.stringify(other.issues)).toContain(
      "is for Sample Sugar Supplier, not Sample Packaging Supplier",
    );
    const item = await prepare({
      ...INVOICE,
      items: [{ item: "MASALA PEANUT 200 g", quantity: 1, godown: "Main Location" }],
    });
    expect(JSON.stringify(item.issues)).toContain("MASALA PEANUT 200 g isn't on purchase order 1");
    const rate = await prepare({
      ...INVOICE,
      items: [{ item: "SUGAR", quantity: 60, godown: "Main Location", rate: 45 }],
    });
    expect(rate.status).toBe("ready");
    expect(rate.warnings.join(" ")).toContain("Tally's rate is used");
    expect(rate.preview.items[0].rate).toBe("₹42.00");
  });
});

describe("debit note (purchase return)", () => {
  it("rate from the purchase invoice, items credited, against the supplier's bill", async () => {
    await posted();
    await posted(INVOICE);
    const p = await prepare({
      voucherClass: "debitNote",
      voucherType: "Debit Note",
      date: "2026-06-25",
      purchaseInvoice: { voucherNumber: "1", date: "2026-06-20" },
      items: [{ item: "SUGAR", quantity: 10, godown: "Main Location" }],
    });
    expect(p.status, JSON.stringify(p.issues)).toBe("ready");
    expect(p.preview).toMatchObject({
      what: "Debit note (purchase return)",
      againstPurchaseInvoice: "1 of 2026-06-20",
      total: "₹441.00",
      bill: "Against SS/101",
    });
    const r = await post(p);
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    const v = tally.imports.vouchers[2]!;
    expect(v.type).toBe("Debit Note");
    expect(v.items[0]).toMatchObject({ amount: "420.00", deemedPositive: false });
    expect(v.lines[0]).toMatchObject({ ledger: "Sample Sugar Supplier", amount: "-441.00" });
    const tooMany = await prepare({
      voucherClass: "debitNote",
      voucherType: "Debit Note",
      date: "2026-06-25",
      purchaseInvoice: { voucherNumber: "1", date: "2026-06-20" },
      items: [{ item: "SUGAR", quantity: 61, godown: "Main Location" }],
    });
    expect(JSON.stringify(tooMany.issues)).toContain("only 60 KGS left on purchase invoice 1");
  });
});

describe("reading purchase orders", () => {
  it("lists POs and shows what is still pending on one", async () => {
    await posted();
    await posted(INVOICE);
    const list = await send({
      op: "read",
      params: { query: "purchaseOrders", from: "2026-06-01", to: "2026-06-30", limit: 50 },
    });
    expect(list.ok, JSON.stringify(list.error)).toBe(true);
    expect(list.data).toMatchObject({
      total: 1,
      purchaseOrders: [{ number: "1", party: "Sample Sugar Supplier" }],
    });
    const one = await send({
      op: "read",
      params: { query: "purchaseOrder", voucherNumber: "1", date: "2026-06-10" },
    });
    expect(one.ok, JSON.stringify(one.error)).toBe(true);
    expect(one.data).toMatchObject({
      found: true,
      purchaseOrder: {
        lines: [{ item: "SUGAR", ordered: "100", invoiced: "60", pending: "40", rate: "₹42.00" }],
      },
    });
    expect(String((one.data as { summary: string }).summary)).toContain("1 of 1 item(s) still pending");
  });
});
