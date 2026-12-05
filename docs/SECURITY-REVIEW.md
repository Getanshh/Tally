# Security review (Phase 5)

Reviewed on 5 December 2026, before the first real-world tests. Scope: the agent, the cloud, the
Claude connector, the desktop app and its Windows shell, the mobile app, packaging and CI.

**Method.**

- Read the code against the 13 safety rules in `CLAUDE.md`.
- Automated tests: 309 in the repo, including cross-company tests and the architecture test.
- `pnpm audit` of the production dependencies.
- Checks on real software:
  - the cloud image on PostgreSQL 16 (row-level security tried directly in the database);
  - the Electron shell in real Electron;
  - the agent executable on Linux and on GitHub's Windows runner (DPAPI).

**Not covered here.**

- A real Tally computer.
- Real phones.
- A production deployment.
- An external penetration test. Get one before selling widely (see the end).

## What we protect, and from whom

| Asset                                  | Main threats                                                                                |
| -------------------------------------- | ------------------------------------------------------------------------------------------- |
| The company's books in Tally           | Wrong or unauthorised entries; changes or deletions; entries in the wrong company           |
| The ability to write (levels, policy)  | Anyone but the Super Admin changing permissions; the cloud or Claude raising its own limits |
| Authenticator codes and secrets        | Codes going through Claude or the cloud; secrets read from a copied data folder             |
| Account data (names, emails, sign-ins) | Leaks between companies; account takeover                                                   |
| Tally data in transit                  | The cloud storing or logging it                                                             |

| Actor                                                     | Position                                                                                |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Outsider on the internet                                  | Can reach the cloud's public endpoints only                                             |
| Another customer company                                  | Has its own valid accounts and agent token                                              |
| A compromised or malicious cloud                          | Can drop, delay, replay or alter anything it relays                                     |
| Text in a Claude conversation                             | Can steer Claude (prompt injection, including text stored in Tally such as a narration) |
| A member of the company                                   | Has their own role; may try to approve their own request or exceed their role           |
| Someone with a lost phone or a copy of the agent's folder | Has the device or the files, not the person's codes                                     |

## The safety rules, and where they are enforced

| #   | Rule (short)                                  | Enforced by (evidence)                                                                                                                                                                                                                                                 |
| --- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Only the agent writes, after its own checks   | ESLint `no-restricted-imports` + `test/architecture.test.ts` (no poster or raw transport outside the agent); `TallyReadClient` asserts read-only envelopes; operation allow-list in `packages/protocol`; the cloud bundle no longer even contains the Tally XML client |
| 2   | Claude never supplies authoritative numbers   | Rates, tax and totals recomputed from Tally masters (`packages/core` pricing, item and purchase vouchers); Claude's amounts only compared                                                                                                                              |
| 3   | No guessing masters                           | Exact-name matching with candidates (`core/masters`); party creation only through `prepare_party`, refused on similar names or the same GSTIN                                                                                                                          |
| 4   | Fixed floors for changes and deletes          | `LEVEL_FLOORS` in protocol; the agent re-reads and compares `ALTERID`, keeps the before image; delete is Super Admin only (tests in `apps/agent/test/changes.test.ts`)                                                                                                 |
| 5   | Whitelists and kill switch in the agent       | `writePolicyFromEnv` in the agent; TEST-name guard; the installer writes `TALLY_WRITE_ENABLED=false`                                                                                                                                                                   |
| 6   | Idempotency                                   | Reference written into every voucher and looked up before posting; transport `retries: 0` for imports; timeouts are "unknown" (writer tests)                                                                                                                           |
| 7   | Validate again and verify after posting       | Writer re-runs validation, posts, reads back and compares every line; mismatch → `FAILED_VERIFY`, never auto-fixed                                                                                                                                                     |
| 8   | Regular vouchers by default                   | Per-voucher-type Optional setting only                                                                                                                                                                                                                                 |
| 9   | Append-only, hash-linked history in the agent | `apps/agent/src/history.ts` (hash chain, tests); codes and secrets never written to it                                                                                                                                                                                 |
| 10  | Test company only in development              | Agent refuses non-TEST company names unless the exact sentence is set; capture script guard                                                                                                                                                                            |
| 11  | Strict separation between companies           | `company_id` on every row, FORCE row-level security, company-scoped transactions as role `app`; checked on PostgreSQL 16 (own rows only, nothing without a company, cross-company writes refused); cross-tenant tests for endpoints and tools                          |
| 12  | Codes never through Claude                    | No tool takes a code, password or token; approvals and permission changes go over the sealed channel to the agent; nobody approves their own request                                                                                                                   |
| 13  | The cloud stores no Tally data                | Tool results relayed, not stored; the audit log records tool name, success and duration only; metrics are counts only; the operator portal shows account facts only                                                                                                    |

## Findings of this review

Fixed during the review (in the repository now):

