/**
 * The agent's write policy (safety rules 1 and 5). In Phase 2 step 1 it comes from the agent's own
 * local settings on the Tally computer; later it is a signed policy changed only with the Super
 * Admin's authenticator code. The cloud never decides.
 */
import { formatRupees } from "./money";

export interface WritePolicy {
  /** Global kill switch (TALLY_WRITE_ENABLED). Off by default. */
  writeEnabled: boolean;
  /** Exact Tally company names that may be written to. */
  writeAllowedCompanies: readonly string[];
  /** Exact voucher type names Claude may create. */
  allowedVoucherTypes: readonly string[];
  /** Largest entry (paise) that may post Direct; larger ones need an approval (Phase 3). */
  directCapPaise: number | null;
  /** New party ledgers: Direct by default (D24). */
  partyCreation: "direct" | "off";
  /**
   * Development guard (safety rule 10): writing to a company without "TEST" in its name needs
   * an explicit local override.
   */
  allowNonTestCompanies: boolean;
}

export const DEFAULT_WRITE_POLICY: WritePolicy = {
  writeEnabled: false,
  writeAllowedCompanies: [],
  allowedVoucherTypes: [],
  directCapPaise: null,
  partyCreation: "direct",
  allowNonTestCompanies: false,
};

export type PolicyDecision =
  { allowed: true; level: "direct" } | { allowed: false; level: "off" | "approval"; reason: string };

export type WriteRequest =
  | { kind: "accountingVoucher" | "itemVoucher"; company: string; voucherType: string; amountPaise: number }
  | { kind: "party"; company: string };

export function decideWrite(policy: WritePolicy, req: WriteRequest): PolicyDecision {
  if (!policy.writeEnabled) {
    return {
      allowed: false,
      level: "off",
      reason:
        "Writing to Tally is switched off on this TallyBridge agent (TALLY_WRITE_ENABLED). Nothing was posted.",
    };
  }
  if (!policy.writeAllowedCompanies.includes(req.company)) {
    return {
      allowed: false,
      level: "off",
      reason: `TallyBridge isn't allowed to write to "${req.company}" (not in WRITE_ALLOWED_COMPANIES).`,
    };
  }
  if (!policy.allowNonTestCompanies && !/TEST/i.test(req.company)) {
    return {
      allowed: false,
      level: "off",
      reason: `"${req.company}" isn't a TEST company. During development TallyBridge only writes to TEST companies.`,
    };
  }
  if (req.kind === "party") {
    return policy.partyCreation === "direct"
      ? { allowed: true, level: "direct" }
      : { allowed: false, level: "off", reason: "Creating parties through TallyBridge is switched off." };
  }
  if (!policy.allowedVoucherTypes.includes(req.voucherType)) {
    return {
      allowed: false,
      level: "off",
      reason: `TallyBridge isn't allowed to create "${req.voucherType}" vouchers (not in ALLOWED_VOUCHER_TYPES).`,
    };
  }
  if (policy.directCapPaise !== null && req.amountPaise > policy.directCapPaise) {
    return {
      allowed: false,
      level: "approval",
      reason: `${formatRupees(req.amountPaise)} is above the ${formatRupees(policy.directCapPaise)} limit for entries without approval. Approvals arrive in a later version; nothing was posted.`,
    };
  }
  return { allowed: true, level: "direct" };
}
