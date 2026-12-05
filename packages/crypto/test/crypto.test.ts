import { describe, expect, it } from "vitest";
import {
  E2EError,
  exportPrivateJwk,
  exportPublicKey,
  fingerprint,
  generateKeyPair,
  importPrivateJwk,
  importPublicKey,
  newPairingCode,
  normalizePairingCode,
  open,
  pairingMac,
  seal,
} from "../src";

describe("end-to-end envelopes", () => {
  it("only the paired device and agent can open a message, in its direction", async () => {
    const device = await generateKeyPair(false);
    const agent = await generateKeyPair(true);
    const intruder = await generateKeyPair(false);
    const env = await seal(device.privateKey, agent.publicKey, "toAgent", "dev_1", { fn: "whoami" });
    expect(env.ct).not.toContain("whoami");
    expect(await open(agent.privateKey, device.publicKey, "toAgent", "dev_1", env)).toEqual({ fn: "whoami" });
    // Wrong key, wrong direction (reflection), wrong device ID, tampered ciphertext: all refused.
    await expect(open(agent.privateKey, intruder.publicKey, "toAgent", "dev_1", env)).rejects.toThrow(
      E2EError,
    );
    await expect(open(device.privateKey, agent.publicKey, "toDevice", "dev_1", env)).rejects.toThrow(
      E2EError,
    );
    await expect(open(agent.privateKey, device.publicKey, "toAgent", "dev_2", env)).rejects.toThrow(E2EError);
    const flipped = { ...env, ct: env.ct.slice(0, -2) + (env.ct.endsWith("A") ? "BA" : "AA") };
    await expect(open(agent.privateKey, device.publicKey, "toAgent", "dev_1", flipped)).rejects.toThrow(
      E2EError,
    );
  });

  it("every message is different even for the same content", async () => {
    const d = await generateKeyPair(false);
    const a = await generateKeyPair(true);
    const one = await seal(d.privateKey, a.publicKey, "toAgent", "x", { n: 1 });
    const two = await seal(d.privateKey, a.publicKey, "toAgent", "x", { n: 1 });
    expect(one.ct).not.toBe(two.ct);
  });

  it("the agent's key survives a save and reload; public keys round-trip", async () => {
    const a = await generateKeyPair(true);
    const d = await generateKeyPair(false);
    const reloaded = await importPrivateJwk(await exportPrivateJwk(a.privateKey));
    const pub = await importPublicKey(await exportPublicKey(d.publicKey));
    const env = await seal(d.privateKey, a.publicKey, "toAgent", "x", "hi");
    expect(await open(reloaded, pub, "toAgent", "x", env)).toBe("hi");
    await expect(importPublicKey("AAAA")).rejects.toThrow(E2EError);
    expect(await fingerprint(await exportPublicKey(a.publicKey))).toMatch(
      /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/,
    );
  });
});

describe("pairing", () => {
  it("codes have 60 bits and are forgiving to type", () => {
    const c = newPairingCode();
    expect(c).toMatch(/^TBP-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(normalizePairingCode(c.toLowerCase().replace(/-/g, " "))).toBe(normalizePairingCode(c));
    expect(normalizePairingCode("tbp-0O1I-L")).toBe("00111");
  });

  it("a cloud that swaps keys can't produce a valid proof without the code", async () => {
    const code = newPairingCode();
    const device = await exportPublicKey((await generateKeyPair(false)).publicKey);
    const agent = await exportPublicKey((await generateKeyPair(true)).publicKey);
    const fake = await exportPublicKey((await generateKeyPair(true)).publicKey);
    const fromDevice = await pairingMac(code, "device", device, agent);
    expect(await pairingMac(code, "device", device, agent)).toBe(fromDevice);
    // The device's proof is over the agent key it was shown; the agent sees a different one.
    expect(await pairingMac(code, "device", device, fake)).not.toBe(fromDevice);
    expect(await pairingMac(newPairingCode(), "device", device, agent)).not.toBe(fromDevice);
    expect(await pairingMac(code, "agent", agent, device)).not.toBe(fromDevice);
  });
});
