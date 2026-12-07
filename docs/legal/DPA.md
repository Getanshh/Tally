# TallyBridge data processing agreement (draft)

_Attached to the TallyBridge terms of service. Draft for legal review._

Parties: the Customer (Data Fiduciary) and [legal name of the TallyBridge operator] (Data
Processor), under the Digital Personal Data Protection Act, 2023 and the DPDP Rules, 2025.

## 1. What is processed

| Category                                                                                                  | Data principals                                                  | Processing                                                                           | Stored by TallyBridge?             |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------- |
| Accounting data from Tally, including personal data in it (party names, contact details, GSTINs, amounts) | The Customer's customers, suppliers and staff named in its books | Relayed between the Customer's agent, apps and Claude when the Customer's people ask | **No.** Only in transit, in memory |
| Accounts of the Customer's people (name, email, role, sign-ins, push tokens)                              | The Customer's staff                                             | Sign-in, roles, notifications, activity log (action names, not content)              | Yes, while the account exists      |

## 2. Instructions

TallyBridge processes the data only to provide the service as configured by the Customer (roles,
permissions, approvals), and as the law requires. It doesn't use it for its own purposes, except
security and billing for the account data.

## 3. Security measures

- TLS for all connections.
- Row-level separation of companies in the database (FORCE row-level security), checked by tests.
- Passwords hashed with Argon2id; tokens stored only as hashes.
- End-to-end encryption between paired devices and the agent for approvals and permission changes.
- Authenticator codes checked only by the agent.
- Agent secrets protected with Windows DPAPI.
- The agent opens no inbound port, and Tally's port stays on that computer.
- Least-privilege service account for the agent.
- An append-only, hash-linked history of every action, kept on the Customer's computer.
- Rate limits.
- Staff access to production limited to [roles], with an audited operator portal that shows
  licence facts only and no Tally data.

## 4. Sub-processors

Listed in the Privacy Policy, currently:

- [hosting provider];
- Expo, Apple and Google for push notifications (no Tally data).

TallyBridge will give [30] days' notice of new sub-processors, and the Customer may object.

## 5. Personal data breaches

TallyBridge will tell the Customer without undue delay, and within [24] hours of becoming aware,
of a breach affecting the Customer's personal data. The notice will say what happened, the data
and people affected, and the steps taken. TallyBridge will help the Customer inform the Data
Protection Board and the affected people as the DPDP Rules require. [Counsel: align with the
Rules' intimation and 72-hour report.]

## 6. Rights of data principals

TallyBridge will help the Customer answer requests (access, correction, erasure, grievances).

- The apps let people delete their own accounts, and Super Admins delete the company.
- Data inside Tally is under the Customer's control on its own computer.

## 7. End of processing

- When the Customer deletes its company or the agreement ends, TallyBridge erases the company's
  people, sign-ins, connection tokens, push tokens and activity log within [30] days, backups
  within [period].
- The company record is kept as "Deleted company" without personal data, so identifiers are never
  reused.

## 8. Audits

TallyBridge will provide the information needed to show compliance, including its security review
and, once done, a summary of an independent penetration test, [once a year / on reasonable
request].

## 9. Transfers

Processing may take place outside India where sub-processors operate, except in countries the
Government of India restricts.
