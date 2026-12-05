/**
 * Phase 2 step 3 inside the agent: pairing, the encrypted channel, authenticator codes and the
 * permission policy. Secrets and policy changes travel only sealed between device and agent; the
 * "cloud" here is just the test passing envelopes along, and some tests make it misbehave.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
import { DEFAULT_WRITE_POLICY, type WritePolicy } from "@tally-bridge/core";
import { Poster } from "@tally-bridge/poster";
import type {
  AgentPolicy,
  PolicyDraft,
  Proposal,
  Request,
  Response,
  SecureCall,
} from "@tally-bridge/protocol";
import { EntryStore, History, RequestHandler, TallyService, Writer, totpAt } from "../src";
import type { SecurityStore } from "../src/security";
import { testChannel } from "./helpers";

const COMPANY = "Charliee TEST (Synthetic)";
const OWNER = "usr_owner001";
const ACCOUNTANT = "usr_accts001";
const LOCAL: WritePolicy = {
  ...DEFAULT_WRITE_POLICY,
  writeEnabled: true,
  writeAllowedCompanies: [COMPANY],
  allowedVoucherTypes: ["Receipt", "Payment"],
};

let clock = Date.parse("2026-12-05T10:00:00.000Z");
const now = () => clock;
let n = 0;
let handler: RequestHandler;
let security: SecurityStore;
let agentKey: string;
let history: History;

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

interface Answer {
  ok: boolean;
  nonce: string;
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
}

/** What the TallyBridge app does on its side. */
class TestDevice {
  deviceId = "";
  private keys!: CryptoKeyPair;
  publicKey = "";
  agentPub!: CryptoKey;
  lastEnvelope: Envelope | null = null;

  constructor(
    readonly userId: string,
    readonly name = "Office PC",
  ) {}

  async init() {
    this.keys = await generateKeyPair(false);
    this.publicKey = await exportPublicKey(this.keys.publicKey);
    return this;
  }

  /** Pair with a code typed in by the person. `givenAgentKey`: what the cloud told the app. */
  async pair(code: string, givenAgentKey = agentKey) {
    const mac = await pairingMac(code, "device", this.publicKey, givenAgentKey);
    const r = await send(
      {
        op: "pair",
        params: {
          devicePublicKey: this.publicKey,
          agentPublicKey: givenAgentKey,
          deviceName: this.name,
          mac,
        },
      },
      this.userId,
    );
    if (r.ok) {
      const d = r.data as { deviceId: string; agentMac: string; role: string };
      // The app checks the agent also knew the code, over the key it pinned.
      expect(d.agentMac).toBe(await pairingMac(code, "agent", givenAgentKey, this.publicKey));
      this.deviceId = d.deviceId;
      this.agentPub = await importPublicKey(givenAgentKey);
    }
    return r;
  }

  async seal(
    body: SecureCall,
    at = new Date(clock).toISOString(),
    nonce = `n_${String(++n).padStart(10, "0")}`,
  ) {
    return seal(this.keys.privateKey, this.agentPub, "toAgent", this.deviceId, { nonce, at, body });
  }

  async sendEnvelope(envelope: Envelope, asUser = this.userId) {
    this.lastEnvelope = envelope;
    return send({ op: "secure", params: { deviceId: this.deviceId, envelope } }, asUser);
  }

  /** One call through the encrypted channel; returns the agent's sealed answer, opened. */
  async call(body: SecureCall): Promise<Answer> {
    const r = await this.sendEnvelope(await this.seal(body));
    if (!r.ok) return { ok: false, nonce: "", error: { code: "OUTER", message: r.error?.message ?? "" } };
    const env = (r.data as { envelope: Envelope }).envelope;
    return (await open(this.keys.privateKey, this.agentPub, "toDevice", this.deviceId, env)) as Answer;
  }

  /** Set up the authenticator; returns the secret and backup codes. */
  async enrol() {
    const begin = await this.call({ call: "authenticator.begin" });
    expect(begin.ok).toBe(true);
    const secret = begin.data!.secret as string;
    expect(begin.data!.otpauthUri).toMatch(/^otpauth:\/\/totp\/TallyBridge/);
    const conf = await this.call({ call: "authenticator.confirm", code: totpAt(secret, clock) });
    expect(conf.ok).toBe(true);
    return { secret, backupCodes: conf.data!.backupCodes as string[] };
  }
}

let tally: MockTally | null = null;

