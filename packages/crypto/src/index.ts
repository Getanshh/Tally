/**
 * End-to-end encryption between a paired TallyBridge app (desktop/mobile) and the company's agent.
 * The cloud relays the envelopes but can't read or change them (D26, safety rules 1 and 13).
 *
 * - Every app installation and every agent has an ECDH P-256 key pair (WebCrypto, so the same code
 *   runs in Node and in browsers). The app's private key never leaves the device.
 * - Each message: a fresh random salt and IV; key = HKDF-SHA256(ECDH(own private, other public),
 *   salt, "tallybridge e2e v1|direction|deviceId"); AES-256-GCM with the direction and device ID
 *   as associated data. Only the device and the agent can make or open a message, and a message
 *   can't be reflected back the other way.
 * - Pairing: a one-time code shown on the Tally computer (or issued by the Super Admin from a
 *   paired device) never goes through the cloud. Both sides prove with an HMAC keyed by the code
 *   that they saw each other's real public keys, so a cloud that swapped keys is caught.
 *
 * Limit: static keys, so no forward secrecy; a stolen device or agent key would open recorded
 * traffic of that device. Documented in docs/ARCHITECTURE.md.
 */

export const E2E_VERSION = 1 as const;
export type Direction = "toAgent" | "toDevice";

export interface Envelope {
  v: typeof E2E_VERSION;
  /** base64url, 16 bytes */
  salt: string;
  /** base64url, 12 bytes */
  iv: string;
  /** base64url ciphertext with the GCM tag */
  ct: string;
}

export class E2EError extends Error {}

const subtle = (): SubtleCrypto => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new E2EError("WebCrypto isn't available here.");
  return s;
};
const random = (n: number): Uint8Array<ArrayBuffer> => globalThis.crypto.getRandomValues(new Uint8Array(n));
const utf8 = (s: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(s);

/* ---------------------------------------------------------------- base64url */

export function toB64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new E2EError("Not base64url.");
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* --------------------------------------------------------------------- keys */

const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;

/**
 * A new key pair. Apps keep the private key non-extractable (stored as a CryptoKey in IndexedDB);
 * the agent needs it extractable to save it on the Tally computer.
 */
export async function generateKeyPair(extractable: boolean): Promise<CryptoKeyPair> {
  return (await subtle().generateKey(ECDH, extractable, ["deriveBits"])) as CryptoKeyPair;
}

export async function exportPublicKey(key: CryptoKey): Promise<string> {
  return toB64url(new Uint8Array(await subtle().exportKey("raw", key)));
}

export async function importPublicKey(b64: string): Promise<CryptoKey> {
  const raw = fromB64url(b64);
  if (raw.length !== 65 || raw[0] !== 4) throw new E2EError("Not a P-256 public key.");
  return subtle().importKey("raw", raw, ECDH, true, []);
}

export async function exportPrivateJwk(key: CryptoKey): Promise<JsonWebKey> {
  return subtle().exportKey("jwk", key);
}

export async function importPrivateJwk(jwk: JsonWebKey): Promise<CryptoKey> {
  return subtle().importKey("jwk", jwk, ECDH, true, ["deriveBits"]);
}

/** Short, readable digest of a public key, e.g. "7KQ2-M9XD-4TRA", for people to compare. */
export async function fingerprint(publicKeyB64: string): Promise<string> {
  const d = new Uint8Array(await subtle().digest("SHA-256", fromB64url(publicKeyB64)));
  const s = crockford(d.slice(0, 12));
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

/* --------------------------------------------------------------- envelopes */

async function messageKey(
  own: CryptoKey,
  other: CryptoKey,
  salt: Uint8Array<ArrayBuffer>,
  info: string,
): Promise<CryptoKey> {
  const shared = await subtle().deriveBits({ name: "ECDH", public: other }, own, 256);
  const ikm = await subtle().importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: utf8(info) },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

const context = (direction: Direction, deviceId: string) => `tallybridge e2e v1|${direction}|${deviceId}`;

export async function seal(
  ownPrivate: CryptoKey,
  otherPublic: CryptoKey,
  direction: Direction,
  deviceId: string,
  payload: unknown,
): Promise<Envelope> {
  const salt = random(16);
  const iv = random(12);
  const key = await messageKey(ownPrivate, otherPublic, salt, context(direction, deviceId));
  const ct = await subtle().encrypt(
    { name: "AES-GCM", iv, additionalData: utf8(context(direction, deviceId)) },
    key,
    utf8(JSON.stringify(payload)),
  );
  return { v: E2E_VERSION, salt: toB64url(salt), iv: toB64url(iv), ct: toB64url(new Uint8Array(ct)) };
}

export async function open(
  ownPrivate: CryptoKey,
  otherPublic: CryptoKey,
  direction: Direction,
  deviceId: string,
  env: Envelope,
): Promise<unknown> {
  if (env.v !== E2E_VERSION) throw new E2EError("Unsupported message version.");
  try {
    const salt = fromB64url(env.salt);
    const iv = fromB64url(env.iv);
    if (salt.length !== 16 || iv.length !== 12) throw new E2EError("Bad salt or IV.");
    const key = await messageKey(ownPrivate, otherPublic, salt, context(direction, deviceId));
    const pt = await subtle().decrypt(
      { name: "AES-GCM", iv, additionalData: utf8(context(direction, deviceId)) },
      key,
      fromB64url(env.ct),
    );
    return JSON.parse(new TextDecoder().decode(pt)) as unknown;
  } catch (err) {
    if (err instanceof E2EError) throw err;
    throw new E2EError(
      "This message couldn't be opened: it wasn't made by the paired device or agent, or was changed on the way.",
    );
  }
}

/* ----------------------------------------------------------------- pairing */

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function crockford(bytes: Uint8Array): string {
  // 256 is a multiple of 32, so byte % 32 is uniform.
  return Array.from(bytes, (b) => CROCKFORD[b % 32]).join("");
}

/** A one-time pairing code: "TBP-" + 12 characters (60 bits), grouped by four. */
export function newPairingCode(): string {
  const s = crockford(random(12));
  return `TBP-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

/** Forgiving about case, spaces, dashes and look-alike letters (O→0, I/L→1). */
export function normalizePairingCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/^TBP/, "")
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1")
    .replace(/U/g, "V");
}

/**
 * Proof that the holder of the pairing code saw these two public keys, in this order.
 * label "device": sent by the app over (device key, agent key); "agent": by the agent over
 * (agent key, device key).
 */
export async function pairingMac(
  code: string,
  label: "device" | "agent",
  firstKeyB64: string,
  secondKeyB64: string,
): Promise<string> {
  const secret = await subtle().digest(
    "SHA-256",
    utf8(`tallybridge pairing v1|${normalizePairingCode(code)}`),
  );
  const key = await subtle().importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await subtle().sign("HMAC", key, utf8(`${label}|${firstKeyB64}|${secondKeyB64}`));
  return toB64url(new Uint8Array(mac));
}

/** Constant-time comparison of two strings of equal length. */
export function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
