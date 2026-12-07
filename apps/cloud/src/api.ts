/**
 * JSON API for the desktop (and later mobile) app. Session tokens in the Authorization header.
 * Every /companies/:companyId route checks membership and role first (safety rule 11).
 */
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import {
  HistoryParamsSchema,
  PairParamsSchema,
  ReadQuerySchema,
  SecureParamsSchema,
  type Response as AgentResponse,
} from "@tally-bridge/protocol";
import type { AgentHub } from "./hub";
import { AgentOfflineError, AgentTimeoutError, LicenceError } from "./hub";
import { can, ROLES, StoreError, type CompanyMembership, type Role, type Store, type User } from "./store";
import { RateLimiter } from "./security";
import { EXPO_TOKEN } from "./push";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
      sessionToken?: string;
      membership?: CompanyMembership;
    }
  }
}

const password = z.string().min(10, "Use at least 10 characters.").max(200);
const SignupSchema = z.object({
  companyName: z.string().trim().min(2).max(120),
  name: z.string().trim().min(1).max(100),
  email: z.email(),
  password,
});
const LoginSchema = z.object({ email: z.string().min(3).max(200), password: z.string().min(1).max(200) });
const AddMemberSchema = z.object({
  email: z.email(),
  name: z.string().trim().min(1).max(100),
  role: z.enum(ROLES as [Role, ...Role[]]),
  password: z.string().max(200).optional(),
});
const UpdateMemberSchema = z.object({
  role: z.enum(ROLES as [Role, ...Role[]]).optional(),
  status: z.enum(["active", "disabled"]).optional(),
});
const EnrolSchema = z.object({
  code: z.string().min(6).max(40),
  name: z.string().max(100).default(""),
  version: z.string().max(40).default(""),
});

