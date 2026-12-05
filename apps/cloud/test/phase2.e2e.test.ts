/**
 * Phase 2 step 1 end to end: Claude (MCP over OAuth) → cloud → agent → pretend Tally.
 * prepare_voucher / prepare_party → post_entry, with the agent's own write policy switched on for
 * the TEST company. Also: Viewers can't ask for entries, nobody can post someone else's preview,
 * and another company's token never reaches this company's agent (safety rules 1, 11, 12).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DEFAULT_FIXTURES_DIR, startMockTally, type MockTally } from "@tally-bridge/mock-tally";
import { DEFAULT_CONNECTION } from "@tally-bridge/tally-client";
import { startAgent, type RunningAgent } from "@tally-bridge/agent";
import { startCloud, type RunningCloud } from "../src";

const COMPANY = "Charliee TEST (Synthetic)";
const redirect = "http://localhost:6274/callback";

let cloud: RunningCloud;
let tally: MockTally;
let agent: RunningAgent;

const api = async (path: string, init: { method?: string; token?: string; body?: unknown } = {}) => {
  const res = await fetch(`${cloud.url}/api${path}`, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON in tests
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

async function connect(email: string, password: string): Promise<Client> {
  const reg = await fetch(`${cloud.url}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test Claude",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  const { client_id } = (await reg.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const login = await fetch(`${cloud.url}/oauth/login`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id,
      redirect_uri: redirect,
      code_challenge: challenge,
      state: "s",
      email,
      password,
    }),
  });
  expect(login.status).toBe(302);
  const code = new URL(login.headers.get("location")!).searchParams.get("code")!;
  const tokenRes = await fetch(`${cloud.url}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id,
      redirect_uri: redirect,
    }),
  });
  const { access_token } = (await tokenRes.json()) as { access_token: string };
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${cloud.url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${access_token}` } },
    }),
  );
  return client;
}

/** The JSON block at the top of a tool result. */
function body(r: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const t = (r.content as { type: string; text: string }[])[0]!.text;
  const json = t.slice(0, t.lastIndexOf("}") + 1);
  return JSON.parse(json) as Record<string, unknown>;
}
const textOf = (r: Awaited<ReturnType<Client["callTool"]>>) => JSON.stringify(r.content);

let A: { token: string; companyId: string; userId: string };
let B: { token: string; companyId: string };
let ketan: Client;
let abhishek: Client;

beforeAll(async () => {
  cloud = await startCloud(
    {
      port: 0,
      publicUrl: "http://localhost:0",
      databaseUrl: null,
      pgliteDir: "memory",
      allowedOrigins: [],
      trialDays: 30,
    },
    { quiet: true },
  );
  (cloud as unknown as { url: string }).url = `http://localhost:${cloud.port}`;
  tally = await startMockTally({ fixturesDirs: [DEFAULT_FIXTURES_DIR] });

  const a = await api("/signup", {
    body: {
      companyName: "Charliee TEST Co",
      name: "Abhishek",
      email: "a@example.com",
      password: "correct horse 1",
    },
  });
  const b = await api("/signup", {
    body: { companyName: "Other Foods", name: "Bina", email: "b@example.com", password: "another pass 22" },
  });
  A = { token: a.body.token, companyId: a.body.companies[0].companyId, userId: a.body.user.id };
  B = { token: b.body.token, companyId: b.body.companies[0].companyId };
  for (const [email, role, password] of [
    ["k@example.com", "user", "ketan pass 123"],
    ["v@example.com", "viewer", "viewer pass 12"],
  ] as const) {
    const r = await api(`/companies/${A.companyId}/members`, {
      token: A.token,
      body: { email, name: email.slice(0, 1), role, password },
    });
    expect(r.status).toBe(201);
  }

  const code = await api(`/companies/${A.companyId}/agents/enrolment-code`, { token: A.token, body: {} });
  const enrol = await api("/agent/enrol", {
    body: { code: code.body.code, name: "Test PC", version: "0.2.0" },
  });
  agent = await startAgent({
    cloudUrl: cloud.url,
    token: enrol.body.token,
    agentId: enrol.body.agentId,
    companyId: enrol.body.companyId,
    historyPath: ":memory:",
    tally: { ...DEFAULT_CONNECTION, port: tally.port, readRetries: 0 },
    defaultCompany: COMPANY,
    // The agent's OWN settings: the cloud can't change these (safety rule 5).
    writePolicy: {
      writeEnabled: true,
      writeAllowedCompanies: [COMPANY],
      allowedVoucherTypes: ["Receipt", "Payment", "Sales", "Purchase Order", "Purchase"],
      directCapPaise: null,
      partyCreation: "direct",
      allowNonTestCompanies: false,
    },
    log: () => undefined,
  });
  await agent.connection.waitOnline();
  ketan = await connect("k@example.com", "ketan pass 123");
  abhishek = await connect("a@example.com", "correct horse 1");
}, 60_000);

