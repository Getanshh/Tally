/**
 * Write decisions (safety rules 1, 4 and 5), made only in the agent. Two layers:
 *
 * 1. **Local settings** on the Tally computer (`WritePolicy`, from the agent's environment): the
 *    write switch, the companies that may be written to, and the TEST-company guard. Only someone
 *    at the Tally computer can change them, and nothing from the cloud or the apps can loosen them.
 * 2. **The permission policy** (`AgentPolicy`): level and cap per operation, allowed voucher types,
 *    per-person rules. It lives in the agent and changes only through `policy.apply` with the
 *    Super Admin's authenticator code. Its first version is made from the local settings.
 */
import type {
  AccountingVoucherClass,
  AgentPolicy,
  AuthLevel,
  InventoryVoucherClass,
  OperationKey,
  OperationRule,
  PolicyDraft,
} from "@tally-bridge/protocol";
import { OPERATION_KEYS } from "@tally-bridge/protocol";
import { formatRupees } from "./money";

export interface WritePolicy {
  /** Global kill switch (TALLY_WRITE_ENABLED). Off by default. */
  writeEnabled: boolean;
  /** Exact Tally company names that may be written to. */
  writeAllowedCompanies: readonly string[];
  /** First version of the policy only: exact voucher type names entries may be created in. */
  allowedVoucherTypes: readonly string[];
  /** First version of the policy only: largest entry (paise) that may post Direct. */
  directCapPaise: number | null;
  /** First version of the policy only: new party ledgers, Direct by default (D24). */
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

/** Version 1 of the permission policy, made from the agent's local settings. */
export function seedPolicy(local: WritePolicy, now = new Date().toISOString()): AgentPolicy {
  const operations = Object.fromEntries(
    OPERATION_KEYS.map((k): [OperationKey, OperationRule] => [
      k,
      k === "create:party"
        ? { level: local.partyCreation, directCapPaise: null }
        : { level: "direct", directCapPaise: local.directCapPaise },
    ]),
  ) as Record<OperationKey, OperationRule>;
  return {
    version: 1,
    updatedAt: now,
    updatedBy: "local",
    superAdmin: null,
    admins: [],
    allowedVoucherTypes: [...local.allowedVoucherTypes],
    operations,
    users: {},
    secondApprovalThresholdPaise: null,
  };
}

/* ----------------------------------------------------------------- strictness */

const RANK: Record<AuthLevel, number> = { direct: 0, confirm: 1, approval: 2, off: 3 };

const minCap = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.min(a, b);

/** The stricter of two rules: the higher level, and for Direct the lower cap. */
export function stricter(a: OperationRule, b: OperationRule): OperationRule {
  const level = RANK[a.level] >= RANK[b.level] ? a.level : b.level;
  return { level, directCapPaise: level === "direct" ? minCap(a.directCapPaise, b.directCapPaise) : null };
}

/** Is `rule` at least as strict as `base`? */
export function atLeastAsStrict(rule: OperationRule, base: OperationRule): boolean {
  if (RANK[rule.level] !== RANK[base.level]) return RANK[rule.level] > RANK[base.level];
  if (rule.level !== "direct") return true;
  if (base.directCapPaise === null) return true;
  return rule.directCapPaise !== null && rule.directCapPaise <= base.directCapPaise;
}

/** The rule that applies to this person: the company rule, tightened by their own rule if any. */
export function effectiveRule(policy: AgentPolicy, key: OperationKey, userId?: string): OperationRule {
  const base = policy.operations[key];
  const own = userId ? policy.users[userId]?.[key] : undefined;
  return own ? stricter(base, own) : base;
}

/** Role in the agent's policy (D27). Everyone else who's a company member is a User. */
export function roleOf(policy: AgentPolicy, userId: string): "superAdmin" | "admin" | "user" {
  if (policy.superAdmin === userId) return "superAdmin";
  return policy.admins.includes(userId) ? "admin" : "user";
}

/**
 * Checks on a policy change beyond its schema. Returns the problems, in plain words; empty = fine.
 * `current` is the policy in force; `by` is the Super Admin making the change.
 */
export function policyChangeProblems(current: AgentPolicy, draft: PolicyDraft, by: string): string[] {
  const problems: string[] = [];
  if (current.superAdmin !== by) problems.push("Only the Super Admin can change permissions.");
  if (draft.superAdmin !== current.superAdmin)
    problems.push("The Super Admin can't be changed here. Handing over the role comes in a later version.");
  if (draft.superAdmin && draft.admins.includes(draft.superAdmin))
    problems.push("The Super Admin is already above Admin; remove them from the Admins list.");
  if (new Set(draft.admins).size !== draft.admins.length) problems.push("An Admin is listed twice.");
  const types = draft.allowedVoucherTypes.map((t) => t.toLowerCase());
  if (new Set(types).size !== types.length) problems.push("A voucher type is listed twice.");
  for (const [user, rules] of Object.entries(draft.users)) {
    for (const key of OPERATION_KEYS) {
      const own = rules[key];
      if (own && !atLeastAsStrict(own, draft.operations[key]))
        problems.push(
          `${user}: the personal rule for ${key} would be looser than the company rule. Personal rules can only be stricter.`,
        );
    }
  }
  return problems;
}

/* ------------------------------------------------------------------- decisions */

export type PolicyDecision =
  | { allowed: true; level: "direct"; operation: OperationKey }
  | { allowed: false; level: "off" | "confirm" | "approval"; reason: string };

export type WriteRequest = { company: string; userId?: string } & (
  | {
      kind: "accountingVoucher";
      voucherClass: AccountingVoucherClass;
      voucherType: string;
      amountPaise: number;
    }
  | { kind: "itemVoucher"; voucherClass: InventoryVoucherClass; voucherType: string; amountPaise: number }
  | { kind: "party" }
);

export function operationKeyFor(req: WriteRequest): OperationKey {
  return req.kind === "party" ? "create:party" : `create:${req.voucherClass}`;
}

const LEVEL_WORDS: Record<"confirm" | "approval", string> = {
  confirm: "your own authenticator code",
  approval: "an Admin's approval",
};

/**
 * May this entry post now, at level Direct? The local settings first (they can't be loosened),
 * then the permission policy. Confirm and Approval are refused until the Approval Centre (Phase 3).
 */
export function decideWrite(
  local: WritePolicy,
  req: WriteRequest,
  policy: AgentPolicy = seedPolicy(local),
): PolicyDecision {
  if (!local.writeEnabled) {
    return {
      allowed: false,
      level: "off",
      reason:
        "Writing to Tally is switched off on this TallyBridge agent (TALLY_WRITE_ENABLED). Nothing was posted.",
    };
  }
  if (!local.writeAllowedCompanies.includes(req.company)) {
    return {
      allowed: false,
      level: "off",
      reason: `TallyBridge isn't allowed to write to "${req.company}" (not in WRITE_ALLOWED_COMPANIES).`,
    };
  }
  if (!local.allowNonTestCompanies && !/TEST/i.test(req.company)) {
    return {
      allowed: false,
      level: "off",
      reason: `"${req.company}" isn't a TEST company. During development TallyBridge only writes to TEST companies.`,
    };
  }
  if (req.kind !== "party" && !policy.allowedVoucherTypes.includes(req.voucherType)) {
    return {
      allowed: false,
      level: "off",
      reason: `TallyBridge isn't allowed to create "${req.voucherType}" vouchers. The Super Admin can allow it in Permissions.`,
    };
  }
  const operation = operationKeyFor(req);
  const rule = effectiveRule(policy, operation, req.userId);
  const what = req.kind === "party" ? "Creating parties" : `Creating ${req.voucherClass} entries`;
  if (rule.level === "off") {
    return {
      allowed: false,
      level: "off",
      reason: `${what} through TallyBridge is switched off in Permissions.`,
    };
  }
  if (rule.level !== "direct") {
    return {
      allowed: false,
      level: rule.level,
      reason: `${what} needs ${LEVEL_WORDS[rule.level]}. Approvals arrive in a later version of TallyBridge; nothing was posted.`,
    };
  }
  if (req.kind !== "party" && rule.directCapPaise !== null && req.amountPaise > rule.directCapPaise) {
    return {
      allowed: false,
      level: "approval",
      reason: `${formatRupees(req.amountPaise)} is above the ${formatRupees(rule.directCapPaise)} limit for entries without approval. Approvals arrive in a later version; nothing was posted.`,
    };
  }
  return { allowed: true, level: "direct", operation };
}