type Handler = (req: Request, res: Response) => Promise<unknown>;
const wrap =
  (fn: Handler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

export function createApi(store: Store, hub: AgentHub) {
  const r = express.Router();
  const loginLimiter = new RateLimiter(10, 60_000);
  r.use(express.json({ limit: "256kb" }));

  /** Middleware adapter: the async check returns true to continue. */
  const mw =
    (fn: (req: Request, res: Response) => Promise<boolean>) =>
    (req: Request, res: Response, next: NextFunction): void => {
      fn(req, res)
        .then((go) => (go ? next() : undefined))
        .catch(next);
    };
  const authed = mw(async (req, res) => {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const user = token ? await store.userForSession(token) : null;
    if (!user) {
      res.status(401).json({ error: "Please sign in." });
      return false;
    }
    req.user = user;
    req.sessionToken = token;
    return true;
  });
  const member = (check?: (r: Role) => boolean) =>
    mw(async (req, res) => {
      const m = await store.membership(req.user!.id, String(req.params.companyId));
      if (!m) {
        res.status(404).json({ error: "Company not found." });
        return false;
      }
      if (check && !check(m.role)) {
        res.status(403).json({ error: "Your role doesn't allow this." });
        return false;
      }
      req.membership = m;
      return true;
    });

  /* ------------------------------------------------------------- accounts */

  r.post(
    "/signup",
    wrap(async (req, res) => {
      const b = SignupSchema.parse(req.body);
      if (!loginLimiter.allow(`signup|${req.ip}`))
        throw new StoreError("Too many attempts. Wait a minute.", 429);
      const { user } = await store.signup(b);
      const token = await store.createSession(user.id);
      res.status(201).json({ token, user, companies: await store.memberships(user.id) });
    }),
  );

  r.post(
    "/login",
    wrap(async (req, res) => {
      const b = LoginSchema.parse(req.body);
      if (!loginLimiter.allow(`login|${req.ip}|${b.email.toLowerCase()}`))
        throw new StoreError("Too many attempts. Wait a minute.", 429);
      const user = await store.login(b.email, b.password);
      const token = await store.createSession(user.id);
      res.json({ token, user, companies: await store.memberships(user.id) });
    }),
  );

  r.post(
    "/logout",
    authed,
    wrap(async (req, res) => {
      await store.endSession(req.sessionToken!);
      res.json({ ok: true });
    }),
  );

  r.get(
    "/me",
    authed,
    wrap(async (req, res) => {
      res.json({ user: req.user, companies: await store.memberships(req.user!.id) });
    }),
  );

  /** Delete my account (with my password). See Store.deleteAccount for what happens to companies. */
  r.delete(
    "/me",
    authed,
    wrap(async (req, res) => {
      const { password: pw } = z.object({ password: z.string().min(1).max(200) }).parse(req.body);
      if (!loginLimiter.allow(`delete|${req.user!.id}`))
        throw new StoreError("Too many attempts. Wait a minute.", 429);
      const out = await store.deleteAccount(req.user!.id, pw);
      for (const cid of out.companies) hub.disconnectCompany(cid);
      res.json({ deleted: true, companiesDeleted: out.companies.length });
    }),
  );

  r.post(
    "/companies",
    authed,
    wrap(async (req, res) => {
      const { name } = z.object({ name: z.string().trim().min(2).max(120) }).parse(req.body);
      const companyId = await store.createCompany(req.user!.id, name);
      res.status(201).json({ companyId, companies: await store.memberships(req.user!.id) });
    }),
  );

  /* -------------------------------------------------------------- company */

  r.get(
    "/companies/:companyId",
    authed,
    member(),
    wrap(async (req, res) => {
      const cid = req.membership!.companyId;
      res.json({ ...(await store.overview(cid)), role: req.membership!.role, agent: hub.status(cid) });
    }),
  );

  /** Delete the company (Super Admin, with their password). */
  r.delete(
    "/companies/:companyId",
    authed,
    member(),
    wrap(async (req, res) => {
      const { password: pw } = z.object({ password: z.string().min(1).max(200) }).parse(req.body);
      if (!loginLimiter.allow(`delete|${req.user!.id}`))
        throw new StoreError("Too many attempts. Wait a minute.", 429);
      const cid = req.membership!.companyId;
      await store.deleteCompany(cid, req.user!.id, pw);
      hub.disconnectCompany(cid);
      res.json({ deleted: true, companies: await store.memberships(req.user!.id) });
    }),
  );

  r.get(
    "/companies/:companyId/members",
    authed,
    member(can.seeAllActivity),
    wrap(async (req, res) => res.json({ members: await store.listMembers(req.membership!.companyId) })),
  );

  r.post(
    "/companies/:companyId/members",
    authed,
    member(can.manageMembers),
    wrap(async (req, res) => {
      const b = AddMemberSchema.parse(req.body);
      const userId = await store.addMember(req.membership!.companyId, req.user!.id, {
        email: b.email,
        name: b.name,
        role: b.role,
        ...(b.password ? { password: b.password } : {}),
      });
      res.status(201).json({ userId });
    }),
  );

  r.patch(
    "/companies/:companyId/members/:userId",
    authed,
    member(can.manageMembers),
    wrap(async (req, res) => {
      const b = UpdateMemberSchema.parse(req.body);
      await store.updateMember(req.membership!.companyId, req.user!.id, String(req.params.userId), {
        ...(b.role ? { role: b.role } : {}),
        ...(b.status ? { status: b.status } : {}),
      });
      res.json({ ok: true });
    }),
  );

  /* --------------------------------------------------------------- agents */

  r.get(
    "/companies/:companyId/agents",
    authed,
    member(can.seeAllActivity),
    wrap(async (req, res) => {
      const cid = req.membership!.companyId;
      const live = hub.status(cid).agents;
      const agents = (await store.listAgents(cid)).map((a) => ({
        ...a,
        online: live.find((l) => l.agentId === a.id) ?? null,
      }));
      res.json({ agents });
    }),
  );

  r.post(
    "/companies/:companyId/agents/enrolment-code",
    authed,
    member(can.manageAgents),
    wrap(async (req, res) =>
      res.status(201).json(await store.createEnrolmentCode(req.membership!.companyId, req.user!.id)),
    ),
  );

  r.delete(
    "/companies/:companyId/agents/:agentId",
    authed,
    member(can.manageAgents),
    wrap(async (req, res) => {
      const cid = req.membership!.companyId;
      await store.revokeAgent(cid, req.user!.id, String(req.params.agentId));
      hub.disconnect(cid, String(req.params.agentId));
      res.json({ ok: true });
    }),
  );

  /* ------------------------------------------------- reads via the agent */

  const relayError = (res: Response, err: unknown): void => {
    if (err instanceof LicenceError) {
      res.status(402).json({ error: err.message, licence: true });
      return;
    }
    if (err instanceof AgentOfflineError || err instanceof AgentTimeoutError) {
      res.status(503).json({ error: err.message, agentOffline: err instanceof AgentOfflineError });
      return;
    }
    throw err;
  };

  r.post(
    "/companies/:companyId/tally/read",
    authed,
    member(can.readTally),
    wrap(async (req, res) => {
      const params = ReadQuerySchema.parse(req.body);
      const m = req.membership!;
      try {
        const out = await hub.request(
          m.companyId,
          { op: "read", params },
          { userId: req.user!.id, via: "app", source: `app:${params.query}` },
        );
        if (!out.ok) {
          res.status(422).json({
            error: out.error?.message ?? "The agent couldn't complete this request.",
            code: out.error?.code,
          });
          return;
        }
        res.json(out.data);
      } catch (err) {
        relayError(res, err);
      }
    }),
  );

  /* ------------------------------- devices: pairing and the encrypted channel */

  /**
   * Both routes only pass opaque messages between an app and the company's agent. Pairing proofs
   * and sealed envelopes can't be read or forged here: the pairing code never reaches the cloud, and
   * authenticator codes, backup codes and policy changes travel sealed (safety rules 1, 12, 13).
   * The audit log records that a call happened, never its content.
   */
  const relayed = (out: AgentResponse, res: Response): void => {
    if (!out.ok) {
      res.status(422).json({ error: out.error?.message ?? "The agent refused this.", code: out.error?.code });
      return;
    }
    res.json(out.data);
  };

  /* ------------------------------------------------- push notifications (mobile) */

  const PushTokenSchema = z.object({
    token: z.string().regex(EXPO_TOKEN, "not an Expo push token"),
    platform: z.enum(["ios", "android"]),
  });
  r.post(
    "/companies/:companyId/push-tokens",
    authed,
    member(),
    wrap(async (req, res) => {
      const b = PushTokenSchema.parse(req.body);
      await store.registerPushToken(req.membership!.companyId, req.user!.id, b.token, b.platform);
      res.status(201).json({ ok: true });
    }),
  );
  r.delete(
    "/companies/:companyId/push-tokens",
    authed,
    member(),
    wrap(async (req, res) => {
      const b = PushTokenSchema.pick({ token: true }).parse(req.body);
      await store.removePushToken(req.membership!.companyId, req.user!.id, b.token);
      res.json({ ok: true });
    }),
  );

  r.post(
    "/companies/:companyId/devices/pair",
    authed,
    member(),
    wrap(async (req, res) => {
      const params = PairParamsSchema.parse(req.body);
      const m = req.membership!;
      if (!loginLimiter.allow(`pair|${m.companyId}|${req.user!.id}`))
        throw new StoreError("Too many pairing attempts. Wait a minute.", 429);
      try {
        const out = await hub.request(
          m.companyId,
          { op: "pair", params },
          { userId: req.user!.id, via: "app", source: "app:pair" },
        );
        await store.audit(m.companyId, req.user!.id, out.ok ? "device.paired" : "device.pair_refused", {
          deviceName: params.deviceName,
        });
        relayed(out, res);
      } catch (err) {
        relayError(res, err);
      }
    }),
  );

  r.post(
    "/companies/:companyId/secure",
    authed,
    member(),
    wrap(async (req, res) => {
      const params = SecureParamsSchema.parse(req.body);
      const m = req.membership!;
      try {
        const out = await hub.request(
          m.companyId,
          { op: "secure", params },
          { userId: req.user!.id, via: "app", source: "app:secure" },
        );
        relayed(out, res);
      } catch (err) {
        relayError(res, err);
      }
    }),
  );

  r.get(
    "/companies/:companyId/activity",
    authed,
    member(),
    wrap(async (req, res) => {
      const m = req.membership!;
      const limit = Math.min(200, Number(req.query.limit ?? 50) || 50);
      // Users and Viewers see only their own history.
      const own = can.seeAllActivity(m.role) ? undefined : req.user!.id;
      const params = HistoryParamsSchema.parse({ limit, ...(own ? { userId: own } : {}) });
      try {
        const out = await hub.request(
          m.companyId,
          { op: "history", params },
          { userId: req.user!.id, via: "app", source: "app:activity" },
        );
        if (!out.ok) {
          res.status(422).json({ error: out.error?.message });
          return;
        }
        const members = can.seeAllActivity(m.role) ? await store.listMembers(m.companyId) : [];
        const names = new Map(members.map((x) => [x.userId, x.name]));
        const entries = (out.data as { userId: string | null }[]).map((e) => ({
          ...e,
          userName: e.userId
            ? (names.get(e.userId) ?? (e.userId === req.user!.id ? req.user!.name : null))
            : null,
        }));
        res.json({ entries });
      } catch (err) {
        relayError(res, err);
      }
    }),
  );

  r.get(
    "/companies/:companyId/audit",
    authed,
    member(),
    wrap(async (req, res) => {
      const m = req.membership!;
      const own = can.seeAllActivity(m.role) ? undefined : req.user!.id;
      res.json({
        events: await store.listAudit(m.companyId, { limit: 100, ...(own ? { userId: own } : {}) }),
      });
    }),
  );

  /* ---------------------------------------------------------- agent setup */

  r.post(
    "/agent/enrol",
    wrap(async (req, res) => {
      if (!loginLimiter.allow(`enrol|${req.ip}`))
        throw new StoreError("Too many attempts. Wait a minute.", 429);
      const b = EnrolSchema.parse(req.body);
      res.status(201).json(await store.enrolAgent(b.code, b.name, b.version));
    }),
  );

  /* -------------------------------------------------------------- errors */

  r.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof StoreError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof z.ZodError) {
      res
        .status(400)
        .json({ error: err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Something went wrong on our side." });
  });

  return r;
}
