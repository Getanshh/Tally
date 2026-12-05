# TallyBridge privacy policy (draft)

_Last updated: [date]. Draft for legal review._

TallyBridge lets a business use Claude with its TallyPrime accounts. TallyBridge is provided by
[legal name of the TallyBridge operator], [registered address] ("TallyBridge", "we").

## The short version

- Your **accounting data stays on your own Tally computer**. Our servers pass requests between
  your apps, Claude and the TallyBridge agent on that computer, but **do not store Tally data**.
- We keep only what is needed to run your account: your name, email, the companies you belong to and
  your role, sign-in records and a log of which actions were used (not their content).
- No advertising, no analytics trackers, no selling of data.
- You can delete your account in the app at any time.

## Who decides what happens to which data

| Data                                                                                      | Who is responsible                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Your TallyBridge account (name, email, sign-ins)                                          | Your company (your employer or the business that invited you) decides who has access. We process it for them, and for our own security and billing we are responsible ourselves (Data Fiduciary). |
| Accounting data in Tally (parties, vouchers, balances), including any personal data in it | Your company is the Data Fiduciary. It stays on its Tally computer. We only relay it, as a Data Processor (see our Data Processing Agreement).                                                    |
| What you type into Claude and what Claude answers                                         | Governed by your company's agreement with Anthropic and Anthropic's privacy policy. TallyBridge doesn't store these conversations.                                                                |

## What we collect

**When you create or join a company:** your name, email address, a password (stored only as an
Argon2id hash, never readable), the company name, your role, and the licence (plan, seats, expiry).

**When you use TallyBridge:**

- Sign-in sessions and connection tokens. We store only hashes of them.
- Which computer runs the agent: its computer name, the agent's version and when it last
  connected.
- An activity log: who used which action, when, whether it worked and how long it took. The log
  does not contain the content of requests or of Tally data.
- If you allow notifications on your phone: a push token and whether it is iPhone or Android.
- Your IP address. We use it briefly, in memory, to limit repeated sign-in attempts. Our hosting
  provider's logs may also keep it for [period].

**What we don't collect:** the content of your accounts; your authenticator codes or their secrets
(these stay with the agent on your Tally computer); your location, contacts or photos; advertising
or analytics identifiers.

**On your devices:** the desktop and phone apps keep your sign-in and a private key that pairs the
device with your company's agent. On phones it is kept in the Keychain or Keystore. The desktop
app checks for updates at our update address, which sees your IP address.

## Why we use it (purposes)

To create and secure your account; to connect Claude, your apps and your agent; to enforce your
company's roles, seats and licence; to send the notifications you asked for; to detect abuse and
keep the service secure; to meet legal obligations. You give your consent when you create your
account or accept an invitation, for these purposes only. [Counsel: confirm consent wording and
any legitimate uses under Section 7.]

## Who we share it with

Only service providers who help us run TallyBridge, under contract:

| Provider                             | What for                                     | Data                                           |
| ------------------------------------ | -------------------------------------------- | ---------------------------------------------- |
| [Hosting provider, region]           | Running the TallyBridge servers and database | Account data above                             |
| Expo (650 Industries), Apple, Google | Delivering push notifications                | Push token, a short message with no Tally data |
| [Email provider, if added]           | [Service emails]                             | [Email address]                                |

Claude is provided by Anthropic under your company's own account with Anthropic. When you ask
Claude about your accounts, the answers your agent gives pass through our servers to Claude.

We disclose data to authorities only when the law requires it. Data may be processed outside India
where our providers operate, except in countries the Government of India restricts.

## How long we keep it

- Account data: while your account exists. Deleting it erases your name, email and sign-ins.
- A company's data: until the company is deleted, or [period] after its licence ends.
- Activity log entries: [period; counsel to confirm the minimum retention of logs under the DPDP
  Rules].
- Backups are overwritten within [period].

## Your rights

Under the DPDP Act you can ask for a summary of your personal data and how it is processed, have it
corrected, completed or erased, withdraw your consent (this ends your use of TallyBridge), and
nominate someone to act for you.

- **Delete your account:** desktop app → **Account** → **Delete my account**. Phone app → **This
  phone** → **Delete my account…**. If you are the only person in a company, that company is
  deleted too. A company that has other people must be deleted by its Super Admin first.
- **Delete your company:** the Super Admin, in **Account**.
- **Delete without the app:** sign in at [cloud address]/account/delete.
- **Correct your data:** your company's Super Admin or Admin can change your role; to correct your
  name or email, write to the Grievance Officer below.
- **Data in Tally:** ask your company. It controls its own books.

## Security

- Encrypted connections everywhere.
- Passwords hashed with Argon2id; tokens stored only as hashes.
- Database row-level separation between companies.
- End-to-end encryption between your paired devices and your company's agent for approvals and
  permissions.
- Authenticator codes checked only by the agent.
- Secrets on the Tally computer protected by Windows (DPAPI).

If a breach affects your personal data, we will tell you and the Data Protection Board of India
as the DPDP Act and Rules require.

## Children

TallyBridge is a business service and is not meant for anyone under 18.

## Grievances and contact

Grievance Officer: [name], [email], [address]. We respond within [period; counsel: DPDP Rules
timeline]. If you are not satisfied, you may complain to the Data Protection Board of India.

## Changes

We will notify you in the app before material changes take effect.
