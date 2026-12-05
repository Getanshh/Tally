import { describe, expect, it } from "vitest";
import {
  AgentToCloudSchema,
  OPERATION_KEYS,
  OPERATION_NAMES,
  PolicyDraftSchema,
  SecureRequestSchema,
  parseCloudToAgent,
} from "../src";

const now = "2026-12-04T10:00:00.000Z";
const req = (operation: unknown) =>
  JSON.stringify({ type: "request", id: "req_12345678", sentAt: now, operation });
const ok = (operation: unknown) => parseCloudToAgent(req(operation)).ok;
const code = (userId: string) => ({ userId, code: "123456", at: now });

describe("read operations", () => {
  it("accepts health and allow-listed exports", () => {
    expect(ok({ op: "health" })).toBe(true);
    expect(
      ok({
        op: "export",
        params: {
          kind: "collection",
          name: "voucherIndex",
          company: "X TEST",
          from: "2025-04-01",
          to: "2025-04-30",
        },
      }),
    ).toBe(true);
    expect(
      ok({
        op: "export",
        params: {
          kind: "report",
          report: "Day Book",
          company: "X TEST",
          from: "2025-04-02",
          to: "2025-04-02",
        },
      }),
    ).toBe(true);
    expect(OPERATION_NAMES).toEqual([
      "health",
      "export",
      "read",
      "history",
      "prepare",
      "post",
      "execute",
      "decide",
      "pair",
      "secure",
    ]);
  });

  it.each([
    ["an unknown operation", { op: "deleteVoucher", params: {} }],
    [
      "raw XML smuggled into an export",
      { op: "export", params: { kind: "collection", name: "ledgers", xml: "<ENVELOPE/>" } },
    ],
    [
      "a collection not on the list",
      { op: "export", params: { kind: "collection", name: "TBVouchersWithAlter" } },
    ],
    [
      "a report not on the list",
      { op: "export", params: { kind: "report", report: "Company Alteration", company: "X" } },
    ],
    [
      "a TDL-breaking marker",
      { op: "export", params: { kind: "collection", name: "vouchers", marker: 'A" OR 1' } },
    ],
    [
      "a malformed date",
      { op: "export", params: { kind: "collection", name: "vouchers", from: "1-Apr-2025" } },
    ],
    ["extra fields on health", { op: "health", xml: "<x/>" }],
  ])("rejects %s", (_label, operation) => {
    expect(ok(operation)).toBe(false);
  });

  it("rejects non-JSON and unknown message types", () => {
    expect(parseCloudToAgent("<ENVELOPE/>")).toEqual({ ok: false, error: "not JSON" });
    expect(parseCloudToAgent(JSON.stringify({ type: "exec", cmd: "dir" })).ok).toBe(false);
  });
});

describe("execute (writes)", () => {
  const base = {
    requestId: "req_abcdefgh",
    requestedBy: "user_member1",
    target: "voucher",
    company: "X TEST",
    proposalHash: "a".repeat(64),
    proposal: { voucherType: "Purchase Order" },
  };
  const exec = (params: object) => ok({ op: "execute", params: { ...base, ...params } });

  it("allows create at every level", () => {
    expect(
      exec({
        action: "create",
        previewId: "prev_12345678",
        authorisation: { level: "direct", policyVersion: 3 },
      }),
    ).toBe(true);
    expect(
      exec({
        action: "create",
        authorisation: { level: "confirm", policyVersion: 3, requester: code("user_member1") },
      }),
    ).toBe(true);
    expect(
      exec({
        action: "create",
        authorisation: { level: "approval", policyVersion: 3, approvals: [code("user_admin1")] },
      }),
    ).toBe(true);
    expect(
      exec({
        action: "create",
        authorisation: {
          level: "approval",
          policyVersion: 3,
          approvals: [code("user_admin1"), code("user_apprv1")],
        },
      }),
    ).toBe(true);
  });

  it("delete exists only with approval and the expected ALTERID (D22)", () => {
    const approval = { level: "approval", policyVersion: 3, approvals: [code("user_admin1")] };
    expect(exec({ action: "delete", expectedAlterId: "227451", authorisation: approval })).toBe(true);
    expect(exec({ action: "delete", authorisation: approval })).toBe(false);
    expect(
      exec({
        action: "delete",
        expectedAlterId: "1",
        previewId: "prev_12345678",
        authorisation: { level: "direct", policyVersion: 3 },
      }),
    ).toBe(false);
  });

  it("direct writes must quote the confirmed preview", () => {
    expect(exec({ action: "create", authorisation: { level: "direct", policyVersion: 3 } })).toBe(false);
  });

  it("alter and cancel need approval and the expected ALTERID (D18)", () => {
    const approval = { level: "approval", policyVersion: 3, approvals: [code("user_admin1")] };
    expect(exec({ action: "alter", expectedAlterId: "227451", authorisation: approval })).toBe(true);
    expect(exec({ action: "cancel", expectedAlterId: "227451", authorisation: approval })).toBe(true);
    expect(exec({ action: "alter", authorisation: approval })).toBe(false);
    expect(
      exec({ action: "cancel", expectedAlterId: "1", authorisation: { level: "direct", policyVersion: 3 } }),
    ).toBe(false);
    expect(
      exec({
        action: "alter",
        expectedAlterId: "1",
        authorisation: { level: "confirm", policyVersion: 3, requester: code("user_member1") },
      }),
    ).toBe(false);
  });

  it("nobody approves their own request, and two approvals are two people (D20)", () => {
    expect(
      exec({
        action: "create",
        authorisation: { level: "approval", policyVersion: 3, approvals: [code("user_member1")] },
      }),
    ).toBe(false);
    expect(
      exec({
        action: "create",
        authorisation: {
          level: "approval",
          policyVersion: 3,
          approvals: [code("user_admin1"), code("user_admin1")],
        },
      }),
    ).toBe(false);
  });

  it("confirm must be the requester's own code", () => {
    expect(
      exec({
        action: "create",
        authorisation: { level: "confirm", policyVersion: 3, requester: code("user_other1") },
      }),
    ).toBe(false);
  });

  it("codes are 6 digits", () => {
    expect(
      exec({
        action: "create",
        authorisation: {
          level: "confirm",
          policyVersion: 3,
          requester: { userId: "user_member1", code: "12345", at: now },
        },
      }),
    ).toBe(false);
  });
});

