# TallyBridge: product specification

Agreed with the owner on 2026-12-04 (decisions D17–D20 in [`DECISIONS.md`](DECISIONS.md)).
How it is built: [`ARCHITECTURE.md`](ARCHITECTURE.md). Safety rules: [`../CLAUDE.md`](../CLAUDE.md).

> **Claude is the interface. TallyBridge is the control centre, permission manager and execution
> bridge. Tally Prime is the accounting engine.**

TallyBridge is a **multi-business product** (D17). Any business can sign up, connect its Tally
computer by installing the TallyBridge agent, invite its users, and then work with Tally from
Claude (web, desktop, mobile). Baijay International Private Limited is the first customer (pilot).

## 1. How a request flows

1. An authorised user asks Claude (Web, Desktop or Mobile), e.g. _"Create a sales voucher for ABC
   Traders for ₹25,000."_
2. Claude calls a TallyBridge tool through the TallyBridge connector. The user signed in to
   TallyBridge once when adding the connector, so TallyBridge knows **who** is asking and for **which
   business**.
3. TallyBridge checks the user's permission for that operation, validates the request against Tally
   (exact names, prices, GST) and decides what authorisation it needs (section 5).
4. When it may run, TallyBridge sends it to that business's **agent** on its Tally computer.
5. The agent re-checks everything, talks to Tally Prime locally, executes, reads the result back and
   verifies it.
6. TallyBridge records the request, the checks, the authorisation, what was sent to Tally, Tally's
   reply and the verification result.
7. The result goes back to Claude, and the user sees it in the conversation.
8. Everything appears in the TallyBridge history and dashboard.

**What Claude can and can't pass on (corrections agreed with the owner):**

- TallyBridge receives Claude's **tool call** (operation + parameters) and a short summary Claude
  writes of what the user asked. It does **not** receive the user's exact chat message.
- **Authenticator codes are never typed into Claude.** When authorisation is needed, Claude replies
  with a link and the code is entered in the TallyBridge app.
- Claude only speaks when spoken to. If something waits for approval, Claude says it is pending; when
  it is later posted, the user is notified by TallyBridge (app, email, phone notification) and can ask
  Claude _"did it go through?"_.

## 2. Dashboard

Per business, for its users (scoped by role):

- Requests received from Claude (today, week, month).
- Executed successfully, failed, pending, rejected.
- Waiting for authorisation or approval, with one-tap links.
- Active users.
- Agent status (online / offline, last seen, version) and Tally status (reachable, companies open).
- Recent activity.
- System health and sync status (agent connection, last successful Tally read, queue length).

## 3. Activity history (audit trail)

Every operation, from any Claude surface or the app, is recorded with:

- user, business, Tally company;
- request ID, date and time, Claude surface where known;
- Claude's tool call (operation and parameters) and Claude's summary of the request;
- operation type and the entry details (before and after, for modifications);
- validation results and warnings;
- authorisation: level required, who confirmed or approved, when;
- execution status: Successful, Failed, Pending, Rejected, Failed verification;
- Tally's response, the voucher number, and any error.

Searchable and filterable (user, date range, operation, status, party, amount, voucher number).
Exportable to CSV. Append-only: entries are never edited or deleted; corrections are new entries.
The agent keeps its own record of everything it sent to Tally, independent of the cloud.

## 4. Users and roles

Per business:

| Role                                              | Can                                                                                                                                                       |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Super Admin** (exactly one, transferable)       | Everything: users, roles, permissions, authorisation settings, approvals, all history, security and app settings, agent management. Designates Approvers. |
| **Approver** (designated by the Super Admin, D20) | Approve or reject requests that need approval; acts as the **second approver** above the threshold. Sees the history of what they can approve.            |
| **Member**                                        | Ask Claude for operations allowed to them; request approval for restricted ones; see their own history.                                                   |
| **Viewer**                                        | Read-only questions through Claude; see their own history.                                                                                                |

