# Architecture: local agent + desktop and mobile apps + thin cloud

Owner decisions D15–D29 (2026-12-04/05). Replaces sections 3, 4 (transport), 6 and 7 of
[`SPEC.md`](SPEC.md) wherever they differ; SPEC.md is kept as the original brief. What the product
does: [`PRODUCT.md`](PRODUCT.md). Look and feel: [`DESIGN.md`](DESIGN.md). Safety rules:
[`../CLAUDE.md`](../CLAUDE.md).

## In one picture

```
 Claude (Web, Desktop, Mobile)        Desktop app (any company PC)      Mobile app (Android, iPhone)
        │ MCP + OAuth (per user)              │ end-to-end encrypted             │ end-to-end encrypted
        ▼                                     ▼                                  ▼
 ┌──────────────────────────────── TallyBridge cloud (thin) ─────────────────────────────────┐
 │ company registry & licences · accounts & sign-in · device registry · MCP connector ·      │
 │ message relay · encrypted history backup · push notifications.                            │
 │ Stores NO Tally data. PostgreSQL with row-level company isolation.                        │
 └────────────────▲───────────────────────────────▲───────────────────────────▲──────────────┘
                  │ wss:// opened by the agent     │                           │
         ┌────────┴─────────┐             ┌────────┴─────────┐        ┌────────┴─────────┐
         │ Agent, company A │             │ Agent, company B │   …    │ Agent, company C │
         │ validation, GST, │             │                  │        │                  │
         │ policy, history, │             │                  │        │                  │
         │ authenticators   │             │                  │        │                  │
         └────────┬─────────┘             └────────┬─────────┘        └────────┬─────────┘
           localhost:9000                    localhost:9000                localhost:9000
             TallyPrime                        TallyPrime                    TallyPrime
```

## Pieces

| Piece                 | Runs on                                                                | Talks to Tally?                                                    | Job                                                                                                                                                                                                                                                                   |
| --------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **apps/agent**        | The company's Tally computer; background process starting with Windows | **Yes**, `localhost:9000` (or a LAN address restricted to that PC) | Executes allow-listed operations; validation, pricing/GST, policy enforcement, approvals and authenticator checks; posts, reads back, verifies; the company's **authoritative history** (local SQLite, hash-chained); end-to-end encryption endpoint for paired apps. |
| **apps/desktop**      | Any company PC (Windows), Microsoft Store                              | No                                                                 | Setup wizard, dashboard, history, users, permissions, devices, Approval Centre. Talks to the agent end-to-end encrypted via the cloud (or directly on the Tally computer itself).                                                                                     |
| **apps/mobile**       | Android and iPhone, Play Store and App Store                           | No                                                                 | Dashboard, history, Approval Centre, push notifications. Same encrypted channel.                                                                                                                                                                                      |
| **apps/cloud**        | Our servers (Linux, HTTPS)                                             | **No**                                                             | Company registry, licences, accounts and sign-in, device registry, **MCP connector**, relay, encrypted history backup, push notifications. Holds no Tally data.                                                                                                       |
| packages/core         | agent (and apps for display)                                           | no                                                                 | Domain types, master matching, validation, pricing/GST, policy evaluation.                                                                                                                                                                                            |
| packages/poster       | **agent only**                                                         | yes                                                                | Builds create/alter/cancel/delete XML from an authorised request, posts, reads back, compares.                                                                                                                                                                        |
| packages/tally-client | agent, capture script                                                  | read client; raw transport for poster only                         | XML envelopes, encoding, parsing, serialised transport.                                                                                                                                                                                                               |
| packages/protocol     | all                                                                    | no                                                                 | Zod schemas for every message: agent ⇄ cloud, app ⇄ agent (inside the encryption), MCP tool inputs.                                                                                                                                                                   |
| packages/crypto       | agent, apps                                                            | no                                                                 | Device keys, pairing, end-to-end encryption (well-reviewed library, e.g. libsodium sealed boxes / X25519 + XChaCha20-Poly1305).                                                                                                                                       |
| packages/ui-tokens    | desktop, mobile                                                        | no                                                                 | The design system tokens from DESIGN.md (colours, type, spacing, radii).                                                                                                                                                                                              |
| packages/db           | agent (SQLite), cloud (PostgreSQL)                                     | no                                                                 | Data access and migrations.                                                                                                                                                                                                                                           |
| apps/mock-tally       | dev/CI                                                                 | —                                                                  | Fake Tally replaying captured fixtures.                                                                                                                                                                                                                               |

