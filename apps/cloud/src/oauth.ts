/**
 * OAuth 2.1 authorisation server for the Claude connector (remote MCP). TallyBridge signs the
 * user in, the user picks a company, and the access token is bound to (user, company).
 * PKCE is checked by the MCP SDK's token handler using challengeForAuthorizationCode().
 */
import type { Request, Response, Router } from "express";
import express from "express";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { InvalidGrantError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthClientInformationFull, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Db } from "./db";
import type { Store } from "./store";
import { newToken, RateLimiter, sha256 } from "./security";
import { loginPage, companyPage, errorPage } from "./pages";

const ACCESS_TTL_S = 3600;
const REFRESH_TTL_S = 30 * 86_400;
const CODE_TTL_S = 300;

interface TokenRow {
  user_id: string;
  company_id: string;
  client_id: string;
  scopes: string;
  resource: string | null;
  expires_at: string;
}

/** Pending sign-ins between "password OK" and "company chosen" (5 minutes, in memory). */
interface Ticket {
  userId: string;
  clientId: string;
  params: AuthorizationParams;
  expires: number;
}

export class TallyBridgeOAuth implements OAuthServerProvider {
  private readonly tickets = new Map<string, Ticket>();
  private readonly loginLimiter = new RateLimiter(10, 60_000);

