/**
 * Previews and their posting state, kept by the agent (the cloud keeps none, D26). Unlike the
 * history (append-only), this table changes as an entry moves from previewed to posted; every
 * change is also written to the history.
 */
import { openSqlite, type SqliteDb } from "./history";

export type EntryStatus =
  /** Checked and shown to the user; waiting for "yes". */
  | "previewed"
  /** Being sent to Tally right now. */
  | "posting"
  /** In Tally and read back identical. */
  | "posted"
  /** Tally refused it; nothing was posted. */
  | "failed"
  /** In Tally but the read-back differs: a person must look (never auto-fixed). */
  | "failed_verify"
  /** Tally didn't answer: it may or may not be in Tally. Checked by reference before any retry. */
  | "unknown";

export interface EntryRow {
  previewId: string;
  userId: string;
  company: string;
  kind: string;
  proposal: unknown;
  normalized: unknown;
  hash: string;
  reference: string;
  amountPaise: number | null;
  createdAt: string;
  expiresAt: string;
  status: EntryStatus;
  result: Record<string, unknown> | null;
  updatedAt: string;
}

interface Row {
  preview_id: string;
  user_id: string;
  company: string;
  kind: string;
  proposal: string;
  normalized: string;
  hash: string;
  reference: string;
  amount_paise: number | null;
  created_at: string;
  expires_at: string;
  status: string;
  result: string | null;
  updated_at: string;
}

const toEntry = (r: Row): EntryRow => ({
  previewId: r.preview_id,
  userId: r.user_id,
  company: r.company,
  kind: r.kind,
  proposal: JSON.parse(r.proposal) as unknown,
  normalized: JSON.parse(r.normalized) as unknown,
  hash: r.hash,
  reference: r.reference,
  amountPaise: r.amount_paise,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  status: r.status as EntryStatus,
  result: r.result ? (JSON.parse(r.result) as Record<string, unknown>) : null,
  updatedAt: r.updated_at,
});

export class EntryStore {
  private constructor(private readonly db: SqliteDb) {
    db.exec(`CREATE TABLE IF NOT EXISTS entries (
      preview_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, company TEXT NOT NULL, kind TEXT NOT NULL,
      proposal TEXT NOT NULL, normalized TEXT NOT NULL, hash TEXT NOT NULL, reference TEXT NOT NULL UNIQUE,
      amount_paise INTEGER, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, status TEXT NOT NULL,
      result TEXT, updated_at TEXT NOT NULL)`);
  }

  static async open(path: string): Promise<EntryStore> {
    return new EntryStore(await openSqlite(path));
  }

  create(e: Omit<EntryRow, "status" | "result" | "updatedAt" | "createdAt">): EntryRow {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO entries (preview_id, user_id, company, kind, proposal, normalized, hash, reference, amount_paise,
         created_at, expires_at, status, result, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        e.previewId,
        e.userId,
        e.company,
        e.kind,
        JSON.stringify(e.proposal),
        JSON.stringify(e.normalized),
        e.hash,
        e.reference,
        e.amountPaise,
        now,
        e.expiresAt,
        "previewed",
        null,
        now,
      );
    return this.get(e.previewId)!;
  }

  get(previewId: string): EntryRow | null {
    const r = this.db.prepare("SELECT * FROM entries WHERE preview_id = ?").get(previewId) as Row | undefined;
    return r ? toEntry(r) : null;
  }

  /**
   * Atomically move an entry to "posting" if it is in one of `from`. Returns false if someone else
   * got there first (two "yes" clicks never post twice).
   */
  claim(previewId: string, from: readonly EntryStatus[]): boolean {
    const marks = from.map(() => "?").join(",");
    const r = this.db
      .prepare(
        `UPDATE entries SET status = 'posting', updated_at = ? WHERE preview_id = ? AND status IN (${marks})`,
      )
      .run(new Date().toISOString(), previewId, ...from) as { changes: number | bigint };
    return Number(r.changes) === 1;
  }

  setStatus(previewId: string, status: EntryStatus, result: Record<string, unknown> | null): void {
    this.db
      .prepare("UPDATE entries SET status = ?, result = ?, updated_at = ? WHERE preview_id = ?")
      .run(status, result ? JSON.stringify(result) : null, new Date().toISOString(), previewId);
  }

  close(): void {
    this.db.close();
  }
}
