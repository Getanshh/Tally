/**
 * Phase 2 step 1, end to end inside the agent: prepare → post → read back, against the pretend
 * Tally (apps/mock-tally). Covers the safety rules: write switch and allow-lists (5), exact masters
 * (3), our own numbers (2), no duplicates on retry (6), read-back verification (7), history (9).
 */
import { testChannel } from "./helpers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FIXTURES_DIR, startMockTally, type MockTally } from "@tally-bridge/mock-tally";
import { DEFAULT_CONNECTION } from "@tally-bridge/tally-client";
import { DEFAULT_WRITE_POLICY, gstinCheckChar, type WritePolicy } from "@tally-bridge/core";
import { Poster } from "@tally-bridge/poster";
import type { Proposal, Request, Response } from "@tally-bridge/protocol";
import { EntryStore, History, RequestHandler, TallyService, Writer } from "../src";

const COMPANY = "Charliee TEST (Synthetic)";
const USER = "usr_member01";
const ON: WritePolicy = {
  ...DEFAULT_WRITE_POLICY,
  writeEnabled: true,
  writeAllowedCompanies: [COMPANY],
  allowedVoucherTypes: ["Receipt", "Payment", "Contra", "Journal"],
};

let tally: MockTally;
let handler: RequestHandler;
let history: History;
let entries: EntryStore;
let n = 0;

async function setup(policy: WritePolicy = ON) {
  tally = await startMockTally({ fixturesDirs: [DEFAULT_FIXTURES_DIR] });
  const service = new TallyService({
    tally: { ...DEFAULT_CONNECTION, port: tally.port, timeoutMs: 3000, readRetries: 0 },
    defaultCompany: COMPANY,
    educational: false,
  });
  history = await History.open(":memory:");
  entries = await EntryStore.open(":memory:");
  handler = new RequestHandler(
    service,
    history,
    new Writer(service, entries, policy, new Poster(service.transport)),
    (await testChannel(policy)).channel,
  );
}

const send = (operation: Request["operation"], userId = USER): Promise<Response> =>
  handler.handle({
    type: "request",
    id: `req_${String(++n).padStart(8, "0")}`,
    sentAt: new Date().toISOString(),
    actor: { userId, via: "claude", source: "test" },
    operation,
  });

const receipt = (amount: string | number = "1,00,000", over: Partial<Proposal> = {}): Proposal =>
  ({
    kind: "accountingVoucher",
    voucherClass: "receipt",
    voucherType: "Receipt",
    date: "2026-06-15",
    narration: "Cheque 4411",
    entries: [
      { ledger: "HDFC Bank", side: "Dr", amount },
      { ledger: "Shree Ram Traders", side: "Cr", amount, billRef: { type: "against", name: "INV-17" } },
    ],
    ...over,
  }) as Proposal;

const prepare = async (proposal: Proposal, userId = USER) => {
  const r = await send(
    { op: "prepare", params: { requestId: `req_p${++n}xxxxx`, requestedBy: userId, proposal } },
    userId,
  );
  expect(r.ok).toBe(true);
  return r.data as Record<string, unknown> & { status: string; previewId: string; previewHash: string };
};
const post = (previewId: string, previewHash: string, userId = USER) =>
  send(
    { op: "post", params: { requestId: `req_q${++n}xxxxx`, requestedBy: userId, previewId, previewHash } },
    userId,
  );

afterEach(async () => {
  await tally?.close();
});

describe("writing is off unless the agent's own settings allow it", () => {
  it("default policy: the preview is checked but blocked, nothing reaches Tally", async () => {
    await setup(DEFAULT_WRITE_POLICY);
    const p = await prepare(receipt());
    expect(p.status).toBe("blocked");
    expect(String(p.reason)).toContain("switched off");
    expect(tally.imports.vouchers).toHaveLength(0);
    expect(tally.requests.some((r) => r.key.tallyRequest === "Import")).toBe(false);
  });

  it("voucher types and companies not on the allow-lists are blocked", async () => {
    await setup({ ...ON, allowedVoucherTypes: ["Payment"] });
    expect((await prepare(receipt())).status).toBe("blocked");
    await tally.close();
    await setup({ ...ON, writeAllowedCompanies: ["Other TEST"] });
    expect((await prepare(receipt())).status).toBe("blocked");
  });

  it("entries above the Direct cap need an approval", async () => {
    await setup({ ...ON, directCapPaise: 5_000_000 });
    const p = await prepare(receipt());
    expect(p).toMatchObject({ status: "ready", level: "approval" });
    expect(String(p.summary)).toContain("Approval Centre");
  });
});

