/**
 * The app's end of the encrypted channel to the company's agent (packages/crypto).
 *
 * - This installation's private key is made here, can't be exported, and is kept in IndexedDB.
 * - Pairing proves to the agent that this app knows the one-time code, and checks the agent's
 *   proof back, so a cloud that swapped keys is caught. The agent's key is then pinned.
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
import type { AgentPolicy, OperationKey, SecureCall } from "@tally-bridge/protocol";
import { api } from "./api";

export interface PairedDevice {
  /** `${companyId}|${userId}` */
  key: string;
  deviceId: string;
  deviceName: string;
  privateKey: CryptoKey;
  publicKey: string;
  agentPublicKey: string;
  pairedAt: string;
}

/* ------------------------------------------------------------------ IndexedDB */

const DB = "tallybridge";
const STORE = "devices";

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "key" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error("This browser can't store the device key (IndexedDB is blocked)."));
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const r = run(d.transaction(STORE, mode).objectStore(STORE));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("Device storage failed."));
  });
}

const keyOf = (companyId: string, userId: string) => `${companyId}|${userId}`;

export async function loadDevice(companyId: string, userId: string): Promise<PairedDevice | null> {
  try {
    return (
      ((await tx("readonly", (s) => s.get(keyOf(companyId, userId)))) as PairedDevice | undefined) ?? null
    );
  } catch {
    return null;
  }
}

export async function forgetDevice(companyId: string, userId: string): Promise<void> {
  await tx("readwrite", (s) => s.delete(keyOf(companyId, userId)));
}

/* -------------------------------------------------------------------- pairing */

export class SecureError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/** Pair this installation with the agent using a one-time code. */
export async function pairDevice(opts: {
  companyId: string;
  userId: string;
  code: string;
  agentPublicKey: string;
  deviceName: string;
}): Promise<{ device: PairedDevice; role: string }> {
  const pair = await generateKeyPair(false);
  const publicKey = await exportPublicKey(pair.publicKey);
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
  const device: PairedDevice = {
    key: keyOf(opts.companyId, opts.userId),
    deviceId: r.deviceId,
    deviceName: opts.deviceName,
    privateKey: pair.privateKey,
    publicKey,
    agentPublicKey: opts.agentPublicKey,
    pairedAt: new Date().toISOString(),
  };
  await tx("readwrite", (s) => s.put(device));
  return { device, role: r.role };
}

/* ---------------------------------------------------------------------- calls */

const nonce = () => {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return `n_${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
};

/**
 * One sealed call to the agent. `currentAgentKey` is what the cloud reports now; if it differs
 * from the key pinned at pairing, nothing is sent.
 */
export async function secureCall<T = Record<string, unknown>>(
  companyId: string,
  device: PairedDevice,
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

/* --------------------------------------------------------------------- shapes */

export type AgentRole = "superAdmin" | "admin" | "user";
export const agentRoleName: Record<AgentRole, string> = {
  superAdmin: "Super Admin",
  admin: "Admin",
  user: "User",
};

export interface WhoAmI {
  userId: string;
  deviceId: string;
  deviceName: string;
  role: AgentRole;
  authenticator: { enrolled: boolean; enrolledAt: string | null; backupCodesLeft: number };
  policyVersion: number;
  agentFingerprint: string;
}

export interface DeviceRow {
  deviceId: string;
  userId: string;
  name: string;
  fingerprint: string;
  pairedAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  thisDevice: boolean;
}

export interface PolicyView {
  policy: AgentPolicy;
  operationKeys: OperationKey[];
  local: { writeEnabled: boolean; writeAllowedCompanies: string[]; testCompaniesOnly: boolean };
}

/** A friendly name for this installation, e.g. "Chrome on Windows". */
export function defaultDeviceName(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Chrome\//.test(ua)
      ? "Chrome"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Browser";
  const os = /Windows/.test(ua)
    ? "Windows"
    : /Mac OS X/.test(ua)
      ? "Mac"
      : /Android/.test(ua)
        ? "Android"
        : /Linux/.test(ua)
          ? "Linux"
          : "";
  return os ? `${browser} on ${os}` : browser;
}
