/**
 * Business logic on top of the database. Every read or write of a company's data goes through
 * db.company(...) (row-level security); only identity lookups use db.system(...).
 */
import type { Db } from "./db";
import {
  hashPassword,
  newEnrolmentCode,
  newId,
  newToken,
  normaliseCode,
  sha256,
  verifyPassword,
} from "./security";

export type Role = "super_admin" | "admin" | "user" | "viewer";
export const ROLES: readonly Role[] = ["super_admin", "admin", "user", "viewer"];

export interface User {
  id: string;
  email: string;
  name: string;
}
export interface CompanyMembership {
  companyId: string;
  companyName: string;
  role: Role;
}

export class StoreError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 401 | 403 | 404 | 409 | 429,
  ) {
    super(message);
  }
}

export const can = {
  manageMembers: (r: Role) => r === "super_admin",
  manageAgents: (r: Role) => r === "super_admin",
  seeAllActivity: (r: Role) => r === "super_admin" || r === "admin",
  readTally: (_r: Role) => true,
  /** Ask for entries (the agent still decides whether they may be posted). Viewers can't. */
  writeTally: (r: Role) => r !== "viewer",
};

const normEmail = (e: string): string => e.trim().toLowerCase();

/** Days after expiry during which TallyBridge keeps working, with a warning. */
export const LICENCE_GRACE_DAYS = 7;
export const PLANS = ["trial", "standard", "pro"] as const;
export type Plan = (typeof PLANS)[number];
export type LicenceState = "active" | "grace" | "expired" | "suspended";

export interface LicenceRow {
  plan: string;
  status: string;
  seats: number;
  expires_at: string;
}

/** Where a licence stands now: active, in the grace period after expiry, expired, or suspended. */
export function licenceState(
  l: LicenceRow | null,
  now = Date.now(),
): { state: LicenceState; daysLeft: number } {
  if (!l) return { state: "expired", daysLeft: 0 };
  const daysLeft = Math.ceil((Date.parse(l.expires_at) - now) / 86_400_000);
  if (l.status === "suspended") return { state: "suspended", daysLeft };
  if (daysLeft > 0) return { state: "active", daysLeft };
  return { state: daysLeft > -LICENCE_GRACE_DAYS ? "grace" : "expired", daysLeft };
}
const SESSION_DAYS = 30;

export class Store {
  constructor(
    private readonly db: Db,
    private readonly opts: { trialDays: number },
  ) {}

  /* --------------------------------------------------------------- accounts */

