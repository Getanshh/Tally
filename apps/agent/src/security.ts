/**
 * The agent's security store on the Tally computer: paired devices, pairing codes, authenticator
 * secrets and backup codes, the permission policy, and seen message nonces. None of it ever goes
 * to the cloud (D26, safety rules 1 and 12).
 *
 * Authenticator secrets are sealed under the agent's data key (protect.ts: DPAPI on Windows);
 * backup codes are stored only as salted hashes. Secrets written by an older agent are sealed the
 * first time this version opens the file.
 */
import { randomBytes } from "node:crypto";
import { newPairingCode } from "@tally-bridge/crypto";
import {
  AgentPolicySchema,
  OPERATION_KEYS,
  type AgentPolicy,
  type PolicyDraft,
} from "@tally-bridge/protocol";
import { openSqlite, type SqliteDb } from "./history";
import { Sealer } from "./protect";
import { hashBackupCode, matchTotp, newBackupCode, newTotpSecret, normalizeBackupCode } from "./totp";

/** Pairing codes made on the Tally computer last longer than ones issued from the app. */
export const LOCAL_PAIRING_MINUTES = 30;
export const INVITE_PAIRING_MINUTES = 10;
/** Wrong pairing proofs in a row before every open pairing code is cancelled. */
export const MAX_PAIRING_FAILURES = 5;
/** Wrong authenticator or backup codes in a row before a person is locked out for a while. */
export const MAX_CODE_FAILURES = 5;
export const LOCK_MINUTES = 15;
export const BACKUP_CODE_COUNT = 10;

export interface Device {
  deviceId: string;
  userId: string;
  name: string;
  publicKey: string;
  pairedAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

export interface PairingCode {
  id: string;
  code: string;
  /** null: anyone signed in to the company may use it (made on the Tally computer). */
  userId: string | null;
  origin: "local" | "invite";
  createdBy: string;
  expiresAt: string;
}

export type CodeCheck =
  { ok: true } | { ok: false; reason: "NOT_ENROLLED" | "CODE_INVALID" | "LOCKED"; message: string };

const rid = (prefix: string) => `${prefix}_${randomBytes(12).toString("base64url")}`;
const minutesFrom = (ms: number, minutes: number) => new Date(ms + minutes * 60_000).toISOString();

interface DeviceRow {
  device_id: string;
  user_id: string;
  name: string;
  public_key: string;
  paired_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
}
const toDevice = (r: DeviceRow): Device => ({
  deviceId: r.device_id,
  userId: r.user_id,
  name: r.name,
  publicKey: r.public_key,
  pairedAt: r.paired_at,
  lastSeenAt: r.last_seen_at,
  revokedAt: r.revoked_at,
});

interface AuthRow {
  user_id: string;
  secret: string | null;
  pending_secret: string | null;
  last_step: number | null;
  failures: number;
  locked_until: string | null;
  enrolled_at: string | null;
}

export class SecurityStore {
  private constructor(
    private readonly db: SqliteDb,
    private readonly now: () => number,
    private readonly sealer: Sealer,
  ) {
    db.exec(`PRAGMA busy_timeout = 5000`);
    db.exec(`CREATE TABLE IF NOT EXISTS devices (
      device_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, public_key TEXT NOT NULL UNIQUE,
      paired_at TEXT NOT NULL, last_seen_at TEXT, revoked_at TEXT)`);
    db.exec(`CREATE TABLE IF NOT EXISTS pairing_codes (
      id TEXT PRIMARY KEY, code TEXT NOT NULL, user_id TEXT, origin TEXT NOT NULL, created_by TEXT NOT NULL,
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL)`);
    db.exec(`CREATE TABLE IF NOT EXISTS authenticators (
      user_id TEXT PRIMARY KEY, secret TEXT, pending_secret TEXT, last_step INTEGER,
      failures INTEGER NOT NULL DEFAULT 0, locked_until TEXT, enrolled_at TEXT)`);
    db.exec(`CREATE TABLE IF NOT EXISTS backup_codes (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, used_at TEXT)`);
    db.exec(`CREATE TABLE IF NOT EXISTS policies (
      version INTEGER PRIMARY KEY, json TEXT NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL)`);
    db.exec(`CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, seen_at INTEGER NOT NULL)`);
    db.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    this.sealOldSecrets();
  }