async function setup(withTally = false) {
  clock = Date.parse("2026-12-05T10:00:00.000Z");
  const t = await testChannel(LOCAL, now);
  security = t.security;
  agentKey = t.keys.publicKeyB64;
  history = await History.open(":memory:");
  let service: TallyService;
  if (withTally) {
    tally = await startMockTally({ fixturesDirs: [DEFAULT_FIXTURES_DIR] });
    service = new TallyService({
      tally: { ...DEFAULT_CONNECTION, port: tally.port, timeoutMs: 3000, readRetries: 0 },
      defaultCompany: COMPANY,
      educational: false,
    });
  } else {
    service = new TallyService({ tally: { ...DEFAULT_CONNECTION, port: 1 }, educational: false });
  }
  const writer = new Writer(
    service,
    await EntryStore.open(":memory:"),
    LOCAL,
    new Poster(service.transport),
    t.policy,
  );
  handler = new RequestHandler(service, history, writer, t.channel);
}

/** The Super Admin's first device, paired from the Tally computer, with an authenticator. */
async function owner() {
  const code = security.newPairingCode("local", null, "local").code;
  const d = await new TestDevice(OWNER).init();
  expect((await d.pair(code)).ok).toBe(true);
  const auth = await d.enrol();
  clock += 30_000;
  return { d, ...auth };
}

const draftOf = (p: AgentPolicy): PolicyDraft => {
  const { version: _v, updatedAt: _u, updatedBy: _b, ...draft } = p;
  return draft;
};

beforeEach(async () => {
  await setup();
});
afterEach(async () => {
  await tally?.close();
  tally = null;
});

describe("pairing", () => {
  it("the first app paired with the Tally computer's code makes its user the Super Admin", async () => {
    const code = security.newPairingCode("local", null, "local").code;
    const d = await new TestDevice(OWNER).init();
    const r = await d.pair(code.toLowerCase().replace(/-/g, " "));
    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ userId: OWNER, role: "superAdmin" });
    expect(security.policy()!.superAdmin).toBe(OWNER);
    // The code is single-use.
    const again = await new TestDevice(OWNER, "Laptop").init();
    expect((await again.pair(code)).ok).toBe(false);
    // The history records the pairing but never the code.
    const h = history.list({ limit: 10 });
    expect(h.some((e) => e.op === "pair" && e.status === "ok")).toBe(true);
    expect(JSON.stringify(h)).not.toContain(code);
  });

  it("a cloud that swaps the agent's key, or the device's key, is caught", async () => {
    const code = security.newPairingCode("local", null, "local").code;
    const fake = await exportPublicKey((await generateKeyPair(true)).publicKey);
    const d = await new TestDevice(OWNER).init();
    const r = await d.pair(code, fake);
    expect(r).toMatchObject({ ok: false, error: { code: "NOT_ALLOWED" } });
    expect(r.error!.message).toMatch(/isn't this agent's/);

    // The cloud replaces the device key with its own but can't make the proof without the code.
    const mac = await pairingMac(code, "device", d.publicKey, agentKey);
    const swapped = await send(
      { op: "pair", params: { devicePublicKey: fake, agentPublicKey: agentKey, deviceName: "x", mac } },
      OWNER,
    );
    expect(swapped.ok).toBe(false);
    expect(security.devices()).toHaveLength(0);
  });

  it("wrong codes: after five in a row every open code is cancelled", async () => {
    const code = security.newPairingCode("local", null, "local").code;
    for (let i = 0; i < 5; i++) {
      const d = await new TestDevice(OWNER).init();
      expect((await d.pair("TBP-0000-0000-000" + i)).ok).toBe(false);
    }
    const d = await new TestDevice(OWNER).init();
    expect((await d.pair(code)).ok).toBe(false);
  });

  it("codes expire and pairing is only from the app", async () => {
    const code = security.newPairingCode("invite", OWNER, OWNER).code;
    const d = await new TestDevice(OWNER).init();
    const mac = await pairingMac(code, "device", d.publicKey, agentKey);
    const viaClaude = await send(
      {
        op: "pair",
        params: { devicePublicKey: d.publicKey, agentPublicKey: agentKey, deviceName: "x", mac },
      },
      OWNER,
      "claude",
    );
    expect(viaClaude.ok).toBe(false);
    clock += 11 * 60_000;
    expect((await d.pair(code)).ok).toBe(false);
  });
});

