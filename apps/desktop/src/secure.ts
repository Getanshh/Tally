/**
 * The app's end of the encrypted channel to the company's agent (packages/crypto).
 *
 * - This installation's private key is made here, can't be exported, and is kept in IndexedDB.
 * - Pairing proves to the agent that this app knows the one-time code, and checks the agent's
 *   proof back, so a cloud that swapped keys is caught. The agent's key is then pinned.
 * - Every call is sealed for the agent; the cloud relays it but can't read or change it.
 *   Authenticator codes, backup codes and policy changes go only this way (safety rule 12).
 */
import { SecureError, pairWithAgent, sealedCall } from "@tally-bridge/app-client";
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

export { SecureError };

/** Pair this installation with the agent using a one-time code. */
export async function pairDevice(opts: {
  companyId: string;
  userId: string;
  code: string;
  agentPublicKey: string;
  deviceName: string;
}): Promise<{ device: PairedDevice; role: string }> {
  // The desktop's private key can't be exported; IndexedDB keeps the key object itself.
  const r = await pairWithAgent(api, { ...opts, extractable: false });
  const device: PairedDevice = {
    key: keyOf(opts.companyId, opts.userId),
    deviceId: r.deviceId,
    deviceName: opts.deviceName,
    privateKey: r.keys.privateKey,
    publicKey: r.publicKey,
    agentPublicKey: opts.agentPublicKey,
    pairedAt: new Date().toISOString(),
  };
  await tx("readwrite", (s) => s.put(device));
  return { device, role: r.role };
}

/** One sealed call to the agent (see @tally-bridge/app-client). */
export function secureCall<T = Record<string, unknown>>(
  companyId: string,
  device: PairedDevice,
  body: SecureCall,
  currentAgentKey: string | undefined,
): Promise<T> {
  return sealedCall<T>(api, companyId, device, body, currentAgentKey);
}

/* --------------------------------------------------------------------- shapes */

export { agentRoleName } from "@tally-bridge/app-client";
export type { AgentRole, WhoAmI } from "@tally-bridge/app-client";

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
