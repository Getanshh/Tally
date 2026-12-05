/**
 * Secrets at rest (Phase 5): the data key, the identity (agent token), the agent's private key and
 * the authenticator secrets are never written in the clear, older plain files are sealed on first
 * use, and a data folder copied to a computer with different protection is refused.
 * A stand-in for DPAPI is used here; real DPAPI is VERIFY P1.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadAgentKeys, loadIdentity, saveIdentity, Sealer, SecurityStore, type Protector } from "../src";
import { totpAt } from "../src/totp";

/** Pretend DPAPI: reversible, but the blob never equals the input. */
const fakeDpapi: Protector = {
  kind: "dpapi",
  protect: (b) => Buffer.from([0x7a, ...b.map((x) => x ^ 0x5c)]),
  unprotect: (b) => Buffer.from(b.subarray(1).map((x) => x ^ 0x5c)),
};
const dir = () => mkdtempSync(join(tmpdir(), "tb-protect-"));
const identity = {
  agentId: "agt_test",
  companyId: "cmp_test",
  companyName: "Charliee TEST (Synthetic)",
  token: "agent-token-".padEnd(48, "x"),
  cloudUrl: "http://localhost:8787",
};

describe("data key and sealing", () => {
  it("seals and opens; a changed byte is refused; plain values pass through", () => {
    const d = dir();
    const s = Sealer.load(join(d, "data-key.json"), fakeDpapi);
    const sealed = s.seal("JBSWY3DPEHPK3PXP");
    expect(sealed).not.toContain("JBSWY3DPEHPK3PXP");
    expect(s.open(sealed)).toBe("JBSWY3DPEHPK3PXP");
    const raw = Buffer.from(sealed.slice(5), "base64");
    raw[raw.length - 1] = raw[raw.length - 1]! ^ 1;
    expect(() => s.open(`tbs1:${raw.toString("base64")}`)).toThrow();
    expect(s.open("old-plain")).toBe("old-plain");
    // The same key comes back next time.
    expect(Sealer.load(join(d, "data-key.json"), fakeDpapi).open(sealed)).toBe("JBSWY3DPEHPK3PXP");
  });
  it("refuses a data key protected differently (a folder copied from another computer)", () => {
    const d = dir();
    Sealer.load(join(d, "data-key.json"), fakeDpapi);
    expect(JSON.parse(readFileSync(join(d, "data-key.json"), "utf8"))).toMatchObject({ kind: "dpapi" });
    expect(() =>
      Sealer.load(join(d, "data-key.json"), {
        kind: "file",
        protect: (b) => b,
        unprotect: (b) => b,
      }),
    ).toThrow(/protected with "dpapi"/);
  });
});

describe("identity and keys", () => {
  it("never writes the agent token in the clear, and seals an old plain file on first load", () => {
    const d = dir();
    const s = Sealer.load(join(d, "data-key.json"), fakeDpapi);
    saveIdentity(join(d, "agent.json"), identity, s);
    expect(readFileSync(join(d, "agent.json"), "utf8")).not.toContain(identity.token);
    expect(loadIdentity(join(d, "agent.json"), s)).toEqual(identity);

    writeFileSync(join(d, "old.json"), JSON.stringify(identity));
    expect(loadIdentity(join(d, "old.json"), s)).toEqual(identity);
    expect(readFileSync(join(d, "old.json"), "utf8")).not.toContain(identity.token);
    expect(loadIdentity(join(d, "old.json"), s)).toEqual(identity);
  });
  it("keeps the agent's private key sealed and loads the same key again", async () => {
    const d = dir();
    const s = Sealer.load(join(d, "data-key.json"), fakeDpapi);
    const a = await loadAgentKeys(join(d, "agent-key.json"), s);
    const file = readFileSync(join(d, "agent-key.json"), "utf8");
    expect(file).not.toContain('"d"');
    expect(file).not.toContain(a.publicKeyB64);
    const b = await loadAgentKeys(join(d, "agent-key.json"), s);
    expect(b.fingerprint).toBe(a.fingerprint);
  });
});

describe("authenticator secrets", () => {
  it("are sealed in security.sqlite, still verify, and old plain secrets are sealed on open", async () => {
    const d = dir();
    const s = Sealer.load(join(d, "data-key.json"), fakeDpapi);
    const path = join(d, "security.sqlite");
    const now = Date.UTC(2026, 11, 5, 10, 0, 0);
    const store = await SecurityStore.open(path, () => now, s);
    const secret = store.beginEnrolment("usr_a");
    expect(store.confirmEnrolment("usr_a", totpAt(secret, now))).toMatchObject({ ok: true });
    store.close();

    const db = new DatabaseSync(path);
    const row = db.prepare("SELECT secret FROM authenticators WHERE user_id = 'usr_a'").get() as {
      secret: string;
    };
    expect(row.secret.startsWith("tbs1:")).toBe(true);
    expect(row.secret).not.toContain(secret);
    // An older agent left one in the clear.
    db.prepare("INSERT INTO authenticators (user_id, secret, failures) VALUES ('usr_b', ?, 0)").run(secret);
    db.close();

    const later = now + 120_000;
    const again = await SecurityStore.open(path, () => later, s);
    expect(again.verifyCode("usr_a", totpAt(secret, later))).toMatchObject({ ok: true });
    expect(again.verifyCode("usr_b", totpAt(secret, later))).toMatchObject({ ok: true });
    again.close();
    const check = new DatabaseSync(path);
    const b = check.prepare("SELECT secret FROM authenticators WHERE user_id = 'usr_b'").get() as {
      secret: string;
    };
    check.close();
    expect(b.secret.startsWith("tbs1:")).toBe(true);
  });
});

describe.runIf(process.platform === "win32")("real Windows DPAPI", () => {
  it("protects the data key with DPAPI and opens it again", async () => {
    const { dpapiProtector } = await import("../src");
    const d = dir();
    const s = Sealer.load(join(d, "data-key.json"), dpapiProtector);
    const f = JSON.parse(readFileSync(join(d, "data-key.json"), "utf8")) as { kind: string; blob: string };
    expect(f.kind).toBe("dpapi");
    expect(Buffer.from(f.blob, "base64").length).toBeGreaterThan(32);
    const sealed = s.seal("secret");
    expect(Sealer.load(join(d, "data-key.json"), dpapiProtector).open(sealed)).toBe("secret");
  }, 60_000);
});

describe.runIf(process.platform === "win32")("real Windows DPAPI", () => {
  it("protects the data key with DPAPI and opens it again", async () => {
    const { dpapiProtector } = await import("../src");
    const d = dir();
    const s = Sealer.load(join(d, "data-key.json"), dpapiProtector);
    const f = JSON.parse(readFileSync(join(d, "data-key.json"), "utf8")) as { kind: string; blob: string };
    expect(f.kind).toBe("dpapi");
    expect(Buffer.from(f.blob, "base64").length).toBeGreaterThan(32);
    const sealed = s.seal("secret");
    expect(Sealer.load(join(d, "data-key.json"), dpapiProtector).open(sealed)).toBe("secret");
  }, 60_000);
});
