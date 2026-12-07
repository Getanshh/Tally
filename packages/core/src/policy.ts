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
import { LEVEL_FLOORS, OPERATION_KEYS, levelAllowed } from "@tally-bridge/protocol";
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
      LEVEL_FLOORS[k]
        ? { level: "approval", directCapPaise: null }
        : k === "create:party"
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
  for (const key of OPERATION_KEYS)
    if (!levelAllowed(key, draft.operations[key].level))
      problems.push(`${key} can't be set below Approval (safety rule 4).`);
  if (draft.secondApprovalThresholdPaise !== null && draft.admins.length < 1)
    problems.push(
      "Two approvers above the threshold need at least one Admin besides the Super Admin: add an Admin first.",
    );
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
  | {
      allowed: true;
      level: "direct" | "confirm" | "approval";
      operation: OperationKey;
      /** Approval: how many different approvers (two above the threshold, D20). */
      approvers: 0 | 1 | 2;
      /** Delete: only the Super Admin may approve (D22). */
      superAdminOnly: boolean;
      /** Why it needs more than Direct, in plain words. */
      reason: string | null;
    }
  | { allowed: false; level: "off"; reason: string };

/** A change to something already in Tally (Phase 3): fixed floors, rule 4. */
export type ChangeOperation = "alter:voucher" | "cancel:voucher" | "delete:voucher" | "alter:ledger";

export type WriteRequest = { company: string; userId?: string } & (
  | {
      kind: "accountingVoucher";
      voucherClass: AccountingVoucherClass;
      voucherType: string;
      amountPaise: number;
    }
  | { kind: "itemVoucher"; voucherClass: InventoryVoucherClass; voucherType: string; amountPaise: number }
  | { kind: "party" }
  | {
      kind: "change";
      operation: ChangeOperation;
      /** Vouchers: their type (must be allowed); null for ledgers. */
      voucherType: string | null;
      /** Amount of the voucher (before or after, whichever is larger); 0 for ledgers. */
      amountPaise: number;
    }
);

export function operationKeyFor(req: WriteRequest): OperationKey {
  if (req.kind === "party") return "create:party";
  if (req.kind === "change") return req.operation;
  return `create:${req.voucherClass}`;
}

const WHAT: Record<ChangeOperation, string> = {
  "alter:voucher": "Changing vouchers",
  "cancel:voucher": "Cancelling vouchers",
  "delete:voucher": "Deleting vouchers",
  "alter:ledger": "Changing ledgers",
};

/**
 * May this entry be written, and what does it need? The local settings first (they can't be
 * loosened), then the permission policy: Direct (after a preview), Confirm (the requester's own
 * code) or Approval (an Admin's or the Super Admin's code; two people above the threshold; only
 * the Super Admin for a delete). Above a Direct cap an entry needs approval.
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
  const voucherType = req.kind === "party" ? null : req.voucherType;
  if (voucherType !== null && !policy.allowedVoucherTypes.includes(voucherType)) {
    return {
      allowed: false,
      level: "off",
      reason: `TallyBridge isn't allowed to work with "${voucherType}" vouchers. The Super Admin can allow it in Permissions.`,
    };
  }
  const operation = operationKeyFor(req);
  let rule = effectiveRule(policy, operation, req.userId);
  // A stored rule below the floor (an old or edited policy) is treated as Approval, never looser.
  if (!levelAllowed(operation, rule.level)) rule = { level: "approval", directCapPaise: null };
  const what =
    req.kind === "party"
      ? "Creating parties"
      : req.kind === "change"
        ? WHAT[req.operation]
        : `Creating ${req.voucherClass} entries`;
  if (rule.level === "off") {
    return {
      allowed: false,
      level: "off",
      reason: `${what} through TallyBridge is switched off in Permissions.`,
    };
  }
  const amount = req.kind === "party" ? 0 : req.amountPaise;
  const superAdminOnly = operation === "delete:voucher";
  const approval = (reason: string): PolicyDecision => ({
    allowed: true,
    level: "approval",
    operation,
    approvers:
      !superAdminOnly &&
      policy.secondApprovalThresholdPaise !== null &&
      amount > policy.secondApprovalThresholdPaise
        ? 2
        : 1,
    superAdminOnly,
    reason,
  });
  if (rule.level === "approval")
    return approval(
      superAdminOnly
        ? `${what} needs the Super Admin's approval with their authenticator code.`
        : `${what} needs approval by an Admin or the Super Admin.`,
    );
  if (rule.level === "confirm")
    return {
      allowed: true,
      level: "confirm",
      operation,
      approvers: 0,
      superAdminOnly: false,
      reason: `${what} needs the requester's own authenticator code in the TallyBridge app.`,
    };
  if (rule.directCapPaise !== null && amount > rule.directCapPaise)
    return approval(
      `${formatRupees(amount)} is above the ${formatRupees(rule.directCapPaise)} limit for entries without approval, so an Admin must approve it.`,
    );
  return { allowed: true, level: "direct", operation, approvers: 0, superAdminOnly: false, reason: null };
}

/** Needs approval or confirmation before it is written. */
export const needsSignOff = (d: PolicyDecision): boolean => d.allowed && d.level !== "direct";
