/**
 * The app's end of the encrypted channel to the company's agent (packages/crypto), shared by the
 * desktop and mobile apps. Storage of the device key is platform code (IndexedDB on desktop, the
 * phone's secure store on mobile).
 *
 * - Pairing proves to the agent that this app knows the one-time code, and checks the agent's proof
 *   back, so a cloud that swapped keys is caught. The agent's key is then pinned.
 * - Every call is sealed for the agent; the cloud relays it but can't read or change it.
 *   Authenticator codes, backup codes and policy changes go only this way (safety rule 12).
 */
import {
  exportPublicKey,
  generateKeyPair,
  importPublicKey,
  open,
  pairingMac,
  sameString,
  seal,
  type Envelope,
} from "@tally-bridge/crypto";
import type { SecureCall } from "@tally-bridge/protocol";
import type { Api } from "./api";

export class SecureError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/** What a sealed call needs to know about this installation. */
export interface SealedDevice {
  deviceId: string;
  privateKey: CryptoKey;
  agentPublicKey: string;
}

/**
 * Pair this installation with the agent using the one-time code shown on the Tally computer (or
 * made for this person by an Admin). `extractable`: true where the platform must store the key
 * itself (mobile secure store); the desktop keeps a non-extractable key in IndexedDB.
 */
export async function pairWithAgent(
  api: Api,
  opts: { companyId: string; code: string; agentPublicKey: string; deviceName: string; extractable: boolean },
): Promise<{ deviceId: string; keys: CryptoKeyPair; publicKey: string; role: string }> {
  const keys = await generateKeyPair(opts.extractable);
  const publicKey = await exportPublicKey(keys.publicKey);
  const mac = await pairingMac(opts.code, "device", publicKey, opts.agentPublicKey);
  const r = await api<{ deviceId: string; agentMac: string; role: string }>(
    `/companies/${opts.companyId}/devices/pair`,
    {
      body: {
        devicePublicKey: publicKey,
        agentPublicKey: opts.agentPublicKey,
        deviceName: opts.deviceName,
        mac,
      },
    },
  );
  const want = await pairingMac(opts.code, "agent", opts.agentPublicKey, publicKey);
  if (!sameString(want, r.agentMac))
    throw new SecureError(
      "The answer didn't come from your agent (its proof didn't match). Nothing was saved. Tell TallyBridge support.",
      "AGENT_PROOF",
    );
  return { deviceId: r.deviceId, keys, publicKey, role: r.role };
}

const nonce = () => {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(12));
  return `n_${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
};

/**
 * One sealed call to the agent. `currentAgentKey` is what the cloud reports now; if it differs from
 * the key pinned at pairing, nothing is sent.
 */
export async function sealedCall<T = Record<string, unknown>>(
  api: Api,
  companyId: string,
  device: SealedDevice,
  body: SecureCall,
  currentAgentKey: string | undefined,
): Promise<T> {
  if (currentAgentKey && currentAgentKey !== device.agentPublicKey)
    throw new SecureError(
      "The agent on the Tally computer has a different key from the one this device paired with (reinstalled, or something is wrong). Nothing was sent. Pair this device again.",
      "AGENT_KEY_CHANGED",
    );
  const agentPub = await importPublicKey(device.agentPublicKey);
  const n = nonce();
  const envelope = await seal(device.privateKey, agentPub, "toAgent", device.deviceId, {
    nonce: n,
    at: new Date().toISOString(),
    body,
  });
  const r = await api<{ envelope: Envelope }>(`/companies/${companyId}/secure`, {
    body: { deviceId: device.deviceId, envelope },
  });
  const answer = (await open(device.privateKey, agentPub, "toDevice", device.deviceId, r.envelope)) as {
    nonce: string;
    ok: boolean;
    data?: T;
    error?: { code: string; message: string };
  };
  if (answer.nonce !== n) throw new SecureError("The agent's answer didn't match this request.", "NONCE");
  if (!answer.ok)
    throw new SecureError(answer.error?.message ?? "The agent refused this.", answer.error?.code ?? "");
  return answer.data as T;
}

/** Plain-language text for an approval or history op name. */
export const OP_NAMES: Record<string, string> = {
  "read:status": "Checked Tally status",
  "read:searchLedgers": "Searched ledgers",
  "read:ledgerBalance": "Ledger balance",
  "read:searchStockItems": "Searched stock items",
  "read:listVouchers": "Listed vouchers",
  "read:getVoucher": "Opened a voucher",
  "read:purchaseOrders": "Listed purchase orders",
  "read:purchaseOrder": "Opened a purchase order",
  "read:entryStatus": "Checked an entry",
  health: "Health check",
  prepare: "Prepared an entry",
  post: "Posted an entry",
  pair: "Paired a device",
  "local:pairingCode": "Pairing code made on the Tally computer",
  "local:resetAuthenticator": "Authenticator reset on the Tally computer",
  "secure:whoami": "App connected",
  "secure:authenticator.begin": "Started authenticator setup",
  "secure:authenticator.confirm": "Set up authenticator",
  "secure:authenticator.recover": "Cleared authenticator with a backup code",
  "secure:authenticator.reset": "Reset someone's authenticator",
  "secure:policy.get": "Viewed permissions",
  "secure:policy.apply": "Changed permissions",
  "secure:devices.list": "Listed devices",
  "secure:devices.invite": "Made a pairing code for someone",
  "secure:devices.revoke": "Removed a device",
  "secure:approvals.decide": "Approved a request",
  "secure:approvals.reject": "Rejected or withdrew a request",
  "secure:bulk.prepare": "Checked a file to import",
  "secure:bulk.post": "Posted entries from a file",
  "bulk:prepare": "Checked a row from a file",
  "bulk:post": "Posted a row from a file",
};
export const opName = (op: string): string => OP_NAMES[op] ?? op;
