# Testing TallyBridge locally (Phase 1, step 1)

What runs: the **cloud** (with an embedded database), the **desktop app** (in your browser for
now), the **agent**, and either a **pretend Tally** with invented data or your **real TallyPrime**
with the TEST company. Everything runs on your own computer; nothing is deployed.

Everything here is **read-only**: the agent refuses every write to Tally in this phase.

## One-time setup

You did these on your laptop already for the fixture capture (Node.js, Git, pnpm, the project in
`C:\tally-bridge`). Then:

```powershell
cd C:\tally-bridge
git pull
pnpm install
```

## A. Try it with the pretend Tally (no Tally needed)

1. Start everything:
   ```powershell
   pnpm dev
   ```
   Leave this window open. It starts the pretend Tally (port 9900), the cloud
   (http://localhost:8787) and the desktop app (http://localhost:5173).
2. Open **http://localhost:5173** in Chrome or Edge and choose **Create company**. You become its
   Super Admin, with a 30-day trial.
3. Go to **Connect → Create enrolment code**. Copy the code (e.g. `TB-3L6B-ULVG`).
4. Open a **second** PowerShell window:
   ```powershell
   cd C:\tally-bridge
   pnpm agent:mock --enrol TB-XXXX-XXXX
   ```
   It says _Enrolled…_ and then _Connected to the TallyBridge cloud_. Leave it running.
5. Back in the app, the **Dashboard** turns green: _Agent online_, _TallyPrime reachable_.
6. **Check Tally**: try _Find ledger_ → `ram`, _Ledger balance_ → `Shree Ram Traders`,
   _Vouchers_ → 1 to 31 January 2026.
7. **Activity** shows every request: who, what, from where, how long.
8. **Users**: add an Admin or a Viewer with a temporary password, then sign in as them in another
   browser window to see what each role can do.

Next time, `pnpm dev` and then `pnpm agent:mock` (no code needed; the agent remembers its enrolment
in `agent-data\mock`).

## B. Try it with your real TallyPrime (TEST company)

1. Open TallyPrime with **BAIJAY INTERNATIONAL PRIVATE LIMITED TEST** and check
   http://localhost:9000 says _TallyPrime Server is Running_.
2. Run `pnpm dev` as above (the pretend Tally starts too; it uses port 9900 and doesn't get in the
   way).
3. In the app, **Connect → Create enrolment code**.
4. In a second PowerShell window, tell the agent which company to use, then enrol:
   ```powershell
   cd C:\tally-bridge
   $env:TALLY_COMPANY = "BAIJAY INTERNATIONAL PRIVATE LIMITED TEST"
   $env:TALLY_EDUCATIONAL = "true"
   pnpm agent --enrol TB-XXXX-XXXX
   ```
   Leave out the `TALLY_EDUCATIONAL` line on licensed Tally.
5. **Check Tally** now answers from your real TEST company.
   - The first ledger or item search takes longer (your company has ~4,800 ledgers and ~9,600 items);
     after that they're cached for 10 minutes.
   - Voucher lists are limited to 92 days per request.
   - In Educational mode, opening a voucher on dates other than the 1st, 2nd or 31st uses a slower
     route; that's expected.

If the agent was enrolled earlier for the pretend Tally, it keeps that enrolment in a separate
folder (`agent-data\mock`); the real one lives in `agent-data`.

## C. Try Claude Desktop on the same computer (no public address)

Claude Desktop (and Cowork) can start TallyBridge on the same computer through a small helper,
`mcp-remote`. Tested on 2026-12-05 with the Microsoft Store version of Claude.

1. Keep `pnpm dev` and the agent running (sections A or B).
2. Fully quit Claude (right-click its icon near the clock → **Quit**; check Task Manager).
3. Add TallyBridge to Claude's config file. For the **Microsoft Store** version the file Claude
   reads is
   `%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Roaming\Claude\claude_desktop_config.json`
   (for the version downloaded from claude.ai it is `%APPDATA%\Claude\claude_desktop_config.json`).
   Add this inside the outer `{ }`, keeping what is already there:
   ```json
   "mcpServers": {
     "tallybridge": {
       "command": "cmd",
       "args": ["/c", "npx", "-y", "mcp-remote", "http://localhost:8787/mcp"]
     }
   }
   ```
4. **Sign in once outside Claude.** Claude gives a server only 2 minutes to start, and it starts
   TallyBridge twice (chats and Cowork), each opening its own sign-in tab. So sign in first in
   PowerShell, with Claude still closed:
   ```powershell
   npx -y mcp-remote http://localhost:8787/mcp
   ```
   Sign in with your TallyBridge email in the browser tab, wait for
   `Proxy established successfully`, then press Ctrl+C. The sign-in is saved in
   `%USERPROFILE%\.mcp-auth`; don't delete that folder.
5. Start Claude. **Settings → Desktop app → Extensions** shows `tallybridge` running. Ask in a
   chat or in Cowork: _"Using TallyBridge, check Tally status."_

If it says "Not responding", Claude's log for it is `mcp-server-tallybridge.log` in the `logs`
folder next to the config file. "Waiting for authorization" there means step 4 is needed again.

## D. Try Claude on the web or phone (needs a public address)

Claude on the web, desktop and phone can only reach a **public HTTPS** address, not `localhost`.
Until we deploy (later in Phase 1), you can try it with a temporary tunnel:

1. Install Cloudflare's tunnel tool: `winget install Cloudflare.cloudflared`
2. Start a tunnel to the cloud: `cloudflared tunnel --url http://localhost:8787`. It prints an
   address like `https://something.trycloudflare.com`.
3. Stop `pnpm dev`, then start it again with that address:
   ```powershell
   $env:PUBLIC_URL = "https://something.trycloudflare.com"
   pnpm dev
   ```
4. In Claude: **Settings → Connectors → Add custom connector**, name it TallyBridge, URL
   `https://something.trycloudflare.com/mcp`. Click **Connect**, sign in with your TallyBridge
   email, then ask _"What's the closing balance of Shree Ram Traders?"_.

The tunnel address changes every time and is public while it runs: only use it with test data, and
stop it (Ctrl+C) when you're done.

## E. Try entries (Phase 2, TEST company only)

TallyBridge can now make **receipts, payments, contras, journals, new party ledgers, sales
invoices, credit notes and sales orders with items, and purchase orders, purchase invoices (against
a PO) and debit notes**. Writing
is off until you switch it on **on the agent**: the cloud and Claude can't switch it on.

1. Get the latest version, in `C:\tally-bridge`:
   ```powershell
   git pull
   pnpm install
   ```
2. Start `pnpm dev` as usual. Stop the agent window (Ctrl+C) and start it again with writing on
   for the TEST company only:
   ```powershell
   cd C:\tally-bridge
   $env:TALLY_COMPANY = "BAIJAY INTERNATIONAL PRIVATE LIMITED TEST"
   $env:TALLY_EDUCATIONAL = "true"
   $env:TALLY_WRITE_ENABLED = "true"
   $env:WRITE_ALLOWED_COMPANIES = "BAIJAY INTERNATIONAL PRIVATE LIMITED TEST"
   $env:ALLOWED_VOUCHER_TYPES = "Receipt,Payment,Contra,Journal"
   pnpm agent
   ```
   The agent prints _"Writing to Tally is ON for: … TEST"_. Use the **exact** voucher type names
   from your company: ask Claude _"Using TallyBridge, list the voucher types"_ and copy them.
   Leave out the `TALLY_EDUCATIONAL` line on licensed Tally.
3. Fully quit Claude Desktop and start it again so it picks up the new tools.
4. Ask, for example: _"Using TallyBridge, make a receipt of 10,000 from (one of your TEST parties) into
   HDFC Bank dated 1 December 2026."_ Claude should show a **preview** (nothing is in Tally yet).
   Check it, then reply _"yes, post it"_. Claude then posts it, and TallyBridge reads it back from
   Tally and compares every line.
5. Open the entry in TallyPrime (Day Book) and check it. Then tick the matching rows in
   `docs/VERIFY.md` (W1–W10), or tell us what differs.
6. Invoices: add your exact sales voucher type, credit note and sales order type names to
   `ALLOWED_VOUCHER_TYPES` and restart the agent. Then ask, for example: _"Using TallyBridge, make a
   sales invoice to (a TEST customer) dated 1 December 2026: 50 of (an item) from (a godown), sales
   ledger (your sales ledger)."_ Give only quantities: TallyBridge takes each rate from Tally (the
   party's price level, otherwise the item's standard rate) and works out GST. Compare the preview
   with what Tally would charge, post it, then check the invoice in Tally (W11–W17).
