# Architecture: multi-business cloud + local agent

Owner decisions D15–D20 (2026-12-04). This replaces sections 3, 4 (transport), 6 and 7 of
[`SPEC.md`](SPEC.md) wherever they differ; SPEC.md is kept as the original brief. What the product
does is in [`PRODUCT.md`](PRODUCT.md). Safety rules: [`../CLAUDE.md`](../CLAUDE.md).

## In one picture

```
 Users of business A, B, C … on phone / laptop / browser
   ├─ Claude (Web, Desktop, Mobile) ── TallyBridge connector (remote MCP, OAuth per user) ─┐
   └─ TallyBridge web app (dashboard, history, users, permissions, approvals) ─────────────┤
                                                                                           ▼
 ┌─────────────────────────────── TallyBridge cloud (HTTPS) ───────────────────────────────┐
 │ apps/cloud: accounts & sign-in, businesses (tenants), roles, permission policies,        │
 │ MCP server, validation/pricing/GST (packages/core), requests & proposals, approvals,     │
 │ notifications, audit history, agent relay.  PostgreSQL with row-level tenant isolation.  │
 └───────────────▲─────────────────────────────▲───────────────────────────▲───────────────┘
                 │ wss:// opened by the agent   │                           │
        ┌────────┴────────┐            ┌────────┴────────┐          ┌───────┴─────────┐
        │ Agent, business A│            │ Agent, business B│   …      │ Agent, business C│
        │ (Windows service)│            │                  │          │                  │
        └────────┬────────┘            └────────┬────────┘          └───────┬─────────┘
          localhost:9000                  localhost:9000                localhost:9000
            TallyPrime                      TallyPrime                    TallyPrime
```

## Pieces

| Piece                 | Runs on                                         | Talks to Tally?                            | Job                                                                                                                                                                           |
| --------------------- | ----------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **apps/cloud**        | Our servers (Linux, HTTPS)                      | **No**: only through an agent's allow-list | Sign-in, tenants, users, roles, policies, MCP server, validation, proposals, approvals, notifications, audit history, relay, web app API.                                     |
| **apps/web**          | Browser (served by the cloud)                   | No                                         | Dashboard, history, users, permissions, approvals, agent setup. Mobile-friendly.                                                                                              |
| **apps/agent**        | Each business's Tally computer, Windows service | **Yes**, `localhost:9000` only             | Dials out, executes only allow-listed operations, verifies authorisation itself, enforces its signed policy and local limits, posts, reads back, verifies, keeps its own log. |
| packages/core         | cloud **and** agent                             | no                                         | Domain types, master matching, validation, pricing/GST, policy evaluation. Runs in the cloud at request time and **again in the agent** before executing.                     |
| packages/poster       | **agent only**                                  | yes                                        | Builds create/alter/cancel XML from an authorised proposal, posts, reads back, compares.                                                                                      |
| packages/tally-client | agent, capture script                           | read client; raw transport for poster only | XML envelopes, encoding, parsing, serialised transport.                                                                                                                       |
| packages/protocol     | cloud and agent                                 | no                                         | Zod schemas for every agent ⇄ cloud message and the operation allow-list.                                                                                                     |
| packages/db           | cloud (PostgreSQL), agent (local SQLite log)    | no                                         | Data access and migrations.                                                                                                                                                   |
| apps/mock-tally       | dev/CI                                          | —                                          | Fake Tally replaying captured fixtures.                                                                                                                                       |

## Tenancy (D17)

- **Business** (tenant) → its **Tally companies** (served by its agent) → its **members** with roles.
  A person can belong to several businesses with a role in each.
- Every row carries `business_id`. PostgreSQL **row-level security** enforces it, so a bug in a query
  can't leak another business's data. The application also scopes every query.
- Every request is resolved to (user, business) from the user's session or connector token; an agent
  token belongs to exactly one business; the relay routes only to that business's agent.
- Tests include cross-tenant checks (user of A can never see or trigger anything of B).

## Sign-in and the Claude connector

- **Web app:** email + password (Argon2id). An authenticator (login 2FA) is **required for Super
  Admins and Approvers**, optional for others. This login secret lives in the cloud and is separate
  from the approval secret below.
- **Claude connector:** remote MCP server (Streamable HTTP) with **OAuth 2.1**. TallyBridge is the
  authorisation server (dynamic client registration, PKCE). On first use the user signs in and picks
  the business; the token is bound to (user, business) and revocable from the dashboard.
- Tool calls carry the user's identity, so permissions and history are per user.

## Agent ⇄ cloud connection

- The agent opens `wss://<cloud-host>/agent`, outbound on 443. No inbound port at the business.
- **Enrolment:** the Super Admin creates a one-time enrolment code in the web app; the agent
  exchanges it for a long random **agent token** (the cloud stores only a hash). Revocable.
- Heartbeat every 20 s, reconnect with backoff 1 s → 60 s; dashboard shows online/offline.
- Messages are Zod-validated (`packages/protocol`); **no raw XML** crosses the connection. The cloud
  asks for named operations with typed parameters; the agent builds all XML itself.
- Requests to Tally are serialised in the agent, with the memory guard and timeouts.
- If the connection drops mid-request, nothing is replayed blindly: the agent checks Tally for the
  request's reference before any retry.

### Operations the agent accepts (allow-list)

| Operation        | Kind      | Notes                                                                                |
| ---------------- | --------- | ------------------------------------------------------------------------------------ |
| `health`         | read      | Tally reachable, companies, agent version                                            |
| `export`         | read      | a named collection or report with typed params (`packages/protocol`)                 |
| `execute`        | **write** | `create` / `alter` / `cancel` of a voucher or master, with its authorisation (below) |
| `applyPolicy`    | settings  | new permission policy, **signed by the Super Admin's code**                          |
| _(nothing else)_ |           | no raw XML, **no delete**, no Tally settings changes                                 |

