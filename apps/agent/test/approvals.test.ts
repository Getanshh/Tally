/**
 * Phase 3: the Approval Centre inside the agent. Entries at level Confirm or Approval go to a
 * pending request when the user says yes in Claude; nothing reaches Tally until the right people
 * have entered their authenticator codes in the TallyBridge app (sealed channel). Then the entry is
 * re-checked, posted and read back exactly like a Direct one.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FIXTURES_DIR, startMockTally, type MockTally } from "@tally-bridge/mock-tally";
import { DEFAULT_CONNECTION } from "@tally-bridge/tally-client";
import { DEFAULT_WRITE_POLICY, type WritePolicy } from "@tally-bridge/core";
import { Poster } from "@tally-bridge/poster";
import type { AuthLevel, PolicyDraft, Proposal, Request, Response } from "@tally-bridge/protocol";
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
      operations: { ...draft.operations, "create:receipt": { level, directCapPaise: null } },
      ...extra,
    },
    OWNER,
  );
  clock += 30_000;
  return { owner, admin, admin2, accountant };
}

const receipt: Proposal = {
  kind: "accountingVoucher",
  voucherClass: "receipt",
  voucherType: "Receipt",
  date: "2026-06-15",
  entries: [
    { ledger: "HDFC Bank", side: "Dr", amount: "1,000" },
    { ledger: "Shree Ram Traders", side: "Cr", amount: "1,000" },
  ],
};

/** Prepare in Claude and say "yes": returns what post_entry answered. */
async function ask(userId = ACCOUNTANT) {
  const p = await send(
    { op: "prepare", params: { requestId: `req_p${++n}xxxxx`, requestedBy: userId, proposal: receipt } },
    userId,
    "claude",
  );
  const d = p.data as { previewId: string; previewHash: string; level: string; status: string };
  const r = await send(
    {
      op: "post",
      params: {
        requestId: `req_q${++n}xxxxx`,
        requestedBy: userId,
        previewId: d.previewId,
        previewHash: d.previewHash,
      },
    },
    userId,
    "claude",
  );
  return { prepared: d, posted: r };
}

const status = async (previewId: string, userId = ACCOUNTANT) =>
  (
    (await send({ op: "read", params: { query: "entryStatus", previewId } }, userId, "claude")).data as {
      status: string;
    }
  ).status;

