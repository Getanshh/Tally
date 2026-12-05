# CLAUDE.md — TallyBridge

**TallyBridge** is a commercial, multi-company product (D17), installed locally at each company
(D21) and sold through the Microsoft Store, Google Play and the App Store (D28). Claude (Web, Desktop,
Mobile) is the interface. An **agent on each company's Tally computer** does all checking and
execution in Tally Prime; **desktop and mobile apps** give the dashboard, history, users, permissions
and Approval Centre; a **thin cloud** handles registration, sign-in, the Claude connector and message
delivery, and stores no Tally data (D26). Baijay International Pvt Ltd (brand: Charliee) is the first
customer. Read [`docs/PRODUCT.md`](docs/PRODUCT.md) (what), [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
(how) and [`docs/DESIGN.md`](docs/DESIGN.md) (look and feel: Apple-style, minimalist, light, D29) first; where they differ from the original brief [`docs/SPEC.md`](docs/SPEC.md), they win. Business decisions (price levels, godowns, batches, PO
linking, etc.): [`docs/DECISIONS.md`](docs/DECISIONS.md). Items still unconfirmed against real Tally: [`docs/VERIFY.md`](docs/VERIFY.md). Where things stand:
[`docs/STATUS.md`](docs/STATUS.md); security: [`docs/SECURITY-REVIEW.md`](docs/SECURITY-REVIEW.md).

## Non-negotiable safety rules

1. **Only the agent on the Tally computer ever writes to Tally, and only after it has checked the
   authorisation itself.** The cloud, the MCP connector and the desktop/mobile apps never talk to
   Tally and never send raw XML: they can only ask the agent for operations on its fixed allow-list.
   All validation, pricing/GST and permission decisions are made **in the agent**. Levels per
   operation: Off / Direct / Confirm / Approval. Codes are checked by the agent against secrets it
   holds, never stored in the cloud. The policy lives in the agent and changes only with the Super
   Admin's code. Direct writes need a `prepare` preview the user confirmed (same request hash).
   Enforced structurally:
   - `apps/cloud` (and the legacy `apps/mcp-server` path) must not import `@tally-bridge/poster` or
     `@tally-bridge/tally-client/transport` (ESLint `no-restricted-imports`, plus an architecture test).
   - Only `apps/agent` may import `@tally-bridge/poster`.
   - `TallyReadClient` runs `assertReadOnlyEnvelope()` on every request; the raw `TallyTransport`
     is not exported from the package's main entry point.
   - The agent opens the connection outbound; **no inbound port** on the Tally computer, and
     **port 9000 is never exposed** beyond `localhost`.
2. **Claude never supplies authoritative numbers.** Rates, tax and totals are recomputed by our code
   from Tally masters/price lists. Claude's amounts are stored only for display and comparison.
3. **No guessing masters.** Party ledgers, stock items, godowns, units and voucher types must match an
   existing Tally master exactly (GUID/name). No exact match → reject and return candidates.
   Never create a master as a side effect of another entry. New party ledgers are created only through
   an explicit create-party operation (default level Direct, D24), refused if a party with the same or a
   very similar name, or the same GSTIN, exists (return those instead); same validation, audit and
   read-back verification as vouchers.
4. **Sensitive operations have fixed floors.** **Modify and cancel** of vouchers, and changes to
   ledgers or stock items: level **Approval** (Admin or Super Admin code), can't be lowered.
   **Delete: Super Admin only**, with approval and code (D22), can't be lowered. For all of them the
   agent re-reads the record first, refuses if it changed since the request (`ALTERID`), and keeps the
   full before image in the history.
5. **Whitelists everywhere:** `ALLOWED_VOUCHER_TYPES`, `WRITE_ALLOWED_COMPANIES`, and the global kill
   switch `TALLY_WRITE_ENABLED=false` by default. **The agent enforces these itself** from its own
   local config; the cloud's copy is only for showing errors early.
6. **Idempotency:** every proposal has a unique reference written into the voucher. Before posting,
   check Tally for an existing voucher with that reference. Retries must never duplicate.
   The transport never retries imports (`retries: 0`); a timed-out import is "unknown", not "failed".
7. **Validate again in the agent, then verify after every post:** the agent re-runs validation and
   recomputes every number from Tally before posting. read the voucher back and compare party, date, every line (item, qty,
   rate, amount), tax and total. Any mismatch → `FAILED_VERIFY`, loud UI alert, human handles it.
   Never auto-fix.
8. **Invoices post as regular vouchers** by default (D25); posting as Optional is a per-voucher-type
   setting.
9. **Append-only, hash-linked history in the agent** (authoritative) of everything: tool calls,
   Claude's inputs, validation results, approvers and code checks, XML sent, Tally's raw response,
   verification result. The cloud keeps only an encrypted backup the company's devices can open.
10. **Test company only** for development and integration testing. Never a live company
    (for the pilot: never `Baijay International Private Limited`).
    (`scripts/capture-fixtures.ts` refuses company names without "TEST" unless explicitly confirmed.)
11. **Strict separation between companies** (D17). Every cloud record carries `company_id`, enforced by
    PostgreSQL row-level security as well as in code; sessions, connector tokens and agent tokens are
    bound to one company; the relay routes only within that company. Cross-tenant tests are
    mandatory for every new endpoint and tool.
12. **Authenticator codes and other secrets never go through Claude.** Tools that need authorisation
    return a TallyBridge link; the code is entered in the TallyBridge app. Tools never accept codes,
    passwords or tokens as parameters. Nobody approves their own request.
13. **The cloud stores no Tally data** (D26). Desktop/mobile apps talk to the agent end-to-end
    encrypted after pairing; Claude tool results pass through the connector readable but are never
    stored.

## Working conventions

- You (Claude Code) cannot reach the real Tally server. Test against `apps/mock-tally` + fixtures.
  Never claim something works on real Tally.
- Anything not confirmed against real Tally gets a `// VERIFY-ON-TALLY` comment **and** an entry in
  `docs/VERIFY.md`.
- All Tally tag names, report IDs and TDL expressions live in `packages/tally-client/src/names.ts`.
  Don't hard-code them elsewhere.
- Money is integer paise (`parseTallyAmount`, `formatPaise`); never floating-point arithmetic on amounts.
- Dates in XML are `YYYYMMDD` (`toTallyDate` / `fromTallyDate`). Every company-scoped request sets
  `SVCURRENTCOMPANY` explicitly.
- Strict TypeScript; no `any`. Zod schemas for every tool input and parsed Tally response.
- Never swallow a Tally error. If Tally is unreachable, say so plainly.
- No secrets in the repo (`.env.example` only).
- Work in phases (see `docs/ARCHITECTURE.md`); stop for review after each. Small commits, one PR per phase with a
  `VERIFY-ON-TALLY` checklist.

## Commands

```bash
pnpm install
pnpm check         # lint + format check + typecheck + tests
pnpm test
pnpm dev           # pretend Tally (:9900) + cloud (:8787) + desktop app (:5173)
pnpm agent:mock    # agent against the pretend Tally (first time: --enrol <CODE>)
pnpm mock-tally    # fake Tally alone
pnpm capture-fixtures --company "<TEST company>"   # run on the Tally server only
```

## Layout

- `packages/tally-client` — XML-over-HTTP client (envelopes, encoding, parsing, serialised transport, health)
- `apps/mock-tally` — fixture-replaying fake Tally
- `scripts/capture-fixtures.ts` — records real responses from the TEST company
- `packages/protocol` — Zod schemas for agent ⇄ cloud messages and the agent's operation allow-list
- `apps/cloud` — thin cloud: companies, licences, accounts, agents relay, Claude MCP connector + OAuth
- `packages/core` — rules with no I/O: money in paise, exact-name matching, GSTIN, entry checks, write policy
- `packages/poster` — builds import XML, sends it with no retries, compares the read-back (agent only)
- `packages/crypto` — WebCrypto end-to-end encryption and pairing proofs between apps and agent
- `apps/agent` — runs on the Tally computer: read queries, prepare/post of entries, history (hash-chained SQLite),
  paired devices, authenticators and the permission policy (`security.sqlite`), the sealed channel
- `apps/desktop` — desktop app (React; browser in dev): dashboard, connect, check Tally, reports,
  approvals, import, activity, users, permissions, devices, account
- `apps/desktop-shell` — Electron shell for Windows (serves `apps/desktop` from `app://desktop`,
  forwards only `/api`), electron-builder installers, auto-update
- `apps/mobile` — Expo app: sign in, pairing, Approval Centre, history, push, account deletion
- `packaging/agent` — the agent's Windows service (WinSW) and installer (Inno Setup);
  `scripts/build-agent.mjs` makes the single executable, `scripts/build-cloud.mjs` the cloud bundle
- Operator portal: `apps/cloud/src/operator.ts` (`/operator`). Deployment: `docs/DEPLOY.md`.
