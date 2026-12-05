/**
 * Phase 1 end to end: cloud (embedded PostgreSQL) + real agent + mock Tally + Claude connector
 * (OAuth 2.1 with PKCE + MCP), including company-isolation checks (safety rule 11).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DEFAULT_FIXTURES_DIR, startMockTally, type MockTally } from "@tally-bridge/mock-tally";
import { DEFAULT_CONNECTION } from "@tally-bridge/tally-client";
import { startAgent, type RunningAgent } from "@tally-bridge/agent";
import { startCloud, type RunningCloud } from "../src";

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

let A: { token: string; companyId: string; userId: string };
let B: { token: string; companyId: string; userId: string };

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
  // publicUrl must match the real port for OAuth metadata; restart-free fix for tests:
  (cloud as unknown as { url: string }).url = `http://localhost:${cloud.port}`;
  tally = await startMockTally({ fixturesDirs: [DEFAULT_FIXTURES_DIR] });

  const a = await api("/signup", {
    body: {
      companyName: "Charliee TEST Co",
      name: "Abhishek",
      email: "abhishek@example.com",
      password: "correct horse 1",
    },
  });
  const b = await api("/signup", {
    body: {
      companyName: "Other Foods",
      name: "Bina",
      email: "bina@example.com",
      password: "another pass 22",
    },
  });
  A = { token: a.body.token, companyId: a.body.companies[0].companyId, userId: a.body.user.id };
  B = { token: b.body.token, companyId: b.body.companies[0].companyId, userId: b.body.user.id };
}, 60_000);

afterAll(async () => {
  agent?.stop();
  await tally?.close();
  await cloud?.close();
});

describe("accounts and companies", () => {
  it("signup creates a company with a Super Admin and a trial licence", async () => {
    const r = await api(`/companies/${A.companyId}`, { token: A.token });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      role: "super_admin",
      members: 1,
      licence: { plan: "trial", status: "active", seats: 5 },
      agent: { online: false },
    });
  });

  it("rejects a duplicate email, a short password and a wrong password", async () => {
    expect(
      (
        await api("/signup", {
          body: { companyName: "X Co", name: "X", email: "abhishek@example.com", password: "long enough 1" },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await api("/signup", {
          body: { companyName: "X Co", name: "X", email: "x@example.com", password: "short" },
        })
      ).status,
    ).toBe(400);
    expect((await api("/login", { body: { email: "abhishek@example.com", password: "nope" } })).status).toBe(
      401,
    );
  });

  it("Super Admin adds an Admin and a Viewer; a Viewer can't manage people", async () => {
    expect(
      (
        await api(`/companies/${A.companyId}/members`, {
          token: A.token,
          body: { email: "ketan@example.com", name: "Ketan", role: "admin", password: "ketan pass 123" },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await api(`/companies/${A.companyId}/members`, {
          token: A.token,
          body: { email: "viv@example.com", name: "Viv", role: "viewer", password: "viewer pass 12" },
        })
      ).status,
    ).toBe(201);
    const viv = await api("/login", { body: { email: "viv@example.com", password: "viewer pass 12" } });
    expect(
      (
        await api(`/companies/${A.companyId}/members`, {
          token: viv.body.token,
          body: { email: "z@example.com", name: "Z", role: "user", password: "zzzzzzzzzzzz" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api(`/companies/${A.companyId}/members`, {
          token: A.token,
          body: { email: "y@example.com", name: "Y", role: "super_admin", password: "yyyyyyyyyyyy" },
        })
      ).status,
    ).toBe(400);
  });
});

describe("company isolation (safety rule 11)", () => {
  it("company B's user can't see company A at all", async () => {
    expect((await api(`/companies/${A.companyId}`, { token: B.token })).status).toBe(404);
    expect((await api(`/companies/${A.companyId}/members`, { token: B.token })).status).toBe(404);
    expect(
      (await api(`/companies/${A.companyId}/agents/enrolment-code`, { token: B.token, body: {} })).status,
    ).toBe(404);
  });

  it("row-level security hides other companies' rows even for a query with no WHERE clause", async () => {
    const rows = await cloud.db.company(B.companyId, (q) =>
      q.query<{ company_id: string }>("SELECT company_id FROM memberships"),
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.company_id === B.companyId)).toBe(true);
    await expect(
      cloud.db.company(B.companyId, (q) =>
        q.query(
          "INSERT INTO audit_events (id, company_id, kind) VALUES ('evt_xxxxxxxxxxxxxxxx', $1, 'forged')",
          [A.companyId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("agent enrolment and relay", () => {
  it("enrols with a one-time code and comes online", async () => {
    const code = await api(`/companies/${A.companyId}/agents/enrolment-code`, { token: A.token, body: {} });
    expect(code.status).toBe(201);
    expect(code.body.code).toMatch(/^TB-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const enrol = await api("/agent/enrol", {
      body: { code: code.body.code, name: "Test PC", version: "0.1.0" },
    });
    expect(enrol.status).toBe(201);
    expect(enrol.body.companyId).toBe(A.companyId);
    // A used code can't be reused.
    expect((await api("/agent/enrol", { body: { code: code.body.code } })).status).toBe(400);

    agent = await startAgent({
      cloudUrl: cloud.url,
      token: enrol.body.token,
      agentId: enrol.body.agentId,
      companyId: enrol.body.companyId,
      historyPath: ":memory:",
      tally: { ...DEFAULT_CONNECTION, port: tally.port, readRetries: 0 },
      defaultCompany: "Charliee TEST (Synthetic)",
      log: () => undefined,
    });
    await agent.connection.waitOnline();
    const r = await api(`/companies/${A.companyId}`, { token: A.token });
    expect(r.body.agent.online).toBe(true);
    expect(r.body.agent.agents[0].companies).toContain("Charliee TEST (Synthetic)");
    // Company B still has no agent.
    expect((await api(`/companies/${B.companyId}`, { token: B.token })).body.agent.online).toBe(false);
  });

  it("answers reads from the app through the agent", async () => {
    const r = await api(`/companies/${A.companyId}/tally/read`, {
      token: A.token,
      body: { query: "searchLedgers", text: "ram" },
    });
    expect(r.status).toBe(200);
    expect(r.body.ledgers.map((l: { name: string }) => l.name)).toEqual([
      "Ram & Shyam's Foods",
      "Ram Traders",
      "Shree Ram Traders",
    ]);
    const bal = await api(`/companies/${A.companyId}/tally/read`, {
      token: A.token,
      body: { query: "ledgerBalance", ledger: "Shree Ram Traders" },
    });
    expect(bal.body).toMatchObject({ found: true, closingBalance: "₹2,48,600.00 Dr" });
    const guess = await api(`/companies/${A.companyId}/tally/read`, {
      token: A.token,
      body: { query: "ledgerBalance", ledger: "shree ram" },
    });
    expect(guess.body).toMatchObject({ found: false });
    expect(guess.body.candidates).toContain("Shree Ram Traders");
  });

  it("company B gets 'agent not connected', never company A's agent", async () => {
    const r = await api(`/companies/${B.companyId}/tally/read`, {
      token: B.token,
      body: { query: "status" },
    });
    expect(r.status).toBe(503);
    expect(r.body.agentOffline).toBe(true);
  });

  it("the agent refuses a write the cloud makes up: no preview, no post", async () => {
    const res = await cloud.hub.request(
      A.companyId,
      {
        op: "post",
        params: {
          requestId: "req_abcdefgh",
          requestedBy: A.userId,
          previewId: "pv_madeupbycloud",
          previewHash: "a".repeat(64),
        },
      },
      { userId: A.userId, via: "system" },
    );
    expect(res).toMatchObject({ ok: false, error: { code: "BAD_REQUEST" } });
  });

  it("activity comes from the agent's own history", async () => {
    const r = await api(`/companies/${A.companyId}/activity`, { token: A.token });
    expect(r.status).toBe(200);
    const ops = r.body.entries.map((e: { op: string }) => e.op);
    expect(ops).toContain("read:searchLedgers");
    expect(ops).toContain("post");
    const post = r.body.entries.find((e: { op: string }) => e.op === "post");
    expect(post.status).toBe("error");
    // Through the cloud the history has no Tally data: no details, no error text.
    expect(post.detail).toBeUndefined();
    expect(post.error).toBeUndefined();
    expect(agent.history.verify()).toBeNull();
  });
});

describe("Claude connector: OAuth 2.1 + MCP", () => {
  const redirect = "http://localhost:6274/callback";
  async function connect(email: string, password: string) {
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
    expect(reg.status).toBe(201);
    const { client_id } = (await reg.json()) as { client_id: string };
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const authorize = await fetch(
      `${cloud.url}/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state: "st8" })}`,
    );
    expect(authorize.status).toBe(200);
    expect(await authorize.text()).toContain("Sign in to TallyBridge");
    const login = await fetch(`${cloud.url}/oauth/login`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id,
        redirect_uri: redirect,
        code_challenge: challenge,
        state: "st8",
        email,
        password,
      }),
    });
    expect(login.status).toBe(302);
    const loc = new URL(login.headers.get("location")!);
    expect(loc.searchParams.get("state")).toBe("st8");
    const tokenRes = await fetch(`${cloud.url}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: loc.searchParams.get("code")!,
        code_verifier: verifier,
        client_id,
        redirect_uri: redirect,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as { access_token: string; refresh_token: string };
    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${cloud.url}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } },
      }),
    );
    return { client, tokens, client_id };
  }

  it("rejects /mcp without a token, pointing to the resource metadata", async () => {
    const r = await fetch(`${cloud.url}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("signs in, lists the tools and answers through the agent", async () => {
    const { client } = await connect("ketan@example.com", "ketan pass 123");
    // Claude is told that Tally may only be changed through TallyBridge, never by screen control.
    expect(client.getInstructions()).toContain("Never enter, change or delete anything in TallyPrime");
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual([
      "entry_status",
      "get_ledger_balance",
      "get_purchase_order",
      "get_report",
      "get_voucher",
      "list_godowns",
      "list_purchase_orders",
      "list_voucher_types",
      "list_vouchers",
      "post_entry",
      "prepare_invoice",
      "prepare_party",
      "prepare_party_gst_change",
      "prepare_purchase",
      "prepare_voucher",
      "prepare_voucher_change",
      "search_ledgers",
      "search_stock_items",
      "tally_status",
    ]);

    const ledgers = await client.callTool({
      name: "search_ledgers",
      arguments: { query: "ram", request_summary: "Find Ram parties" },
    });
    expect(JSON.stringify(ledgers.content)).toContain("Shree Ram Traders");

    const items = await client.callTool({ name: "search_stock_items", arguments: { query: "chikki" } });
    expect(JSON.stringify(items.content)).toContain("17049020");

    const vouchers = await client.callTool({
      name: "list_vouchers",
      arguments: { from: "2026-01-30", to: "2026-01-31", voucher_type: "Sales" },
    });
    const vtext = JSON.stringify(vouchers.content);
    expect(vtext).toContain("4970");
    expect(vtext).not.toContain("3036"); // outside the range

    const one = await client.callTool({
      name: "get_voucher",
      arguments: { date: "2026-01-31", voucher_type: "Sales", voucher_number: "4970" },
    });
    expect(JSON.stringify(one.content)).toContain("₹160.00");

    const tb = await client.callTool({
      name: "get_report",
      arguments: { report: "trialBalance", to: "2026-12-05" },
    });
    expect(JSON.stringify(tb.content)).toContain("₹50,59,112.40");
    await client.close();

    // The agent's history records who asked, via Claude, with Claude's summary.
    const e = agent.history.list({ limit: 20 }).find((x) => x.source === "search_ledgers");
    expect(e).toMatchObject({ via: "claude", summary: "Find Ram parties", status: "ok" });
    // The cloud logs the tool call without any Tally data.
    const audit = await api(`/companies/${A.companyId}/audit`, { token: A.token });
    const toolEvents = audit.body.events.filter((x: { kind: string }) => x.kind === "tool.call");
    expect(toolEvents.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(toolEvents)).not.toContain("Shree Ram");
  });

  it("a token for company B can't reach company A's agent", async () => {
    const { client } = await connect("bina@example.com", "another pass 22");
    const r = await client.callTool({ name: "tally_status", arguments: {} });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toContain("isn't connected");
    await client.close();
  });

  it("disabling a member revokes their Claude access immediately", async () => {
    const { client } = await connect("viv@example.com", "viewer pass 12");
    expect((await client.callTool({ name: "tally_status", arguments: {} })).isError).toBeFalsy();
    const members = await api(`/companies/${A.companyId}/members`, { token: A.token });
    const viv = members.body.members.find((m: { email: string }) => m.email === "viv@example.com");
    expect(
      (
        await api(`/companies/${A.companyId}/members/${viv.userId}`, {
          method: "PATCH",
          token: A.token,
          body: { status: "disabled" },
        })
      ).status,
    ).toBe(200);
    await expect(client.callTool({ name: "tally_status", arguments: {} })).rejects.toThrow();
    await client.close().catch(() => undefined);
  });
});
