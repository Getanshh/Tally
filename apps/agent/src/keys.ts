/**
 * The agent's own end-to-end encryption key pair (packages/crypto). Made once and kept in the
 * agent's data folder on the Tally computer; apps pin its public key when they pair.
 */
import { existsSync } from "node:fs";
import {
  exportPrivateJwk,
  exportPublicKey,
  fingerprint,
  generateKeyPair,
  importPrivateJwk,
  importPublicKey,
} from "@tally-bridge/crypto";
import { readSealedJson, Sealer, writeSealedJson } from "./protect";

export interface AgentKeys {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicKeyB64: string;
  fingerprint: string;
}

interface KeyFile {
  v: 1;
  publicKey: string;
  privateJwk: JsonWebKey;
}

/**
 * `path` = a JSON file in the data folder, or null for a key that lives only in memory (tests).
 * The private key is sealed under the agent's data key (protect.ts: DPAPI on Windows).
 */
export async function loadAgentKeys(path: string | null, sealer: Sealer = Sealer.none()): Promise<AgentKeys> {
  if (path && existsSync(path)) {
    const { value, wasPlain } = readSealedJson(path, sealer);
    const f = value as KeyFile;
    if (wasPlain && sealer.kind !== "none") writeSealedJson(path, f, sealer);
    const publicKey = await importPublicKey(f.publicKey);
    return {
      privateKey: await importPrivateJwk(f.privateJwk),
      publicKey,
      publicKeyB64: f.publicKey,
      fingerprint: await fingerprint(f.publicKey),
    };
  }
  const pair = await generateKeyPair(true);
  const publicKeyB64 = await exportPublicKey(pair.publicKey);
  if (path) {
    const f: KeyFile = { v: 1, publicKey: publicKeyB64, privateJwk: await exportPrivateJwk(pair.privateKey) };
    writeSealedJson(path, f, sealer);
  }
  return { ...pair, publicKeyB64, fingerprint: await fingerprint(publicKeyB64) };
}