describe("agent policy and the secure channel", () => {
  const rules = Object.fromEntries(OPERATION_KEYS.map((k) => [k, { level: "direct", directCapPaise: null }]));
  const draft = {
    superAdmin: "user_admin1",
    admins: ["user_apprv1"],
    allowedVoucherTypes: ["Receipt", "Sales"],
    operations: rules,
    users: { user_member1: { "create:sales": { level: "approval", directCapPaise: null } } },
    secondApprovalThresholdPaise: 10_000_000,
  };
  const key = "B" + "A".repeat(86);
  const env = { v: 1, salt: "s".repeat(22), iv: "i".repeat(16), ct: "c".repeat(40) };

  it("accepts a full policy draft and refuses unknown operations", () => {
    expect(PolicyDraftSchema.safeParse(draft).success).toBe(true);
    expect(
      PolicyDraftSchema.safeParse({
        ...draft,
        operations: { ...rules, "delete:voucher": { level: "direct", directCapPaise: null } },
      }).success,
    ).toBe(false);
    const { "create:party": _omit, ...missing } = rules;
    expect(PolicyDraftSchema.safeParse({ ...draft, operations: missing }).success).toBe(false);
  });

  it("policy changes travel only inside the encrypted channel", () => {
    expect(ok({ op: "applyPolicy", params: { policy: draft } })).toBe(false);
    expect(ok({ op: "secure", params: { deviceId: "dev_12345678", envelope: env } })).toBe(true);
    expect(
      ok({ op: "secure", params: { deviceId: "dev_12345678", envelope: env, call: "policy.apply" } }),
    ).toBe(false);
    const call = SecureRequestSchema.safeParse({
      nonce: "n_12345678",
      at: now,
      body: { call: "policy.apply", baseVersion: 1, policy: draft, code: "123456" },
    });
    expect(call.success).toBe(true);
    expect(
      SecureRequestSchema.safeParse({
        nonce: "n_12345678",
        at: now,
        body: { call: "policy.apply", baseVersion: 1, policy: draft },
      }).success,
    ).toBe(false);
  });

  it("pairing carries public keys and a proof, never the pairing code", () => {
    const pair = { devicePublicKey: key, agentPublicKey: key, deviceName: "Office PC", mac: "m".repeat(43) };
    expect(ok({ op: "pair", params: pair })).toBe(true);
    expect(ok({ op: "pair", params: { ...pair, code: "TBP-AAAA-BBBB-CCCC" } })).toBe(false);
    expect(ok({ op: "pair", params: { ...pair, devicePublicKey: "short" } })).toBe(false);
  });
});

describe("agent → cloud messages", () => {
  it("validates hello", () => {
    const hello = {
      type: "hello",
      protocolVersion: 1,
      agentId: "agent_12345678",
      businessId: "biz_12345678",
      agentVersion: "0.1.0",
      policyVersion: 0,
      agentPublicKey: "B" + "A".repeat(86),
      pairingOpen: true,
      tallyReachable: true,
      companies: ["X TEST"],
    };
    expect(AgentToCloudSchema.safeParse(hello).success).toBe(true);
    expect(AgentToCloudSchema.safeParse({ ...hello, protocolVersion: 2 }).success).toBe(false);
    expect(AgentToCloudSchema.safeParse({ ...hello, businessId: undefined }).success).toBe(false);
  });
});

