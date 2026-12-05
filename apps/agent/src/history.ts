/**
 * The agent's own history: append-only, each entry linked to the previous one by a SHA-256
 * hash so tampering is detectable (safety rule 9). Stored in SQLite (Node's built-in driver),
 * or in memory for tests.
 */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface HistoryInput {
  userId: string | null;
  via: "claude" | "app" | "system";
  source: string | null;
  summary: string | null;
  op: string;
  detail: Record<string, unknown>;
  status: "ok" | "error" | "refused";
  durationMs: number;
  error: string | null;
}

export interface HistoryEntry extends HistoryInput {
  seq: number;
  at: string;
  prevHash: string;
  hash: string;
}

const GENESIS = "0".repeat(64);

function hashOf(prevHash: string, e: Omit<HistoryEntry, "hash" | "prevHash">): string {
  const canonical = JSON.stringify([
    e.seq,
    e.at,
    e.userId,
    e.via,
    e.source,
    e.summary,
    e.op,
    e.detail,
    e.status,
    e.durationMs,
    e.error,
  ]);
  return createHash("sha256").update(prevHash).update(canonical).digest("hex");
}

interface Row {
  seq: number;
  at: string;
  user_id: string | null;
  via: string;
  source: string | null;
  summary: string | null;
  op: string;
  detail: string;
  status: string;
  duration_ms: number;
  error: string | null;
  prev_hash: string;
  hash: string;
}

const toEntry = (r: Row): HistoryEntry => ({
  seq: r.seq,
  at: r.at,
  userId: r.user_id,
  via: r.via as HistoryEntry["via"],
  source: r.source,
  summary: r.summary,
  op: r.op,
  detail: JSON.parse(r.detail) as Record<string, unknown>,
  status: r.status as HistoryEntry["status"],
  durationMs: r.duration_ms,
  error: r.error,
  prevHash: r.prev_hash,
  hash: r.hash,
});

interface Stmt {
  run(...args: unknown[]): unknown;
  get(...args: unknown[]): unknown;
  all(...args: unknown[]): unknown[];
}
export interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): Stmt;
  close(): void;
}

/** Open a SQLite database with Node's built-in driver (`path` = a file, or ":memory:"). */
export async function openSqlite(path: string): Promise<SqliteDb> {
  // node:sqlite prints an ExperimentalWarning on Node 22; keep it out of the agent's log.
  const original = process.emitWarning;
  process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
    const msg = typeof w === "string" ? w : w.message;
    if (msg.includes("SQLite")) return;
    (original as (...a: unknown[]) => void).call(process, w, ...rest);
  }) as typeof process.emitWarning;
  const { DatabaseSync } = await import("node:sqlite");
  process.emitWarning = original;
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path) as unknown as SqliteDb;
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

export class History {
  private constructor(private readonly db: SqliteDb) {
    db.exec(`CREATE TABLE IF NOT EXISTS history (
      seq INTEGER PRIMARY KEY, at TEXT NOT NULL, user_id TEXT, via TEXT NOT NULL, source TEXT, summary TEXT,
      op TEXT NOT NULL, detail TEXT NOT NULL, status TEXT NOT NULL, duration_ms INTEGER NOT NULL, error TEXT,
      prev_hash TEXT NOT NULL, hash TEXT NOT NULL)`);
    db.exec(
      `CREATE TRIGGER IF NOT EXISTS history_no_update BEFORE UPDATE ON history BEGIN SELECT RAISE(ABORT, 'history is append-only'); END`,
    );
    db.exec(
      `CREATE TRIGGER IF NOT EXISTS history_no_delete BEFORE DELETE ON history BEGIN SELECT RAISE(ABORT, 'history is append-only'); END`,
    );
  }

  /** `path` = a file, or ":memory:" for tests. */
  static async open(path: string): Promise<History> {
    return new History(await openSqlite(path));
  }

  append(input: HistoryInput): HistoryEntry {
    // IMMEDIATE: the agent and its command line may both append; the chain must not fork.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const e = this.appendInTx(input);
      this.db.exec("COMMIT");
      return e;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private appendInTx(input: HistoryInput): HistoryEntry {
    const last = this.db.prepare("SELECT seq, hash FROM history ORDER BY seq DESC LIMIT 1").get() as
      { seq: number; hash: string } | undefined;
    const base = { ...input, seq: (last?.seq ?? 0) + 1, at: new Date().toISOString() };
    const prevHash = last?.hash ?? GENESIS;
    const hash = hashOf(prevHash, base);
    this.db
      .prepare(
        "INSERT INTO history (seq, at, user_id, via, source, summary, op, detail, status, duration_ms, error, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        base.seq,
        base.at,
        base.userId,
        base.via,
        base.source,
        base.summary,
        base.op,
        JSON.stringify(base.detail),
        base.status,
        base.durationMs,
        base.error,
        prevHash,
        hash,
      );
    return { ...base, prevHash, hash };
  }

  list(opts: { limit: number; beforeSeq?: number; userId?: string }): HistoryEntry[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (opts.beforeSeq !== undefined) {
      where.push("seq < ?");
      args.push(opts.beforeSeq);
    }
    if (opts.userId !== undefined) {
      where.push("user_id = ?");
      args.push(opts.userId);
    }
    const sql = `SELECT * FROM history ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT ?`;
    return (this.db.prepare(sql).all(...args, opts.limit) as Row[]).map(toEntry);
  }

  /** Re-computes the hash chain; returns the first broken seq, or null if intact. */
  verify(): number | null {
    let prev = GENESIS;
    for (const r of this.db.prepare("SELECT * FROM history ORDER BY seq ASC").all() as Row[]) {
      const e = toEntry(r);
      if (e.prevHash !== prev || hashOf(prev, e) !== e.hash) return e.seq;
      prev = e.hash;
    }
    return null;
  }

  close(): void {
    this.db.close();
  }
}