| Finding                                                                                                                                                            | Fix                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| The Claude sign-in and consent pages could be framed by another site (clickjacking)                                                                                | `X-Frame-Options: DENY` and a strict CSP on every cloud response (pages run no scripts); HSTS over https               |
| Anyone could open the agent WebSocket and send large frames before the token was checked                                                                           | Token checked during the HTTP upgrade; refused with 401 before a socket exists; the agent stops (no retry loop) on 401 |
| Deleting an owner's account went through while the company still had disabled members, erasing their company                                                       | Disabled members count; the company must be deleted first                                                              |
| CI had not run the tests successfully since Phase 1 (Node 20 lacks `node:sqlite`), so CI was not a safety net                                                      | CI on Node 22; `engines` says ≥ 22.5                                                                                   |
| Dependency advisories: `cross-spawn` (critical/high, via the MCP SDK; not reachable on Linux without stdio), `builder-util-runtime` (high, in the updater), `uuid` | `electron-updater` 6.8.11; overrides `cross-spawn` 7.1.1 and `uuid` 11.1.1                                             |
| The desktop app loaded its font from Google (a third-party request from every user)                                                                                | Inter bundled with the app                                                                                             |
| Agent secrets (cloud token, private key, authenticator secrets) were plain files                                                                                   | Sealed with AES-256-GCM under a data key protected by DPAPI on Windows; old files sealed on first start                |

Open, accepted for now, with what limits them:

| #   | Risk                                                                                                                       | Why it is acceptable now / what to do                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | The cloud's database login has **BYPASSRLS** (needed for sign-in, agent-token lookup and the operator portal)              | Company-scoped work runs as `app` (no bypass) so RLS applies there. Keep `db.system` queries few and reviewed (store.ts); consider moving the cross-company lookups to `SECURITY DEFINER` functions so the login can drop BYPASSRLS.                                  |
| R2  | DPAPI machine scope: an administrator (or the service) on the Tally computer can open the agent's secrets                  | That computer is the root of trust anyway (it runs Tally). The data folder is limited to SYSTEM, Administrators and Local Service. Copies elsewhere can't be opened.                                                                                                  |
| R3  | Prompt injection: text Claude reads (including from Tally) can push it to propose entries                                  | Every entry is a preview the person confirms in Claude; amounts are recomputed; no master guessing; levels, caps and approvals apply; only the preparer can post their preview. Residual: a person confirming without reading. Keep sensitive operations at Approval. |
| R4  | The desktop session token is in the app's local storage; a script injection in the app would expose it                     | CSP `script-src 'self'` in the shell, no third-party scripts, React escaping. Device keys are non-extractable WebCrypto keys. Sessions expire after 30 days; sign-out deletes the session.                                                                            |
| R5  | The operator portal uses one shared token; the operator name is self-declared                                              | Only licence fields can change; every change is audited. Before launch put `/operator` behind an IP allowlist or an identity-aware proxy, and rotate the token when staff change.                                                                                     |
| R6  | One cloud instance; the relay keeps agent connections in memory                                                            | Rate limits (sign-in 10/min, tool calls 60/min per person, operator 20/min). Scale-out needs sticky routing or a message bus.                                                                                                                                         |
| R7  | Without a code-signing certificate the installers are unsigned and the desktop updater can't check a publisher signature   | Don't publish an update feed until builds are signed (`WINDOWS_CERT_PFX`); then `publisherName` is checked by electron-updater.                                                                                                                                       |
| R8  | Deleting a company erases its cloud audit entries (DPDP erasure)                                                           | The authoritative history stays in the agent on the Tally computer.                                                                                                                                                                                                   |
| R9  | The encrypted cloud backup of the agent's history (rule 9) is not built                                                    | The history lives only on the Tally computer; the README tells the customer to back up the data folder. Build the backup before a customer depends on it.                                                                                                             |
| R10 | Remaining moderate advisories: `minimatch` (Expo build tooling), `glob` (exceljs's zip tooling, not in the browser bundle) | Not reachable at run time; update when upstream releases.                                                                                                                                                                                                             |
| R11 | The agent's local commands (`--pairing-code`, `--reset-authenticator`) trust whoever can run them on the Tally computer    | By design: that person controls Tally already. Both are written to the history.                                                                                                                                                                                       |

## Before going live

1. External penetration test of the cloud (OAuth, API, relay, operator portal) and of the agent's sealed channel.
2. Code-signing certificate; sign the agent and the desktop installer; only then an update feed.
3. Production database role per `docs/DEPLOY.md`; secrets from the platform; TLS; backups; the
   `/operator` and `/metrics` endpoints restricted by network as well as tokens.
4. Run the VERIFY items on the TEST company, the Tally computer and real phones.
5. Incident and breach process (DPDP: inform the Data Protection Board and affected people; see
   `docs/legal/`).
6. Decide R1 (drop BYPASSRLS via SECURITY DEFINER functions) and R9 (history backup).