describe("prepare and decide", () => {
  const voucher = {
    kind: "accountingVoucher",
    voucherClass: "receipt",
    voucherType: "Receipt",
    date: "2026-04-01",
    entries: [
      { ledger: "HDFC Bank", side: "Dr", amount: "1,00,000" },
      { ledger: "Ram Traders", side: "Cr", amount: 100000, billRef: { type: "against", name: "INV-7" } },
    ],
  };
  const prep = (proposal: object) =>
    ok({ op: "prepare", params: { requestId: "req_abcdefgh", requestedBy: "user_member1", proposal } });

  it("prepare takes a typed proposal, never raw XML", () => {
    expect(prep(voucher)).toBe(true);
    expect(
      prep({ kind: "party", name: "New Party", group: "Sundry Debtors", gstin: "24aaaaa0000a1z5" }),
    ).toBe(true);
    expect(prep({ ...voucher, xml: "<ENVELOPE/>" })).toBe(false);
    expect(prep({ ...voucher, voucherClass: "sales" })).toBe(false);
    expect(prep({ ...voucher, entries: [voucher.entries[0]] })).toBe(false);
    expect(
      prep({ ...voucher, entries: [{ ledger: "X", side: "Debit", amount: 1 }, voucher.entries[1]] }),
    ).toBe(false);
    expect(prep({ kind: "party", name: "P", group: "Sundry Debtors" })).toBe(false);
    expect(prep({ kind: "ledger", name: "Suspense", group: "Primary" })).toBe(false);
  });

  it("post quotes the preview id and its hash", () => {
    const base = { requestId: "req_abcdefgh", requestedBy: "user_member1", previewId: "pv_12345678" };
    expect(ok({ op: "post", params: { ...base, previewHash: "d".repeat(64) } })).toBe(true);
    expect(ok({ op: "post", params: base })).toBe(false);
    expect(ok({ op: "post", params: { ...base, previewHash: "d".repeat(64), proposal: {} } })).toBe(false);
  });

  it("approve needs the approver's code and the request hash; reject needs a reason", () => {
    expect(
      ok({
        op: "decide",
        params: {
          decision: "approve",
          requestId: "req_abcdefgh",
          requestHash: "c".repeat(64),
          approver: code("user_admin1"),
        },
      }),
    ).toBe(true);
    expect(
      ok({
        op: "decide",
        params: { decision: "approve", requestId: "req_abcdefgh", requestHash: "c".repeat(64) },
      }),
    ).toBe(false);
    expect(
      ok({
        op: "decide",
        params: {
          decision: "reject",
          requestId: "req_abcdefgh",
          rejectedBy: "user_admin1",
          reason: "wrong party",
        },
      }),
    ).toBe(true);
    expect(
      ok({
        op: "decide",
        params: { decision: "reject", requestId: "req_abcdefgh", rejectedBy: "user_admin1" },
      }),
    ).toBe(false);
  });
  it("the policy has no delete, alter or cancel keys: those come with their fixed floors (D22)", () => {
    expect(OPERATION_KEYS.some((k) => /^(alter|cancel|delete):/.test(k))).toBe(false);
  });
});

describe("read queries and history", () => {
  it("accepts the Phase 1 read queries and fills defaults", () => {
    const r = parseCloudToAgent(req({ op: "read", params: { query: "searchLedgers", text: "ram" } }));
    expect(r.ok).toBe(true);
    if (r.ok && r.message.type === "request" && r.message.operation.op === "read") {
      expect(r.message.operation.params).toMatchObject({ limit: 10 });
    }
    expect(ok({ op: "read", params: { query: "status" } })).toBe(true);
    expect(
      ok({
        op: "read",
        params: { query: "listVouchers", from: "2025-04-01", to: "2025-04-30", voucherType: "Sales" },
      }),
    ).toBe(true);
    expect(
      ok({
        op: "read",
        params: { query: "getVoucher", date: "2026-01-31", voucherType: "Sales", voucherNumber: "4970" },
      }),
    ).toBe(true);
    expect(ok({ op: "history", params: { limit: 20 } })).toBe(true);
  });
  it("rejects unknown queries, blank searches and huge limits", () => {
    expect(ok({ op: "read", params: { query: "dumpEverything" } })).toBe(false);
    expect(ok({ op: "read", params: { query: "searchLedgers", text: "   " } })).toBe(false);
    expect(
      ok({
        op: "read",
        params: { query: "listVouchers", from: "2025-04-01", to: "2025-04-30", limit: 5000 },
      }),
    ).toBe(false);
  });
  it("carries the actor", () => {
    const m = JSON.stringify({
      type: "request",
      id: "req_12345678",
      sentAt: now,
      actor: { userId: "user_member1", via: "claude", source: "search_ledgers" },
      operation: { op: "health" },
    });
    expect(parseCloudToAgent(m).ok).toBe(true);
  });
});
