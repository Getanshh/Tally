# TallyBridge: product specification

Agreed with the owner on 2026-12-04/05 (decisions D17–D29 in [`DECISIONS.md`](DECISIONS.md)).
How it is built: [`ARCHITECTURE.md`](ARCHITECTURE.md). Look and feel: [`DESIGN.md`](DESIGN.md).
Safety rules: [`../CLAUDE.md`](../CLAUDE.md).

> **Claude is the interface. TallyBridge is the control centre, permission manager and execution
> bridge. Tally Prime is the accounting engine.**

TallyBridge is a **commercial, multi-company product** (D17), installed **locally** at each company
(D21) and sold through the **Microsoft Store, Google Play and the App Store** (D28). Baijay
International Private Limited is the first customer (pilot).

## 1. The product

| Part                  | Where it runs                                                                  | What it does                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Agent**             | The company's Tally computer, as a background service that starts with Windows | Talks to Tally Prime; does **all** checking, calculation and permission enforcement locally; keeps the full history and the authenticator secrets   |
| **Desktop app**       | Any company PC (Windows)                                                       | Setup wizard, dashboard, activity history, users, permissions, Approval Centre, agent and Tally status                                              |
| **Mobile app**        | Android and iPhone                                                             | Dashboard, history, Approval Centre, approvals on the go                                                                                            |
| **Cloud** (thin, D26) | Our servers                                                                    | Company registration and licences, user sign-in, the Claude connector (MCP), delivering messages between Claude, apps and the right company's agent |
| **Claude**            | claude.ai Web, Desktop, Mobile                                                 | Where users ask for things in plain language                                                                                                        |

Desktop and mobile apps are **paired** with their company's agent once (approved by the Super Admin)
and then talk to it **end-to-end encrypted** through the cloud. The cloud passes sealed messages and
cannot read the company's accounting data. The only data the cloud handles in readable form is what
Claude itself must read to answer a user, and it isn't stored.

## 2. How a request flows

1. A user asks Claude, e.g. _"Create a sales invoice for ABC Traders for 50 cartons of Peanut Chikki."_
2. Claude calls a TallyBridge tool through the connector. The user signed in to TallyBridge once when
   adding the connector, so TallyBridge knows **who** is asking and for **which company**.
3. The cloud forwards the request to that company's agent.
4. The agent checks the user's permission, validates against Tally (exact party, items, units,
   godowns), works out rates, GST and total itself, and decides what the operation needs:
   - **Direct** (normal operations): the tool first returns a **preview** of the exact voucher; Claude
     shows it and posts it when the user says yes.
   - **Approval** (sensitive operations): a pending request goes to the **Approval Centre**.
5. When allowed, the agent executes in Tally, reads the result back and verifies it.
6. The result returns to Claude, and the user sees it in the conversation.
7. Everything is recorded in the agent's history, visible in the desktop and mobile apps, with an
   encrypted backup in the cloud.

**Corrections agreed with the owner:**

- TallyBridge receives Claude's **tool call** (operation + parameters) and Claude's short summary of
  what the user asked, not the user's exact chat message.
- **Authenticator codes are never typed into Claude**; they are entered in the TallyBridge app.
- Claude only speaks when spoken to. After an approval, the user is notified by TallyBridge (app
  notification) and can ask Claude _"did it go through?"_.
- Claude accounts aren't connected from inside TallyBridge: each user (or the Claude Team/Enterprise
  owner, once) adds the TallyBridge connector in Claude, then signs in with their TallyBridge login.

## 3. Operations and default permissions

The Super Admin can change any of these, per operation and per user (a user setting can never be
looser than the company setting).

| Category            | Operations                                                                                                                            | Default                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **Read**            | Reports, balances, ledgers, stock, outstanding bills, day book, sales/purchase summaries                                              | Direct                                                                                               |
| **A: normal** (D23) | Create sales, purchase, receipt, payment, journal, credit/debit note vouchers; purchase and sales orders; **new party ledgers** (D24) | **Direct**, after a preview the user confirms in Claude                                              |
| **B: sensitive**    | **Modify** or **cancel** existing vouchers; change ledgers or stock items                                                             | **Approval** by an Admin or the Super Admin, with authenticator code; can't be lowered               |
| **B: sensitive**    | **Delete** vouchers (D22)                                                                                                             | **Super Admin only**, approval with code; a full copy of the voucher is kept first; can't be lowered |

