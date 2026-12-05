# Legal documents (drafts)

**Drafts for review by a qualified Indian lawyer before use.** They describe what TallyBridge
actually does with data (checked against the code in December 2026), written with the Digital
Personal Data Protection Act, 2023 (DPDP Act) and the DPDP Rules, 2025 in mind. They are not legal
advice, and items in [square brackets] must be filled in or confirmed by counsel.

| Document                               | For                                                                   |
| -------------------------------------- | --------------------------------------------------------------------- |
| [PRIVACY-POLICY.md](PRIVACY-POLICY.md) | Everyone who uses TallyBridge; the URL the app stores ask for         |
| [TERMS.md](TERMS.md)                   | Customer companies (the subscription terms)                           |
| [DPA.md](DPA.md)                       | Customer companies (data processing agreement, attached to the terms) |

Facts the documents rely on, and where they come from:

- The cloud stores account data only: `apps/cloud/src/db.ts` (tables), `store.ts`.
- Tally data is relayed and never stored: `hub.ts`, `mcp.ts` (the audit log records the tool name,
  success and duration only).
- Passwords: Argon2id. Session, OAuth, agent and enrolment tokens: stored only as SHA-256 hashes.
- No analytics, telemetry or advertising SDKs in any app.
- Push notifications go through Expo to Apple or Google. They carry no Tally data, only "something
  is waiting for you".
- Deleting an account or a company is in the desktop and mobile apps: `DELETE /api/me` and
  `DELETE /api/companies/:id`.
