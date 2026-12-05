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
| packages/crypto       | agent, apps                                                            | no                                                                 | Device keys, pairing proofs, end-to-end encryption, using only the platform's WebCrypto (ECDH P-256, HKDF-SHA256, AES-256-GCM, HMAC-SHA256); see "Pairing and encryption".                                                                                            |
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

## Licences, operator portal, deleting (Phase 5 step 1)

- Each company has one licence: plan (`trial`, `standard`, `pro`), seats, expiry, status. Its state
  is **active**, then **grace** for 7 days after expiry (everything still works, banners warn), then
  **expired**; or **suspended** by TallyBridge. The check sits in the cloud's relay
  (`AgentHub.request`), so it covers the Claude connector, app reads and the sealed channel alike:
  an expired or suspended company gets a plain reason (HTTP 402 / a tool error that says nothing was
  sent to Tally). Accounts, settings and the agent's history are kept. Seats are checked when people
  are added or re-enabled, and an operator can't lower seats below the people already active.
- **Operator portal** (`/operator`, API under `/operator/api`): TallyBridge's own staff see each
  company's licence, Super Admin email, members and agent version/last seen, and change plan,
  seats, expiry or suspension. It is off unless `OPERATOR_TOKEN_SHA256` is set; the token is
  compared in constant time and rate-limited; every change goes into that company's audit log with
  the operator's name. It shows no Tally data, because the cloud has none (D26).
- **Deleting** (app-store rule and DPDP): a Super Admin deletes the company with their password
  (agents revoked and disconnected, connector tokens, phones, enrolment codes, members and audit
  entries erased; the company row stays as "Deleted company" so ids are never reused). Anyone can
  delete their own account in the desktop or mobile app; companies where they are the only person
  go with it, and a company that still has other people (active or disabled) must be deleted first.
  The user row is kept without name, email or password so old references stay valid. Tally itself
  and the agent's history on the Tally computer are not touched.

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

| Operation        | From                  | Notes                                                                                                                                                                                                                                                                                                                                                        |
| ---------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `health`         | cloud, apps           | Tally reachable, companies, agent version                                                                                                                                                                                                                                                                                                                    |
| `export`         | MCP (via cloud), apps | named collection or report, typed params                                                                                                                                                                                                                                                                                                                     |
| `prepare`        | MCP                   | validates a write (new entry, or a change to a voucher or party already in Tally) and returns the **preview** (exact voucher, numbers, required level) with a preview ID                                                                                                                                                                                     |
| `post`           | MCP                   | the user's "yes" to a preview (same hash): Direct → re-check, post, read back, compare; Confirm/Approval → a pending request in the Approval Centre                                                                                                                                                                                                          |
| `pair`           | apps                  | pair a new app installation: its public key plus a proof that it knows the one-time pairing code                                                                                                                                                                                                                                                             |
| `secure`         | apps                  | a sealed envelope only the agent can open: whoami, authenticator setup/recovery/reset, `policy.get`, `policy.apply` (Super Admin's code), devices list/invite/revoke, `approvals.list` / `approvals.decide` (with the approver's code) / `approvals.reject`, `history.list` (the full history), `bulk.prepare` / `bulk.post` (file import, new entries only) |
| `history`        | cloud                 | who did what and when, without any Tally data (D26); the full history only through `secure`                                                                                                                                                                                                                                                                  |
| _(nothing else)_ |                       | no raw XML, no Tally settings changes                                                                                                                                                                                                                                                                                                                        |

## Authorisation

Levels per operation: **Off**, **Direct**, **Confirm** (requester's code), **Approval** (Admin or
Super Admin code; two people above the threshold). Floors that can't be lowered: modify, cancel and
master changes at **Approval**; **delete at Approval by the Super Admin only** (D22).

- **Direct:** `prepare` returns a preview; the user confirms in Claude; `post` must quote the
  preview ID and the same request hash. Optional amount caps (above the cap: Approval).
- **Confirm / Approval:** `post` creates a **pending request** in the agent (72 hours); apps show it in
  the Approval Centre; the requester (Confirm) or an approver (Approval) sends `approvals.decide` with
  their code over the sealed channel; the agent verifies the code, then re-checks and posts. The
  approval is bound to the request hash: any change → new request, fresh approval. Nobody approves
  their own request; codes never pass through Claude or the cloud in readable form.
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

## Pairing and encryption (Phase 2 step 3)

- **Keys.** The agent makes an ECDH P-256 key pair on first start (`agent-data/agent-key.json`) and
  sends its public key in `hello`. Each app installation makes its own key pair; the private key is
  non-extractable and kept in IndexedDB.
- **Pairing code.** `TBP-XXXX-XXXX-XXXX` (60 bits), one-time. The first one is shown only in the agent's
  window on the Tally computer (or `pnpm agent --pairing-code`); later ones are made by the Super
  Admin from a paired device for a named person (with their code), valid 10 minutes. The code never
  goes to the cloud.
- **Proofs.** The app sends `HMAC(SHA-256("tallybridge pairing v1|"+code), "device|deviceKey|agentKey")`;
  the agent checks it against each open code and answers with `HMAC(…, "agent|agentKey|deviceKey")`,
  which the app checks before pinning the agent key. A cloud that swapped either key can't make
  either proof without the code. Five wrong proofs in a row cancel every open code.
