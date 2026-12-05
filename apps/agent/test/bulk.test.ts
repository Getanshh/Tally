/**
 * Phase 4: bulk import. The app turns a file into entries; the agent checks each one exactly as a
 * single entry (names, rates, levels), returns a preview per row, and posts only the previews the
 * user ticked, one by one, each read back. Changes and deletions are never accepted in bulk.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FIXTURES_DIR, startMockTally, type MockTally } from "@tally-bridge/mock-tally";
import { DEFAULT_CONNECTION } from "@tally-bridge/tally-client";
import { DEFAULT_WRITE_POLICY, type WritePolicy } from "@tally-bridge/core";
import { Poster } from "@tally-bridge/poster";
import type {
  AuthLevel,
  BulkRow,
  PolicyDraft,
  Proposal,
  Request,
  Response,
  SecureCall,
} from "@tally-bridge/protocol";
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
  t.channel.attach({ desk: writer, history, bulk: writer });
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

type Result = Record<string, unknown> & {
  rows?: string;
  status: string;
  previewId?: string;
  previewHash?: string;
};

const row = (rows: string, proposal: Proposal): BulkRow => ({ rows, proposal }) as BulkRow;
const wrongBank: Proposal = {
  ...receipt,
  entries: [
    { ledger: "HDFC Bnk", side: "Dr", amount: "500" },
    { ledger: "Shree Ram Traders", side: "Cr", amount: "500" },
  ],
} as Proposal;

describe("bulk import over the sealed channel", () => {
  it("checks every row like a single entry, posts only the ticked previews, never twice", async () => {
    const { accountant } = await people("direct");
    const prep = await accountant.call({
      call: "bulk.prepare",
      fileName: "june.csv",
      entries: [row("3", receipt), row("4", wrongBank)],
    });
    expect(prep.ok, JSON.stringify(prep.error)).toBe(true);
    const results = prep.data!.results as Result[];
    expect(results.map((r) => [r.rows, r.status])).toEqual([
      ["3", "ready"],
      ["4", "invalid"],
    ]);
    expect(JSON.stringify(results[1])).toContain("HDFC Bank");
    expect(tally.imports.vouchers).toHaveLength(0);

    const ready = results
      .filter((r) => r.status === "ready")
      .map((r) => ({ previewId: r.previewId!, previewHash: r.previewHash! }));
    const posted = await accountant.call({ call: "bulk.post", entries: ready });
    expect(posted.ok, JSON.stringify(posted.error)).toBe(true);
    expect((posted.data!.results as Result[])[0]).toMatchObject({ status: "posted", verified: true });
    expect(tally.imports.vouchers).toHaveLength(1);
    const again = await accountant.call({ call: "bulk.post", entries: ready });
    expect((again.data!.results as Result[])[0]).toMatchObject({ alreadyPosted: true });
    expect(tally.imports.vouchers).toHaveLength(1);

    const ops = history.list({ limit: 50 }).map((e) => e.op);
    expect(ops.filter((o) => o === "bulk:prepare")).toHaveLength(2);
    expect(ops.filter((o) => o === "bulk:post")).toHaveLength(2);
    const rowEntry = history.list({ limit: 50 }).find((e) => e.op === "bulk:prepare")!;
    expect(rowEntry).toMatchObject({ userId: ACCOUNTANT, via: "app", source: "bulk:june.csv" });
    expect(history.verify()).toBeNull();
  });

  it("levels still apply: at Confirm the rows go to the Approval Centre, nothing is posted", async () => {
    const { accountant } = await people("confirm");
    const prep = await accountant.call({
      call: "bulk.prepare",
      fileName: "a.xlsx",
      entries: [row("2", receipt)],
    });
    const r = (prep.data!.results as Result[])[0]!;
    expect(r).toMatchObject({ status: "ready", level: "confirm" });
    const posted = await accountant.call({
      call: "bulk.post",
      entries: [{ previewId: r.previewId!, previewHash: r.previewHash! }],
    });
    expect((posted.data!.results as Result[])[0]).toMatchObject({ status: "pending_approval" });
    expect(tally.imports.vouchers).toHaveLength(0);
  });

  it("someone else's previews can't be posted; changes and deletions aren't accepted in bulk", async () => {
    const { accountant, admin } = await people("direct");
    const prep = await accountant.call({
      call: "bulk.prepare",
      fileName: "a.csv",
      entries: [row("2", receipt)],
    });
    const r = (prep.data!.results as Result[])[0]!;
    const theirs = await admin.call({
      call: "bulk.post",
      entries: [{ previewId: r.previewId!, previewHash: r.previewHash! }],
    });
    expect((theirs.data!.results as Result[])[0]).toMatchObject({ status: "error", code: "NOT_ALLOWED" });
    expect(tally.imports.vouchers).toHaveLength(0);
    const cancel = {
      call: "bulk.prepare",
      fileName: "x.csv",
      entries: [
        {
          rows: "2",
          proposal: {
            kind: "cancelVoucher",
            voucher: { voucherType: "Receipt", voucherNumber: "1", date: "2026-06-15" },
            reason: "wrong",
          },
        },
      ],
    } as unknown as SecureCall;
    const refused = await accountant.call(cancel);
    expect(refused).toMatchObject({ ok: false, error: { code: "BAD_REQUEST" } });
  });
});
