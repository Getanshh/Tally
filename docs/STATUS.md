# Where TallyBridge stands (Phases 0–5)

_5 December 2026, branch `claude/practical-ptolemy-fu55yo`._

All five phases are built. **Nothing has run against a real TallyPrime, a real phone or a production
deployment yet.** That is the next step: the test plan in [LOCAL-TESTING.md](LOCAL-TESTING.md).

## What is built

| Phase | What                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0–1   | Read-only Tally client, pretend Tally, cloud (companies, accounts, relay, Claude connector with OAuth), agent, desktop app                                                                                                                                                                                                                                                                               |
| 2     | Receipts, payments, contras, journals, new parties, sales invoices / credit notes / sales orders, purchase orders / invoices / debit notes; pairing and end-to-end encryption; authenticators; permission policy                                                                                                                                                                                         |
| 3     | Approval Centre (Confirm/Approval, two approvers above the threshold, nobody approves their own); correct, cancel and delete vouchers and change a party's GST details with approval; desktop Approval Centre and full history; mobile app with push                                                                                                                                                     |
| 4     | GST details on invoices (HSN per line, HSN summary, GSTINs); import from CSV/XLSX templates (Verdana); reports (trial balance, P&L, balance sheet, stock summary, outstanding with ageing, ledger statement, registers, GST summary) in Claude and the app with Excel export (Verdana)                                                                                                                   |
| 5     | Licences (grace, expiry, suspension) enforced in the relay; operator portal; seats; deleting an account or company (desktop, phone, web); agent secrets sealed with DPAPI; agent as one Windows executable and service with an installer; cloud Docker image, health and metrics; Electron desktop app with installers and auto-update; CI for all of it; security review; DPDP drafts; store checklists |

## How it was checked

- **309 automated tests** pass, and `pnpm check` is clean. They include cross-company tests and the
  architecture test that keeps Tally writes in the agent.
- **CI** is green on GitHub:
  - lint, format, typecheck and tests on Node 22;
  - the cloud image run against PostgreSQL 16;
  - on Windows: the real-DPAPI test, the agent executable, the agent installer and the desktop
    installer.
- **By hand here**, all against the pretend Tally:
  - the browser walkthroughs: Import, Reports, Approvals, licence banners, the Account page and
    the operator portal;
  - the single-exe agent enrolling and answering through the cloud;
  - the Electron app in real Electron;
  - row-level security inside PostgreSQL.

## What can't be done from here (needs you)

| Needs                                                                   | For                                                  | Where it's written down                         |
| ----------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------- |
| The Tally computer with the TEST company                                | Every `VERIFY-ON-TALLY` item (W, R, P1–P4)           | [VERIFY.md](VERIFY.md)                          |
| Android phone and iPhone, Expo account, APNs key                        | The phone app and push notifications (M1–M5)         | [VERIFY.md](VERIFY.md), `apps/mobile/README.md` |
| Microsoft Partner Center, Google Play Console, Apple Developer accounts | Store listings                                       | [STORE-CHECKLISTS.md](STORE-CHECKLISTS.md)      |
| Code-signing certificate                                                | Signed installers; only then turn on the update feed | [STORE-CHECKLISTS.md](STORE-CHECKLISTS.md)      |
| Domain, TLS, managed PostgreSQL, hosting                                | Production cloud                                     | [DEPLOY.md](DEPLOY.md)                          |
| A lawyer                                                                | Privacy policy, terms, DPA (drafts)                  | [legal/](legal/README.md)                       |
| A penetration tester                                                    | External test before selling widely                  | [SECURITY-REVIEW.md](SECURITY-REVIEW.md)        |

## Not built (decided or deferred)

- **Voucher types:** delivery and receipt notes, stock journals, items with batches, and purchase
  invoices without a PO (W23). They need the owner's answers on godown transfers and batches
  (D4/D13), so they come after the first real-Tally tests rather than being guessed now.
- **Encrypted cloud backup of the agent's history** (rule 9). Until then the history lives only on
  the Tally computer, and the installer's README says to back up its data folder.
- **More than one cloud instance:** the relay keeps agent connections in memory.
- **Mac desktop app and a central Super Admin portal with per-operator accounts.** The operator
  portal uses one token for now; put it behind a network restriction.

## Suggested order from here

1. Run the test plan on the TEST company with `pnpm dev` and the agent from source. Fix what
   differs from Tally, and tick VERIFY.
2. Install the agent from the CI installer on the Tally computer (P1–P4).
3. Deploy a staging cloud (DEPLOY.md), build the phone app, and test on real phones (M1–M5).
4. Accounts, certificates and legal review in parallel. Then the stores.