## Authorisation (D16, D18, D19, D20)

Levels per operation: **Off**, **Direct** (D19; with an amount cap), **Confirm** (requester's own
code), **Approval** (Approver or Super Admin code; two people above the threshold). Modify, cancel
and master changes have a minimum of **Approval** (D18). Delete does not exist. The Super Admin
designates Approvers (D20). Nobody approves their own request.

**Where codes are checked.** Every user who confirms or approves enrols an **approval authenticator**
on the business's **agent**: a one-time QR code shown on the agent's local setup page on the Tally
computer (or on its screen over Remote Desktop). The secret never leaves the Tally computer. The
cloud forwards the 6-digit code with the request; the agent verifies it, accepts each code once,
within its 30-second window, and checks the person's role from its signed policy.

**Signed policy.** The agent holds its own copy of the policy (levels, caps, Approvers, write switch,
allowed companies and voucher types). A change made in the web app reaches the agent as
`applyPolicy`, and the agent accepts it **only with a valid Super Admin approval code**. So a
compromised cloud cannot turn on Direct posting, raise a cap, add an Approver or flip the write
switch. **Direct** operations run only if the agent's own signed policy allows that user, operation
and amount.

**Execution in the agent**, for every `execute`:

1. Check the authorisation against its signed policy (level, codes, people, caps, two-person rule).
2. Re-run validation and recompute every number from Tally (`packages/core`).
3. Check the kill switch, allowed company and voucher type, and that no voucher with this request's
   reference already exists.
4. For `alter`/`cancel`: re-read the voucher and refuse if it changed since the request was made
   (Tally `ALTERID` differs). Keep the before image.
5. Post; read back; compare; report `POSTED_VERIFIED` or a blocking `FAILED_*`.

**Limits of this design, stated plainly.** If the cloud server were fully taken over and showed an
approver a fake preview at the moment they approve, the code would approve what the cloud sends. The
agent limits the damage: it recomputes numbers itself, enforces its signed policy, caps, whitelists
and the two-person rule, and logs locally. A later upgrade can bind approvals to their content
(passkeys signing the request hash on the phone).

## Requests, history, notifications

- Every Claude tool call gets a **request ID**; writes become a **proposal** with that ID, which is
  also written into the Tally voucher (duplicate protection).
- Statuses: `RECEIVED → VALIDATED → AWAITING_CONFIRMATION | AWAITING_APPROVAL → AUTHORISED →
EXECUTING → POSTED_VERIFIED`, or `REJECTED / FAILED_VALIDATION / FAILED_POST / FAILED_VERIFY /
EXPIRED`.
- History is append-only in the cloud and, separately, in the agent's local log, with each entry
  linked to the previous one by hash so tampering is detectable.
- Notifications: in-app, email, web push (phone) for "approval needed", "posted", "failed".

## Data and privacy

- To **our cloud**: what operations return (masters needed for validation and search, report
  summaries, proposals, results). Encrypted in transit and at rest; per-business retention; export and
  deletion per business.
- To **Anthropic**: the tool results Claude asks for to answer a user.
- Never: Tally's port, Tally's data files, approval secrets.
- India DPDP Act 2023: data-processing terms, breach procedure and retention policy to be written
  before onboarding other businesses.

## What each business needs

- **Tally computer** (its administrator, once): install the agent (signed installer, Node bundled,
  Windows service); allow outbound HTTPS to the TallyBridge cloud; keep port 9000 closed to the
  internet; keep Tally running with the company open; a Tally user for posting; a backed-up folder
  for the agent's settings and log.
- **Users:** a Claude plan that supports custom connectors; an authenticator app for anyone who
  confirms or approves.

## Technology (defaults; can change)

- Cloud: Node.js + TypeScript, Fastify, PostgreSQL (row-level security), MCP TypeScript SDK
  (Streamable HTTP), OAuth 2.1 authorisation server.
- Web app: React + TypeScript (Vite), mobile-first, accessible.
- Agent: Node.js + TypeScript bundled into a single Windows executable, run as a Windows service;
  local SQLite log.
- Hosting: one Linux VM to start (Nginx + Let's Encrypt), managed PostgreSQL with backups.

## Phases (replaces SPEC §7)

| Phase | Delivers                                                                                                                                                                                                                                                     |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0 ✅  | Monorepo, read-only Tally client, mock Tally, capture tooling, protocol, architecture                                                                                                                                                                        |
| 1     | **Platform foundation, read-only**: businesses, users, roles, sign-in with 2FA, agent enrolment and relay, read-only agent, MCP connector with OAuth and all read tools, dashboard (status, request counts), activity history. Pilot: Baijay's TEST company. |
| 2     | **Permissions and approvals**: permission matrix and levels, Approvers, approval-authenticator enrolment on the agent, signed policy, proposals, approval screens, notifications, poster for **purchase orders**.                                            |
| 3     | Sales and purchase vouchers (Optional by default), GST, PO linking, bulk import.                                                                                                                                                                             |
| 4     | Receipts, payments, journals, stock journals, credit/debit notes, new masters; **modify and cancel** (D18).                                                                                                                                                  |
| 5     | Product readiness: self-service sign-up and onboarding, signed installer and auto-update, monitoring, backups, security review, DPDP documents.                                                                                                              |

Each phase stops for the owner's review, with a PR and a `VERIFY-ON-TALLY` checklist.