describe("prepare → post → verify", () => {
  beforeEach(async () => setup());

  it("posts exactly the preview, with our reference, and reads it back", async () => {
    const p = await prepare(receipt());
    expect(p.status).toBe("ready");
    expect(p.preview).toMatchObject({
      voucherType: "Receipt",
      total: "₹1,00,000.00",
      party: "Shree Ram Traders",
    });
    expect(tally.imports.vouchers).toHaveLength(0); // preview only

    const r = await post(p.previewId, p.previewHash);
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect(r.data).toMatchObject({
      status: "posted",
      verified: true,
      voucherNumber: "1",
      voucherType: "Receipt",
    });
    expect(tally.imports.vouchers).toHaveLength(1);
    const stored = tally.imports.vouchers[0]!;
    expect(stored.reference).toMatch(/^TB-[0-9A-Z]{10}$/);
    expect(stored.lines.map((l) => [l.ledger, l.amount])).toEqual([
      ["HDFC Bank", "-100000.00"],
      ["Shree Ram Traders", "100000.00"],
    ]);
    const xml = tally.requests.find((x) => x.key.tallyRequest === "Import")!.body;
    expect(xml).toContain("<SVCURRENTCOMPANY>Charliee TEST (Synthetic)</SVCURRENTCOMPANY>");
    expect(xml).toContain("<BILLTYPE>Agst Ref</BILLTYPE>");

    // History has the preview and the post with the XML, Tally's answer and the verification.
    const h = history.list({ limit: 10 });
    const postEntry = h.find((e) => e.op === "post")!;
    expect(postEntry.detail).toMatchObject({ outcome: "POSTED_VERIFIED", verify: { ok: true } });
    expect(String(postEntry.detail.xml)).toContain("<TALLYREQUEST>Import</TALLYREQUEST>");
    expect(String(postEntry.detail.tallyResponse)).toContain("<CREATED>1</CREATED>");
    expect(history.verify()).toBeNull();
  });

  it("posting the same preview twice never duplicates", async () => {
    const p = await prepare(receipt());
    await post(p.previewId, p.previewHash);
    const again = await post(p.previewId, p.previewHash);
    expect(again.ok).toBe(true);
    expect(again.data).toMatchObject({ alreadyPosted: true });
    expect(tally.imports.vouchers).toHaveLength(1);
  });

  it("only the person who prepared it can post it, and only the preview they saw", async () => {
    const p = await prepare(receipt());
    expect((await post(p.previewId, p.previewHash, "usr_someone9")).error?.code).toBe("NOT_ALLOWED");
    expect((await post(p.previewId, "f".repeat(64))).error?.code).toBe("BAD_REQUEST");
    expect((await post("pv_doesnotexist", p.previewHash)).error?.code).toBe("BAD_REQUEST");
    expect(tally.imports.vouchers).toHaveLength(0);
  });

  it("no exact master → no preview, but candidates", async () => {
    const p = await prepare(
      receipt(10, {
        entries: [
          { ledger: "HDFC Bank", side: "Dr", amount: 10 },
          { ledger: "shree ram", side: "Cr", amount: 10 },
        ],
      } as Partial<Proposal>),
    );
    expect(p.status).toBe("invalid");
    expect(JSON.stringify(p.issues)).toContain("Shree Ram Traders");
    expect(p.previewId).toBeUndefined();
  });

  it("a timed-out post is 'unknown'; asking again finds it in Tally instead of posting twice", async () => {
    const p = await prepare(receipt());
    tally.failNextImport("applyThenDrop");
    const first = await post(p.previewId, p.previewHash);
    expect(first.error?.code).toBe("OUTCOME_UNKNOWN");
    expect(tally.imports.vouchers).toHaveLength(1); // Tally did take it

    const status = await send({ op: "read", params: { query: "entryStatus", previewId: p.previewId } });
    expect(status.data).toMatchObject({ status: "unknown" });

    const second = await post(p.previewId, p.previewHash);
    expect(second.ok).toBe(true);
    expect(second.data).toMatchObject({ status: "posted", verified: true });
    expect(tally.imports.vouchers).toHaveLength(1); // still one
    expect(history.list({ limit: 1 })[0]!.detail.outcome).toBe("FOUND_EXISTING_VERIFIED");
  });

  it("Tally refusing the entry: nothing posted, can be tried again", async () => {
    const p = await prepare(receipt());
    tally.failNextImport("lineError");
    const r = await post(p.previewId, p.previewHash);
    expect(r.error?.code).toBe("TALLY_ERROR");
    expect(tally.imports.vouchers).toHaveLength(0);
    expect((await post(p.previewId, p.previewHash)).ok).toBe(true);
  });

  it("a read-back that differs is FAILED_VERIFY, loud, and never reposted", async () => {
    const p = await prepare(receipt());
    tally.failNextImport("tamperAmount");
    const r = await post(p.previewId, p.previewHash);
    expect(r.error?.code).toBe("FAILED_VERIFY");
    expect(r.error?.message).toContain("A person must check it in Tally");
    const again = await post(p.previewId, p.previewHash);
    expect(again.error?.code).toBe("FAILED_VERIFY");
    expect(tally.imports.vouchers).toHaveLength(1);
  });

  it("payments, contras and journals", async () => {
    for (const proposal of [
      {
        kind: "accountingVoucher",
        voucherClass: "payment",
        voucherType: "Payment",
        date: "2026-06-15",
        entries: [
          { ledger: "Office Expenses", side: "Dr", amount: "2,500" },
          { ledger: "Cash", side: "Cr", amount: "2,500" },
        ],
      },
      {
        kind: "accountingVoucher",
        voucherClass: "contra",
        voucherType: "Contra",
        date: "2026-06-15",
        entries: [
          { ledger: "HDFC Bank", side: "Dr", amount: 5000 },
          { ledger: "Cash", side: "Cr", amount: 5000 },
        ],
      },
      {
        kind: "accountingVoucher",
        voucherClass: "journal",
        voucherType: "Journal",
        date: "2026-06-15",
        entries: [
          { ledger: "Office Expenses", side: "Dr", amount: 100 },
          { ledger: "Ram Traders", side: "Cr", amount: 100 },
        ],
      },
    ] as Proposal[]) {
      const p = await prepare(proposal);
      expect(p.status, JSON.stringify(p)).toBe("ready");
      expect((await post(p.previewId, p.previewHash)).ok).toBe(true);
    }
    expect(tally.imports.vouchers.map((v) => v.type)).toEqual(["Payment", "Contra", "Journal"]);
  });
});