No one can approve their own request. The Super Admin's own requests above the threshold need an
Approver. Recommended: at least one Approver besides the Super Admin, so a lost phone doesn't block
the business.

## 5. Permissions and authorisation

The Super Admin sets a policy **per operation**, for the business and optionally per user (a user
setting can never be looser than the business setting):

| Level        | Meaning                                                                                                                                                                                         |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Off**      | Not allowed for anyone.                                                                                                                                                                         |
| **Direct**   | Runs without approval (D19), only up to an amount cap the Super Admin sets. Still fully validated, numbers recomputed, invoices posted as Optional, read back and verified. **Off by default.** |
| **Confirm**  | The requester confirms with **their own authenticator code** in the TallyBridge app (proves it is really them).                                                                                 |
| **Approval** | Needs an Approver or the Super Admin to approve with **their** authenticator code. Above the threshold (default ₹1,00,000), two different people.                                               |

Operations (initial list; each can be set independently):

- **Read:** reports, balances, ledgers, stock, outstanding bills, day book, vouchers.
- **Create:** purchase orders, sales vouchers (each sales voucher type separately), purchase
  vouchers, receipts, payments, journals, stock journals, credit and debit notes, sales orders.
- **Masters:** create party ledgers, create stock items (D11).
- **Modify existing vouchers:** minimum level **Approval**, can't be lowered (D18). Full before/after
  record.
- **Cancel vouchers:** minimum level **Approval**, can't be lowered (D18).
- **Modify ledgers or stock items:** minimum level **Approval** (D18).
- **Delete:** **not offered** (D18). Cancelling keeps the audit trail; deleting would destroy it.
- **Bulk import** (e.g. _"Import these purchase entries"_ from a file): each entry is validated
  separately; authorised as a batch at the level of its strictest entry.

**The rules live in TallyBridge, not in Claude.** Nothing runs just because Claude asked: the cloud
checks the policy, and the agent checks it **again** from its own copy, which only changes when the
Super Admin confirms the change with their authenticator code.

## 6. Claude integration

- One TallyBridge **connector** (remote MCP server) works in Claude Web, Desktop and Mobile, on Claude
  plans that support custom connectors. On Team and Enterprise plans an organisation owner adds it
  once; each user signs in to TallyBridge the first time.
- Tools are designed for natural requests: questions ("outstanding balance of XYZ Distributors",
  "sales report for last month"), entries ("create a sales voucher…"), imports, modifications,
  and status ("did PO-00042 go through?").
- Every tool result is short, readable JSON with totals, and ends with a plain sentence Claude can
  relay ("Waiting for approval by an Approver; nothing posted yet").
- If a name is ambiguous, the tool returns the closest exact names and Claude asks the user.

## 7. Security, reliability, audit

- HTTPS everywhere; the agent connects **out** (no ports opened at the business); Tally's port never
  leaves the Tally computer.
- Strict separation between businesses: every record belongs to one business, and every query and
  every agent connection is scoped to it (enforced in the database as well as in code).
- Individual sign-in for every user (password + authenticator for Admins and Approvers); per-user
  connector tokens that the Super Admin can revoke.
- Agent enrolment with a one-time code; agent tokens revocable from the dashboard.
- Approval codes verified by the agent against secrets kept only on the Tally computer.
- A unique request ID on every command, written into the voucher; retries never duplicate.
- Reconnects automatically after network drops; queued requests are never silently replayed:
  anything uncertain is checked against Tally first.
- Every post is read back and compared; mismatches are blocking alerts, never auto-fixed.
- Business data is encrypted in transit and at rest, kept only as long as needed, and exportable or
  deletable per business (India DPDP Act 2023 obligations to be documented before launch).

## 8. Out of scope for now

Billing and plans; a public listing in Claude's connector directory; non-Tally accounting systems;
deleting Tally data.