describe("level Approval", () => {
  it("waits for an Admin's code; nobody approves their own; then it is posted and verified", async () => {
    const { admin, accountant } = await people("approval");
    const { prepared, posted } = await ask();
    expect(prepared).toMatchObject({ status: "ready", level: "approval" });
    expect(posted.ok, JSON.stringify(posted.error)).toBe(true);
    expect(posted.data).toMatchObject({ status: "pending_approval", level: "approval" });
    expect(String((posted.data as { summary: string }).summary)).toContain("Nothing is in Tally yet");
    expect(tally.imports.vouchers).toHaveLength(0);
    expect(await status(prepared.previewId)).toBe("pending");
    // Who should look: the Super Admin and the Admins, never the requester.
    expect(notices).toEqual([{ event: "approvalPending", userIds: [OWNER, ADMIN, ADMIN2] }]);

    // Saying yes again in Claude doesn't post it.
    const again = await send(
      {
        op: "post",
        params: {
          requestId: `req_q${++n}xxxxx`,
          requestedBy: ACCOUNTANT,
          previewId: prepared.previewId,
          previewHash: prepared.previewHash,
        },
      },
      ACCOUNTANT,
      "claude",
    );
    expect(again.data).toMatchObject({ status: "pending_approval" });
    expect(tally.imports.vouchers).toHaveLength(0);

    // The requester sees it under "mine" but can't decide it.
    const mine = await accountant.call({ call: "approvals.list", filter: "mine", limit: 50 });
    expect((mine.data!.requests as unknown[]).length).toBe(1);
    const own = await accountant.call({
      call: "approvals.decide",
      previewId: prepared.previewId,
      requestHash: prepared.previewHash,
      code: accountant.code(),
    });
    expect(own).toMatchObject({ ok: false, error: { code: "NOT_ALLOWED" } });
    expect(own.error!.message).toContain("Nobody approves their own request");

    // The Admin sees the exact entry, and a wrong code changes nothing.
    const list = await admin.call({ call: "approvals.list", filter: "toDecide", limit: 50 });
    const req = (
      list.data!.requests as { previewId: string; requestHash: string; preview: { total: string } }[]
    )[0]!;
    expect(req).toMatchObject({
      previewId: prepared.previewId,
      requestHash: prepared.previewHash,
      canDecide: true,
    });
    expect(req.preview.total).toBe("₹1,000.00");
    const wrong = await admin.call({
      call: "approvals.decide",
      previewId: req.previewId,
      requestHash: req.requestHash,
      code: admin.code() === "000000" ? "111111" : "000000",
    });
    expect(wrong).toMatchObject({ ok: false, error: { code: "CODE_INVALID" } });
    expect(tally.imports.vouchers).toHaveLength(0);

    // Bound to the exact request.
    const stale = await admin.call({
      call: "approvals.decide",
      previewId: req.previewId,
      requestHash: "f".repeat(64),
      code: admin.code(),
    });
    expect(stale).toMatchObject({ ok: false, error: { code: "STALE" } });

    clock += 30_000;
    const ok = await admin.call({
      call: "approvals.decide",
      previewId: req.previewId,
      requestHash: req.requestHash,
      code: admin.code(),
    });
    expect(ok.ok, JSON.stringify(ok.error)).toBe(true);
    expect(ok.data).toMatchObject({ status: "posted", verified: true, voucherType: "Receipt" });
    expect(tally.imports.vouchers).toHaveLength(1);
    expect(await status(prepared.previewId)).toBe("posted");
    expect(notices.at(-1)).toEqual({ event: "approvalDecided", userIds: [ACCOUNTANT] });

    // The history keeps who approved and that the code was checked, never the code.
    const h = history.list({ limit: 50 });
    const decided = h.find((e) => e.op === "secure:approvals.decide" && e.status === "ok")!;
    expect(decided.detail).toMatchObject({
      approvedBy: ADMIN,
      codeChecked: true,
      outcome: "POSTED_VERIFIED",
    });
    expect(history.verify()).toBeNull();
  });

  it("a rejected request is never posted", async () => {
    const { admin } = await people("approval");
    const { prepared } = await ask();
    const r = await admin.call({
      call: "approvals.reject",
      previewId: prepared.previewId,
      requestHash: prepared.previewHash,
      reason: "Wrong bank",
    });
    expect(r.ok).toBe(true);
    expect(await status(prepared.previewId)).toBe("rejected");
    const late = await admin.call({
      call: "approvals.decide",
      previewId: prepared.previewId,
      requestHash: prepared.previewHash,
      code: admin.code(),
    });
    expect(late.ok).toBe(false);
    expect(tally.imports.vouchers).toHaveLength(0);
  });

  it("above the threshold two different people must approve", async () => {
    const { admin, owner } = await people("approval", { secondApprovalThresholdPaise: 50_000 });
    const { prepared } = await ask();
    const first = await admin.call({
      call: "approvals.decide",
      previewId: prepared.previewId,
      requestHash: prepared.previewHash,
      code: admin.code(),
    });
    expect(first.data).toMatchObject({ status: "pending_approval", approved: 1, needed: 2 });
    expect(tally.imports.vouchers).toHaveLength(0);
    clock += 30_000;
    const twice = await admin.call({
      call: "approvals.decide",
      previewId: prepared.previewId,
      requestHash: prepared.previewHash,
      code: admin.code(),
    });
    expect(twice.error?.message).toContain("someone else");
    const second = await owner.call({
      call: "approvals.decide",
      previewId: prepared.previewId,
      requestHash: prepared.previewHash,
      code: owner.code(),
    });
    expect(second.data).toMatchObject({ status: "posted", verified: true });
    expect(tally.imports.vouchers).toHaveLength(1);
  });

  it("if permissions get stricter before the approval, the approval doesn't post it", async () => {
    const { admin } = await people("approval");
    const { prepared } = await ask();
    const { version: _v, updatedAt: _u, updatedBy: _b, ...draft } = security.policy()!;
    security.savePolicy(
      {
        ...draft,
        operations: { ...draft.operations, "create:receipt": { level: "off", directCapPaise: null } },
      },
      OWNER,
    );
    const r = await admin.call({
      call: "approvals.decide",
      previewId: prepared.previewId,
      requestHash: prepared.previewHash,
      code: admin.code(),
    });
    expect(r.ok).toBe(false);
    expect(tally.imports.vouchers).toHaveLength(0);
    expect(await status(prepared.previewId)).toBe("failed");
  });
});

describe("level Confirm", () => {
  it("only the requester confirms, with their own code", async () => {
    const { admin, accountant } = await people("confirm");
    const { prepared, posted } = await ask();
    expect(posted.data).toMatchObject({ status: "pending_approval", level: "confirm" });
    expect(notices[0]).toEqual({ event: "approvalPending", userIds: [ACCOUNTANT] });
    const notMine = await admin.call({
      call: "approvals.decide",
      previewId: prepared.previewId,
      requestHash: prepared.previewHash,
      code: admin.code(),
    });
    expect(notMine.error?.message).toContain("Only the person who asked");
    const list = await accountant.call({ call: "approvals.list", filter: "toDecide", limit: 50 });
    expect((list.data!.requests as unknown[]).length).toBe(1);
    const ok = await accountant.call({
      call: "approvals.decide",
      previewId: prepared.previewId,
      requestHash: prepared.previewHash,
      code: accountant.code(),
    });
    expect(ok.data).toMatchObject({ status: "posted", verified: true });
    expect(tally.imports.vouchers).toHaveLength(1);
  });

  it("the requester can withdraw a pending request", async () => {
    const { accountant } = await people("approval");
    const { prepared } = await ask();
    const r = await accountant.call({
      call: "approvals.reject",
      previewId: prepared.previewId,
      requestHash: prepared.previewHash,
      reason: "Entered twice",
    });
    expect(r.data).toMatchObject({ status: "rejected" });
    expect(await status(prepared.previewId)).toBe("rejected");
  });
});

describe("history through the sealed channel", () => {
  it("Admins see everyone's history in full; Users only their own", async () => {
    const { admin, accountant } = await people("direct");
    await ask(ACCOUNTANT);
    await ask(ADMIN);
    const all = await admin.call({ call: "history.list", limit: 100 });
    const users = new Set((all.data!.entries as { userId: string }[]).map((e) => e.userId));
    expect(users.has(ACCOUNTANT) && users.has(ADMIN)).toBe(true);
    expect(all.data!.intact).toBe(true);
    const own = await accountant.call({ call: "history.list", limit: 100, userId: ADMIN });
    expect((own.data!.entries as { userId: string }[]).every((e) => e.userId === ACCOUNTANT)).toBe(true);
  });
});