  constructor(
    private readonly db: Db,
    private readonly store: Store,
  ) {}

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: async (clientId: string) => {
        const [row] = await this.db.system<{ info: OAuthClientInformationFull }>(
          "SELECT info FROM oauth_clients WHERE client_id = $1",
          [clientId],
        );
        return row?.info;
      },
      registerClient: async (client) => {
        const full = client as OAuthClientInformationFull;
        await this.db.system("INSERT INTO oauth_clients (client_id, info) VALUES ($1, $2)", [
          full.client_id,
          JSON.stringify(full),
        ]);
        return full;
      },
    };
  }

  /** Step 1: show TallyBridge's sign-in page. */
  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response,
  ): Promise<void> {
    res
      .status(200)
      .type("html")
      .send(
        loginPage({
          clientName: client.client_name ?? "Claude",
          hidden: this.hidden(client.client_id, params),
        }),
      );
  }

  private hidden(clientId: string, p: AuthorizationParams): Record<string, string> {
    return {
      client_id: clientId,
      redirect_uri: p.redirectUri,
      code_challenge: p.codeChallenge,
      state: p.state ?? "",
      scope: (p.scopes ?? []).join(" "),
      resource: p.resource?.href ?? "",
    };
  }

  /** Routes for the form posts of the sign-in pages. */
  loginRouter(): Router {
    const r = express.Router();
    r.use(express.urlencoded({ extended: false, limit: "16kb" }));

    r.post("/oauth/login", async (req: Request, res: Response) => {
      const b = req.body as Record<string, string | undefined>;
      const client = await this.clientsStore.getClient(b.client_id ?? "");
      const params = this.paramsFrom(b);
      if (!client || !params || !client.redirect_uris.includes(params.redirectUri)) {
        res
          .status(400)
          .type("html")
          .send(errorPage("This sign-in link is invalid. Start again from Claude."));
        return;
      }
      const hidden = this.hidden(client.client_id, params);
      const key = `${req.ip}|${(b.email ?? "").toLowerCase()}`;
      if (!this.loginLimiter.allow(key)) {
        res
          .status(429)
          .type("html")
          .send(
            loginPage({
              clientName: client.client_name ?? "Claude",
              hidden,
              error: "Too many attempts. Wait a minute and try again.",
            }),
          );
        return;
      }
      let user;
      try {
        user = await this.store.login(b.email ?? "", b.password ?? "");
      } catch {
        res
          .status(401)
          .type("html")
          .send(
            loginPage({
              clientName: client.client_name ?? "Claude",
              hidden,
              error: "Email or password is incorrect.",
              email: b.email ?? "",
            }),
          );
        return;
      }
      const companies = await this.store.memberships(user.id);
      if (companies.length === 0) {
        res
          .status(403)
          .type("html")
          .send(errorPage("Your account isn't part of any company yet. Ask your Super Admin to add you."));
        return;
      }
      if (companies.length === 1) {
        await this.issueCode(res, client.client_id, user.id, companies[0]!.companyId, params);
        return;
      }
      const ticket = newToken(24);
      this.tickets.set(ticket, {
        userId: user.id,
        clientId: client.client_id,
        params,
        expires: Date.now() + 5 * 60_000,
      });
      res
        .status(200)
        .type("html")
        .send(companyPage({ ticket, companies, userName: user.name }));
    });

    r.post("/oauth/company", async (req: Request, res: Response) => {
      const b = req.body as Record<string, string | undefined>;
      const t = this.tickets.get(b.ticket ?? "");
      this.tickets.delete(b.ticket ?? "");
      if (!t || t.expires < Date.now()) {
        res.status(400).type("html").send(errorPage("This sign-in took too long. Start again from Claude."));
        return;
      }
      const m = await this.store.membership(t.userId, b.company_id ?? "");
      if (!m) {
        res.status(403).type("html").send(errorPage("You aren't a member of that company."));
        return;
      }
      await this.issueCode(res, t.clientId, t.userId, m.companyId, t.params);
    });
    return r;
  }

  private paramsFrom(b: Record<string, string | undefined>): AuthorizationParams | null {
    if (!b.redirect_uri || !b.code_challenge) return null;
    return {
      redirectUri: b.redirect_uri,
      codeChallenge: b.code_challenge,
      ...(b.state ? { state: b.state } : {}),
      ...(b.scope ? { scopes: b.scope.split(" ").filter(Boolean) } : {}),
      ...(b.resource ? { resource: new URL(b.resource) } : {}),
    };
  }

  private async issueCode(
    res: Response,
    clientId: string,
    userId: string,
    companyId: string,
    p: AuthorizationParams,
  ) {
    const code = newToken(32);
    await this.db.system(
      `INSERT INTO oauth_codes (code_hash, client_id, user_id, company_id, code_challenge, redirect_uri, scopes, resource, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + interval '${CODE_TTL_S} seconds')`,
      [
        sha256(code),
        clientId,
        userId,
        companyId,
        p.codeChallenge,
        p.redirectUri,
        (p.scopes ?? []).join(" "),
        p.resource?.href ?? null,
      ],
    );
    await this.store.audit(companyId, userId, "connector.authorised", { clientId });
    const target = new URL(p.redirectUri);
    target.searchParams.set("code", code);
    if (p.state) target.searchParams.set("state", p.state);
    res.redirect(302, target.href);
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    const [row] = await this.db.system<{ code_challenge: string }>(
      "SELECT code_challenge FROM oauth_codes WHERE code_hash = $1 AND client_id = $2 AND NOT used AND expires_at > now()",
      [sha256(code), client.client_id],
    );
    if (!row) throw new InvalidGrantError("Invalid or expired authorization code");
    return row.code_challenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
    _verifier?: string,
    redirectUri?: string,
  ): Promise<OAuthTokens> {
    const rows = await this.db.system<{
      user_id: string;
      company_id: string;
      redirect_uri: string;
      scopes: string;
      resource: string | null;
    }>(
      `UPDATE oauth_codes SET used = true WHERE code_hash = $1 AND client_id = $2 AND NOT used AND expires_at > now()
       RETURNING user_id, company_id, redirect_uri, scopes, resource`,
      [sha256(code), client.client_id],
    );
    const row = rows[0];
    if (!row) throw new InvalidGrantError("Invalid or expired authorization code");
    if (redirectUri && redirectUri !== row.redirect_uri)
      throw new InvalidGrantError("redirect_uri does not match");
    return this.issueTokens(client.client_id, row.user_id, row.company_id, row.scopes, row.resource);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string): Promise<OAuthTokens> {
    const rows = await this.db.system<TokenRow>(
      `UPDATE oauth_tokens SET revoked = true WHERE token_hash = $1 AND kind = 'refresh' AND client_id = $2 AND NOT revoked AND expires_at > now()
       RETURNING user_id, company_id, client_id, scopes, resource, expires_at`,
      [sha256(refreshToken), client.client_id],
    );
    const row = rows[0];
    if (!row || !(await this.store.membership(row.user_id, row.company_id)))
      throw new InvalidGrantError("Invalid refresh token");
    return this.issueTokens(client.client_id, row.user_id, row.company_id, row.scopes, row.resource);
  }

  private async issueTokens(
    clientId: string,
    userId: string,
    companyId: string,
    scopes: string,
    resource: string | null,
  ): Promise<OAuthTokens> {
    const access = newToken(32);
    const refresh = newToken(32);
    for (const [tok, kind, ttl] of [
      [access, "access", ACCESS_TTL_S],
      [refresh, "refresh", REFRESH_TTL_S],
    ] as const) {
      await this.db.system(
        `INSERT INTO oauth_tokens (token_hash, kind, client_id, user_id, company_id, scopes, resource, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7, now() + interval '${ttl} seconds')`,
        [sha256(tok), kind, clientId, userId, companyId, scopes, resource],
      );
    }
    return {
      access_token: access,
      token_type: "bearer",
      expires_in: ACCESS_TTL_S,
      refresh_token: refresh,
      ...(scopes ? { scope: scopes } : {}),
    };
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const [row] = await this.db.system<TokenRow>(
      `SELECT user_id, company_id, client_id, scopes, resource, expires_at FROM oauth_tokens
       WHERE token_hash = $1 AND kind = 'access' AND NOT revoked AND expires_at > now()`,
      [sha256(token)],
    );
    if (!row) throw new InvalidTokenError("Invalid or expired token");
    const m = await this.store.membership(row.user_id, row.company_id);
    if (!m) throw new InvalidTokenError("This user no longer has access to the company");
    return {
      token,
      clientId: row.client_id,
      scopes: row.scopes ? row.scopes.split(" ") : [],
      expiresAt: Math.floor(new Date(row.expires_at).getTime() / 1000),
      ...(row.resource ? { resource: new URL(row.resource) } : {}),
      extra: { userId: row.user_id, companyId: row.company_id, role: m.role, companyName: m.companyName },
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: { token: string }): Promise<void> {
    await this.db.system("UPDATE oauth_tokens SET revoked = true WHERE token_hash = $1 AND client_id = $2", [
      sha256(request.token),
      client.client_id,
    ]);
  }
}
