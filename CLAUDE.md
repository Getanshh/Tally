# CLAUDE.md — TallyBridge

**TallyBridge** is a multi-business product (D17): Claude (Web, Desktop, Mobile) is the interface,
the TallyBridge cloud is the control centre and permission manager, and an **agent on each
business's Tally computer** dials out to the cloud and executes in Tally Prime (D15). Baijay
International Pvt Ltd (brand: Charliee) is the first customer.
Read [`docs/PRODUCT.md`](docs/PRODUCT.md) (what it does) and [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
(how) first; where they differ from the original brief [`docs/SPEC.md`](docs/SPEC.md), they win. Business decisions (price levels, godowns, batches, PO
linking, etc.): [`docs/DECISIONS.md`](docs/DECISIONS.md). Items still unconfirmed against real Tally: [`docs/VERIFY.md`](docs/VERIFY.md).

## Non-negotiable safety rules

1. **Only the agent on the Tally computer ever writes to Tally, and only after it has checked the
   authorisation itself.** The cloud (MCP server, web app, relay) never talks to Tally directly and
   never sends raw XML: it can only ask the agent for operations on the agent's fixed allow-list.
   Authorisation levels per operation are Off / Direct / Confirm / Approval (D16, D19). Confirm and
   Approval codes are checked by the agent against secrets enrolled on the Tally computer and never
   stored in the cloud. **Direct** runs only if the agent's own **signed policy** allows that user,
   operation and amount; the policy changes only with a valid Super Admin code (`applyPolicy`).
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
   Never auto-create masters. New parties, stock items and ledgers may only be **proposed** by Claude
   and are created only after a human approves them (same authorisation flow as vouchers, D11/D16), with the
   same validation, audit and read-back verification as vouchers.
4. **No delete, ever** (D18). **Modify and cancel** of vouchers, and changes to ledgers or stock
   items, exist only at authorisation level **Approval** or stricter, which can't be lowered. The agent
   re-reads the record first, refuses if it changed since the request (`ALTERID`), and keeps the
   before image in both audit logs.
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
8. **Invoices go in as Optional vouchers** unless config explicitly allows direct posting for that type.
9. **Append-only audit logs in both places** (cloud and agent) of everything: tool calls, Claude's raw inputs, validation results,
   approver, XML sent, Tally's raw response, verification result.
10. **Test company only** for development and integration testing. Never a live company
    (for the pilot: never `Baijay International Private Limited`).
    (`scripts/capture-fixtures.ts` refuses company names without "TEST" unless explicitly confirmed.)
11. **Strict separation between businesses** (D17). Every record carries `business_id`, enforced by
    PostgreSQL row-level security as well as in code; sessions, connector tokens and agent tokens are
    bound to one business; the relay routes only to that business's agent. Cross-tenant tests are
    mandatory for every new endpoint and tool.
12. **Authenticator codes and other secrets never go through Claude.** Tools that need authorisation
    return a TallyBridge link; the code is entered in the TallyBridge app. Tools never accept codes,
    passwords or tokens as parameters. Nobody approves their own request.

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
pnpm mock-tally    # fake Tally on 127.0.0.1:9000 using synthetic fixtures
pnpm capture-fixtures --company "<TEST company>"   # run on the Tally server only
```

## Layout

- `packages/tally-client` — XML-over-HTTP client (envelopes, encoding, parsing, serialised transport, health)
- `apps/mock-tally` — fixture-replaying fake Tally
- `scripts/capture-fixtures.ts` — records real responses from the TEST company
- `packages/protocol` — Zod schemas for agent ⇄ cloud messages and the agent's operation allow-list
- Planned: `apps/agent` (Windows service), `apps/cloud` (accounts, tenants, MCP server, approvals,
  relay, API), `apps/web` (dashboard and app), `packages/core`, `packages/db`, `packages/poster`.
  See `docs/ARCHITECTURE.md`.
