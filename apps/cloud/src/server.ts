import { createServer, type Server } from "node:http";
import express, { type NextFunction, type Request, type Response } from "express";
import {
  mcpAuthRouter,
  getOAuthProtectedResourceMetadataUrl,
} from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import type { CloudConfig } from "./config";
import { openDb, type Db } from "./db";
import { Store } from "./store";
import { AgentHub } from "./hub";
import { TallyBridgeOAuth } from "./oauth";
import { createMcpHandler } from "./mcp";
import { createApi } from "./api";
import { createOperatorApi, OPERATOR_PAGE } from "./operator";
import { Metrics } from "./metrics";
import { deleteAccountPage } from "./pages";
import { RateLimiter } from "./security";
import { StoreError } from "./store";
import { ExpoPushSender, NoPushSender, PUSH_TEXT, type PushSender } from "./push";

export interface RunningCloud {
  url: string;
  port: number;
  db: Db;
  store: Store;
  hub: AgentHub;
  server: Server;
  /** Push notifications sent or failed (counts only), for monitoring. */
  pushStats: { sent: number; failed: number };
  close(): Promise<void>;
}

export const CLOUD_VERSION = "0.2.0";

export async function startCloud(
  cfg: CloudConfig,
  opts: { quiet?: boolean; pushSender?: PushSender } = {},
): Promise<RunningCloud> {
  const db = await openDb(cfg);
  const store = new Store(db, { trialDays: cfg.trialDays });
  const log = opts.quiet ? () => undefined : (m: string) => console.log(`[hub] ${m}`);
  const push: PushSender =
    opts.pushSender ??
    (cfg.push?.enabled ? new ExpoPushSender(cfg.push.expoAccessToken) : new NoPushSender());
  const pushStats = { sent: 0, failed: 0 };
  const notify = async (companyId: string, event: keyof typeof PUSH_TEXT, userIds: string[]) => {
    const tokens = await store.pushTokensFor(companyId, userIds);
    if (!tokens.length) return;
    const { invalid } = await push.send(
      tokens.map((to) => ({
        to,
        title: "TallyBridge",
        body: PUSH_TEXT[event],
        data: { companyId, screen: event === "approvalPending" ? "approvals" : "mine" },
      })),
    );
    pushStats.sent += tokens.length - invalid.length;
    await store.forgetPushTokens(companyId, invalid);
  };
  const hub = new AgentHub(store, log, (companyId, event, userIds) => {
    notify(companyId, event, userIds).catch((err: unknown) => {
      pushStats.failed++;
      log(`push failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  });
  const oauth = new TallyBridgeOAuth(db, store);

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  const metrics = new Metrics(hub, pushStats);
  app.use(metrics.middleware());
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    // No page of ours may be framed (the Claude sign-in and consent pages above all), and pages
    // run no scripts. The operator page sets its own policy. No form-action: the consent form
    // must be able to redirect back to Claude.
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'",
    );
    if (cfg.publicUrl.startsWith("https://"))
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    const origin = req.headers.origin;
    if (origin && cfg.allowedOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "authorization, content-type, mcp-protocol-version");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  /** For the load balancer: 503 when the database doesn't answer. */
  app.get("/health", (_req, res) => {
    db.system("SELECT 1")
      .then(() => res.json({ ok: true, service: "tallybridge-cloud", version: CLOUD_VERSION }))
      .catch(() => res.status(503).json({ ok: false, service: "tallybridge-cloud", error: "database" }));
  });
  app.get("/metrics", metrics.handler(cfg.metricsTokenSha256 ?? null));

  const mcpUrl = new URL(`${cfg.publicUrl}/mcp`);
  app.use(
    mcpAuthRouter({
      provider: oauth,
      issuerUrl: new URL(cfg.publicUrl),
      resourceServerUrl: mcpUrl,
      scopesSupported: ["tally"],
      resourceName: "TallyBridge",
    }),
  );
  app.use(oauth.loginRouter());

  const mcp = createMcpHandler(hub, store);
  const bearer = requireBearerAuth({
    verifier: oauth,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
  });
  app.post("/mcp", bearer, express.json({ limit: "1mb" }), (req, res, next) => {
    mcp(req, res).catch(next);
  });
  app.all("/mcp", (_req, res) => {
    res.status(405).set("Allow", "POST").json({ error: "Use POST (stateless Streamable HTTP)." });
  });

  app.use("/api", createApi(store, hub));

  // Account deletion without the app (Google Play's account-deletion rule). Password-checked and
  // rate-limited; the password also stops another site from submitting the form for you.
  const deleteLimiter = new RateLimiter(5, 60_000);
  app.get("/account/delete", (_req, res) => {
    res.type("html").send(deleteAccountPage());
  });
  app.post("/account/delete", express.urlencoded({ extended: false, limit: "4kb" }), (req, res, next) => {
    const b = req.body as Record<string, string | undefined>;
    const email = String(b.email ?? "")
      .trim()
      .slice(0, 200);
    const page = (status: number, o: Parameters<typeof deleteAccountPage>[0]) =>
      res.status(status).type("html").send(deleteAccountPage(o));
    if (!deleteLimiter.allow(`del|${req.ip}|${email.toLowerCase()}`))
      return page(429, { error: "Too many attempts. Wait a minute.", email });
    if (String(b.confirm ?? "").trim() !== "DELETE")
      return page(400, { error: "Type DELETE to confirm.", email });
    store
      .login(email, String(b.password ?? ""))
      .then((user) => store.deleteAccount(user.id, String(b.password ?? "")))
      .then((out) => {
        for (const cid of out.companies) hub.disconnectCompany(cid);
        page(200, {
          done: out.companies.length
            ? `${out.companies.length} compan${out.companies.length === 1 ? "y" : "ies"} where you were the only person were deleted too.`
            : "You have left every company.",
        });
      })
      .catch((err: unknown) => {
        if (err instanceof StoreError) page(err.status === 409 ? 409 : 400, { error: err.message, email });
        else next(err);
      });
  });
  app.use("/operator/api", createOperatorApi(store, cfg.operatorTokenSha256 ?? null));
  app.get("/operator", (_req, res) => {
    if (!cfg.operatorTokenSha256) {
      res.status(404).send("Not found");
      return;
    }
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    );
    res.type("html").send(OPERATOR_PAGE);
  });

  const server = createServer(app);
  hub.attach(server);
  await new Promise<void>((resolve) => server.listen(cfg.port, resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://localhost:${port}`,
    port,
    db,
    store,
    hub,
    server,
    pushStats,
    async close() {
      hub.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    },
  };
}
