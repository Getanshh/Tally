import { describe, expect, it } from "vitest";
import { OPERATION_NAMES, parseCloudToAgent, AgentToCloudSchema } from "../src";

const now = "2026-12-04T10:00:00.000Z";
const req = (operation: unknown) =>
  JSON.stringify({ type: "request", id: "req_12345678", sentAt: now, operation });

describe("cloud → agent requests", () => {
  it("accepts the allow-listed operations", () => {
    expect(parseCloudToAgent(req({ op: "health" })).ok).toBe(true);
    expect(
      parseCloudToAgent(
        req({
          op: "export",
          params: {
            kind: "collection",
            name: "voucherIndex",
            company: "X TEST",
            from: "2025-04-01",
            to: "2025-04-30",
          },
        }),
      ).ok,
    ).toBe(true);
    expect(
      parseCloudToAgent(
        req({
          op: "export",
          params: {
            kind: "report",
            report: "Day Book",
            company: "X TEST",
            from: "2025-04-02",
            to: "2025-04-02",
          },
        }),
      ).ok,
    ).toBe(true);
    expect(OPERATION_NAMES).toEqual(["health", "export", "postApproved"]);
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
    expect(parseCloudToAgent(req(operation)).ok).toBe(false);
  });

  it("rejects non-JSON and unknown message types", () => {
    expect(parseCloudToAgent("<ENVELOPE/>")).toEqual({ ok: false, error: "not JSON" });
    expect(parseCloudToAgent(JSON.stringify({ type: "exec", cmd: "dir" })).ok).toBe(false);
  });

  it("postApproved needs a proposal hash and 6-digit authenticator codes", () => {
    const base = {
      proposalId: "prop_12345678",
      proposalHash: "a".repeat(64),
      proposal: { kind: "purchaseOrder" },
    };
    const ok = req({
      op: "postApproved",
      params: { ...base, approvals: [{ approverId: "u1", code: "123456", approvedAt: now }] },
    });
    expect(parseCloudToAgent(ok).ok).toBe(true);
    expect(parseCloudToAgent(req({ op: "postApproved", params: { ...base, approvals: [] } })).ok).toBe(false);
    expect(
      parseCloudToAgent(
        req({
          op: "postApproved",
          params: { ...base, approvals: [{ approverId: "u1", code: "12345", approvedAt: now }] },
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseCloudToAgent(
        req({
          op: "postApproved",
          params: {
            ...base,
            proposalHash: "nothex",
            approvals: [{ approverId: "u1", code: "123456", approvedAt: now }],
          },
        }),
      ).ok,
    ).toBe(false);
  });
});

describe("agent → cloud messages", () => {
  it("validates hello", () => {
    const hello = {
      type: "hello",
      protocolVersion: 1,
      agentId: "agent_12345678",
      agentVersion: "0.1.0",
      tallyReachable: true,
      companies: ["X TEST"],
      writeAllowedCompanies: [],
      writeEnabled: false,
    };
    expect(AgentToCloudSchema.safeParse(hello).success).toBe(true);
    expect(AgentToCloudSchema.safeParse({ ...hello, protocolVersion: 2 }).success).toBe(false);
  });
});
