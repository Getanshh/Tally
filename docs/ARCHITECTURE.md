# Architecture: agent + cloud (owner decision D15, 2026-12-04)

This replaces sections 3, 4 (transport), 6 and 7 of [`SPEC.md`](SPEC.md) wherever they differ.
SPEC.md is kept unchanged as the original brief. The safety rules in [`../CLAUDE.md`](../CLAUDE.md)
are updated to match.

## In one picture

```
 Phone / laptop / any browser
   ├─ Claude (claude.ai, custom connector)  ──► MCP endpoint ─┐
   └─ Tally Bridge web app (drafts, approvals, logbook) ──────┤
                                                              ▼
                     ┌──────────────── Cloud server (our VPS, HTTPS) ────────────────┐
                     │ apps/cloud: MCP server (Streamable HTTP + OAuth), validation,  │
                     │ pricing/GST, proposals, approval web app, cloud audit log,     │
                     │ agent relay (WebSocket)                                         │
                     └───────────────────────────────▲────────────────────────────────┘
                                                     │ wss:// opened BY THE AGENT (outbound 443 only)
                     ┌──────────── Tally computer (Windows, office/cloud server) ─────┐
                     │ apps/agent: Windows service. Fixed list of named operations.   │
                     │ Verifies approvals itself. Posts, reads back, verifies.         │
                     │ Local append-only log.                                          │
                     └───────────────────────────────┬────────────────────────────────┘
                                                     │ http://localhost:9000 (never exposed)
                                                  TallyPrime
```

## The pieces