afterAll(async () => {
  await ketan?.close().catch(() => undefined);
  await abhishek?.close().catch(() => undefined);
  agent?.stop();
  await tally?.close();
  await cloud?.close();
});

const receiptArgs = {
  voucher_class: "receipt",
  voucher_type: "Receipt",
  date: "2026-06-15",
  entries: [
    { ledger: "HDFC Bank", side: "Dr", amount: "25,000" },
    { ledger: "Shree Ram Traders", side: "Cr", amount: 25000, bill_ref: { type: "against", name: "INV-17" } },
  ],
  narration: "Cheque 4411",
  request_summary: "Receipt from Shree Ram Traders",
};

describe("entries through the Claude connector", () => {
  it("lists the entry tools and tells Claude to confirm before posting", async () => {
    const tools = (await ketan.listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(
      expect.arrayContaining([
        "list_voucher_types",
        "prepare_voucher",
        "prepare_party",
        "post_entry",
        "entry_status",
      ]),
    );
    const instructions = ketan.getInstructions() ?? "";
    expect(instructions).toContain("Never call post_entry in the same turn");
    expect(instructions).toContain("Never enter, change or delete anything in TallyPrime");
  });

  it("list_voucher_types returns exact names with their base type", async () => {
    const r = await ketan.callTool({ name: "list_voucher_types", arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(textOf(r)).toContain("Receipt - HDFC");
  });

  it("prepare → preview only; post_entry → in Tally and checked; again → no duplicate", async () => {
    const p = await ketan.callTool({ name: "prepare_voucher", arguments: receiptArgs });
    expect(p.isError, textOf(p)).toBeFalsy();
    const preview = body(p) as { status: string; previewId: string; previewHash: string; preview: unknown };
    expect(preview.status).toBe("ready");
    expect(preview.preview).toMatchObject({ total: "₹25,000.00", party: "Shree Ram Traders" });
    expect(tally.imports.vouchers).toHaveLength(0);

    const posted = await ketan.callTool({
      name: "post_entry",
      arguments: {
        preview_id: preview.previewId,
        preview_hash: preview.previewHash,
        request_summary: "User said yes",
      },
    });
    expect(posted.isError, textOf(posted)).toBeFalsy();
    expect(body(posted)).toMatchObject({ status: "posted", verified: true, voucherType: "Receipt" });
    expect(tally.imports.vouchers).toHaveLength(1);

    const again = await ketan.callTool({
      name: "post_entry",
      arguments: { preview_id: preview.previewId, preview_hash: preview.previewHash },
    });
    expect(body(again)).toMatchObject({ alreadyPosted: true });
    expect(tally.imports.vouchers).toHaveLength(1);

    const st = await ketan.callTool({ name: "entry_status", arguments: { preview_id: preview.previewId } });
    expect(body(st)).toMatchObject({ status: "posted" });

    // The agent's history has it, via Claude, and its hash chain is intact.
    const h = agent.history.list({ limit: 20 });
    expect(h.find((e) => e.op === "post")).toMatchObject({
      via: "claude",
      source: "post_entry",
      status: "ok",
    });
    expect(agent.history.verify()).toBeNull();
    // The cloud logs only that a tool was called: no amounts, parties or Tally data (D26).
    const audit = await api(`/companies/${A.companyId}/audit`, { token: A.token });
    const events = JSON.stringify(audit.body.events);
    expect(events).toContain("post_entry");
    expect(events).not.toContain("Shree Ram");
    expect(events).not.toContain("25,000");
  });

  it("a wrong ledger name gives candidates, never a guess", async () => {
    const r = await ketan.callTool({
      name: "prepare_voucher",
      arguments: {
        ...receiptArgs,
        entries: [
          { ledger: "HDFC Bank", side: "Dr", amount: 100 },
          { ledger: "shree ram", side: "Cr", amount: 100 },
        ],
      },
    });
    expect(body(r)).toMatchObject({ status: "invalid" });
    expect(textOf(r)).toContain("Shree Ram Traders");
  });

  it("voucher types outside the agent's allow-list are blocked by the agent", async () => {
    const r = await ketan.callTool({
      name: "prepare_voucher",
      arguments: {
        voucher_class: "journal",
        voucher_type: "Journal",
        date: "2026-06-15",
        entries: [
          { ledger: "Office Expenses", side: "Dr", amount: 100 },
          { ledger: "Shree Ram Traders", side: "Cr", amount: 100 },
        ],
      },
    });
    expect(body(r)).toMatchObject({ status: "blocked" });
  });

  it("nobody can post someone else's preview, even in the same company", async () => {
    const p = body(
      await ketan.callTool({ name: "prepare_voucher", arguments: { ...receiptArgs, narration: "Second" } }),
    );
    const r = await abhishek.callTool({
      name: "post_entry",
      arguments: { preview_id: p.previewId, preview_hash: p.previewHash },
    });
    expect(r.isError).toBe(true);
    expect(tally.imports.vouchers).toHaveLength(1);
  });

  it("a changed preview hash is refused", async () => {
    const p = body(
      await ketan.callTool({ name: "prepare_voucher", arguments: { ...receiptArgs, narration: "Third" } }),
    );
    const r = await ketan.callTool({
      name: "post_entry",
      arguments: { preview_id: p.previewId, preview_hash: "0".repeat(64) },
    });
    expect(r.isError).toBe(true);
    expect(tally.imports.vouchers).toHaveLength(1);
  });

  it("a Viewer can read but can't ask for entries", async () => {
    const viv = await connect("v@example.com", "viewer pass 12");
    expect((await viv.callTool({ name: "tally_status", arguments: {} })).isError).toBeFalsy();
    const r = await viv.callTool({ name: "prepare_voucher", arguments: receiptArgs });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("Viewer");
    await viv.close();
  });

  it("another company's token never reaches this company's agent", async () => {
    const bina = await connect("b@example.com", "another pass 22");
    const r = await bina.callTool({ name: "prepare_voucher", arguments: receiptArgs });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("isn't connected");
    expect(B.companyId).not.toBe(A.companyId);
    await bina.close();
  });

  it("changes to vouchers already in Tally go through the agent and always need approval", async () => {
    const p = await ketan.callTool({ name: "prepare_voucher", arguments: receiptArgs });
    const first = body(p);
    expect(first.status, textOf(p)).toBe("ready");
    const posted = await ketan.callTool({
      name: "post_entry",
      arguments: { preview_id: first.previewId, preview_hash: first.previewHash },
    });
    const number = String(body(posted).voucherNumber);

    const cancel = await ketan.callTool({
      name: "prepare_voucher_change",
      arguments: {
        action: "cancel",
        voucher_type: "Receipt",
        voucher_number: number,
        date: "2026-06-15",
        reason: "Entered twice",
      },
    });
    expect(body(cancel), textOf(cancel)).toMatchObject({
      status: "ready",
      level: "approval",
      preview: { what: "Cancel a voucher" },
    });
    const fix = await ketan.callTool({
      name: "prepare_voucher",
      arguments: {
        ...receiptArgs,
        replaces: {
          voucher_type: "Receipt",
          voucher_number: number,
          date: "2026-06-15",
          reason: "Wrong cheque no.",
        },
        narration: "Cheque 4412",
      },
    });
    expect(body(fix), textOf(fix)).toMatchObject({
      status: "ready",
      level: "approval",
      preview: { what: "Change a voucher", correctedTo: { narration: "Cheque 4412" } },
    });
    // Nobody but the requester can approve in this company yet, so it can't even be sent.
    const sent = await ketan.callTool({
      name: "post_entry",
      arguments: { preview_id: body(cancel).previewId, preview_hash: body(cancel).previewHash },
    });
    expect(sent.isError).toBe(true);
    expect(textOf(sent)).toContain("can approve");
  });

  it("creates a new party after confirmation; a near-duplicate is refused", async () => {
    const p = await ketan.callTool({
      name: "prepare_party",
      arguments: { name: "Kaveri Foods", group: "Sundry Debtors", state: "Karnataka" },
    });
    const preview = body(p);
    expect(preview.status, textOf(p)).toBe("ready");
    const posted = await ketan.callTool({
      name: "post_entry",
      arguments: { preview_id: preview.previewId, preview_hash: preview.previewHash },
    });
    expect(body(posted)).toMatchObject({ status: "posted", party: "Kaveri Foods" });

    const dup = await ketan.callTool({
      name: "prepare_party",
      arguments: { name: "Shree Ram Trader", group: "Sundry Debtors", state: "Maharashtra" },
    });
    expect(body(dup)).toMatchObject({ status: "invalid" });
    expect(textOf(dup)).toContain("Shree Ram Traders");
  });

  it("sales invoice: quantities from Claude, rates and GST from Tally, posted after confirmation", async () => {
    const godowns = await ketan.callTool({ name: "list_godowns", arguments: {} });
    expect(textOf(godowns)).toContain("Ahmedabad Depot");
    const p = await ketan.callTool({
      name: "prepare_invoice",
      arguments: {
        voucher_class: "sales",
        voucher_type: "Sales",
        date: "2026-06-15",
        party: "Shree Ram Traders",
        sales_ledger: "Domestic",
        items: [{ item: "1030 PEANUT CHIKKI 10/-", quantity: 50, godown: "Main Location", rate: 9 }],
        round_off_ledger: "Round Off",
      },
    });
    expect(p.isError, textOf(p)).toBeFalsy();
    const preview = body(p) as { status: string; previewId: string; previewHash: string; warnings: string[] };
    expect(preview).toMatchObject({ status: "ready", preview: { total: "₹410.00", taxable: "₹390.00" } });
    expect(preview.warnings.join(" ")).toContain("Tally's rate is used");
    const before = tally.imports.vouchers.length;
    const posted = await ketan.callTool({
      name: "post_entry",
      arguments: { preview_id: preview.previewId, preview_hash: preview.previewHash },
    });
    expect(body(posted)).toMatchObject({ status: "posted", verified: true, voucherType: "Sales" });
    expect(tally.imports.vouchers).toHaveLength(before + 1);
    // The cloud's audit log has no items, rates or amounts (D26).
    const events = (await api(`/companies/${A.companyId}/audit`, { token: A.token })).body.events as {
      kind: string;
      detail: Record<string, unknown>;
    }[];
    const audit = JSON.stringify(events);
    expect(audit).toContain("prepare_invoice");
    for (const text of ["PEANUT", "Shree Ram", "₹", "410.00", "390.00"]) expect(audit).not.toContain(text);
    // Tool calls record only the tool, success, duration and an error message.
    for (const e of events.filter((x) => x.kind === "tool.call"))
      expect(Object.keys(e.detail).every((k) => ["tool", "ok", "ms", "error"].includes(k))).toBe(true);
  });

  it("purchase order, then a purchase invoice against it, through Claude", async () => {
    const po = await ketan.callTool({
      name: "prepare_purchase",
      arguments: {
        voucher_class: "purchase_order",
        voucher_type: "Purchase Order",
        date: "2026-06-10",
        party: "Sample Sugar Supplier",
        purchase_ledger: "Purchase - Raw Material",
        items: [{ item: "SUGAR", quantity: 100, godown: "Main Location" }],
      },
    });
    expect(po.isError, textOf(po)).toBeFalsy();
    const poPreview = body(po) as { previewId: string; previewHash: string };
    expect(poPreview).toMatchObject({ status: "ready", preview: { total: "₹4,410.00" } });
    const poPosted = await ketan.callTool({
      name: "post_entry",
      arguments: { preview_id: poPreview.previewId, preview_hash: poPreview.previewHash },
    });
    expect(body(poPosted)).toMatchObject({ status: "posted", verified: true, voucherType: "Purchase Order" });
    const number = tally.imports.vouchers.filter((v) => v.type === "Purchase Order").length.toString();

    const open = await ketan.callTool({
      name: "get_purchase_order",
      arguments: { voucher_number: number, date: "2026-06-10" },
    });
    expect(body(open)).toMatchObject({
      found: true,
      purchaseOrder: { lines: [{ item: "SUGAR", pending: "100" }] },
    });

    const inv = await ketan.callTool({
      name: "prepare_purchase",
      arguments: {
        voucher_class: "purchase",
        voucher_type: "Purchase",
        date: "2026-06-20",
        party: "Sample Sugar Supplier",
        purchase_ledger: "Purchase - Raw Material",
        purchase_order: { voucher_number: number, date: "2026-06-10" },
        supplier_invoice: { number: "SS/7", date: "2026-06-19" },
        items: [{ item: "SUGAR", quantity: 30, godown: "Main Location" }],
      },
    });
    const invPreview = body(inv) as { previewId: string; previewHash: string };
    expect(invPreview).toMatchObject({ status: "ready", preview: { bill: "New Ref SS/7" } });
    const invPosted = await ketan.callTool({
      name: "post_entry",
      arguments: { preview_id: invPreview.previewId, preview_hash: invPreview.previewHash },
    });
    expect(body(invPosted)).toMatchObject({ status: "posted", verified: true, voucherType: "Purchase" });
    const audit = JSON.stringify(
      (await api(`/companies/${A.companyId}/audit`, { token: A.token })).body.events,
    );
    expect(audit).toContain("prepare_purchase");
    expect(audit).not.toContain("SUGAR");
    expect(audit).not.toContain("SS/7");
  });

  it("another company's token never reaches this agent with the purchase tools", async () => {
    const bina = await connect("b@example.com", "another pass 22");
    for (const [name, args] of [
      ["get_purchase_order", { voucher_number: "1", date: "2026-06-10" }],
      ["list_purchase_orders", { from: "2026-06-01", to: "2026-06-30" }],
      [
        "prepare_purchase",
        {
          voucher_class: "purchase_order",
          voucher_type: "Purchase Order",
          date: "2026-06-10",
          party: "Sample Sugar Supplier",
          purchase_ledger: "Purchase - Raw Material",
          items: [{ item: "SUGAR", quantity: 1, godown: "Main Location" }],
        },
      ],
    ] as const) {
      const r = await bina.callTool({ name, arguments: args });
      expect(r.isError, name).toBe(true);
      expect(textOf(r)).toContain("isn't connected");
    }
    await bina.close();
  });

  it("a Viewer can't prepare an invoice; another company's token never reaches this agent", async () => {
    const args = {
      voucher_class: "sales",
      voucher_type: "Sales",
      date: "2026-06-15",
      party: "Shree Ram Traders",
      sales_ledger: "Domestic",
      items: [{ item: "1030 PEANUT CHIKKI 10/-", quantity: 1, godown: "Main Location" }],
    };
    const viv = await connect("v@example.com", "viewer pass 12");
    expect((await viv.callTool({ name: "prepare_invoice", arguments: args })).isError).toBe(true);
    await viv.close();
    const bina = await connect("b@example.com", "another pass 22");
    const r = await bina.callTool({ name: "prepare_invoice", arguments: args });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("isn't connected");
    await bina.close();
  });
});
