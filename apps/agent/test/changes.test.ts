/**
 * Phase 3: changes to what is already in Tally (safety rule 4). Alter, cancel and delete a voucher
 * and change a party's GST details: always at least Approval, delete only by the Super Admin, the
 * record re-read before writing (ALTERID), the before image kept, and every change read back.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FIXTURES_DIR, startMockTally, type MockTally } from "@tally-bridge/mock-tally";
import { DEFAULT_CONNECTION } from "@tally-bridge/tally-client";
import { DEFAULT_WRITE_POLICY, type WritePolicy } from "@tally-bridge/core";
import { Poster } from "@tally-bridge/poster";
import type {
  AccountingVoucherProposal,
  AuthLevel,
  PolicyDraft,
  Proposal,
  Request,
  Response,
} from "@tally-bridge/protocol";
import { gstinCheckChar, policyChangeProblems } from "@tally-bridge/core";
import { EntryStore, History, RequestHandler, TallyService, Writer } from "../src";
import type { SecurityStore } from "../src/security";
import { AppDevice, testChannel } from "./helpers";

const COMPANY = "Charliee TEST (Synthetic)";
const OWNER = "usr_owner001";
const ADMIN = "usr_admin001";
const ADMIN2 = "usr_admin002";
const ACCOUNTANT = "usr_accts001";
const LOCAL: WritePolicy = {
  ...DEFAULT_WRITE_POLICY,
  writeEnabled: true,
  writeAllowedCompanies: [COMPANY],
  allowedVoucherTypes: ["Receipt"],
};

let clock = Date.parse("2026-12-05T10:00:00.000Z");
const now = () => clock;
let n = 0;
let tally: MockTally;
let handler: RequestHandler;
let security: SecurityStore;
let history: History;
let agentKey: string;
let notices: { event: string; userIds: string[] }[] = [];

const send = (
  operation: Request["operation"],
  userId: string,
  via: "app" | "claude" = "app",
): Promise<Response> =>
  handler.handle({
    type: "request",
    id: `req_${String(++n).padStart(8, "0")}`,
    sentAt: new Date(clock).toISOString(),
    actor: { userId, via, source: "test" },
    operation,
  });

const device = (userId: string) => new AppDevice(userId, send, agentKey, now);

beforeEach(async () => {
  clock = Date.parse("2026-12-05T10:00:00.000Z");
  notices = [];
  tally = await startMockTally({ fixturesDirs: [DEFAULT_FIXTURES_DIR] });
  const service = new TallyService({
    tally: { ...DEFAULT_CONNECTION, port: tally.port, timeoutMs: 3000, readRetries: 0 },
    defaultCompany: COMPANY,
    educational: false,
  });
  const t = await testChannel(LOCAL, now);
  security = t.security;
  agentKey = t.keys.publicKeyB64;
  history = await History.open(":memory:");
  const writer = new Writer(
    service,
    await EntryStore.open(":memory:"),
    LOCAL,
    new Poster(service.transport),
    t.policy,
    (event, userIds) => notices.push({ event, userIds }),
  );
  t.channel.attach({ desk: writer, history });
  handler = new RequestHandler(service, history, writer, t.channel);
});
afterEach(async () => {
  await tally.close();
});

/** Owner (Super Admin), two Admins and an accountant, all paired with authenticators. */
async function people(level: AuthLevel, extra: Partial<PolicyDraft> = {}) {
  const owner = await device(OWNER).ready(security, "local");
  const admin = await device(ADMIN).ready(security, "invite");
  const admin2 = await device(ADMIN2).ready(security, "invite");
  const accountant = await device(ACCOUNTANT).ready(security, "invite");
  const { version: _v, updatedAt: _u, updatedBy: _b, ...draft } = security.policy()!;
  security.savePolicy(
    {
      ...draft,
      admins: [ADMIN, ADMIN2],
      operations: {
        ...draft.operations,
        "create:receipt": { level, directCapPaise: null },
        "create:party": { level: "direct", directCapPaise: null },
      },
      ...extra,
    },
    OWNER,
  );
  clock += 30_000;
  return { owner, admin, admin2, accountant };
}

const DATE = "2026-06-15";
const receipt = (amount: string): AccountingVoucherProposal => ({
  kind: "accountingVoucher",
  voucherClass: "receipt",
  voucherType: "Receipt",
  date: DATE,
  entries: [
    { ledger: "HDFC Bank", side: "Dr", amount },
    { ledger: "Shree Ram Traders", side: "Cr", amount },
  ],
});
const gstin = (first14: string) => first14 + gstinCheckChar(first14);

interface Prepared {
  status: string;
  level?: string;
  previewId: string;
  previewHash: string;
  preview: Record<string, unknown>;
  issues?: { field: string; message: string; candidates?: string[] }[];
  summary: string;
}

