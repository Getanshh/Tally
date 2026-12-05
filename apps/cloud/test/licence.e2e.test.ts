/**
 * Phase 5 step 1: licences and accounts. The licence gate sits in front of every path to the agent
 * (app reads, the Claude connector), grace keeps working, suspension and expiry stop it. The
 * operator API needs its token. Deleting an account or a company erases the people and
 * connections and never touches another company (safety rule 11).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startCloud, type RunningCloud } from "../src";
import { licenceState, LICENCE_GRACE_DAYS } from "../src/store";
import WebSocket from "ws";
import { startAgent } from "@tally-bridge/agent";
import { DEFAULT_CONNECTION } from "@tally-bridge/tally-client";

const redirect = "http://localhost:6274/callback";
const OPERATOR_TOKEN = randomBytes(24).toString("base64url");
const METRICS_TOKEN = randomBytes(24).toString("base64url");
let cloud: RunningCloud;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON in tests
type Loose = Record<string, any>;
const call = async (
  path: string,
  init: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {},
) => {
  const res = await fetch(`${cloud.url}${path}`, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      ...init.headers,
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Loose };
};
const api = (path: string, init: Parameters<typeof call>[1] = {}) => call(`/api${path}`, init);
const op = (path: string, init: Parameters<typeof call>[1] = {}) =>
  call(`/operator/api${path}`, { ...init, token: init.token ?? OPERATOR_TOKEN });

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

const daysFromNow = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);

let A: { token: string; companyId: string; userId: string };
let B: { token: string; companyId: string };

beforeAll(async () => {
  cloud = await startCloud(
    {
      port: 0,
      publicUrl: "http://localhost:0",
      databaseUrl: null,
      pgliteDir: "memory",
      allowedOrigins: [],
      trialDays: 30,
      operatorTokenSha256: createHash("sha256").update(OPERATOR_TOKEN).digest("hex"),
      metricsTokenSha256: createHash("sha256").update(METRICS_TOKEN).digest("hex"),
    },
    { quiet: true },
  );
  (cloud as unknown as { url: string }).url = `http://localhost:${cloud.port}`;
  const a = await api("/signup", {
    body: {
      companyName: "Licence TEST Co",
      name: "Asha",
      email: "asha@example.com",
      password: "asha pass 123",
    },
  });
  const b = await api("/signup", {
    body: {
      companyName: "Other TEST Co",
      name: "Bala",
      email: "bala@example.com",
      password: "bala pass 123",
    },
  });
  A = { token: a.body.token, companyId: a.body.companies[0].companyId, userId: a.body.user.id };
  B = { token: b.body.token, companyId: b.body.companies[0].companyId };
}, 60_000);

afterAll(async () => {
  await cloud?.close();
});

describe("licence state", () => {
  const lic = (days: number, status = "active") => ({
    plan: "standard",
    status,
    seats: 5,
    expires_at: new Date(Date.now() + days * 86_400_000).toISOString(),
  });
  it("is active before expiry, grace for a week after, then expired; suspended wins", () => {
    expect(licenceState(lic(10)).state).toBe("active");
    expect(licenceState(lic(-1)).state).toBe("grace");
    expect(licenceState(lic(-(LICENCE_GRACE_DAYS + 1))).state).toBe("expired");
    expect(licenceState(lic(10, "suspended")).state).toBe("suspended");
    expect(licenceState(null).state).toBe("expired");
  });
});

describe("operator API", () => {
  it("needs the operator token", async () => {
    expect((await op("/companies", { token: "x".repeat(40) })).status).toBe(401);
    expect((await call("/operator/api/companies")).status).toBe(401);
  });
  it("lists companies with licence and agent facts, and no Tally data", async () => {
    const r = await op("/companies");
    expect(r.status).toBe(200);
    const mine = r.body.companies.find((c: Loose) => c.companyId === A.companyId);
    expect(mine).toMatchObject({
      name: "Licence TEST Co",
      ownerEmail: "asha@example.com",
      members: 1,
      agents: 0,
    });
    expect(mine.licence).toMatchObject({ plan: "trial", state: "active", seats: expect.any(Number) });
  });
  it("refuses bad changes and seats below the people already active", async () => {
    expect((await op(`/companies/${A.companyId}/licence`, { method: "PATCH", body: {} })).status).toBe(400);
    expect(
      (await op(`/companies/${A.companyId}/licence`, { method: "PATCH", body: { plan: "gold" } })).status,
    ).toBe(400);
    expect((await op(`/companies/nope/licence`, { method: "PATCH", body: { seats: 3 } })).status).toBe(404);
    await api(`/companies/${A.companyId}/members`, {
      token: A.token,
      body: { email: "u1@example.com", name: "U1", role: "user", password: "user one pass" },
    });
    const low = await op(`/companies/${A.companyId}/licence`, { method: "PATCH", body: { seats: 1 } });
    expect(low.status).toBe(409);
  });
  it("changes a licence and writes it to that company's audit log only", async () => {
    const r = await op(`/companies/${A.companyId}/licence`, {
      method: "PATCH",
      body: { plan: "standard", seats: 2, expiresAt: daysFromNow(200) },
      headers: { "x-operator-name": "Support One" },
    });
    expect(r.status).toBe(200);
    const ov = await api(`/companies/${A.companyId}`, { token: A.token });
    expect(ov.body.licence).toMatchObject({ plan: "standard", seats: 2, state: "active", graceDays: 7 });
    const auditA = await api(`/companies/${A.companyId}/audit`, { token: A.token });
    const auditB = await api(`/companies/${B.companyId}/audit`, { token: B.token });
    const kinds = (x: Loose) => JSON.stringify(x.body);
    expect(kinds(auditA)).toContain("licence.changed");
    expect(kinds(auditA)).toContain("operator:Support One");
    expect(kinds(auditB)).not.toContain("licence.changed");
  });
});

describe("seats", () => {
  it("can't add or re-enable people beyond the seats", async () => {
    const full = await api(`/companies/${A.companyId}/members`, {
      token: A.token,
      body: { email: "u2@example.com", name: "U2", role: "user", password: "user two pass" },
    });
    expect(full.status).toBe(403);
    const members = (await api(`/companies/${A.companyId}/members`, { token: A.token })).body
      .members as Loose[];
    const u1 = members.find((m) => m.email === "u1@example.com")!;
    expect(
      (
        await api(`/companies/${A.companyId}/members/${u1.userId}`, {
          method: "PATCH",
          token: A.token,
          body: { status: "disabled" },
        })
      ).status,
    ).toBe(200);
    await op(`/companies/${A.companyId}/licence`, { method: "PATCH", body: { seats: 1 } });
    const again = await api(`/companies/${A.companyId}/members/${u1.userId}`, {
      method: "PATCH",
      token: A.token,
      body: { status: "active" },
    });
    expect(again.status).toBe(403);
    expect(again.body.error).toContain("allows 1");
    await op(`/companies/${A.companyId}/licence`, { method: "PATCH", body: { seats: 5 } });
  });
});

describe("licence gate", () => {
  const read = (token: string, companyId: string) =>
    api(`/companies/${companyId}/tally/read`, { token, body: { query: "status" } });

  it("lets requests through while active or in grace (the agent is simply offline here)", async () => {
    expect((await read(A.token, A.companyId)).status).toBe(503);
    await op(`/companies/${A.companyId}/licence`, { method: "PATCH", body: { expiresAt: daysFromNow(-2) } });
    const ov = await api(`/companies/${A.companyId}`, { token: A.token });
    expect(ov.body.licence.state).toBe("grace");
    expect((await read(A.token, A.companyId)).status).toBe(503);
  });
  it("stops every request once expired, with a plain reason, in the app and in Claude", async () => {
    await op(`/companies/${A.companyId}/licence`, { method: "PATCH", body: { expiresAt: daysFromNow(-30) } });
    const r = await read(A.token, A.companyId);
    expect(r.status).toBe(402);
    expect(r.body).toMatchObject({ licence: true });
    expect(r.body.error).toContain("expired");
    // Another company is untouched.
    expect((await read(B.token, B.companyId)).status).toBe(503);

    const claude = await connect("asha@example.com", "asha pass 123");
    try {
      const out = await claude.callTool({ name: "tally_status", arguments: {} });
      expect(out.isError).toBe(true);
      expect(JSON.stringify(out.content)).toContain("expired");
    } finally {
      await claude.close();
    }
  });
  it("stops requests while suspended and lets them through again when reactivated", async () => {
    await op(`/companies/${A.companyId}/licence`, {
      method: "PATCH",
      body: { expiresAt: daysFromNow(100), status: "suspended" },
    });
    const r = await read(A.token, A.companyId);
    expect(r.status).toBe(402);
    expect(r.body.error).toContain("suspended");
    await op(`/companies/${A.companyId}/licence`, { method: "PATCH", body: { status: "active" } });
    expect((await read(A.token, A.companyId)).status).toBe(503);
  });
});

describe("deleting", () => {
  it("won't delete an account that still owns a company with other people, even disabled ones", async () => {
    const r = await api("/me", { method: "DELETE", token: A.token, body: { password: "asha pass 123" } });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("Licence TEST Co");
  });
  it("needs the right password, and only the Super Admin can delete the company", async () => {
    expect(
      (
        await api(`/companies/${A.companyId}`, {
          method: "DELETE",
          token: A.token,
          body: { password: "wrong one" },
        })
      ).status,
    ).toBe(403);
    const members = (await api(`/companies/${A.companyId}/members`, { token: A.token })).body
      .members as Loose[];
    const u1id = members.find((m) => m.email === "u1@example.com")!.userId as string;
    await api(`/companies/${A.companyId}/members/${u1id}`, {
      method: "PATCH",
      token: A.token,
      body: { status: "active" },
    });
    const u1 = await api("/login", { body: { email: "u1@example.com", password: "user one pass" } });
    expect(u1.status).toBe(200);
    expect(
      (
        await api(`/companies/${A.companyId}`, {
          method: "DELETE",
          token: u1.body.token,
          body: { password: "user one pass" },
        })
      ).status,
    ).toBe(403);
    // Someone else's company is not even visible.
    expect(
      (
        await api(`/companies/${B.companyId}`, {
          method: "DELETE",
          token: A.token,
          body: { password: "asha pass 123" },
        })
      ).status,
    ).toBe(404);
  });
  it("deletes the company: people lose access, the operator no longer lists it, the other company stays", async () => {
    const r = await api(`/companies/${A.companyId}`, {
      method: "DELETE",
      token: A.token,
      body: { password: "asha pass 123" },
    });
    expect(r.status).toBe(200);
    expect(r.body.companies).toEqual([]);
    expect((await api(`/companies/${A.companyId}`, { token: A.token })).status).toBe(404);
    const listed = (await op("/companies")).body.companies.map((c: Loose) => c.companyId);
    expect(listed).not.toContain(A.companyId);
    expect(listed).toContain(B.companyId);
    expect((await api(`/companies/${B.companyId}`, { token: B.token })).status).toBe(200);
  });
  it("deletes an account: the person can't sign in and the email is free again", async () => {
    const r = await api("/me", { method: "DELETE", token: B.token, body: { password: "bala pass 123" } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ deleted: true, companiesDeleted: 1 });
    expect((await api("/me", { token: B.token })).status).toBe(401);
    expect(
      (await api("/login", { body: { email: "bala@example.com", password: "bala pass 123" } })).status,
    ).toBe(401);
    const again = await api("/signup", {
      body: {
        companyName: "Fresh TEST Co",
        name: "Bala",
        email: "bala@example.com",
        password: "bala pass 456",
      },
    });
    expect(again.status).toBe(201);
  });
});

describe("monitoring", () => {
  it("health checks the database; metrics need their own token and carry no names", async () => {
    expect((await call("/health")).body).toMatchObject({ ok: true });
    expect((await call("/metrics")).status).toBe(401);
    expect((await call("/metrics", { token: OPERATOR_TOKEN })).status).toBe(401);
    const res = await fetch(`${cloud.url}/metrics`, {
      headers: { authorization: `Bearer ${METRICS_TOKEN}` },
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toMatch(/tallybridge_relay_total\{outcome="licence"\} [1-9]/);
    expect(text).toMatch(/tallybridge_relay_total\{outcome="offline"\} [1-9]/);
    expect(text).toContain('tallybridge_http_responses_total{group="api",class="2xx"}');
    expect(text).not.toContain("TEST Co");
    expect(text).not.toContain("@example.com");
  });
});

describe("headers", () => {
  it("no page can be framed and pages run no scripts", async () => {
    const res = await fetch(`${cloud.url}/health`);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("content-security-policy")).not.toContain("script-src");
    const op = await fetch(`${cloud.url}/operator`);
    expect(op.headers.get("content-security-policy")).toContain("script-src 'unsafe-inline'");
  });
});

describe("agent connections", () => {
  const upgrade = (headers: Record<string, string>) =>
    new Promise<number>((resolve) => {
      const ws = new WebSocket(`${cloud.url.replace("http", "ws")}/agent`, { headers });
      ws.on("unexpected-response", (req, res) => {
        resolve(res.statusCode ?? 0);
        req.destroy();
      });
      ws.on("open", () => {
        resolve(101);
        ws.close();
      });
      ws.on("error", () => undefined);
    });
  it("no WebSocket without a valid agent token", async () => {
    expect(await upgrade({})).toBe(401);
    expect(await upgrade({ authorization: `Bearer ${"x".repeat(43)}` })).toBe(401);
  });
  it("an agent with a refused token stops and says so, instead of retrying", async () => {
    const logs: string[] = [];
    const agent = await startAgent({
      cloudUrl: cloud.url,
      token: "y".repeat(43),
      agentId: "agt_nobody",
      companyId: "cmp_nobody",
      historyPath: ":memory:",
      tally: { ...DEFAULT_CONNECTION, port: 1, readRetries: 0 },
      log: (m) => logs.push(m),
    });
    try {
      for (let i = 0; i < 50 && agent.connection.state !== "rejected"; i++)
        await new Promise((r) => setTimeout(r, 100));
      expect(agent.connection.state).toBe("rejected");
      expect(logs.join("\n")).toContain("Enrol the agent again");
      expect(logs.join("\n")).not.toContain("retrying");
    } finally {
      agent.stop();
    }
  });
});

describe("deleting an account on the web (no app needed)", () => {
  const form = (fields: Record<string, string>) =>
    fetch(`${cloud.url}/account/delete`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields),
    });
  it("needs the password and DELETE, then erases the account", async () => {
    await api("/signup", {
      body: { companyName: "Web TEST Co", name: "Wen", email: "wen@example.com", password: "wen pass 1234" },
    });
    const page = await fetch(`${cloud.url}/account/delete`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Delete your TallyBridge account");
    expect((await form({ email: "wen@example.com", password: "wen pass 1234", confirm: "no" })).status).toBe(
      400,
    );
    const wrong = await form({ email: "wen@example.com", password: "nope nope", confirm: "DELETE" });
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain("incorrect");
    const ok = await form({ email: "wen@example.com", password: "wen pass 1234", confirm: "DELETE" });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("Your account is deleted");
    expect(
      (await api("/login", { body: { email: "wen@example.com", password: "wen pass 1234" } })).status,
    ).toBe(401);
  });
});