  /** A new company with its Super Admin and a trial licence. */
  async signup(input: { companyName: string; name: string; email: string; password: string }) {
    const email = normEmail(input.email);
    const existing = await this.db.system<{ id: string }>("SELECT id FROM users WHERE email = $1", [email]);
    if (existing.length) {
      throw new StoreError(
        "An account with this email already exists. Sign in, then add a company from there.",
        409,
      );
    }
    const userId = newId("usr");
    const companyId = newId("cmp");
    const passwordHash = await hashPassword(input.password);
    await this.db.systemTx(async (q) => {
      await q.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1,$2,$3,$4)", [
        userId,
        email,
        input.name.trim(),
        passwordHash,
      ]);
      await q.query("INSERT INTO companies (id, name) VALUES ($1,$2)", [companyId, input.companyName.trim()]);
    });
    await this.initCompany(companyId, userId);
    return { user: { id: userId, email, name: input.name.trim() }, companyId };
  }

  /** An existing user creates another company (becomes its Super Admin). */
  async createCompany(userId: string, name: string): Promise<string> {
    const companyId = newId("cmp");
    await this.db.system("INSERT INTO companies (id, name) VALUES ($1,$2)", [companyId, name.trim()]);
    await this.initCompany(companyId, userId);
    return companyId;
  }

  private async initCompany(companyId: string, superAdminId: string): Promise<void> {
    await this.db.company(companyId, async (q) => {
      await q.query("INSERT INTO memberships (company_id, user_id, role) VALUES ($1,$2,'super_admin')", [
        companyId,
        superAdminId,
      ]);
      await q.query(
        `INSERT INTO licences (company_id, plan, status, seats, expires_at)
         VALUES ($1, 'trial', 'active', 5, now() + ($2 || ' days')::interval)`,
        [companyId, String(this.opts.trialDays)],
      );
    });
    await this.audit(companyId, superAdminId, "company.created", {});
  }

  async login(emailRaw: string, password: string): Promise<User> {
    const email = normEmail(emailRaw);
    const rows = await this.db.system<{ id: string; name: string; password_hash: string; status: string }>(
      "SELECT id, name, password_hash, status FROM users WHERE email = $1",
      [email],
    );
    const u = rows[0];
    // Same message whether the email exists or not.
    if (!u || u.status !== "active" || !(await verifyPassword(password, u.password_hash))) {
      throw new StoreError("Email or password is incorrect.", 401);
    }
    return { id: u.id, email, name: u.name };
  }

  async createSession(userId: string): Promise<string> {
    const token = newToken();
    await this.db.system(
      `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '${SESSION_DAYS} days')`,
      [sha256(token), userId],
    );
    return token;
  }

  async userForSession(token: string): Promise<User | null> {
    const rows = await this.db.system<User>(
      `SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now() AND u.status = 'active'`,
      [sha256(token)],
    );
    return rows[0] ?? null;
  }

  async endSession(token: string): Promise<void> {
    await this.db.system("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
  }

  /** The companies a user belongs to (crosses companies by design: it's the user's own list). */
  async memberships(userId: string): Promise<CompanyMembership[]> {
    return this.db.system<CompanyMembership>(
      `SELECT m.company_id AS "companyId", c.name AS "companyName", m.role
       FROM memberships m JOIN companies c ON c.id = m.company_id
       WHERE m.user_id = $1 AND m.status = 'active' AND c.status = 'active' ORDER BY c.name`,
      [userId],
    );
  }

  async membership(userId: string, companyId: string): Promise<CompanyMembership | null> {
    return (await this.memberships(userId)).find((m) => m.companyId === companyId) ?? null;
  }

  /* --------------------------------------------------------------- company */

  async overview(companyId: string) {
    return this.db.company(companyId, async (q) => {
      const [company] = await q.query<{ id: string; name: string; created_at: string }>(
        "SELECT id, name, created_at FROM companies",
      );
      const [licence] = await q.query<{ plan: string; status: string; seats: number; expires_at: string }>(
        "SELECT plan, status, seats, expires_at FROM licences",
      );
      const [counts] = await q.query<{
        members: string;
        tool_today: string;
        tool_failed_today: string;
        users_today: string;
      }>(
        `SELECT (SELECT count(*) FROM memberships WHERE status='active') AS members,
                (SELECT count(*) FROM audit_events WHERE kind='tool.call' AND at > date_trunc('day', now())) AS tool_today,
                (SELECT count(*) FROM audit_events WHERE kind='tool.call' AND at > date_trunc('day', now()) AND detail->>'ok' = 'false') AS tool_failed_today,
                (SELECT count(DISTINCT user_id) FROM audit_events WHERE kind='tool.call' AND at > date_trunc('day', now())) AS users_today`,
      );
      return {
        company: company ?? null,
        licence: licence ? { ...licence, ...licenceState(licence), graceDays: LICENCE_GRACE_DAYS } : null,
        members: Number(counts?.members ?? 0),
        today: {
          requests: Number(counts?.tool_today ?? 0),
          failed: Number(counts?.tool_failed_today ?? 0),
          activeUsers: Number(counts?.users_today ?? 0),
        },
      };
    });
  }

  /* --------------------------------------------------------------- members */

  async listMembers(companyId: string) {
    return this.db.company(companyId, (q) =>
      q.query<{ userId: string; email: string; name: string; role: Role; status: string; createdAt: string }>(
        `SELECT m.user_id AS "userId", u.email, u.name, m.role, m.status, m.created_at AS "createdAt"
         FROM memberships m JOIN users u ON u.id = m.user_id ORDER BY m.role, u.name`,
      ),
    );
  }

  /** Add a person. A new email gets an account with the temporary password given. */
  async addMember(
    companyId: string,
    by: string,
    input: { email: string; name: string; role: Role; password?: string },
  ) {
    if (input.role === "super_admin")
      throw new StoreError("A company has one Super Admin; add Admins instead.", 400);
    const email = normEmail(input.email);
    let [user] = await this.db.system<{ id: string }>("SELECT id FROM users WHERE email = $1", [email]);
    if (!user) {
      if (!input.password || input.password.length < 10) {
        throw new StoreError("New people need a temporary password of at least 10 characters.", 400);
      }
      user = { id: newId("usr") };
      await this.db.system("INSERT INTO users (id, email, name, password_hash) VALUES ($1,$2,$3,$4)", [
        user.id,
        email,
        input.name.trim(),
        await hashPassword(input.password),
      ]);
    }
    const uid = user.id;
    await this.db.company(companyId, async (q) => {
      const seats = await q.query<{ seats: number; used: string }>(
        "SELECT l.seats, (SELECT count(*) FROM memberships WHERE status='active') AS used FROM licences l",
      );
      if (seats[0] && Number(seats[0].used) >= seats[0].seats) {
        throw new StoreError(`Your licence allows ${seats[0].seats} users.`, 403);
      }
      const existing = await q.query("SELECT 1 FROM memberships WHERE user_id = $1", [uid]);
      if (existing.length) throw new StoreError("This person is already in the company.", 409);
      await q.query("INSERT INTO memberships (company_id, user_id, role) VALUES ($1,$2,$3)", [
        companyId,
        uid,
        input.role,
      ]);
    });
    await this.audit(companyId, by, "member.added", { userId: uid, role: input.role });
    return uid;
  }

  async updateMember(
    companyId: string,
    by: string,
    userId: string,
    change: { role?: Role; status?: "active" | "disabled" },
  ) {
    if (userId === by) throw new StoreError("You can't change your own access.", 400);
    if (change.role === "super_admin")
      throw new StoreError("Transferring the Super Admin role isn't available yet.", 400);
    await this.db.company(companyId, async (q) => {
      const [m] = await q.query<{ role: Role }>("SELECT role FROM memberships WHERE user_id = $1", [userId]);
      if (!m) throw new StoreError("No such person in this company.", 404);
      if (m.role === "super_admin") throw new StoreError("The Super Admin can't be changed here.", 403);
      if (change.role)
        await q.query("UPDATE memberships SET role = $1 WHERE user_id = $2", [change.role, userId]);
      if (change.status === "active") {
        const [seats] = await q.query<{ seats: number; used: string }>(
          "SELECT l.seats, (SELECT count(*) FROM memberships WHERE status='active') AS used FROM licences l",
        );
        if (seats && Number(seats.used) >= seats.seats)
          throw new StoreError(`Your licence allows ${seats.seats} users.`, 403);
      }
      if (change.status)
        await q.query("UPDATE memberships SET status = $1 WHERE user_id = $2", [change.status, userId]);
    });
    if (change.status === "disabled") {
      // Their Claude connector tokens stop working immediately.
      await this.db.system("UPDATE oauth_tokens SET revoked = true WHERE user_id = $1 AND company_id = $2", [
        userId,
        companyId,
      ]);
    }
    await this.audit(companyId, by, "member.updated", { userId, ...change });
  }

  /* ---------------------------------------------------------------- agents */

  async createEnrolmentCode(companyId: string, by: string): Promise<{ code: string; expiresAt: string }> {
    const code = newEnrolmentCode();
    const [row] = await this.db.company(companyId, (q) =>
      q.query<{ expires_at: string }>(
        `INSERT INTO enrolment_codes (code_hash, company_id, created_by, expires_at)
         VALUES ($1,$2,$3, now() + interval '15 minutes') RETURNING expires_at`,
        [sha256(normaliseCode(code)), companyId, by],
      ),
    );
    await this.audit(companyId, by, "agent.code_created", {});
    return { code, expiresAt: new Date(row!.expires_at).toISOString() };
  }

  /** The agent exchanges a one-time code for its long-lived token. */
  async enrolAgent(codeRaw: string, name: string, version: string) {
    const codeHash = sha256(normaliseCode(codeRaw));
    const token = newToken(48);
    const agentId = newId("agt");
    return this.db.systemTx(async (q) => {
      const [c] = await q.query<{ company_id: string; created_by: string }>(
        "SELECT company_id, created_by FROM enrolment_codes WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE",
        [codeHash],
      );
      if (!c)
        throw new StoreError(
          "This code is invalid, expired or already used. Create a new one in the app.",
          400,
        );
      await q.query("UPDATE enrolment_codes SET used_at = now() WHERE code_hash = $1", [codeHash]);
      await q.query(
        "INSERT INTO agents (id, company_id, name, token_hash, version) VALUES ($1,$2,$3,$4,$5)",
        [agentId, c.company_id, name.slice(0, 100) || "Tally computer", sha256(token), version.slice(0, 40)],
      );
      await q.query(
        "INSERT INTO audit_events (id, company_id, user_id, kind, detail) VALUES ($1,$2,$3,'agent.enrolled',$4)",
        [newId("evt"), c.company_id, c.created_by, JSON.stringify({ agentId, name })],
      );
      const [co] = await q.query<{ name: string }>("SELECT name FROM companies WHERE id = $1", [
        c.company_id,
      ]);
      return { agentId, companyId: c.company_id, companyName: co!.name, token };
    });
  }

  async agentForToken(token: string): Promise<{ id: string; companyId: string; companyName: string } | null> {
    const rows = await this.db.system<{ id: string; companyId: string; companyName: string }>(
      `SELECT a.id, a.company_id AS "companyId", c.name AS "companyName" FROM agents a JOIN companies c ON c.id = a.company_id
       WHERE a.token_hash = $1 AND NOT a.revoked AND c.status = 'active'`,
      [sha256(token)],
    );
    return rows[0] ?? null;
  }

  async touchAgent(companyId: string, agentId: string, version?: string): Promise<void> {
    await this.db.company(companyId, (q) =>
      q.query("UPDATE agents SET last_seen_at = now(), version = COALESCE($2, version) WHERE id = $1", [
        agentId,
        version ?? null,
      ]),
    );
  }

  async listAgents(companyId: string) {
    return this.db.company(companyId, (q) =>
      q.query<{
        id: string;
        name: string;
        version: string | null;
        revoked: boolean;
        createdAt: string;
        lastSeenAt: string | null;
      }>(
        `SELECT id, name, version, revoked, created_at AS "createdAt", last_seen_at AS "lastSeenAt" FROM agents ORDER BY created_at DESC`,
      ),
    );
  }

  async revokeAgent(companyId: string, by: string, agentId: string): Promise<void> {
    const rows = await this.db.company(companyId, (q) =>
      q.query("UPDATE agents SET revoked = true WHERE id = $1 RETURNING id", [agentId]),
    );
    if (!rows.length) throw new StoreError("No such agent in this company.", 404);
    await this.audit(companyId, by, "agent.revoked", { agentId });
  }

  /* ----------------------------------------------------------- push tokens */

  /** One phone's push token, for one person in one company (a token moves if re-registered). */
  async registerPushToken(companyId: string, userId: string, token: string, platform: "ios" | "android") {
    // A token is unique worldwide: drop it from whichever company had it (system scope), then add.
    await this.db.systemTx((q) => q.query("DELETE FROM push_tokens WHERE token = $1", [token]));
    await this.db.company(companyId, (q) =>
      q.query("INSERT INTO push_tokens (token, company_id, user_id, platform) VALUES ($1,$2,$3,$4)", [
        token,
        companyId,
        userId,
        platform,
      ]),
    );
  }

  async removePushToken(companyId: string, userId: string, token: string): Promise<void> {
    await this.db.company(companyId, (q) =>
      q.query("DELETE FROM push_tokens WHERE token = $1 AND user_id = $2", [token, userId]),
    );
  }

  async forgetPushTokens(companyId: string, tokens: string[]): Promise<void> {
    if (!tokens.length) return;
    await this.db.company(companyId, (q) =>
      q.query("DELETE FROM push_tokens WHERE token = ANY($1)", [tokens]),
    );
  }

  /** Tokens of these people, only if they are active members of this company. */
  async pushTokensFor(companyId: string, userIds: string[]): Promise<string[]> {
    if (!userIds.length) return [];
    const rows = await this.db.company(companyId, (q) =>
      q.query<{ token: string }>(
        `SELECT p.token FROM push_tokens p
         JOIN memberships m ON m.company_id = p.company_id AND m.user_id = p.user_id AND m.status = 'active'
         WHERE p.user_id = ANY($1)`,
        [userIds],
      ),
    );
    return rows.map((r) => r.token);
  }

  /* --------------------------------------------------------------- licences */

  /**
   * Why requests to this company's agent must be refused, or null when they may go ahead. Checked
   * by the relay for every request (Claude tools, app reads, the sealed channel).
   */
  async licenceBlock(companyId: string): Promise<string | null> {
    const [l] = await this.db.company(companyId, (q) =>
      q.query<LicenceRow>("SELECT plan, status, seats, expires_at FROM licences"),
    );
    const { state } = licenceState(l ?? null);
    if (state === "suspended")
      return "This company's TallyBridge licence is suspended. The Super Admin can contact TallyBridge support.";
    if (state === "expired")
      return `This company's TallyBridge licence expired on ${l ? new Date(l.expires_at).toISOString().slice(0, 10) : "—"}. Renew it to use Tally through TallyBridge again; accounts and settings are kept.`;
    return null;
  }

  /* ------------------------------------------------- operator (TallyBridge) */

  /**
   * Every company with its licence, seats in use and agents, for TallyBridge's own operators. A
   * deliberate cross-company read (system scope); it holds no Tally data, only account facts.
   */
  async operatorCompanies() {
    const rows = await this.db.system<{
      id: string;
      name: string;
      status: string;
      created_at: string;
      plan: string | null;
      lstatus: string | null;
      seats: number | null;
      expires_at: string | null;
      members: string;
      owner_email: string | null;
      agents: string;
      agent_version: string | null;
      agent_seen: string | null;
    }>(
      `SELECT c.id, c.name, c.status, c.created_at, l.plan, l.status AS lstatus, l.seats, l.expires_at,
              (SELECT count(*) FROM memberships m WHERE m.company_id = c.id AND m.status = 'active') AS members,
              (SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id
                 WHERE m.company_id = c.id AND m.role = 'super_admin' AND m.status = 'active' LIMIT 1) AS owner_email,
              (SELECT count(*) FROM agents a WHERE a.company_id = c.id AND NOT a.revoked) AS agents,
              (SELECT a.version FROM agents a WHERE a.company_id = c.id AND NOT a.revoked ORDER BY a.last_seen_at DESC NULLS LAST LIMIT 1) AS agent_version,
              (SELECT max(a.last_seen_at) FROM agents a WHERE a.company_id = c.id AND NOT a.revoked) AS agent_seen
       FROM companies c LEFT JOIN licences l ON l.company_id = c.id
       WHERE c.status <> 'deleted' ORDER BY c.created_at DESC`,
    );
    return rows.map((r) => {
      const licence = r.plan
        ? {
            plan: r.plan,
            status: r.lstatus!,
            seats: r.seats!,
            expires_at: new Date(r.expires_at!).toISOString(),
          }
        : null;
      return {
        companyId: r.id,
        name: r.name,
        createdAt: new Date(r.created_at).toISOString(),
        licence: licence ? { ...licence, ...licenceState(licence) } : null,
        members: Number(r.members),
        ownerEmail: r.owner_email,
        agents: Number(r.agents),
        agentVersion: r.agent_version,
        agentLastSeen: r.agent_seen ? new Date(r.agent_seen).toISOString() : null,
      };
    });
  }

  /** Change a company's licence (operator). Seats can't go below the people already active. */
  async setLicence(
    companyId: string,
    operator: string,
    change: { plan?: Plan; seats?: number; expiresAt?: string; status?: "active" | "suspended" },
  ): Promise<void> {
    const [company] = await this.db.system<{ id: string }>(
      "SELECT id FROM companies WHERE id = $1 AND status <> 'deleted'",
      [companyId],
    );
    if (!company) throw new StoreError("No such company.", 404);
    await this.db.company(companyId, async (q) => {
      const [used] = await q.query<{ n: string }>(
        "SELECT count(*) AS n FROM memberships WHERE status='active'",
      );
      if (change.seats !== undefined && change.seats < Number(used?.n ?? 0))
        throw new StoreError(`${used?.n} people are active; deactivate some before lowering seats.`, 409);
      const sets: string[] = [];
      const params: unknown[] = [];
      const add = (col: string, v: unknown) => {
        params.push(v);
        sets.push(`${col} = $${params.length}`);
      };
      if (change.plan) add("plan", change.plan);
      if (change.seats !== undefined) add("seats", change.seats);
      if (change.expiresAt) add("expires_at", change.expiresAt);
      if (change.status) add("status", change.status);
      if (!sets.length) return;
      const rows = await q.query(`UPDATE licences SET ${sets.join(", ")} RETURNING company_id`, params);
      if (!rows.length) throw new StoreError("This company has no licence row.", 404);
    });
    await this.audit(companyId, null, "licence.changed", { by: `operator:${operator}`, ...change });
  }

  /* --------------------------------------------------------------- deletion */

  /**
   * Delete a company (its Super Admin, with their password): agents revoked and disconnected by the
   * caller, Claude connector tokens, push tokens, enrolment codes, memberships and the cloud audit
   * log removed; the company row stays only as a "deleted" marker. Tally data was never here.
   */
  async deleteCompany(companyId: string, userId: string, password: string): Promise<string[]> {
    await this.checkPassword(userId, password);
    const m = await this.membership(userId, companyId);
    if (!m || m.role !== "super_admin")
      throw new StoreError("Only the company's Super Admin can delete it.", 403);
    return this.eraseCompany(companyId);
  }

  private async eraseCompany(companyId: string): Promise<string[]> {
    return this.db.systemTx(async (q) => {
      const agents = await q.query<{ id: string }>(
        "UPDATE agents SET revoked = true WHERE company_id = $1 RETURNING id",
        [companyId],
      );
      await q.query("DELETE FROM oauth_tokens WHERE company_id = $1", [companyId]);
      await q.query("DELETE FROM oauth_codes WHERE company_id = $1", [companyId]);
      await q.query("DELETE FROM push_tokens WHERE company_id = $1", [companyId]);
      await q.query("DELETE FROM enrolment_codes WHERE company_id = $1", [companyId]);
      await q.query("DELETE FROM audit_events WHERE company_id = $1", [companyId]);
      await q.query("DELETE FROM memberships WHERE company_id = $1", [companyId]);
      await q.query("UPDATE licences SET status = 'deleted' WHERE company_id = $1", [companyId]);
      await q.query("UPDATE companies SET status = 'deleted', name = 'Deleted company' WHERE id = $1", [
        companyId,
      ]);
      return agents.map((a) => a.id);
    });
  }

  /**
   * Delete my account (store rule for apps; DPDP erasure). A Super Admin whose company still has
   * other people must hand over or delete the company first; a company where they are alone is
   * deleted with the account. Returns the agents of deleted companies, to disconnect.
   */
  async deleteAccount(userId: string, password: string): Promise<{ companies: string[]; agents: string[] }> {
    await this.checkPassword(userId, password);
    const owned = await this.db.system<{ company_id: string; others: string; name: string }>(
      `SELECT m.company_id, c.name,
              (SELECT count(*) FROM memberships o WHERE o.company_id = m.company_id AND o.user_id <> $1) AS others
       FROM memberships m JOIN companies c ON c.id = m.company_id
       WHERE m.user_id = $1 AND m.role = 'super_admin' AND m.status = 'active' AND c.status <> 'deleted'`,
      [userId],
    );
    const busy = owned.filter((o) => Number(o.others) > 0);
    if (busy.length)
      throw new StoreError(
        `You are the Super Admin of ${busy.map((b) => b.name).join(", ")}, which still has other people (active or disabled). Delete the company first.`,
        409,
      );
    const agents: string[] = [];
    for (const o of owned) agents.push(...(await this.eraseCompany(o.company_id)));
    await this.db.systemTx(async (q) => {
      await q.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
      await q.query("DELETE FROM oauth_tokens WHERE user_id = $1", [userId]);
      await q.query("DELETE FROM oauth_codes WHERE user_id = $1", [userId]);
      await q.query("DELETE FROM push_tokens WHERE user_id = $1", [userId]);
      await q.query("DELETE FROM memberships WHERE user_id = $1", [userId]);
      // The row stays (audit entries refer to it) but nothing identifies the person any more.
      await q.query(
        `UPDATE users SET email = 'deleted+' || id || '@invalid', name = 'Deleted user', password_hash = '',
                          status = 'deleted' WHERE id = $1`,
        [userId],
      );
    });
    return { companies: owned.map((o) => o.company_id), agents };
  }

  private async checkPassword(userId: string, password: string): Promise<void> {
    const [u] = await this.db.system<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE id = $1 AND status = 'active'",
      [userId],
    );
    if (!u || !(await verifyPassword(password, u.password_hash)))
      throw new StoreError("That password isn't right.", 403);
  }

  /* ----------------------------------------------------------------- audit */

  /** Cloud-side log: who did what, never Tally data (safety rule 13). */
  async audit(
    companyId: string,
    userId: string | null,
    kind: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    await this.db.company(companyId, (q) =>
      q.query("INSERT INTO audit_events (id, company_id, user_id, kind, detail) VALUES ($1,$2,$3,$4,$5)", [
        newId("evt"),
        companyId,
        userId,
        kind,
        JSON.stringify(detail),
      ]),
    );
  }

  async listAudit(companyId: string, opts: { limit: number; userId?: string }) {
    return this.db.company(companyId, (q) =>
      q.query<{
        id: string;
        at: string;
        userId: string | null;
        userName: string | null;
        kind: string;
        detail: Record<string, unknown>;
      }>(
        `SELECT e.id, e.at, e.user_id AS "userId", u.name AS "userName", e.kind, e.detail
         FROM audit_events e LEFT JOIN users u ON u.id = e.user_id
         ${opts.userId ? "WHERE e.user_id = $2" : ""} ORDER BY e.at DESC LIMIT $1`,
        opts.userId ? [opts.limit, opts.userId] : [opts.limit],
      ),
    );
  }
}