async function prepare(proposal: Proposal, userId = ACCOUNTANT): Promise<Prepared> {
  const r = await send(
    { op: "prepare", params: { requestId: `req_p${++n}xxxxx`, requestedBy: userId, proposal } },
    userId,
    "claude",
  );
  expect(r.ok, JSON.stringify(r.error)).toBe(true);
  return r.data as Prepared;
}
const post = (p: Prepared, userId = ACCOUNTANT) =>
  send(
    {
      op: "post",
      params: {
        requestId: `req_q${++n}xxxxx`,
        requestedBy: userId,
        previewId: p.previewId,
        previewHash: p.previewHash,
      },
    },
    userId,
    "claude",
  );

/** A receipt posted Direct, so there is something in (pretend) Tally to change. */
async function existingReceipt() {
  const p = await prepare(receipt("1,000"));
  const r = await post(p);
  expect(r.ok, JSON.stringify(r.error)).toBe(true);
  expect(tally.imports.vouchers).toHaveLength(1);
  return tally.imports.vouchers[0]!;
}
const voucherRef = { voucherType: "Receipt", voucherNumber: "1", date: DATE };

describe("cancel a voucher", () => {
  it("needs an Admin's approval, then cancels it, reads it back and keeps the before image", async () => {
    const { admin } = await people("direct");
    const v = await existingReceipt();
    const p = await prepare({ kind: "cancelVoucher", voucher: voucherRef, reason: "Entered twice" });
    expect(p).toMatchObject({ status: "ready", level: "approval" });
    expect(p.preview).toMatchObject({
      what: "Cancel a voucher",
      voucher: `Receipt no. 1 of ${DATE}`,
      nowInTally: { party: "Shree Ram Traders", total: "₹1,000.00" },
    });
    notices = [];
    const sent = await post(p);
    expect(sent.data).toMatchObject({ status: "pending_approval", level: "approval" });
    expect(notices).toEqual([{ event: "approvalPending", userIds: [OWNER, ADMIN, ADMIN2] }]);
    expect(v.cancelled).toBe(false);

    const ok = await admin.call({
      call: "approvals.decide",
      previewId: p.previewId,
      requestHash: p.previewHash,
      code: admin.code(),
    });
    expect(ok.ok, JSON.stringify(ok.error)).toBe(true);
    expect(ok.data).toMatchObject({ status: "posted", verified: true, action: "cancel" });
    expect(v.cancelled).toBe(true);
    expect(v.narration).toContain("Entered twice");

    const audit = history.list({ limit: 50 }).find((e) => e.op === "secure:approvals.decide")!;
    expect(audit.detail).toMatchObject({
      outcome: "POSTED_VERIFIED",
      before: { voucherNumber: "1", totalPaise: 100_000, cancelled: false },
    });
    expect(String(audit.detail.xml)).toContain('ACTION="Cancel"');
    expect(String(audit.detail.xml)).toContain(`REMOTEID="${v.guid}"`);
  });

  it("is refused if the voucher was changed in Tally after the request (ALTERID)", async () => {
    const { admin } = await people("direct");
    const v = await existingReceipt();
    const p = await prepare({ kind: "cancelVoucher", voucher: voucherRef, reason: "Wrong party" });
    await post(p);
    v.alterId += 1; // someone edits the voucher in Tally meanwhile
    const r = await admin.call({
      call: "approvals.decide",
      previewId: p.previewId,
      requestHash: p.previewHash,
      code: admin.code(),
    });
    expect(r).toMatchObject({ ok: false, error: { code: "RECORD_CHANGED" } });
    expect(r.error!.message).toContain("ALTERID");
    expect(v.cancelled).toBe(false);
  });

  it("names the vouchers there are when the number doesn't match", async () => {
    await people("direct");
    await existingReceipt();
    const p = await prepare({
      kind: "cancelVoucher",
      voucher: { ...voucherRef, voucherNumber: "7" },
      reason: "Entered twice",
    });
    expect(p.status).toBe("invalid");
    expect(p.issues![0]).toMatchObject({ field: "voucher.voucherNumber", candidates: ["1"] });
  });

  it("can't be lowered below Approval, even by the Super Admin", async () => {
    await people("direct");
    const { version: _v, updatedAt: _u, updatedBy: _b, ...draft } = security.policy()!;
    const problems = policyChangeProblems(
      security.policy()!,
      {
        ...draft,
        operations: { ...draft.operations, "cancel:voucher": { level: "direct", directCapPaise: null } },
      },
      OWNER,
    );
    expect(problems.join(" ")).toContain("cancel:voucher can't be set below Approval");
  });
});