## Companies (tenants)

- **Customer company** → its **Tally companies** (one customer may have several, e.g. Baijay's
  "1001…" and "1002…") → its **agents** (usually one; more for several Tally computers) → its
  **members**, each with a role. A person can belong to several customer companies.
- The cloud scopes everything by `company_id` with PostgreSQL row-level security; sessions,
  connector tokens, device registrations and agent tokens are bound to one company; the relay routes
  only within that company. Cross-company tests are mandatory for every endpoint and tool.

## Identity, devices, Claude

- **Accounts:** individual email login (password with Argon2id); authenticator required for Super
  Admins and Admins at sign-in.
- **Devices:** every desktop and mobile app installation creates a key pair and is **paired** with
  its company's agent once, approved by the Super Admin (or by the first Super Admin during setup).
  The agent keeps the list of paired device keys; revoking a device is instant.
- **Claude connector:** remote MCP server (Streamable HTTP) with OAuth 2.1; TallyBridge is the
  authorisation server (dynamic client registration, PKCE). On first use the user signs in and picks
  the company; the token is bound to (user, company), revocable. The connector forwards tool calls to
  the agent and returns its results to Claude. These pass through the cloud readable (Claude must read
  them) but are not stored.

## Agent ⇄ cloud connection

- The agent opens `wss://<cloud-host>/agent`, outbound on 443. No inbound port at the company.
- Enrolment with a one-time code from the setup wizard → long random agent token (cloud stores a hash).
- Heartbeat every 20 s, reconnect with backoff 1 s → 60 s; apps show online/offline.
- **No raw XML** crosses any connection. Requests are named operations with typed parameters; the
  agent builds all XML itself.
- Requests to Tally are serialised in the agent, with the memory guard and timeouts learned in capture.
- After a drop, nothing is replayed blindly: the agent checks Tally for the request's reference first.

### Operations the agent accepts

| Operation        | From                                  | Notes                                                                                                    |
| ---------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `health`         | cloud, apps                           | Tally reachable, companies, agent version                                                                |
| `export`         | MCP (via cloud), apps                 | named collection or report, typed params                                                                 |
| `prepare`        | MCP                                   | validates a write and returns the **preview** (exact voucher, numbers, required level) with a preview ID |
| `post`           | MCP (Direct)                          | posts a preview the same user confirmed (same preview hash): re-check, post, read back, compare          |
| `execute`        | MCP (Direct) or apps (after approval) | create / alter / cancel / **delete** a voucher or master, with its authorisation                         |
| `decide`         | apps (Approval Centre)                | approve or reject a pending request, with the approver's code                                            |
| `applyPolicy`    | desktop app                           | new permission policy, confirmed with the Super Admin's code                                             |
| _(nothing else)_ |                                       | no raw XML, no Tally settings changes                                                                    |

## Authorisation

Levels per operation: **Off**, **Direct**, **Confirm** (requester's code), **Approval** (Admin or
Super Admin code; two people above the threshold). Floors that can't be lowered: modify, cancel and
master changes at **Approval**; **delete at Approval by the Super Admin only** (D22).

- **Direct:** `prepare` returns a preview; the user confirms in Claude; `execute` must quote the
  preview ID and the same request hash. Optional amount caps.
- **Approval:** `execute` on a sensitive operation creates a **pending request** in the agent; apps show
  it in the Approval Centre; an approver sends `decide` with their code; the agent verifies it, then
  executes. The approval is bound to the request hash: any change → new request, fresh approval.