7. Purchases: add your exact purchase order, purchase and debit note type names to
   `ALLOWED_VOUCHER_TYPES` and restart the agent. If the agent already has a saved permission policy
   (from section F), the three new purchase entries start **Off**: switch them on in Permissions
   with the Super Admin's code. Then, for example:
   - _"Using TallyBridge, make a purchase order to (a TEST supplier) dated 1 December 2026: 100 of
     (an item) into (a godown), purchase ledger (your purchase ledger)."_ The rate is the item's
     standard cost in Tally (W18).
   - _"Show purchase order (number) of 1 December 2026"_: ordered, invoiced and pending per item.
   - _"Enter the supplier's invoice (their number) dated 1 December 2026 against that PO: 60 of
     (the item)."_ Rates come from the PO; asking for more than is pending is refused. Open it in
     Tally and check the Supplier Invoice No. and the PO link (W19–W21).
   - _"Make a debit note against purchase (number) of 1 December 2026 for 10 of (the item)."_ (W22)

Things to know:

- In **Educational** mode Tally only takes entries dated the **1st, 2nd or 31st** of a month.
- Ledger and voucher type names must match Tally exactly; if not, Claude shows the nearest names
  and asks.
- Asking Claude to post the same preview twice never makes two entries.
- A **Viewer** can read but can't ask for entries.
- If Claude ever offers to type into TallyPrime itself, say no: entries go only through TallyBridge.

