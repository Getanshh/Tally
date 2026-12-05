/**
 * The agent's write policy from its OWN settings on the Tally computer (safety rule 5). The cloud
 * cannot change these. Later phases replace this with a signed policy changed only with the Super
 * Admin's authenticator code.
 */
import { DEFAULT_WRITE_POLICY, parseRupees, type WritePolicy } from "@tally-bridge/core";

const list = (v: string | undefined): string[] =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export function writePolicyFromEnv(env: NodeJS.ProcessEnv = process.env): WritePolicy {
  const cap = env.DIRECT_CAP_INR?.trim();
  return {
    ...DEFAULT_WRITE_POLICY,
    writeEnabled: env.TALLY_WRITE_ENABLED?.trim().toLowerCase() === "true",
    writeAllowedCompanies: list(env.WRITE_ALLOWED_COMPANIES),
    allowedVoucherTypes: list(env.ALLOWED_VOUCHER_TYPES),
    directCapPaise: cap ? parseRupees(cap) : null,
    partyCreation: env.PARTY_CREATION?.trim().toLowerCase() === "off" ? "off" : "direct",
    // Deliberately awkward to switch on: writing to a non-TEST company during development.
    allowNonTestCompanies: env.TALLYBRIDGE_ALLOW_NON_TEST_WRITES === "I understand this is a live company",
  };
}