Other settings: invoices post as **regular vouchers** (D25; Optional is a per-voucher-type option);
optional amount caps for Direct operations; a second approver above a threshold (default
₹1,00,000); a master write switch; which Tally companies may be written to.

**New parties (D24)** are created directly, but TallyBridge refuses if a party with the same or a
very similar name, or the same GSTIN, already exists, and shows those instead.

## 4. Approval Centre

In the desktop and mobile apps. Each request shows: who asked, when, Claude's tool call and summary,
the operation, the voucher or invoice affected, the **exact changes** (before → after), warnings, and
status. Admins and the Super Admin approve or reject; approving needs their **authenticator code**.

- The approval is tied to the exact request: if anything in it changes, it needs fresh approval.
- Nothing executes before approval and code verification succeed.
- Nobody approves their own request. Above the threshold, two different people.
- The record keeps who approved, when, and whether the code check succeeded.

## 5. Users and roles (D27)

| Role                                            | Can                                                                                                                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Super Admin** (one per company, transferable) | Everything: users, roles, permissions, security and authentication settings, all approvals including delete, all history, company and Tally connections, devices, licence |
| **Admin** (several)                             | Dashboard and history as permitted; approve or reject designated sensitive operations; cannot change what is reserved for the Super Admin                                 |
| **User**                                        | Ask Claude for operations allowed to them; request sensitive ones; see their own history                                                                                  |
| **Viewer**                                      | Read-only questions; own history (e.g. auditors)                                                                                                                          |

Everyone has an individual email login. Authenticator required for the Super Admin and Admins.

**Authenticator enrolment and recovery:** TOTP (Google/Microsoft Authenticator…). Enrolment on a
paired device, approved by the Super Admin; the secret is kept by the agent. One-time **backup codes**
at enrolment. The Super Admin can reset an Admin's or User's authenticator. If the Super Admin loses
access: their backup codes, or a confirmation made on the company's Tally computer.

## 6. Dashboard and history

**Dashboard:** requests from Claude; successful, failed, pending, rejected; awaiting approval; active
users; agent and Tally status; recent activity; sync and system health.

**History** (append-only, searchable, filterable, CSV export): user, company, Tally company, request
ID, time, Claude surface where known, tool call and summary, operation, entry details (before/after),
validation results, authorisation and approvers, execution status, Tally's response and voucher
number, errors.

## 7. Setup wizard

1. **Install** the desktop app; it installs the agent on the Tally computer.
2. **Connect Tally:** find Tally, check the XML port, list companies, confirm the right one, and check
   that port 9000 is **not** reachable from the internet.
3. **Register the company and licence;** create the **Super Admin** and set up their authenticator.
4. **Connect Claude:** shows the connector link and steps; checks that a first tool call arrives.
5. **Users:** invite Admins, Users, Viewers by email.
6. **Permissions:** start from the defaults in section 3; adjust.
7. **Done:** status all green; users start working through Claude.

## 8. Multi-company separation

Each company has its own agent, users, roles, permissions, approvals, authenticators, history, Tally
connections and Claude connections. Nothing is shared between companies. One person can belong to
several companies, with a separate role in each. New companies are onboarded from the same product,
no per-customer versions.

## 9. Security and reliability

HTTPS everywhere; the agent connects out (no ports opened at the company); Tally's port never leaves
the Tally computer; end-to-end encryption between apps and agent; per-user logins and revocable
connector tokens; device pairing; unique request IDs written into vouchers (retries never duplicate);
automatic reconnect, with uncertain operations checked against Tally before any retry; every post read
back and verified; mismatches are blocking alerts, never auto-fixed; India DPDP Act 2023 documents
before onboarding other companies.

## 10. Out of scope for now

Billing and payment collection (licences are issued manually at first); non-Tally accounting systems;
a public listing in Claude's connector directory; macOS desktop app.
