import { describe, expect, it } from "vitest";
import { AgentToCloudSchema, OPERATION_NAMES, parseCloudToAgent } from "../src";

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
    expect(OPERATION_NAMES).toEqual(["health", "export", "execute", "applyPolicy"]);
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
    expect(exec({ action: "create", authorisation: { level: "direct", policyVersion: 3 } })).toBe(true);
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

  it("has no delete action at all (D18)", () => {
    expect(
      exec({
        action: "delete",
        authorisation: { level: "approval", policyVersion: 3, approvals: [code("user_admin1")] },
      }),
    ).toBe(false);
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

describe("applyPolicy", () => {
  const policy = {
    version: 4,
    writeEnabled: false,
    writeAllowedCompanies: ["X TEST"],
    secondApprovalThresholdPaise: 10_000_000,
    superAdmin: "user_admin1",
    approvers: ["user_apprv1"],
    rules: [
      { operation: "create:purchaseOrder", level: "approval" },
      { operation: "create:sales:Sales", level: "direct", directCapPaise: 2_500_000 },
      { operation: "alter:voucher", level: "approval" },
    ],
  };
  const apply = (p: object) =>
    ok({
      op: "applyPolicy",
      params: { policy: p, policyHash: "b".repeat(64), superAdminCode: code("user_admin1") },
    });

  it("accepts a valid policy", () => {
    expect(apply(policy)).toBe(true);
  });
  it("refuses alter/cancel below approval (D18)", () => {
    expect(
      apply({ ...policy, rules: [{ operation: "alter:voucher", level: "direct", directCapPaise: 1 }] }),
    ).toBe(false);
    expect(apply({ ...policy, rules: [{ operation: "cancel:voucher", level: "confirm" }] })).toBe(false);
  });
  it("refuses direct without a cap (D19)", () => {
    expect(apply({ ...policy, rules: [{ operation: "create:sales:Sales", level: "direct" }] })).toBe(false);
  });
  it("needs the Super Admin code", () => {
    expect(ok({ op: "applyPolicy", params: { policy, policyHash: "b".repeat(64) } })).toBe(false);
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
      tallyReachable: true,
      companies: ["X TEST"],
    };
    expect(AgentToCloudSchema.safeParse(hello).success).toBe(true);
    expect(AgentToCloudSchema.safeParse({ ...hello, protocolVersion: 2 }).success).toBe(false);
    expect(AgentToCloudSchema.safeParse({ ...hello, businessId: undefined }).success).toBe(false);
  });
});
