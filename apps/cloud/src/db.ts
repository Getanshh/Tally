/**
 * Database access with company isolation (safety rule 11).
 *
 * - `company(id, fn)` runs `fn` in a transaction as the restricted role `app` with
 *   `app.company_id` set, so PostgreSQL row-level security only shows that company's rows,
 *   whatever the query says.
 * - `system(...)` is for the few lookups that must cross companies: sign-in, token checks,
 *   finding a user's memberships. Never use it to read tenant data for a request.
 *
 * Embedded PostgreSQL (PGlite) for local development and tests; real PostgreSQL via
 * DATABASE_URL in production. The same SQL runs on both.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db {
  system<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  systemTx<R>(fn: (q: Queryable) => Promise<R>): Promise<R>;
  company<R>(companyId: string, fn: (q: Queryable) => Promise<R>): Promise<R>;
  close(): Promise<void>;
}

const SCHEMA = String.raw`
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN CREATE ROLE app NOLOGIN; END IF;
END $$;

CREATE TABLE IF NOT EXISTS companies (
  id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS licences (
  company_id text PRIMARY KEY REFERENCES companies(id), plan text NOT NULL, status text NOT NULL,
  seats integer NOT NULL, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY, email text NOT NULL UNIQUE, name text NOT NULL, password_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS memberships (
  company_id text NOT NULL REFERENCES companies(id), user_id text NOT NULL REFERENCES users(id),
  role text NOT NULL CHECK (role IN ('super_admin','admin','user','viewer')),
  status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id));
CREATE UNIQUE INDEX IF NOT EXISTS one_super_admin ON memberships (company_id) WHERE role = 'super_admin' AND status = 'active';
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS agents (
  id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id), name text NOT NULL,
  token_hash text NOT NULL UNIQUE, version text, revoked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), last_seen_at timestamptz);
CREATE TABLE IF NOT EXISTS enrolment_codes (
  code_hash text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id), created_by text NOT NULL,
  expires_at timestamptz NOT NULL, used_at timestamptz);
CREATE TABLE IF NOT EXISTS audit_events (
  id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id), at timestamptz NOT NULL DEFAULT now(),
  user_id text, kind text NOT NULL, detail jsonb NOT NULL DEFAULT '{}'::jsonb);
CREATE INDEX IF NOT EXISTS audit_by_company ON audit_events (company_id, at DESC);
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id text PRIMARY KEY, info jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash text PRIMARY KEY, client_id text NOT NULL, user_id text NOT NULL, company_id text NOT NULL,
  code_challenge text NOT NULL, redirect_uri text NOT NULL, scopes text NOT NULL DEFAULT '',
  resource text, expires_at timestamptz NOT NULL, used boolean NOT NULL DEFAULT false);
CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash text PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('access','refresh')), client_id text NOT NULL,
  user_id text NOT NULL, company_id text NOT NULL, scopes text NOT NULL DEFAULT '', resource text,
  expires_at timestamptz NOT NULL, revoked boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS push_tokens (
  token text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id), user_id text NOT NULL REFERENCES users(id),
  platform text NOT NULL CHECK (platform IN ('ios','android')), created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS push_by_user ON push_tokens (company_id, user_id);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['licences','memberships','agents','enrolment_codes','audit_events','push_tokens'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = t AND policyname = 'company_isolation') THEN
      EXECUTE format('CREATE POLICY company_isolation ON %I USING (company_id = current_setting(''app.company_id'', true)) WITH CHECK (company_id = current_setting(''app.company_id'', true))', t);
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app', t);
  END LOOP;
END $$;
ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE companies FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'companies' AND policyname = 'company_isolation') THEN
    CREATE POLICY company_isolation ON companies USING (id = current_setting('app.company_id', true));
  END IF;
END $$;
GRANT SELECT, UPDATE ON companies TO app;
GRANT DELETE ON push_tokens TO app;
GRANT SELECT (id, email, name, status) ON users TO app;
`;

const scope = async (q: { query: (s: string, p?: unknown[]) => Promise<unknown> }, companyId: string) => {
  await q.query("SET LOCAL ROLE app");
  await q.query("SELECT set_config('app.company_id', $1, true)", [companyId]);
};

class PgliteDb implements Db {
  private constructor(private readonly pg: PGlite) {}
  static async open(dir: string): Promise<PgliteDb> {
    if (dir !== "memory") mkdirSync(dirname(dir), { recursive: true });
    const db = new PGlite(dir === "memory" ? undefined : dir);
    await db.exec(SCHEMA);
    return new PgliteDb(db);
  }
  async system<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.pg.query<T>(sql, params)).rows;
  }
  async systemTx<R>(fn: (q: Queryable) => Promise<R>): Promise<R> {
    return this.pg.transaction(async (tx) =>
      fn({ query: async <T>(s: string, p?: unknown[]) => (await tx.query<T>(s, p)).rows }),
    );
  }
  async company<R>(companyId: string, fn: (q: Queryable) => Promise<R>): Promise<R> {
    return this.pg.transaction(async (tx) => {
      await scope(tx, companyId);
      return fn({ query: async <T>(s: string, p?: unknown[]) => (await tx.query<T>(s, p)).rows });
    });
  }
  async close(): Promise<void> {
    await this.pg.close();
  }
}

class PostgresDb implements Db {
  private constructor(private readonly pool: pg.Pool) {}
  static async open(url: string): Promise<PostgresDb> {
    const pool = new pg.Pool({ connectionString: url, max: 10 });
    await pool.query(SCHEMA);
    await pool.query("GRANT app TO CURRENT_USER").catch(() => undefined);
    return new PostgresDb(pool);
  }
  async system<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.pool.query(sql, params)).rows as T[];
  }
  private async tx<R>(companyId: string | null, fn: (q: Queryable) => Promise<R>): Promise<R> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const q: Queryable = {
        query: async <T>(s: string, p?: unknown[]) => (await c.query(s, p)).rows as T[],
      };
      if (companyId) await scope(q, companyId);
      const r = await fn(q);
      await c.query("COMMIT");
      return r;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }
  systemTx<R>(fn: (q: Queryable) => Promise<R>): Promise<R> {
    return this.tx(null, fn);
  }
  company<R>(companyId: string, fn: (q: Queryable) => Promise<R>): Promise<R> {
    return this.tx(companyId, fn);
  }
  async close(): Promise<void> {
    await this.pool.end();
  }
}

export async function openDb(opts: { databaseUrl: string | null; pgliteDir: string }): Promise<Db> {
  return opts.databaseUrl ? PostgresDb.open(opts.databaseUrl) : PgliteDb.open(opts.pgliteDir);
}