describe("new parties (D24)", () => {
  beforeEach(async () => setup());
  const gstin = (s: string) => s + gstinCheckChar(s);

  it("creates a party and checks it in Tally", async () => {
    const p = await prepare({
      kind: "party",
      name: "Sagar Foods",
      group: "Distributors",
      gstin: gstin("27ABCDE1234F1Z"),
      address: ["12 Market Road", "Pune"],
      pincode: "411001",
    });
    expect(p.status).toBe("ready");
    expect(p.preview).toMatchObject({ state: "Maharashtra", gstRegistrationType: "Regular" });
    const r = await post(p.previewId, p.previewHash);
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect(tally.imports.ledgers).toEqual([
      {
        name: "Sagar Foods",
        parent: "Distributors",
        state: "Maharashtra",
        gstin: gstin("27ABCDE1234F1Z"),
        registrationType: "Regular",
        alterId: expect.any(Number),
      },
    ]);
    // Now it exists: a second identical party is refused with the existing one as a candidate.
    const dup = await prepare({
      kind: "party",
      name: "Sagar Foods Pvt Ltd",
      group: "Distributors",
      state: "Gujarat",
    });
    expect(dup.status).toBe("invalid");
    expect(JSON.stringify(dup.issues)).toContain("Sagar Foods");
  });

  it("refuses a party that looks like an existing one", async () => {
    const p = await prepare({
      kind: "party",
      name: "Shree Ram Traders.",
      group: "Sundry Debtors",
      state: "Gujarat",
    });
    expect(p.status).toBe("invalid");
  });
});
