/**
 * Phase 2 step 3 end to end: app → cloud → agent for pairing and the encrypted channel.
 * The cloud only relays: it never sees the pairing code, authenticator codes or the policy in
 * clear, and it can't route one company's messages to another company's agent (rules 1, 11–13).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  exportPublicKey,
  generateKeyPair,
  importPublicKey,
  open,
  pairingMac,
  seal,
  type Envelope,
} from "@tally-bridge/crypto";
import { DEFAULT_FIXTURES_DIR, startMockTally, type MockTally } from "@tally-bridge/mock-tally";
import { DEFAULT_CONNECTION } from "@tally-bridge/tally-client";
import { startAgent, totpAt, type RunningAgent } from "@tally-bridge/agent";
import type { AgentPolicy, SecureCall } from "@tally-bridge/protocol";
import { startCloud, type RunningCloud } from "../src";
import { PUSH_TEXT, type PushMessage } from "../src/push";
import { ApiError, SecureError, createApi, pairWithAgent, sealedCall } from "@tally-bridge/app-client";

const COMPANY = "Charliee TEST (Synthetic)";
let cloud: RunningCloud;
let tally: MockTally;
let agent: RunningAgent;
let A: { token: string; companyId: string; userId: string };
let B: { token: string; companyId: string; userId: string };
const pushed: PushMessage[] = [];
let K: { token: string };

const api = async (path: string, init: { token?: string; body?: unknown } = {}) => {
  const res = await fetch(`http://localhost:${cloud.port}/api${path}`, {
    method: init.body ? "POST" : "GET",
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON in tests
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

interface Answer {
  status: number;
  ok: boolean;
  envelope?: Envelope;
  outerError?: string;
  data?: Record<string, unknown>;
  error?: { code: string };
}

/** The app's side: a key pair, pairing, and sealed calls through the cloud. */
class App {
  keys!: CryptoKeyPair;
  pub = "";
  deviceId = "";
  agentPub!: CryptoKey;
  constructor(
    readonly token: string,
    readonly companyId: string,
  ) {}
  async init() {
    this.keys = await generateKeyPair(false);
    this.pub = await exportPublicKey(this.keys.publicKey);
    return this;
  }
  async pair(code: string, agentKey: string) {
    const mac = await pairingMac(code, "device", this.pub, agentKey);
    const r = await api(`/companies/${this.companyId}/devices/pair`, {
      token: this.token,
      body: { devicePublicKey: this.pub, agentPublicKey: agentKey, deviceName: "Browser", mac },
    });
    if (r.status === 200) {
      expect(r.body.agentMac).toBe(await pairingMac(code, "agent", agentKey, this.pub));
      this.deviceId = r.body.deviceId as string;
      this.agentPub = await importPublicKey(agentKey);
    }
    return r;
  }
  async call(body: SecureCall, token = this.token): Promise<Answer> {
    const envelope = await seal(this.keys.privateKey, this.agentPub, "toAgent", this.deviceId, {
      nonce: `n_${Math.random().toString(36).slice(2, 12)}`,
      at: new Date().toISOString(),
      body,
    });
    const r = await api(`/companies/${this.companyId}/secure`, {
      token,
      body: { deviceId: this.deviceId, envelope },
    });
    if (r.status !== 200) return { status: r.status, ok: false, outerError: r.body.error as string };
    const answer = (await open(
      this.keys.privateKey,
      this.agentPub,
      "toDevice",
      this.deviceId,
      r.body.envelope as Envelope,
    )) as { ok: boolean; data?: Record<string, unknown>; error?: { code: string } };
    return { status: 200, envelope: r.body.envelope as Envelope, ...answer };
  }
}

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
    {
      quiet: true,
      pushSender: {
        send: async (m) => {
          pushed.push(...m);
          return { invalid: m.filter((x) => x.to.includes("Gone")).map((x) => x.to) };
        },
      },
    },
  );
  tally = await startMockTally({ fixturesDirs: [DEFAULT_FIXTURES_DIR] });
  const a = await api("/signup", {
    body: {
      companyName: "Charliee TEST Co",
      name: "Owner",
      email: "o@example.com",
      password: "correct horse 1",
    },
  });
  const b = await api("/signup", {
    body: { companyName: "Other Foods", name: "Bina", email: "b@example.com", password: "another pass 22" },
  });
  A = { token: a.body.token, companyId: a.body.companies[0].companyId, userId: a.body.user.id };
  B = { token: b.body.token, companyId: b.body.companies[0].companyId, userId: b.body.user.id };
  await api(`/companies/${A.companyId}/members`, {
    token: A.token,
    body: { email: "k@example.com", name: "K", role: "user", password: "ketan pass 123" },
  });
  K = {
    token: (await api("/login", { body: { email: "k@example.com", password: "ketan pass 123" } })).body.token,
  };

  const code = await api(`/companies/${A.companyId}/agents/enrolment-code`, { token: A.token, body: {} });
  const enrol = await api("/agent/enrol", {
    body: { code: code.body.code, name: "Test PC", version: "0.2.0" },
  });
  agent = await startAgent({
    cloudUrl: `http://localhost:${cloud.port}`,
    token: enrol.body.token,
    agentId: enrol.body.agentId,
    companyId: enrol.body.companyId,
    historyPath: ":memory:",
    tally: { ...DEFAULT_CONNECTION, port: tally.port, readRetries: 0 },
    defaultCompany: COMPANY,
    log: () => undefined,
  });
  await agent.connection.waitOnline();
}, 60_000);

