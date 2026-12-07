# Deploying the TallyBridge cloud

The cloud is thin (D26): accounts, licences, the relay to agents, the Claude connector and push.
It stores no Tally data. One container plus PostgreSQL.

## Build

```bash
docker build -t tallybridge-cloud .
```

CI (`.github/workflows/package.yml`) builds the same image and checks it against PostgreSQL.

## Database

Use a managed PostgreSQL 15 or later with daily backups. Run `deploy/postgres-init.sql` once as a
superuser (change the password first, or create the role through your provider's console with the
same rights):

- `tallybridge` logs in, owns the tables and has **BYPASSRLS**. The cloud needs it for its own
  cross-company work: sign-in, matching an agent token to its company, the operator portal.
- `app` has no login and no BYPASSRLS. Every company-scoped query runs inside a transaction that
  switches to `app` and sets `app.company_id`, so PostgreSQL row-level security (FORCE RLS on every
  company table) keeps companies apart even if code forgets a filter. This was checked on real
  PostgreSQL 16: a company sees only its own rows, nothing when no company is set, and a write
  into another company is refused.

The schema is created and updated by the cloud on start.

## Settings

| Variable                | Value                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| `DATABASE_URL`          | `postgres://tallybridge:…@host:5432/tallybridge?sslmode=require`                            |
| `PUBLIC_URL`            | The public https address, e.g. `https://cloud.example.com` (the Claude connector is `/mcp`) |
| `ALLOWED_ORIGINS`       | Origins of web front ends, comma-separated (the desktop shell needs none)                   |
| `TRIAL_DAYS`            | Length of the trial licence for new companies (default 30)                                  |
| `PUSH_ENABLED`          | `true` to send push notifications through Expo; `EXPO_ACCESS_TOKEN` if the project needs it |
| `OPERATOR_TOKEN_SHA256` | SHA-256 of the operator portal token (`/operator`); unset = portal off                      |
| `METRICS_TOKEN_SHA256`  | SHA-256 of the token for `/metrics`; unset = off                                            |

Make a token and its hash:

```bash
node -e "const c=require('crypto');const t=c.randomBytes(32).toString('base64url');console.log(t);console.log(c.createHash('sha256').update(t).digest('hex'))"
```

Keep the token in your password manager; give the cloud only the hash.

## In front of it

- TLS termination (load balancer or reverse proxy) with HTTP/1.1 WebSocket upgrade allowed on
  `/agent` and idle timeouts of at least 120 seconds (agents keep one connection open).
- The cloud trusts one proxy hop for the client address (`trust proxy` = 1), used by rate limits.
- Health check: `GET /health` (200, or 503 when the database doesn't answer).
- One instance for now: the relay keeps agent connections in memory. Several instances need sticky
  routing by company or a shared message bus; that is not built yet.

## Monitoring

`GET /metrics` with `Authorization: Bearer <metrics token>` gives Prometheus text: agents and
companies online, relayed requests by outcome (ok, refused, offline, timeout, licence), push
results, HTTP responses by route group and status class, memory. No names, emails or Tally data.
Alert on: `/health` failing, `tallybridge_agents_online` dropping sharply, a rising share of
`timeout` or `5xx`.

## Local, production-like

```bash
docker compose up --build
```

Starts PostgreSQL (with the roles above) and the cloud on http://localhost:8787.
