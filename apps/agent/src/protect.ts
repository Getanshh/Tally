/**
 * Secrets at rest on the Tally computer (Phase 5): the agent's cloud token, its private key and the
 * authenticator secrets are sealed with AES-256-GCM under a random **data key**. On Windows the
 * data key itself is protected with DPAPI (machine scope), so a copy of the data folder (a backup,
 * a synced folder, a stolen disk image) can't be opened on another computer. The installer also
 * restricts the folder to SYSTEM, Administrators and the service account.
 *
 * Limit, stated plainly: machine-scope DPAPI lets any program running as an administrator (or as
 * the service) on that same computer open the data key. That computer is the agent's root of
 * trust anyway (whoever controls it controls Tally). On other systems (development, tests) the data key
 * is kept in a file readable only by its owner.
 *
 * VERIFY-ON-TALLY: DPAPI through PowerShell on the customer's Windows version (see VERIFY.md P1).
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Protects a small secret with something tied to this computer. */
export interface Protector {
  readonly kind: "dpapi" | "file";
  protect(plain: Buffer): Buffer;
  unprotect(blob: Buffer): Buffer;
}

const PS = (op: "Protect" | "Unprotect") =>
  [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security",
    "$in=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())",
    `$out=[Security.Cryptography.ProtectedData]::${op}($in,[Text.Encoding]::UTF8.GetBytes('TallyBridge agent data key v1'),[Security.Cryptography.DataProtectionScope]::LocalMachine)`,
    "[Console]::Out.Write([Convert]::ToBase64String($out))",
  ].join(";");

/** Windows DPAPI (LocalMachine scope) through PowerShell; the secret goes over stdin, never argv. */
export const dpapiProtector: Protector = {
  kind: "dpapi",
  protect: (plain) => runPowerShell(PS("Protect"), plain),
  unprotect: (blob) => runPowerShell(PS("Unprotect"), blob),
};

function runPowerShell(script: string, input: Buffer): Buffer {
  try {
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { input: input.toString("base64"), windowsHide: true, timeout: 30_000, encoding: "utf8" },
    );
    return Buffer.from(out.trim(), "base64");
  } catch (err) {
    throw new Error(
      `Windows couldn't protect or open the agent's data key (DPAPI): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** No OS protection: the file's own permissions only (development and tests). */
export const fileProtector: Protector = {
  kind: "file",
  protect: (plain) => Buffer.from(plain),
  unprotect: (blob) => Buffer.from(blob),
};

export const defaultProtector = (): Protector =>
  process.platform === "win32" && process.env.TALLYBRIDGE_NO_DPAPI !== "true"
    ? dpapiProtector
    : fileProtector;

const PREFIX = "tbs1:";

/** Seals short strings (secrets) under the data key. `open` passes old unsealed values through. */
export class Sealer {
  private constructor(
    private readonly key: Buffer | null,
    readonly kind: Protector["kind"] | "none",
  ) {}

  /** No sealing at all (in-memory tests). */
  static none(): Sealer {
    return new Sealer(null, "none");
  }

  /** Load the data key from `path`, making a new one the first time. */
  static load(path: string, protector: Protector = defaultProtector()): Sealer {
    if (existsSync(path)) {
      const f = JSON.parse(readFileSync(path, "utf8")) as { v: 1; kind: Protector["kind"]; blob: string };
      if (f.kind !== protector.kind)
        throw new Error(
          `The agent's data key was protected with "${f.kind}" but this computer uses "${protector.kind}". Restore the data folder on the computer it came from.`,
        );
      const key = protector.unprotect(Buffer.from(f.blob, "base64"));
      if (key.length !== 32) throw new Error("The agent's data key is damaged.");
      return new Sealer(key, protector.kind);
    }
    const key = randomBytes(32);
    mkdirSync(dirname(path), { recursive: true });
    writePrivate(
      path,
      JSON.stringify({ v: 1, kind: protector.kind, blob: protector.protect(key).toString("base64") }),
    );
    return new Sealer(key, protector.kind);
  }

  isSealed(value: string): boolean {
    return value.startsWith(PREFIX);
  }

  seal(plain: string): string {
    if (!this.key) return plain;
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return PREFIX + Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
  }

  open(value: string): string {
    if (!this.isSealed(value)) return value;
    if (!this.key) throw new Error("This secret is sealed but the agent has no data key.");
    const raw = Buffer.from(value.slice(PREFIX.length), "base64");
    const d = createDecipheriv("aes-256-gcm", this.key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  }
}

/** Write a file only its owner can read, atomically (write then rename). */
export function writePrivate(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    /* Windows: the folder's ACL applies instead */
  }
  renameSync(tmp, path);
}

/** A JSON file whose whole content is sealed: `{"v":2,"sealed":"tbs1:..."}`. Old plain files still load. */
export function readSealedJson(path: string, sealer: Sealer): { value: unknown; wasPlain: boolean } {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  if (raw.v === 2 && typeof raw.sealed === "string")
    return { value: JSON.parse(sealer.open(raw.sealed)), wasPlain: false };
  return { value: raw, wasPlain: true };
}

export function writeSealedJson(path: string, value: unknown, sealer: Sealer): void {
  const json = JSON.stringify(value);
  writePrivate(path, sealer.kind === "none" ? json : JSON.stringify({ v: 2, sealed: sealer.seal(json) }));
}