  /** Seal authenticator secrets left in the clear by an agent before Phase 5. */
  private sealOldSecrets(): void {
    if (this.sealer.kind === "none") return;
    const rows = this.db.prepare("SELECT user_id, secret, pending_secret FROM authenticators").all() as Pick<
      AuthRow,
      "user_id" | "secret" | "pending_secret"
    >[];
    for (const r of rows) {
      const fix = (v: string | null) => (v && !this.sealer.isSealed(v) ? this.sealer.seal(v) : v);
      if (fix(r.secret) !== r.secret || fix(r.pending_secret) !== r.pending_secret)
        this.db
          .prepare("UPDATE authenticators SET secret = ?, pending_secret = ? WHERE user_id = ?")
          .run(fix(r.secret), fix(r.pending_secret), r.user_id);
    }
  }

  /**
   * `path` = a file, or ":memory:" for tests. `now` can be fixed in tests. `sealer` seals the
   * authenticator secrets (the agent passes its data key; tests may leave it out).
   */
  static async open(
    path: string,
    now: () => number = Date.now,
    sealer: Sealer = Sealer.none(),
  ): Promise<SecurityStore> {
    return new SecurityStore(await openSqlite(path), now, sealer);
  }

  close(): void {
    this.db.close();
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }

  /* -------------------------------------------------------------------- policy */

  policy(): AgentPolicy | null {
    const r = this.db.prepare("SELECT json FROM policies ORDER BY version DESC LIMIT 1").get() as
      { json: string } | undefined;
    if (!r) return null;
    // A policy saved by an older agent lacks operations added since (e.g. the purchase side in
    // Phase 2 step 4): those start switched off until the Super Admin turns them on.
    const raw = JSON.parse(r.json) as { operations?: Record<string, unknown> };
    const operations: Record<string, unknown> = { ...(raw.operations ?? {}) };
    for (const k of OPERATION_KEYS) operations[k] ??= { level: "off", directCapPaise: null };
    return AgentPolicySchema.parse({ ...raw, operations });
  }

  /** Store the first policy (from the local settings) if there is none yet. */
  seedPolicy(p: AgentPolicy): AgentPolicy {
    const current = this.policy();
    if (current) return current;
    this.db
      .prepare("INSERT INTO policies (version, json, at, by) VALUES (?,?,?,?)")
      .run(p.version, JSON.stringify(p), p.updatedAt, p.updatedBy);
    return p;
  }

  /** Save the next version. The caller has already checked the Super Admin's code. */
  savePolicy(draft: PolicyDraft, by: string): AgentPolicy {
    const current = this.policy();
    const next = AgentPolicySchema.parse({
      ...draft,
      version: (current?.version ?? 0) + 1,
      updatedAt: this.iso(),
      updatedBy: by,
    });
    this.db
      .prepare("INSERT INTO policies (version, json, at, by) VALUES (?,?,?,?)")
      .run(next.version, JSON.stringify(next), next.updatedAt, by);
    return next;
  }

  /* ------------------------------------------------------------------- devices */

  devices(userId?: string): Device[] {
    const rows = (
      userId
        ? this.db.prepare("SELECT * FROM devices WHERE user_id = ? ORDER BY paired_at").all(userId)
        : this.db.prepare("SELECT * FROM devices ORDER BY paired_at").all()
    ) as DeviceRow[];
    return rows.map(toDevice);
  }

  device(deviceId: string): Device | null {
    const r = this.db.prepare("SELECT * FROM devices WHERE device_id = ?").get(deviceId) as
      DeviceRow | undefined;
    return r ? toDevice(r) : null;
  }

  hasActiveDevices(): boolean {
    return this.db.prepare("SELECT 1 FROM devices WHERE revoked_at IS NULL LIMIT 1").get() !== undefined;
  }

  deviceByKey(publicKey: string): Device | null {
    const r = this.db.prepare("SELECT * FROM devices WHERE public_key = ?").get(publicKey) as
      DeviceRow | undefined;
    return r ? toDevice(r) : null;
  }

  addDevice(userId: string, name: string, publicKey: string): Device {
    const d: Device = {
      deviceId: rid("dev"),
      userId,
      name,
      publicKey,
      pairedAt: this.iso(),
      lastSeenAt: null,
      revokedAt: null,
    };
    this.db
      .prepare("INSERT INTO devices (device_id, user_id, name, public_key, paired_at) VALUES (?,?,?,?,?)")
      .run(d.deviceId, d.userId, d.name, d.publicKey, d.pairedAt);
    return d;
  }

