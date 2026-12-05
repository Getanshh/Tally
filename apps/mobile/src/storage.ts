/**
 * What the phone keeps, in the iOS Keychain / Android Keystore (expo-secure-store): the session
 * token and, per company, this phone's paired device (its private key as a JWK). Nothing from
 * Tally is stored on the phone.
 */
import * as SecureStore from "expo-secure-store";
import { exportPrivateJwk, importPrivateJwk } from "@tally-bridge/crypto";
import type { SealedDevice } from "@tally-bridge/app-client";

const SESSION = "tb.session";
const opts: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

let cachedToken: string | null = null;
export const session = {
  get: (): string | null => cachedToken,
  async load(): Promise<string | null> {
    cachedToken = await SecureStore.getItemAsync(SESSION, opts);
    return cachedToken;
  },
  async set(token: string | null): Promise<void> {
    cachedToken = token;
    if (token) await SecureStore.setItemAsync(SESSION, token, opts);
    else await SecureStore.deleteItemAsync(SESSION, opts);
  },
};

interface StoredDevice {
  deviceId: string;
  deviceName: string;
  privateJwk: JsonWebKey;
  publicKey: string;
  agentPublicKey: string;
  pairedAt: string;
}
export interface PhoneDevice extends SealedDevice {
  deviceName: string;
  publicKey: string;
  pairedAt: string;
}

// SecureStore keys allow only letters, digits, ".", "-" and "_".
const deviceKey = (companyId: string, userId: string) =>
  `tb.device.${companyId}.${userId}`.replace(/[^A-Za-z0-9._-]/g, "_");

export async function loadDevice(companyId: string, userId: string): Promise<PhoneDevice | null> {
  const raw = await SecureStore.getItemAsync(deviceKey(companyId, userId), opts);
  if (!raw) return null;
  const d = JSON.parse(raw) as StoredDevice;
  return {
    deviceId: d.deviceId,
    deviceName: d.deviceName,
    publicKey: d.publicKey,
    agentPublicKey: d.agentPublicKey,
    pairedAt: d.pairedAt,
    privateKey: await importPrivateJwk(d.privateJwk),
  };
}

export async function saveDevice(
  companyId: string,
  userId: string,
  d: Omit<PhoneDevice, "privateKey"> & { privateKey: CryptoKey },
): Promise<void> {
  const stored: StoredDevice = {
    deviceId: d.deviceId,
    deviceName: d.deviceName,
    publicKey: d.publicKey,
    agentPublicKey: d.agentPublicKey,
    pairedAt: d.pairedAt,
    privateJwk: await exportPrivateJwk(d.privateKey),
  };
  await SecureStore.setItemAsync(deviceKey(companyId, userId), JSON.stringify(stored), opts);
}

export async function forgetDevice(companyId: string, userId: string): Promise<void> {
  await SecureStore.deleteItemAsync(deviceKey(companyId, userId), opts);
}