describe("delete a voucher (D22)", () => {
  it("only the Super Admin can approve it", async () => {
    const { admin, owner } = await people("direct");
    await existingReceipt();
    const p = await prepare({ kind: "deleteVoucher", voucher: voucherRef, reason: "Test entry" });
    expect(p).toMatchObject({ status: "ready", level: "approval" });
    notices = [];
    await post(p);
    expect(notices).toEqual([{ event: "approvalPending", userIds: [OWNER] }]);
    const byAdmin = await admin.call({
      call: "approvals.decide",
      previewId: p.previewId,
      requestHash: p.previewHash,
      code: admin.code(),
    });
    expect(byAdmin).toMatchObject({ ok: false, error: { code: "NOT_ALLOWED" } });
    expect(byAdmin.error!.message).toContain("Only the Super Admin");
    expect(tally.imports.vouchers).toHaveLength(1);

    const byOwner = await owner.call({
      call: "approvals.decide",
      previewId: p.previewId,
      requestHash: p.previewHash,
      code: owner.code(),
    });
    expect(byOwner.ok, JSON.stringify(byOwner.error)).toBe(true);
    expect(byOwner.data).toMatchObject({ status: "posted", action: "delete" });
    expect(tally.imports.vouchers).toHaveLength(0);
    const audit = history.list({ limit: 50 }).find((e) => e.op === "secure:approvals.decide")!;
    expect(audit.detail).toMatchObject({ before: { voucherNumber: "1", totalPaise: 100_000 } });
  });

  it("the Super Admin can't approve their own delete request", async () => {
    await people("direct");
    await existingReceipt();
    const p = await prepare({ kind: "deleteVoucher", voucher: voucherRef, reason: "Test entry" }, OWNER);
    const r = await post(p, OWNER);
    expect(r).toMatchObject({ ok: false, error: { code: "POLICY_DENIED" } });
    expect(r.error!.message).toContain("nobody approves their own request");
    expect(tally.imports.vouchers).toHaveLength(1);
  });
});

describe("change a voucher", () => {
  it("replaces it with the corrected, re-checked voucher; same GUID and number", async () => {
    const { admin } = await people("direct");
    const v = await existingReceipt();
    const guid = v.guid;
    const p = await prepare({
      kind: "alterVoucher",
      voucher: voucherRef,
      replacement: receipt("1,200"),
      reason: "Amount was 1,200",
    });
    expect(p).toMatchObject({ status: "ready", level: "approval" });
    expect(p.preview).toMatchObject({
      what: "Change a voucher",
      nowInTally: { total: "₹1,000.00" },
      correctedTo: { total: "₹1,200.00" },
    });
    await post(p);
    const r = await admin.call({
      call: "approvals.decide",
      previewId: p.previewId,
      requestHash: p.previewHash,
      code: admin.code(),
    });
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect(r.data).toMatchObject({ status: "posted", verified: true, action: "alter", voucherNumber: "1" });
    expect(tally.imports.vouchers).toHaveLength(1);
    expect(v.guid).toBe(guid);
    expect(v.number).toBe("1");
    expect(v.lines.map((l) => l.amount).sort()).toEqual(["-1200.00", "1200.00"]);
  });

  it("refuses a corrected voucher of another type", async () => {
    await people("direct");
    await existingReceipt();
    const p = await prepare({
      kind: "alterVoucher",
      voucher: voucherRef,
      replacement: { ...receipt("1,000"), voucherClass: "payment", voucherType: "Payment" },
      reason: "Should be a payment",
    });
    expect(p.status).toBe("invalid");
  });
});

describe("change a party's GST details", () => {
  it("needs approval, writes a new GST entry and reads it back", async () => {
    const { admin } = await people("direct");
    const created = await prepare({
      kind: "party",
      name: "Sagar Foods",
      group: "Distributors",
      gstin: gstin("27ABCDE1234F1Z"),
    });
    expect((await post(created)).ok).toBe(true);
    const newGstin = gstin("24ABCDE1234F1Z");
    const p = await prepare({
      kind: "alterLedger",
      ledger: "Sagar Foods",
      changes: { gstin: newGstin },
      effectiveFrom: "2026-10-01",
      reason: "Moved to Gujarat",
    });
    expect(p).toMatchObject({ status: "ready", level: "approval" });
    expect(p.preview).toMatchObject({
      now: { gstin: gstin("27ABCDE1234F1Z"), state: "Maharashtra" },
      after: { gstin: newGstin, state: "Gujarat", gstRegistrationType: "Regular" },
    });
    await post(p);
    const r = await admin.call({
      call: "approvals.decide",
      previewId: p.previewId,
      requestHash: p.previewHash,
      code: admin.code(),
    });
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect(tally.imports.ledgers[0]).toMatchObject({ gstin: newGstin, state: "Gujarat" });
  });

  it("says so when nothing would change, and refuses ledgers that aren't parties", async () => {
    await people("direct");
    const same = await prepare({
      kind: "alterLedger",
      ledger: "Shree Ram Traders",
      changes: { state: "Gujarat" },
      reason: "Check",
    });
    expect(same.status).toBe("invalid");
    expect(same.summary).toContain("nothing would change");
    const bank = await prepare({
      kind: "alterLedger",
      ledger: "HDFC Bank",
      changes: { state: "Gujarat" },
      reason: "Check",
    });
    expect(bank.status).toBe("invalid");
    expect(bank.summary).toContain("isn't a party");
  });
});