- **Envelopes.** Per message: random 16-byte salt and 12-byte IV; key = HKDF-SHA256(ECDH(own private,
  other public), salt, `tallybridge e2e v1|direction|deviceId`); AES-256-GCM with the same string as
  associated data, so a message can't be reflected the other way or replayed for another device.
  Inside: a nonce and a timestamp (±5 minutes, nonces remembered) so a recorded request can't be
  replayed; the answer echoes the nonce.
- **People.** The cloud's signed-in user must be the device's paired user. The first person to pair
  from the Tally computer becomes the agent's **Super Admin**; Admins are set in the policy.
- **Authenticators.** RFC 6238 (SHA-1, 6 digits, 30 s, ±1 step), secrets kept only by the agent; each
  code accepted once (the last used step is stored); five wrong codes lock for 15 minutes. Ten one-time
  backup codes (salted SHA-256) at setup. Recovery: a backup code, the Super Admin's reset, or
  `pnpm agent --reset-authenticator <userId>` on the Tally computer.
- **Policy.** Versioned in `agent-data/security.sqlite`; version 1 is made from the agent's settings.
  `policy.apply` needs the Super Admin, their code, and the current version as the base (no lost
  updates). Per-person rules can only be stricter. Every change, with the full new policy, is in the
  hash-chained history; codes, secrets and pairing codes never are.

**Limits, stated plainly:** static keys, so no forward secrecy (a stolen device or agent key would
open that device's recorded traffic); authenticator secrets and the agent key are stored as they are
in the agent's data folder, protected by the Tally computer's own access control, until they move to
Windows DPAPI with the installer (Phase 5); a browser's IndexedDB is as safe as that computer's user
account. If a company runs several agents, an app pairs with the one shown first.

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
item and the states, godown on every line). **Step 3 done** (device pairing and end-to-end
encryption between apps and agent; authenticator enrolment, backup codes and recovery; the permission
policy in the agent, changed only with the Super Admin's code; Devices and Permissions screens).
**Step 4 done** (purchase side: purchase orders at the item's standard cost, purchase invoices that
must be against a PO with quantities checked against what is pending and rates from the PO, debit
notes at the purchase invoice's rates; the supplier's invoice number is never entered twice).

Phase 3 progress: **step 1 done** (Approval Centre in the agent: Confirm and Approval levels,
pending requests bound to the request hash, codes checked by the agent over the sealed channel, two
approvers above the threshold, nobody approves their own request, 72-hour expiry; the full history
only over the sealed channel). **Step 2 done** (changes to what is already in Tally, always at least
Approval: correct a voucher with a re-checked replacement, cancel, delete (Super Admin only), change
a party's GST details; the record is re-read and refused if its `ALTERID` moved; the before image is
kept in the history; every change is read back). **Step 3 done** (desktop Approval Centre, full history over the
sealed channel with filters and CSV export, browser notifications). **Step 4 done** (mobile app in
Expo sharing `@tally-bridge/app-client` with the desktop: sign in, pairing, Approval Centre, history;
push notifications from the cloud with no Tally data, only to members of the agent's company). Not
yet run on a real phone: see VERIFY M1–M5.

Phase 4 progress: **step 1 done** (GST details on invoices: the HSN/SAC code applicable on the
voucher date on every line, party GSTIN and registration type, company GSTIN and state on the
voucher, an HSN summary in the preview; VERIFY W30–W32). **Step 2 done** (bulk import: templates for
receipts and payments, sales invoices and new parties, downloaded as .xlsx in Verdana; the app reads
CSV or XLSX on the device and sends the rows only through the sealed channel (`bulk.prepare`,
`bulk.post`, 25 rows a call); the agent checks every row exactly as a single entry and writes one
history entry per row; the user ticks the previews to post; levels still apply (Confirm/Approval rows go
to the Approval Centre); a batch stops after an uncertain outcome; changes, cancellations and
deletions are never accepted in bulk).

**Step 3 done** (reports: trial balance, profit & loss, balance sheet, stock summary, outstanding
bills with ageing, ledger statement, sales/purchase registers and a GST summary, worked out in
`packages/core` from balances and vouchers Tally computes; `get_report` for Claude and a Reports
screen with Excel export in Verdana; VERIFY R20–R24). **Not done in Phase 4**: more voucher types
(delivery and receipt notes, stock journals). They need their own checks and fixed answers from the
owner (godown transfers, batch handling, D4/D13), so they are left for after the first tests on real
Tally rather than guessed now.

Phase 5 progress: **step 1 done** (licence states with a 7-day grace period enforced in the relay,
operator portal, seats, banners in the desktop and mobile apps, deleting a company or an account
from the apps). **Step 2 done** (packaging: the agent's secrets sealed under a DPAPI-protected data
key; the agent as one executable (Node SEA) installed as a Local Service Windows service through
WinSW and an Inno Setup installer; the cloud as a Docker image, checked against PostgreSQL 16, with
`/health` and `/metrics`; the Electron shell `apps/desktop-shell`, which serves the desktop app from
`app://desktop`, forwards only `/api` to the cloud, runs the page sandboxed without Node and
updates itself (NSIS) or through the Store (MSIX); CI builds all of it on Windows. See
docs/DEPLOY.md and VERIFY P1–P6). **Step 3 done** (security review with fixes, DPDP drafts, store
checklists, the testing guide for every phase; docs/SECURITY-REVIEW.md, docs/legal/,
docs/STORE-CHECKLISTS.md, docs/STATUS.md).