describe("the encrypted channel", () => {
  it("answers only the paired device's own user, and only fresh, untouched messages", async () => {
    const { d } = await owner();
    const me = await d.call({ call: "whoami" });
    expect(me).toMatchObject({ ok: true, data: { userId: OWNER, role: "superAdmin" } });

    // Same envelope sent again (a replay by the cloud): refused.
    const replay = await d.sendEnvelope(d.lastEnvelope!);
    expect(replay.ok).toBe(true); // the refusal itself is sealed
    // Another signed-in user can't use this device's channel.
    const other = await d.sendEnvelope(await d.seal({ call: "whoami" }), ACCOUNTANT);
    expect(other).toMatchObject({ ok: false, error: { code: "NOT_ALLOWED" } });
    // Tampered ciphertext.
    const env = await d.seal({ call: "whoami" });
    const flipped = { ...env, ct: (env.ct[0] === "A" ? "B" : "A") + env.ct.slice(1) };
    expect((await d.sendEnvelope(flipped)).ok).toBe(false);
    // An old message (clock more than 5 minutes off).
    const old = await d.sendEnvelope(
      await d.seal({ call: "whoami" }, new Date(clock - 6 * 60_000).toISOString()),
    );
    expect(old.ok).toBe(true);
  });

  it("replays and stale messages are refused inside the seal", async () => {
    const { d } = await owner();
    const env = await d.seal({ call: "whoami" }, new Date(clock).toISOString(), "n_replay0001");
    await d.sendEnvelope(env);
    const r = await d.call({ call: "whoami" });
    expect(r.ok).toBe(true);
    // Re-send the same nonce in a new envelope: the agent remembers it.
    const again = await d.sendEnvelope(
      await d.seal({ call: "whoami" }, new Date(clock).toISOString(), "n_replay0001"),
    );
    expect(again.ok).toBe(true);
    const hist = history.list({ limit: 1 })[0]!;
    expect(hist.detail).toMatchObject({ ok: false, error: "STALE" });
  });

  it("a removed device can't talk to the agent any more", async () => {
    const { d } = await owner();
    expect((await d.call({ call: "devices.revoke", deviceId: d.deviceId })).ok).toBe(true);
    const r = await d.call({ call: "whoami" });
    expect(r).toMatchObject({ ok: false, error: { code: "OUTER" } });
  });
});

describe("authenticator codes", () => {
  it("each code works once; five wrong codes lock for 15 minutes", async () => {
    const { d, secret } = await owner();
    const code = totpAt(secret, clock);
    const inv1 = await d.call({ call: "devices.invite", userId: ACCOUNTANT, code });
    expect(inv1.ok).toBe(true);
    expect(inv1.data!.pairingCode).toMatch(/^TBP-/);
    const inv2 = await d.call({ call: "devices.invite", userId: ACCOUNTANT, code });
    expect(inv2).toMatchObject({ ok: false, error: { code: "CODE_INVALID" } });
    for (let i = 0; i < 4; i++) await d.call({ call: "devices.invite", userId: ACCOUNTANT, code: "000000" });
    clock += 30_000;
    const locked = await d.call({ call: "devices.invite", userId: ACCOUNTANT, code: totpAt(secret, clock) });
    expect(locked).toMatchObject({ ok: false, error: { code: "LOCKED" } });
    clock += 16 * 60_000;
    expect(
      (await d.call({ call: "devices.invite", userId: ACCOUNTANT, code: totpAt(secret, clock) })).ok,
    ).toBe(true);
  });

  it("an invited person pairs with their own code, then the Super Admin can reset their authenticator", async () => {
    const { d, secret } = await owner();
    const inv = await d.call({ call: "devices.invite", userId: ACCOUNTANT, code: totpAt(secret, clock) });
    const pc = inv.data!.pairingCode as string;
    // Someone else can't use it.
    expect((await (await new TestDevice("usr_someone1").init()).pair(pc)).ok).toBe(false);

    const inv2 = await d.call({
      call: "devices.invite",
      userId: ACCOUNTANT,
      code: totpAt(secret, (clock += 30_000)),
    });
    const acc = await new TestDevice(ACCOUNTANT, "Accounts phone").init();
    const paired = await acc.pair(inv2.data!.pairingCode as string);
    expect(paired.data).toMatchObject({ role: "user" });
    await acc.enrol();
    expect((await acc.call({ call: "whoami" })).data).toMatchObject({ authenticator: { enrolled: true } });

    // Only the Super Admin resets others; they can't reset themselves this way.
    expect((await acc.call({ call: "authenticator.reset", userId: OWNER, code: "123456" })).error!.code).toBe(
      "NOT_ALLOWED",
    );
    clock += 30_000;
    const self = await d.call({ call: "authenticator.reset", userId: OWNER, code: totpAt(secret, clock) });
    expect(self.error!.code).toBe("NOT_ALLOWED");
    const reset = await d.call({
      call: "authenticator.reset",
      userId: ACCOUNTANT,
      code: totpAt(secret, clock),
    });
    expect(reset).toMatchObject({ ok: true, data: { cleared: true } });
    expect((await acc.call({ call: "whoami" })).data).toMatchObject({ authenticator: { enrolled: false } });

    // The Super Admin sees every device; the accountant only their own.
    expect(((await d.call({ call: "devices.list" })).data!.devices as unknown[]).length).toBe(2);
    expect(((await acc.call({ call: "devices.list" })).data!.devices as unknown[]).length).toBe(1);
  });

  it("a backup code clears your own authenticator once; history never holds codes or secrets", async () => {
    const { d, secret, backupCodes } = await owner();
    expect(backupCodes).toHaveLength(10);
    expect((await d.call({ call: "authenticator.recover", backupCode: "ZZZZ-ZZZZ" })).ok).toBe(false);
    const r = await d.call({ call: "authenticator.recover", backupCode: backupCodes[3]!.toLowerCase() });
    expect(r.ok).toBe(true);
    expect((await d.call({ call: "whoami" })).data).toMatchObject({ authenticator: { enrolled: false } });
    const again = await d.enrol();
    expect(again.secret).not.toBe(secret);
    const all = JSON.stringify(history.list({ limit: 100 }));
    for (const s of [secret, again.secret, ...backupCodes, ...again.backupCodes])
      expect(all).not.toContain(s);
  });
});