- **Codes are checked by the agent** against secrets it holds; secrets never go to the cloud. Each code
  is accepted once, in its 30-second window.
- **The policy lives in the agent** and changes only with the Super Admin's code, so a compromised
  cloud can't loosen it.
- **Execution:** re-validate and recompute from Tally → check write switch, allowed company, voucher
  type, duplicate reference → for alter/cancel/delete re-read the voucher and refuse if its `ALTERID`
  changed, keep the full before image → post → read back → compare → `POSTED_VERIFIED` or blocking
  `FAILED_*`.

**Limits, stated plainly:** if the cloud were taken over, it still can't read app ⇄ agent traffic,
fake an approval code or loosen the policy. It could see or tamper with Claude's tool calls and
results while they pass through, so Direct operations rely on the agent's validation, caps and
duplicate checks, and every entry is attributable and reversible by an approved cancel.

## History and sync

- The agent's local history is authoritative: append-only, each entry hash-linked to the previous.
- Apps read it through the encrypted channel. The cloud keeps an **encrypted backup** only the company's
  devices can open, plus non-sensitive counters for the dashboard when the agent is offline.

## Distribution (D28)

- **Desktop app:** Microsoft Store (MSIX), with a signed direct-download installer as an alternative
  for companies that block the Store.
- **Agent:** must run in the background from Windows start-up. Store (MSIX) apps can't freely install
  Windows services, so the agent ships either as a Store-allowed background start-up task or as a
  **separate signed installer** (Windows service) downloaded from the desktop app's setup wizard.
  `VERIFY-ON-STORE`: confirm with Microsoft's current Store policy before choosing.
- **Mobile:** Google Play and the App Store. Store rules to plan for: in-app account deletion, privacy
  labels, a demo account for reviewers.
- Accounts needed: Microsoft Partner Center, Google Play Console, Apple Developer; a code-signing
  certificate for anything distributed outside the Store.

## Technology (defaults; can change)

- Agent and cloud: Node.js + TypeScript (agent bundled to a single Windows executable).
- Cloud: Express (the MCP SDK's OAuth router is Express-based), PostgreSQL with row-level security (embedded PGlite for local development and tests), MCP TypeScript SDK, OAuth 2.1.
- Desktop app: React + TypeScript (Vite); runs in the browser during development, Electron shell with the installer.
- Mobile app: React Native (Expo) + TypeScript.
- Shared TypeScript packages: protocol, core (display parts), crypto, ui-tokens, API client.

## Phases

| Phase | Delivers                                                                                                                                                                                                                                                   |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 ✅  | Monorepo, read-only Tally client, mock Tally, capture tooling, protocol draft, architecture                                                                                                                                                                |
| 1     | **Foundation, read-only:** cloud (company registry, licences, accounts, sign-in, device registry, relay), agent (read operations, history), pairing and encryption, Claude connector with read tools, desktop app with setup wizard, dashboard and history |
| 2     | **Everyday entries:** policy and permissions screens, authenticator enrolment and recovery, `prepare`/`execute` for Category A vouchers and new parties (Direct with preview)                                                                              |
| 3     | **Sensitive operations and mobile:** Approval Centre, modify/cancel/delete with approval, mobile app, push notifications                                                                                                                                   |
| 4     | **Depth:** GST details, bulk import from files, more voucher types and reports                                                                                                                                                                             |
| 5     | **Ready to sell:** store releases, signed installers and auto-update, licence management, monitoring, security review, DPDP documents                                                                                                                      |

Each phase stops for the owner's review, with a PR and a `VERIFY-ON-TALLY` checklist.

Phase 2 progress: **step 1 done** (receipts, payments, contras, journals and new parties at level
Direct with a preview; policy from the agent's own settings). **Step 2 done** (sales side with items:
sales invoices, credit notes, sales orders; rates from price levels or standard rates, GST from the
item and the states, godown on every line). Next: authenticator codes, the policy screens and
`applyPolicy`; then the purchase side (purchase orders, purchase invoices linked to POs, debit notes).
