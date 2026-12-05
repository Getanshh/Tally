# Store and release checklists

What each store needs before TallyBridge can be listed (D28). Items marked ✅ are already in the
repository; the rest need the owner's accounts, money or decisions and can't be done from here.

## Accounts and certificates (owner)

| Item                                                                                                      | Needed for                                                        | Status |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------ |
| Company details for the stores: legal name, address, D-U-N-S number (Apple, Google organisation accounts) | All stores                                                        | ⬜     |
| Microsoft Partner Center account (company)                                                                | Microsoft Store                                                   | ⬜     |
| Google Play Console account (organisation)                                                                | Google Play                                                       | ⬜     |
| Apple Developer Program (organisation)                                                                    | App Store, APNs push key                                          | ⬜     |
| Windows code-signing certificate (OV or EV) → GitHub secrets `WINDOWS_CERT_PFX`, `WINDOWS_CERT_PASSWORD`  | Agent installer, desktop installer outside the Store, auto-update | ⬜     |
| Expo account and project (`eas init`), APNs key uploaded to Expo, FCM set up                              | Push notifications                                                | ⬜     |
| Production cloud: domain, TLS, managed PostgreSQL (docs/DEPLOY.md)                                        | Everything                                                        | ⬜     |
| Public pages: privacy policy, terms, account deletion (`/account/delete` ✅), support contact             | All stores                                                        | ⬜     |
| Legal review of `docs/legal/` (privacy policy, terms, DPA)                                                | All stores, customers                                             | ⬜     |

## Microsoft Store (desktop app)

| Item                                                                                                                                                                                                                                                                                                                                               | Status |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| MSIX package built by electron-builder (`appx` target) ✅; built in CI once `MSSTORE_*` variables are set                                                                                                                                                                                                                                          | ⬜     |
| Reserve the name "TallyBridge"; copy identity name, publisher and display name into the repository variables `MSSTORE_IDENTITY_NAME`, `MSSTORE_PUBLISHER`, `MSSTORE_PUBLISHER_DISPLAY_NAME`                                                                                                                                                        | ⬜     |
| The Store build doesn't run its own updater (`process.windowsStore` check) ✅                                                                                                                                                                                                                                                                      | ✅     |
| Listing: description, at least one screenshot (1366×768 or larger), icon ✅ (`apps/desktop-shell/build/icon.png`), category Business, age rating questionnaire                                                                                                                                                                                     | ⬜     |
| Privacy policy URL                                                                                                                                                                                                                                                                                                                                 | ⬜     |
| **Agent installer**: a Windows service can't be installed from an MSIX, so the agent ships as a separate signed installer (D28) linked from Connect. `VERIFY-ON-STORE`: confirm with Microsoft that linking to a separate signed installer is acceptable under the current Store policies (10.2 "Security"), and say so in the certification notes | ⬜     |
| Certification notes: test account and a demo company with a connected demo agent (see "Reviewers" below)                                                                                                                                                                                                                                           | ⬜     |

## Google Play (phone app)

| Item                                                                                                                                                          | Status |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Release build with EAS (`eas build -p android`), app signing by Google Play                                                                                   | ⬜     |
| Target API level as required by Play at the time of submission (Expo SDK 58 default)                                                                          | ⬜     |
| **Account deletion**: in the app (This phone → Delete my account) ✅ and on the web (`/account/delete`) ✅; put the web URL in the Data safety form           | ✅     |
| **Data safety form** (answers below)                                                                                                                          | ⬜     |
| Notifications permission (`POST_NOTIFICATIONS`) asked only after sign-in ✅                                                                                   | ✅     |
| Listing: short and full description, phone screenshots, feature graphic 1024×500, icon 512×512                                                                | ⬜     |
| App access: demo credentials for reviewers                                                                                                                    | ⬜     |
| If the developer account is a new personal account: closed testing with the required number of testers before production. An organisation account avoids this | ⬜     |

## Apple App Store (phone app)

| Item                                                                                                                                                            | Status |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Release build with EAS (`eas build -p ios`), bundle ID, App Store Connect record                                                                                | ⬜     |
| **Account deletion inside the app** (guideline 5.1.1(v)) ✅                                                                                                     | ✅     |
| No third-party social sign-in, so Sign in with Apple isn't required ✅                                                                                          | ✅     |
| **App Privacy** answers (below)                                                                                                                                 | ⬜     |
| Export compliance: the app uses only standard encryption (TLS, WebCrypto ECDH/AES-GCM/HMAC) → exempt; set `ITSAppUsesNonExemptEncryption` = NO after confirming | ⬜     |
| Push: APNs key in the Expo account                                                                                                                              | ⬜     |
| Review notes: what TallyBridge does, that the app works with the customer's own agent and TallyPrime, demo account details                                      | ⬜     |
| Screenshots (6.7" and 6.5" iPhone), description, keywords, support URL, privacy policy URL                                                                      | ⬜     |

## Reviewers

Every store reviewer needs to sign in and see something work. Plan:

- A **demo company** on the production cloud.
- Its agent connected to the **pretend Tally** with synthetic data, running on a small server.
- A **reviewer account** with the Admin role.
- One pending approval prepared for them to try.

Never use real customer data for this.

## Answers for the privacy forms (from what the code does)

| Question                     | Answer                                                                                                                                                                       |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data collected               | Name, email address, user IDs (account); device push token (if notifications are allowed); app activity limited to which actions were used (no content)                      |
| Purposes                     | App functionality, account management, security; no advertising, no analytics                                                                                                |
| Shared with third parties    | No sale or sharing for advertising. Service providers: hosting; Expo/Apple/Google to deliver push notifications                                                              |
| Linked to the user           | Yes (account data)                                                                                                                                                           |
| Tracking (Apple definition)  | No                                                                                                                                                                           |
| Encrypted in transit         | Yes                                                                                                                                                                          |
| Can users request deletion   | Yes, in the app and at `/account/delete`                                                                                                                                     |
| Financial or accounting data | Shown in the app from the customer's own Tally through its agent; not collected or stored by TallyBridge's servers. Confirm with counsel how each store wants this described |

## Release steps (each version)

1. Bump the versions: `apps/agent/package.json` (and `AGENT_VERSION`), the desktop shell, the mobile
   app and the cloud (`CLOUD_VERSION`).
2. Tag `vX.Y.Z`. The Package workflow builds the agent installer, the desktop installers and the
   cloud image, signed when the certificate is set.
3. Deploy the cloud image (docs/DEPLOY.md). Then publish the desktop update feed at
   `TALLYBRIDGE_UPDATE_URL`: `latest.yml` and the installer.
4. Submit the MSIX, the Android and the iOS builds to their stores.
5. Run the test plan (docs/LOCAL-TESTING.md) against the release before announcing it.