  touchDevice(deviceId: string): void {
    this.db.prepare("UPDATE devices SET last_seen_at = ? WHERE device_id = ?").run(this.iso(), deviceId);
  }

  revokeDevice(deviceId: string): void {
    this.db
      .prepare("UPDATE devices SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL")
      .run(this.iso(), deviceId);
  }

  /* ------------------------------------------------------------- pairing codes */

  newPairingCode(origin: PairingCode["origin"], userId: string | null, createdBy: string): PairingCode {
    const minutes = origin === "local" ? LOCAL_PAIRING_MINUTES : INVITE_PAIRING_MINUTES;
    const p: PairingCode = {
      id: rid("pc"),
      code: newPairingCode(),
      userId,
      origin,
      createdBy,
      expiresAt: minutesFrom(this.now(), minutes),
    };
    this.db
      .prepare(
        "INSERT INTO pairing_codes (id, code, user_id, origin, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?)",
      )
      .run(p.id, p.code, p.userId, p.origin, p.createdBy, this.iso(), p.expiresAt);
    return p;
  }

  /** Codes still usable now (expired ones are deleted). */
  livePairingCodes(): PairingCode[] {
    this.db.prepare("DELETE FROM pairing_codes WHERE expires_at <= ?").run(this.iso());
    return (
      this.db.prepare("SELECT * FROM pairing_codes ORDER BY created_at").all() as {
        id: string;
        code: string;
        user_id: string | null;
        origin: string;
        created_by: string;
        expires_at: string;
      }[]
    ).map((r) => ({
      id: r.id,
      code: r.code,
      userId: r.user_id,
      origin: r.origin as PairingCode["origin"],
      createdBy: r.created_by,
      expiresAt: r.expires_at,
    }));
  }

  usePairingCode(id: string): void {
    this.db.prepare("DELETE FROM pairing_codes WHERE id = ?").run(id);
  }

  /** Counts a wrong pairing proof; after too many in a row every open code is cancelled. */
  pairingFailed(): { cancelled: boolean } {
    const n = Number(this.meta("pairing_failures") ?? "0") + 1;
    if (n >= MAX_PAIRING_FAILURES) {
      this.db.exec("DELETE FROM pairing_codes");
      this.setMeta("pairing_failures", "0");
      return { cancelled: true };
    }
    this.setMeta("pairing_failures", String(n));
    return { cancelled: false };
  }

  pairingSucceeded(): void {
    this.setMeta("pairing_failures", "0");
  }

  /* ------------------------------------------------------------- authenticators */

  private auth(userId: string): AuthRow | undefined {
    return this.db.prepare("SELECT * FROM authenticators WHERE user_id = ?").get(userId) as
      AuthRow | undefined;
  }

  authenticatorStatus(userId: string): {
    enrolled: boolean;
    enrolledAt: string | null;
    backupCodesLeft: number;
  } {
    const a = this.auth(userId);
    const left = (
      this.db
        .prepare("SELECT COUNT(*) AS n FROM backup_codes WHERE user_id = ? AND used_at IS NULL")
        .get(userId) as { n: number }
    ).n;
    return { enrolled: Boolean(a?.secret), enrolledAt: a?.enrolled_at ?? null, backupCodesLeft: left };
  }

  /** Start setting up an authenticator: a new secret, active only once a code from it is confirmed. */
  beginEnrolment(userId: string): string {
    const secret = newTotpSecret();
    this.db
      .prepare(
        `INSERT INTO authenticators (user_id, pending_secret) VALUES (?, ?)
         ON CONFLICT(user_id) DO UPDATE SET pending_secret = excluded.pending_secret`,
      )
      .run(userId, this.sealer.seal(secret));
    return secret;
  }

  private locked(a: AuthRow | undefined): CodeCheck | null {
    if (a?.locked_until && a.locked_until > this.iso())
      return {
        ok: false,
        reason: "LOCKED",
        message: `Too many wrong codes. Try again after ${new Date(a.locked_until).toLocaleTimeString("en-IN")}.`,
      };
    return null;
  }

  private failed(userId: string): CodeCheck {
    const a = this.auth(userId);
    const failures = (a?.failures ?? 0) + 1;
    if (failures >= MAX_CODE_FAILURES) {
      this.db
        .prepare("UPDATE authenticators SET failures = 0, locked_until = ? WHERE user_id = ?")
        .run(minutesFrom(this.now(), LOCK_MINUTES), userId);
      return {
        ok: false,
        reason: "LOCKED",
        message: `Too many wrong codes: locked for ${LOCK_MINUTES} minutes.`,
      };
    }
    this.db.prepare("UPDATE authenticators SET failures = ? WHERE user_id = ?").run(failures, userId);
    return { ok: false, reason: "CODE_INVALID", message: "That code isn't right, or was already used." };
  }