afterAll(async () => {
  agent?.stop();
  await tally?.close();
  await cloud?.close();
});

describe("pairing and the encrypted channel through the cloud", () => {
  let owner: App;
  let secret = "";
  let agentKey = "";

  it("the overview shows the agent's public key and that pairing is open", async () => {
    const o = await api(`/companies/${A.companyId}`, { token: A.token });
    const info = o.body.agent.agents[0];
    expect(info.publicKey).toBe(agent.keys.publicKeyB64);
    expect(info.pairingOpen).toBe(true);
    expect(info.policyVersion).toBe(1);
    agentKey = info.publicKey as string;
    expect(agent.firstPairingCode).toMatch(/^TBP-/);
  });

  it("the owner pairs with the code from the Tally computer and becomes Super Admin", async () => {
    owner = await new App(A.token, A.companyId).init();
    const r = await owner.pair(agent.firstPairingCode!, agentKey);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ role: "superAdmin", userId: A.userId });
    const me = await owner.call({ call: "whoami" });
    expect(me).toMatchObject({ ok: true, data: { role: "superAdmin" } });
    // The cloud saw only ciphertext.
    expect(JSON.stringify(me.envelope)).not.toContain("superAdmin");
  });

  it("authenticator setup and a policy change, sealed end to end", async () => {
    const begin = await owner.call({ call: "authenticator.begin" });
    secret = begin.data!.secret as string;
    const conf = await owner.call({ call: "authenticator.confirm", code: totpAt(secret, Date.now()) });
    expect(conf.ok).toBe(true);
    const got = await owner.call({ call: "policy.get" });
    const p = got.data!.policy as AgentPolicy;
    const { version: _v, updatedAt: _u, updatedBy: _b, ...draft } = p;
    draft.allowedVoucherTypes = ["Receipt"];
    // A fresh code: the confirm above used the current one (each code works once).
    const nextStep = (Math.floor(Date.now() / 30_000) + 1) * 30_000;
    const applied = await owner.call({
      call: "policy.apply",
      baseVersion: p.version,
      policy: draft,
      code: totpAt(secret, nextStep),
    });
    expect(applied).toMatchObject({ ok: true, data: { policy: { version: p.version + 1 } } });
    await new Promise((r) => setTimeout(r, 50));
    const o = await api(`/companies/${A.companyId}`, { token: A.token });
    expect(o.body.agent.agents[0].policyVersion).toBe(p.version + 1);
    expect(o.body.agent.agents[0].pairingOpen).toBe(false);
    // The cloud's audit log names the pairing, never codes or the policy.
    const audit = JSON.stringify((await api(`/companies/${A.companyId}/audit`, { token: A.token })).body);
    expect(audit).toContain("device.paired");
    expect(audit).not.toContain(secret);
    expect(audit).not.toContain("Receipt");
  });

  it("another member can't use the owner's device; a swapped agent key is refused", async () => {
    const asKetan = await owner.call({ call: "whoami" }, K.token);
    expect(asKetan.status).toBe(422);
    const fake = await exportPublicKey((await generateKeyPair(true)).publicKey);
    const app = await new App(K.token, A.companyId).init();
    const r = await app.pair("TBP-AAAA-BBBB-CCCC", fake);
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/isn't this agent's/);
  });

  it("the shared app client (desktop and mobile) talks to the agent the same way", async () => {
    const base = `http://localhost:${cloud.port}/api`;
    const asOwner = createApi(base, () => A.token);
    const device = { deviceId: owner.deviceId, privateKey: owner.keys.privateKey, agentPublicKey: agentKey };
    const me = await sealedCall<{ role: string }>(asOwner, A.companyId, device, { call: "whoami" }, agentKey);
    expect(me.role).toBe("superAdmin");
    // A different key reported by the cloud: nothing is sent.
    await expect(
      sealedCall(asOwner, A.companyId, device, { call: "whoami" }, "x".repeat(87)),
    ).rejects.toMatchObject({ code: "AGENT_KEY_CHANGED" });
    // Pairing with a key that isn't the agent's is refused before anything is stored.
    const fake = await exportPublicKey((await generateKeyPair(true)).publicKey);
    const err = await pairWithAgent(
      createApi(base, () => K.token),
      {
        companyId: A.companyId,
        code: "TBP-AAAA-BBBB-CCCC",
        agentPublicKey: fake,
        deviceName: "Phone",
        extractable: true,
      },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(422);
    expect(SecureError).toBeDefined();
  });

  it("another company can't reach this company's agent", async () => {
    const before = agent.history.list({ limit: 200 }).length;
    const intruder = await new App(B.token, A.companyId).init();
    // Not a member: the cloud doesn't even say the company exists.
    expect((await intruder.pair("TBP-AAAA-BBBB-CCCC", agentKey)).status).toBe(404);
    const r = await api(`/companies/${A.companyId}/secure`, {
      token: B.token,
      body: {
        deviceId: owner.deviceId,
        envelope: { v: 1, salt: "s".repeat(22), iv: "i".repeat(16), ct: "c".repeat(40) },
      },
    });
    expect(r.status).toBe(404);
    // B's own company has no agent: its request goes nowhere near A's agent.
    const own = await new App(B.token, B.companyId).init();
    expect((await own.pair("TBP-AAAA-BBBB-CCCC", agentKey)).status).toBe(503);
    expect(agent.history.list({ limit: 200 }).length).toBe(before);
  });
});

