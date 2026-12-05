/**
 * The agent's own end-to-end encryption key pair (packages/crypto). Made once and kept in the
 * agent's data folder on the Tally computer; apps pin its public key when they pair.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  exportPrivateJwk,
  exportPublicKey,
  fingerprint,
  generateKeyPair,
  importPrivateJwk,
  importPublicKey,
} from "@tally-bridge/crypto";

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

/** `path` = a JSON file in the data folder, or null for a key that lives only in memory (tests). */
export async function loadAgentKeys(path: string | null): Promise<AgentKeys> {
  if (path && existsSync(path)) {
    const f = JSON.parse(readFileSync(path, "utf8")) as KeyFile;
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
    mkdirSync(dirname(path), { recursive: true });
    const f: KeyFile = { v: 1, publicKey: publicKeyB64, privateJwk: await exportPrivateJwk(pair.privateKey) };
    // VERIFY-ON-TALLY: on Windows, protect with DPAPI and restrict the folder's ACL (Phase 5).
    writeFileSync(path, JSON.stringify(f), { mode: 0o600 });
    try {
      chmodSync(path, 0o600);
    } catch {
      /* not supported on every file system */
    }
  }
  return { ...pair, publicKeyB64, fingerprint: await fingerprint(publicKeyB64) };
}