## F. Pair your devices, set up authenticators and permissions (Phase 2 step 3)

From now on, **what Claude may enter is decided by the permissions on the agent**, and only the
Super Admin can change them, with a code from their authenticator app. The agent's settings
(`TALLY_WRITE_ENABLED`, `WRITE_ALLOWED_COMPANIES`, TEST companies only) still apply on top, and only
someone at the Tally computer can change those. `ALLOWED_VOUCHER_TYPES`, `DIRECT_CAP_INR` and
`PARTY_CREATION` now only make the **first** version of the permissions; after that you change them
in the app.

You need an authenticator app on your phone (Google Authenticator, Microsoft Authenticator or similar).

1. Get the latest version (`git pull`, `pnpm install`), start `pnpm dev`, and start the agent as in
   section E. The first time, the agent window shows:
   _"No app is paired yet … type: TBP-XXXX-XXXX-XXXX"_ and an **agent key fingerprint**.
2. In the TallyBridge app (http://localhost:5173), sign in as the owner and open **Devices**. Type the
   pairing code and press **Pair**. Check that the fingerprint under the form matches the agent window.
   Whoever pairs first with that code becomes the **Super Admin** on the agent.
3. Still in Devices, press **Set up authenticator**, scan the QR code with your phone, type the
   6-digit code and press **Confirm**. Write down the **10 backup codes** and keep them away from the
   phone: each one works once if you lose it.
4. Open **Permissions**. Change something, for example set **Payments** to **Off** or give Receipts a
   limit of 50,000. Type the code from your phone and press **Save permissions**. Then ask Claude for a
   payment: the preview now says it's switched off in Permissions. Set it back the same way.
5. To add another person's phone or computer: in Devices → Super Admin, choose the person, type your
   code and press **Make pairing code**. Tell them the code in person or by phone (not by email). They
   sign in on their own device, open Devices, and pair with it within 10 minutes.
6. Lost phone: in Devices, **Lost your phone?** takes one backup code and clears your authenticator so
   you can set it up again. The Super Admin can also reset anyone else's. If the Super Admin has
   neither phone nor backup codes, on the Tally computer run:
   ```powershell
   pnpm agent --reset-authenticator <their user ID>
   ```
   The exact command, with your user ID, is shown under Devices → **Lost your phone?**; note it down
   with your backup codes. For a new pairing code at any time:
   `pnpm agent --pairing-code`.

Things to know:

- Codes and permission changes go **sealed** between the app and the agent. TallyBridge's servers pass
  them on but can't read or change them, and the agent keeps the authenticator secrets itself.
- Each 6-digit code works once. Five wrong codes in a row lock that person out for 15 minutes.
- Pairing is per browser. Clearing the browser's site data forgets the pairing; pair again with a new code.
- Levels **Confirm** and **Approval** can be chosen already, but entries at those levels are refused
  until the Approval Centre arrives (Phase 3).
- Your phone's clock must be right: authenticator codes depend on it.

## Starting over

Stop everything (Ctrl+C in both windows), then delete the `data` and `agent-data` folders inside
`C:\tally-bridge`. Next `pnpm dev` starts with an empty database. Deleting `agent-data` also removes
the agent's key, paired devices, authenticators and permissions; each browser then needs to pair again
(Devices → Forget, then pair).

## What isn't in this step yet

Purchase invoices without a purchase order and receipt notes (W23); items that track batches;
approvals (the Confirm and Approval levels); modify, cancel and delete. Also still to come: the Windows app wrapper and
installer, the mobile app, encrypted backup of the agent's history, the central Super Admin portal for
our company, and deployment.