describe("push notifications to the mobile app", () => {
  const tok = (s: string) => `ExponentPushToken[${s.padEnd(22, "x")}]`;
  const register = (token: string, companyId: string, push: string) =>
    api(`/companies/${companyId}/push-tokens`, { token, body: { token: push, platform: "android" } });
  const settle = () => new Promise((r) => setTimeout(r, 300));

  it("registers tokens only for members, in their own company", async () => {
    expect((await register(A.token, A.companyId, tok("ownerPhone"))).status).toBe(201);
    expect((await register(B.token, B.companyId, tok("binaPhone"))).status).toBe(201);
    expect((await register(B.token, A.companyId, tok("binaSneaky"))).status).toBe(404);
    expect((await register(A.token, A.companyId, "not-a-token")).status).toBe(400);
  });

  it("sends a fixed message with no Tally data, only to members of the agent's company", async () => {
    pushed.length = 0;
    // The agent names who should look; a user ID from another company is ignored (rule 11).
    agent.connection.event("approvalPending", `${A.userId},${B.userId}`);
    await settle();
    expect(pushed).toEqual([
      {
        to: tok("ownerPhone"),
        title: "TallyBridge",
        body: PUSH_TEXT.approvalPending,
        data: { companyId: A.companyId, screen: "approvals" },
      },
    ]);
  });

  it("forgets tokens the push service says are gone, and removed tokens get nothing", async () => {
    await register(A.token, A.companyId, tok("ownerGone"));
    pushed.length = 0;
    agent.connection.event("approvalDecided", A.userId);
    await settle();
    expect(pushed.map((p) => p.to).sort()).toEqual([tok("ownerGone"), tok("ownerPhone")].sort());
    pushed.length = 0;
    agent.connection.event("approvalDecided", A.userId);
    await settle();
    expect(pushed.map((p) => p.to)).toEqual([tok("ownerPhone")]);

    const del = await fetch(`http://localhost:${cloud.port}/api/companies/${A.companyId}/push-tokens`, {
      method: "DELETE",
      headers: { "content-type": "application/json", authorization: `Bearer ${A.token}` },
      body: JSON.stringify({ token: tok("ownerPhone") }),
    });
    expect(del.status).toBe(200);
    pushed.length = 0;
    agent.connection.event("approvalDecided", A.userId);
    await settle();
    expect(pushed).toEqual([]);
  });
});