| Piece                 | Runs on                                               | Can talk to Tally?                                   | Job                                                                                                                                                                                                                |
| --------------------- | ----------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **apps/agent**        | Tally computer, as a Windows service                  | **Yes**, on `localhost:9000` only                    | Dials out to the cloud and keeps the connection open. Executes only operations on its allow-list. Reads freely; posts only proposals whose approval it has verified itself. Read-back verification. Local logbook. |
| **apps/cloud**        | Our VPS (Linux, Nginx, HTTPS)                         | **No** (only via the agent's allow-list)             | MCP server for Claude (Streamable HTTP), validation engine, pricing/GST, proposal store, mobile-friendly approval web app, cloud audit log, relay to the agent.                                                    |
| packages/tally-client | used by agent (and the capture script)                | read client: yes; raw transport: agent's poster only | XML envelopes, encoding, parsing, serialised transport.                                                                                                                                                            |
| packages/core         | cloud **and** agent                                   | no                                                   | Domain types, master matching, validation, pricing/GST. Runs on both sides: in the cloud at proposal time, **again in the agent** just before posting.                                                             |
| packages/poster       | **agent only**                                        | yes (imports)                                        | Builds voucher/master import XML from an approved proposal, posts, reads back, compares.                                                                                                                           |
| packages/protocol     | cloud and agent                                       | no                                                   | Zod schemas for every message between agent and cloud.                                                                                                                                                             |
| packages/db           | cloud (proposals, users, audit) and agent (local log) | no                                                   | SQLite (WAL) access + migrations.                                                                                                                                                                                  |
| apps/mock-tally       | dev/CI                                                | —                                                    | Fake Tally replaying captured fixtures.                                                                                                                                                                            |

## The agent ⇄ cloud connection

- **The agent opens it**: a WebSocket to `wss://<cloud-host>/agent`, outbound on port 443. The cloud
  never connects in, and the Tally computer opens no inbound port. Port 9000 stays on `localhost`.
- **Authentication**: a long random **agent token** created when the agent is enrolled; the cloud
  stores only its hash. TLS certificate checked normally. One agent per Tally computer.
- **Heartbeat** every 20 s; the agent reconnects with backoff (1 s → 60 s). The cloud shows the
  agent as _online/offline_ and every tool says plainly when Tally can't be reached.
- **Messages** (all Zod-validated in `packages/protocol`): `hello` (agent id, version, Tally health),
  `request` (id, operation, typed params), `response` (id, ok, data | error), `event`
  (Tally went offline, post finished, …).
- **No raw XML crosses the connection.** The cloud asks for _named operations_ with typed
  parameters; the agent builds the XML itself from `requestCatalog`. Anything not on the list is
  refused and logged.
- Requests to Tally are serialised in the agent (one at a time), with the memory guard and timeouts
  learned during capture.

### Operations the agent accepts (allow-list)

| Operation                                 | Kind      | Notes                                                                                                      |
| ----------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------- |
| `health`                                  | read      | Tally reachable, companies, active company                                                                 |
| `export` with a **catalog name** + params | read      | e.g. `ledgers`, `stockItems`, `voucherIndex`, `dayBook`, reports; company must be on the agent's read list |
| `postApproved`                            | **write** | proposal + approvals; checked as below                                                                     |
| _(nothing else)_                          |           | no raw XML, no alter, no delete, no settings changes                                                       |

## Approvals: phone/web + authenticator code (owner decision D16)

1. Claude (or a person) creates a **proposal** in the cloud; the cloud validates it and recomputes
   every number from Tally masters (via the agent's read operations).
2. The approver opens it in the web app on any device and sees a Tally-style preview.
3. To approve, they enter the **6-digit code from their authenticator app** (Google Authenticator,
   Microsoft Authenticator, …). Above `SECOND_APPROVAL_THRESHOLD_INR`, two different people must.
4. The cloud sends `postApproved` to the agent with the proposal, its hash, and each approver's id and
   code.
5. **The agent checks the codes itself.** Each approver's authenticator secret is enrolled **on the
   Tally computer** (shown as a QR code once, on the agent's local setup page) and **never stored in
   the cloud**. A code is accepted once only, within its 30-second window. So a stolen cloud password,
   a tampered cloud database or an API attacker cannot post anything without the approver's phone.
6. The agent then **re-runs validation and recomputes all numbers** from Tally (core runs in the
   agent too), checks the kill switch, company and voucher-type whitelists, amount limits and the
   duplicate-reference check, posts, reads back and compares. It reports `POSTED_VERIFIED` or a
   blocking `FAILED_*` status.

**What this does not fully cover (be honest about it):** if the cloud server itself were taken over
_and_ showed an approver a fake preview at the exact moment they approve, the code would approve
whatever the cloud sends. Limits in the agent reduce the damage: it recomputes rates/GST/totals
itself, refuses non-whitelisted types and companies, caps amounts, needs a second approver above the
threshold, and logs everything locally. A later upgrade can bind each approval to its content
(passkey signing the proposal hash on the phone).

## What each machine needs

**Tally computer** (administrator, once): install the agent (single installer, Node bundled, runs as
a Windows service); allow outbound HTTPS to the cloud host; keep port 9000 closed to the internet;
keep Tally running with the company open; a Tally user for posting (security is on); a backed-up
folder for the agent's settings and local log.

**Cloud server** (ours): a small Linux VPS, a domain name, HTTPS (Nginx + Let's Encrypt), backups of
the cloud database. Rate limiting and request logging on the MCP and web endpoints.

**Users**: Claude on claude.ai (web/mobile) with our custom connector; an authenticator app for
approvers.

## Data that leaves the Tally computer

- To **our cloud server**: what the operations return (masters needed for validation, the summaries
  and documents a tool asks for, proposals, results). Encrypted in transit; stored only as needed for
  proposals and the audit log.
- To **Anthropic** (Claude): the tool results Claude asks for to answer a question.
- Never: Tally's port, Tally's data files, the authenticator secrets.

## Phases (replaces SPEC §7)

| Phase | Delivers                                                                                                                                                                          | Status                       |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| 0     | Monorepo, read-only Tally client, mock Tally, capture script, docs                                                                                                                | ✅ done (capture continuing) |
| 1     | **Agent (read-only)** + **cloud relay** + **MCP server** with all read tools, connected to claude.ai as a custom connector. Deployment guide for the VPS. Agent installer.        | next                         |
| 2     | Proposals in the cloud, **approval web app**, authenticator enrolment on the agent, **poster in the agent for Purchase Orders**, read-back verification, cloud + agent audit logs |                              |
| 3     | Sales and purchase invoices (Optional vouchers by default), GST, PO linking                                                                                                       |                              |
| 4     | Receipts, payments, journals, stock journals, new masters (D11) on the same draft-and-approve pattern                                                                             |                              |

Each phase stops for the owner's review, with a PR and a `VERIFY-ON-TALLY` checklist.
