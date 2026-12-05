/**
 * TallyBridge agent command line.
 *
 *   First time:  tallybridge-agent --enrol <CODE> [--cloud http://localhost:8787]
 *   Then:        tallybridge-agent
 *
 * On the Tally computer only (needs access to the agent's data folder):
 *   --pairing-code                 print a new one-time code to pair an app (valid 30 minutes)
 *   --reset-authenticator <userId> clear someone's authenticator (Super Admin lost their phone and
 *                                  backup codes); they set it up again from a paired app
 *
 * Settings (environment or .env next to it):
 *   TALLYBRIDGE_CLOUD_URL   default http://localhost:8787
 *   TALLYBRIDGE_DATA_DIR    default ./agent-data  (identity + history; keep it backed up)
 *   TALLY_HOST / TALLY_PORT default 127.0.0.1 / 9000
 *   TALLY_COMPANY           exact company name to use by default (e.g. the TEST company)
 *   TALLY_EDUCATIONAL       "true" if Tally runs in Educational mode
 *
 * Writing to Tally (the agent enforces these itself; the cloud can't change them):
 *   TALLY_WRITE_ENABLED     "true" to allow any posting (default: off)
 *   WRITE_ALLOWED_COMPANIES exact company names, comma-separated (TEST companies only in development)
 *   ALLOWED_VOUCHER_TYPES   exact voucher type names Claude may create, comma-separated
 *   DIRECT_CAP_INR          largest entry posted without approval (optional)
 *   PARTY_CREATION          "off" to stop new parties being created (default: allowed, D24)
 * ALLOWED_VOUCHER_TYPES, DIRECT_CAP_INR and PARTY_CREATION only make the FIRST permission policy;
 * after that the Super Admin changes them in the app's Permissions screen (with their code).
 */
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { connectionConfigFromEnv } from "@tally-bridge/tally-client";
import {
  AGENT_VERSION,
  History,
  SecurityStore,
  enrol,
  loadIdentity,
  saveIdentity,
  startAgent,
  writePolicyFromEnv,
} from "./index";

const argv = process.argv.slice(2).filter((a, i) => !(i === 0 && a === "--"));
const { values } = parseArgs({
  args: argv,
  options: {
    enrol: { type: "string" },
    cloud: { type: "string" },
    data: { type: "string" },
    "pairing-code": { type: "boolean" },
    "reset-authenticator": { type: "string" },
  },
});

const base = process.env.INIT_CWD ?? process.cwd();
const dataDir = resolve(base, values.data ?? process.env.TALLYBRIDGE_DATA_DIR ?? "agent-data");
const identityPath = join(dataDir, "agent.json");
const cloudUrl = values.cloud ?? process.env.TALLYBRIDGE_CLOUD_URL ?? "http://localhost:8787";

if (values.enrol) {
  try {
    const id = await enrol(cloudUrl, values.enrol, AGENT_VERSION);
    saveIdentity(identityPath, id);
    console.log(`✓ Enrolled for "${id.companyName}". Saved to ${identityPath}.`);
  } catch (err) {
    console.error(`✖ ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const securityPath = join(dataDir, "security.sqlite");
const historyPath = join(dataDir, "history.sqlite");

if (values["pairing-code"] || values["reset-authenticator"]) {
  // Local actions: whoever can run this has the Tally computer itself, the agent's root of trust.
  const security = await SecurityStore.open(securityPath);
  const history = await History.open(historyPath);
  const actor = {
    userId: null,
    via: "system" as const,
    source: "tally computer",
    summary: null,
    durationMs: 0,
    error: null,
  };
  if (values["pairing-code"]) {
    const pc = security.newPairingCode("local", null, "local");
    history.append({ ...actor, op: "local:pairingCode", detail: { expiresAt: pc.expiresAt }, status: "ok" });
    console.log(`Pairing code: ${pc.code}`);
    console.log(
      `Type it into the TallyBridge app (Devices → Pair this device) before ${new Date(pc.expiresAt).toLocaleTimeString("en-IN")}. It works once.`,
    );
  } else {
    const userId = values["reset-authenticator"]!;
    const had = security.resetAuthenticator(userId);
    history.append({
      ...actor,
      op: "local:resetAuthenticator",
      detail: { target: userId, cleared: had },
      status: "ok",
    });
    console.log(
      had
        ? `✓ The authenticator of ${userId} was cleared. They can set it up again from a paired app.`
        : `Nothing to clear: ${userId} has no authenticator on this agent.`,
    );
  }
  security.close();
  history.close();
  process.exit(0);
}

const identity = loadIdentity(identityPath);
if (!identity) {
  console.error(
    `✖ This agent isn't enrolled yet. In the TallyBridge app, open "Connect Tally", copy the code, then run:\n   pnpm agent --enrol <CODE>`,
  );
  process.exit(1);
}

let writePolicy;
try {
  writePolicy = writePolicyFromEnv();
} catch (err) {
  console.error(`✖ Write settings: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

const agent = await startAgent({
  cloudUrl: identity.cloudUrl,
  token: identity.token,
  agentId: identity.agentId,
  companyId: identity.companyId,
  historyPath,
  securityPath,
  tally: connectionConfigFromEnv(),
  ...(process.env.TALLY_COMPANY ? { defaultCompany: process.env.TALLY_COMPANY } : {}),
  educational: process.env.TALLY_EDUCATIONAL === "true",
  writePolicy,
});
console.log(
  `TallyBridge agent ${AGENT_VERSION} for "${identity.companyName}". Tally at ${process.env.TALLY_HOST ?? "127.0.0.1"}:${process.env.TALLY_PORT ?? "9000"}. Press Ctrl+C to stop.`,
);
console.log(
  writePolicy.writeEnabled
    ? `Writing to Tally is ON for: ${writePolicy.writeAllowedCompanies.join(", ") || "(no company listed, so nothing)"}; voucher types: ${
        writePolicy.allowedVoucherTypes.join(", ") || "(none)"
      }; new parties: ${writePolicy.partyCreation}.`
    : "Writing to Tally is OFF (read-only). Set TALLY_WRITE_ENABLED=true to allow entries.",
);
console.log(`Agent key fingerprint: ${agent.keys.fingerprint} (the app shows the same when you pair).`);
if (agent.firstPairingCode) {
  console.log(
    `\nNo app is paired yet. In the TallyBridge app open Devices → Pair this device and type:\n\n   ${agent.firstPairingCode}\n\nThe first person to pair with it becomes the Super Admin. It works once, for 30 minutes; for a new one run: pnpm agent --pairing-code\n`,
  );
}
const shutdown = () => {
  agent.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
