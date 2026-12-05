# TallyBridge mobile (iOS and Android)

Expo app (SDK 58). Sign in, pair this phone with the company's agent, the Approval Centre (approve
with your authenticator code, reject, withdraw), the agent's history, and push notifications when
something is waiting for you. Like the desktop app it never talks to Tally: everything about entries
goes to the agent over the sealed channel (`@tally-bridge/app-client`).

- Private key: made on the phone, stored as a JWK in the Keychain / Keystore (`expo-secure-store`,
  "when unlocked, this device only"). Nothing from Tally is stored on the phone.
- WebCrypto comes from `react-native-quick-crypto` (native code), so the app needs a **development
  build** (`expo run:android` / `expo run:ios`, or EAS Build), not Expo Go.
- Cloud address: `EXPO_PUBLIC_CLOUD_URL` at build time, else `extra.cloudUrl` in `app.json`.
- Push: `eas init` sets `extra.eas.projectId`; iOS also needs an APNs key in the Expo account; the
  cloud sends through Expo when `PUSH_ENABLED=true`.

```bash
pnpm --filter @tally-bridge/mobile typecheck
```

```bash
cd apps/mobile && npx expo export --platform android
```

What can't be checked here (no phone, no Apple/Google accounts): see `docs/VERIFY.md` M1–M5.