describe("the permission policy", () => {
  it("only the Super Admin changes it, with their code, from the latest version", async () => {
    const { d, secret } = await owner();
    const got = await d.call({ call: "policy.get" });
    const policy = got.data!.policy as AgentPolicy;
    expect(got.data!.local).toMatchObject({ writeEnabled: true, testCompaniesOnly: true });
    const draft = { ...draftOf(policy), admins: [ACCOUNTANT] };

    const noCode = await d.call({
      call: "policy.apply",
      baseVersion: policy.version,
      policy: draft,
      code: "000000",
    });
    expect(noCode.error!.code).toBe("CODE_INVALID");
    const stale = await d.call({
      call: "policy.apply",
      baseVersion: policy.version - 1,
      policy: draft,
      code: totpAt(secret, clock),
    });
    expect(stale.error!.code).toBe("STALE");
    const loose = await d.call({
      call: "policy.apply",
      baseVersion: policy.version,
      policy: {
        ...draft,
        operations: { ...draft.operations, "create:receipt": { level: "direct", directCapPaise: 100 } },
        users: { [ACCOUNTANT]: { "create:receipt": { level: "direct", directCapPaise: null } } },
      },
      code: totpAt(secret, clock),
    });
    expect(loose.error!.code).toBe("BAD_REQUEST");
    const ok = await d.call({
      call: "policy.apply",
      baseVersion: policy.version,
      policy: draft,
      code: totpAt(secret, clock),
    });
    expect(ok).toMatchObject({
      ok: true,
      data: { policy: { version: policy.version + 1, admins: [ACCOUNTANT] } },
    });
    expect(security.policy()!.updatedBy).toBe(OWNER);

    // An Admin can read it but not change it.
    clock += 30_000;
    const inv = await d.call({ call: "devices.invite", userId: ACCOUNTANT, code: totpAt(secret, clock) });
    const acc = await new TestDevice(ACCOUNTANT).init();
    expect((await acc.pair(inv.data!.pairingCode as string)).data).toMatchObject({ role: "admin" });
    expect((await acc.call({ call: "policy.get" })).ok).toBe(true);
    const byAdmin = await acc.call({
      call: "policy.apply",
      baseVersion: policy.version + 1,
      policy: draft,
      code: "123456",
    });
    expect(byAdmin.error!.code).toBe("NOT_ALLOWED");
  });

  it("the agent's writes follow the policy in force", async () => {
    await setup(true);
    const { d, secret } = await owner();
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
    const prepare = async (userId: string) => {
      const r = await send(
        { op: "prepare", params: { requestId: `req_p${++n}xxxxx`, requestedBy: userId, proposal: receipt } },
        userId,
        "claude",
      );
      return r.data as { status: string; level: string; summary: string };
    };
    expect((await prepare(ACCOUNTANT)).status).toBe("ready");

    const policy = security.policy()!;
    const draft = draftOf(policy);
    draft.users = { [ACCOUNTANT]: { "create:receipt": { level: "direct", directCapPaise: 50_000 } } };
    const r = await d.call({
      call: "policy.apply",
      baseVersion: policy.version,
      policy: draft,
      code: totpAt(secret, clock),
    });
    expect(r.ok).toBe(true);
    // ₹1,000 is above the accountant's own ₹500 cap; the owner has no personal cap.
    expect(await prepare(ACCOUNTANT)).toMatchObject({ status: "ready", level: "approval" });
    expect(await prepare(OWNER)).toMatchObject({ status: "ready", level: "direct" });

    clock += 30_000;
    const off = draftOf(security.policy()!);
    off.operations["create:receipt"] = { level: "off", directCapPaise: null };
    off.users = {}; // a personal rule looser than "off" would be refused
    const r2 = await d.call({
      call: "policy.apply",
      baseVersion: security.policy()!.version,
      policy: off,
      code: totpAt(secret, clock),
    });
    expect(r2.error).toBeUndefined();
    const blocked = await prepare(OWNER);
    expect(blocked.status).toBe("blocked");
    expect(blocked.summary).toMatch(/switched off in Permissions/);
  });
});