  /** Finish setting up: the code must come from the new secret. Returns the backup codes (shown once). */
  confirmEnrolment(userId: string, code: string): { ok: true; backupCodes: string[] } | CodeCheck {
    const a = this.auth(userId);
    const lock = this.locked(a);
    if (lock) return lock;
    if (!a?.pending_secret)
      return { ok: false, reason: "NOT_ENROLLED", message: "Start setting up the authenticator first." };
    const step = matchTotp(this.sealer.open(a.pending_secret), code, this.now(), null);
    if (step === null) return this.failed(userId);
    this.db
      .prepare(
        "UPDATE authenticators SET secret = pending_secret, pending_secret = NULL, last_step = ?, failures = 0, locked_until = NULL, enrolled_at = ? WHERE user_id = ?",
      )
      .run(step, this.iso(), userId);
    this.db.prepare("DELETE FROM backup_codes WHERE user_id = ?").run(userId);
    const codes = Array.from({ length: BACKUP_CODE_COUNT }, newBackupCode);
    const ins = this.db.prepare("INSERT INTO backup_codes (id, user_id, salt, hash) VALUES (?,?,?,?)");
    for (const c of codes) {
      const salt = randomBytes(16).toString("hex");
      ins.run(rid("bc"), userId, salt, hashBackupCode(c, salt));
    }
    return { ok: true, backupCodes: codes };
  }

  /** Check a person's current authenticator code. Each code works once. */
  verifyCode(userId: string, code: string): CodeCheck {
    const a = this.auth(userId);
    const lock = this.locked(a);
    if (lock) return lock;
    if (!a?.secret)
      return {
        ok: false,
        reason: "NOT_ENROLLED",
        message: "Set up your authenticator first (Devices → Authenticator).",
      };
    const step = matchTotp(this.sealer.open(a.secret), code, this.now(), a.last_step);
    if (step === null) return this.failed(userId);
    this.db
      .prepare("UPDATE authenticators SET last_step = ?, failures = 0, locked_until = NULL WHERE user_id = ?")
      .run(step, userId);
    return { ok: true };
  }

  /** Use one backup code to clear your own authenticator, so it can be set up again. */
  recoverWithBackupCode(userId: string, backupCode: string): CodeCheck {
    const a = this.auth(userId);
    const lock = this.locked(a);
    if (lock) return lock;
    if (!a?.secret) return { ok: false, reason: "NOT_ENROLLED", message: "No authenticator is set up." };
    const want = normalizeBackupCode(backupCode);
    const rows = this.db
      .prepare("SELECT id, salt, hash FROM backup_codes WHERE user_id = ? AND used_at IS NULL")
      .all(userId) as { id: string; salt: string; hash: string }[];
    const hit = rows.find((r) => hashBackupCode(want, r.salt) === r.hash);
    if (!hit) return this.failed(userId);
    this.db.prepare("UPDATE backup_codes SET used_at = ? WHERE id = ?").run(this.iso(), hit.id);
    this.resetAuthenticator(userId);
    return { ok: true };
  }

  /** Remove a person's authenticator and backup codes (Super Admin reset, recovery, or the CLI). */
  resetAuthenticator(userId: string): boolean {
    const had = this.auth(userId) !== undefined;
    this.db.prepare("DELETE FROM authenticators WHERE user_id = ?").run(userId);
    this.db.prepare("DELETE FROM backup_codes WHERE user_id = ?").run(userId);
    return had;
  }

  /* -------------------------------------------------------------------- nonces */

  /** True the first time a nonce is seen; nonces older than `keepMs` are forgotten. */
  freshNonce(nonce: string, keepMs: number): boolean {
    const t = this.now();
    this.db.prepare("DELETE FROM nonces WHERE seen_at < ?").run(t - keepMs);
    if (this.db.prepare("SELECT 1 FROM nonces WHERE nonce = ?").get(nonce)) return false;
    this.db.prepare("INSERT INTO nonces (nonce, seen_at) VALUES (?, ?)").run(nonce, t);
    return true;
  }

  /* ---------------------------------------------------------------------- meta */

  private meta(key: string): string | null {
    const r = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
      { value: string } | undefined;
    return r?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }
}
