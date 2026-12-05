/**
 * Agent ⇄ cloud protocol (see docs/ARCHITECTURE.md).
 *
 * The cloud can ask the agent for a SHORT, FIXED list of operations with typed parameters.
 * There is deliberately no way to send raw Tally XML: every object schema is strict, so unknown
 * fields (e.g. an `xml` field) are rejected, and the agent builds all XML itself.
 */
import { z } from "zod";
import { REPORTS } from "@tally-bridge/tally-client";

export const PROTOCOL_VERSION = 1;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD");
const companyName = z.string().min(1).max(200);
const id = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

/* --------------------------------------------------------------- read operations */

/** Collections the agent can export (names map to requestCatalog in the agent). */
export const EXPORT_COLLECTIONS = [
  "loadedCompanies",
  "companyDetails",
  "ledgers",
  "groups",
  "stockItems",
  "stockGroups",
  "units",
  "godowns",
  "voucherTypes",
  "voucherIndex",
  "vouchers",
] as const;

const reportNames = Object.values(REPORTS) as [string, ...string[]];

export const ExportParamsSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("collection"),
    name: z.enum(EXPORT_COLLECTIONS),
    company: companyName.optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    /** Letters, digits and "-" only: used inside a TDL filter by the agent. */
    marker: z
      .string()
      .regex(/^[A-Za-z0-9-]{1,30}$/)
      .optional(),
  }),
  z.strictObject({
    kind: z.literal("report"),
    report: z.enum(reportNames),
    company: companyName,
    from: isoDate.optional(),
    to: isoDate.optional(),
  }),
]);
export type ExportParams = z.infer<typeof ExportParamsSchema>;

/* ------------------------------------------------------------- authorisation */

/** Authorisation levels per operation (docs/PRODUCT.md §5). */
export const AUTH_LEVELS = ["off", "direct", "confirm", "approval"] as const;
export type AuthLevel = (typeof AUTH_LEVELS)[number];

const totp = z.string().regex(/^\d{6}$/, "authenticator codes are 6 digits");
const userId = z.string().regex(/^[A-Za-z0-9_-]{4,64}$/);

/** One person's authenticator code, entered in the TallyBridge app (never in Claude). */
export const CodeEntrySchema = z.strictObject({
  userId,
  code: totp,
  at: z.iso.datetime(),
});
export type CodeEntry = z.infer<typeof CodeEntrySchema>;

/**
 * How a write is authorised. The agent checks it against its own policy:
 * - direct:   no code; only if the policy allows this user/operation/amount (D19)
 * - confirm:  the requester's own code
 * - approval: one or two approvers' codes (never the requester's), D20
 */
export const AuthorisationSchema = z.discriminatedUnion("level", [
  z.strictObject({ level: z.literal("direct"), policyVersion: z.number().int().positive() }),
  z.strictObject({
    level: z.literal("confirm"),
    policyVersion: z.number().int().positive(),
    requester: CodeEntrySchema,
  }),
  z.strictObject({
    level: z.literal("approval"),
    policyVersion: z.number().int().positive(),
    approvals: z.array(CodeEntrySchema).min(1).max(2),
  }),
]);
export type Authorisation = z.infer<typeof AuthorisationSchema>;

/* -------------------------------------------------------------- write operation */

/** "delete" exists only at level "approval" by the Super Admin (D22); the agent checks the role. */
export const WRITE_ACTIONS = ["create", "alter", "cancel", "delete"] as const;
/** Actions on existing records: always need approval and the record's current ALTERID. */
export const SENSITIVE_ACTIONS = ["alter", "cancel", "delete"] as const;
const isSensitive = (a: string): boolean => (SENSITIVE_ACTIONS as readonly string[]).includes(a);
export const WRITE_TARGETS = ["voucher", "ledger", "stockItem"] as const;

export const ExecuteParamsSchema = z
  .strictObject({
    requestId: id,
    requestedBy: userId,
    action: z.enum(WRITE_ACTIONS),
    target: z.enum(WRITE_TARGETS),
    company: companyName,
    /** SHA-256 (hex) of the canonical proposal JSON; the agent recomputes and compares it. */
    proposalHash: z.string().regex(/^[0-9a-f]{64}$/),
    /** For approval-level requests (Phase 3). Direct posts use the `post` operation instead. */
    proposal: z.record(z.string(), z.unknown()),
    /** For direct writes: the preview the user confirmed in Claude (from `prepare`). */
    previewId: id.optional(),
    /** For alter/cancel/delete: Tally's ALTERID when the request was made; refused if it changed. */
    expectedAlterId: z.string().regex(/^\d+$/).optional(),
    authorisation: AuthorisationSchema,
  })
  .superRefine((p, ctx) => {
    if (isSensitive(p.action) && p.authorisation.level !== "approval") {
      ctx.addIssue({
        code: "custom",
        message: "alter, cancel and delete always need level 'approval' (D18, D22)",
      });
    }
    if (isSensitive(p.action) && p.expectedAlterId === undefined) {
      ctx.addIssue({ code: "custom", message: "alter, cancel and delete need expectedAlterId" });
    }
    if (p.authorisation.level === "direct" && p.previewId === undefined) {
      ctx.addIssue({ code: "custom", message: "direct writes must quote the previewId the user confirmed" });
    }
    if (p.authorisation.level === "approval") {
      const people = p.authorisation.approvals.map((a) => a.userId);
      if (people.includes(p.requestedBy))
        ctx.addIssue({ code: "custom", message: "nobody approves their own request" });
      if (new Set(people).size !== people.length)
        ctx.addIssue({ code: "custom", message: "two approvals must be two people" });
    }
    if (p.authorisation.level === "confirm" && p.authorisation.requester.userId !== p.requestedBy) {
      ctx.addIssue({ code: "custom", message: "confirm must be the requester's own code" });
    }
  });
export type ExecuteParams = z.infer<typeof ExecuteParamsSchema>;

/* -------------------------------------------------------------- proposals (Phase 2) */

/** Rupees as Claude gives them: "100000", "1,00,000.50" or a number. The agent converts to paise. */
export const RupeesInputSchema = z.union([z.string().trim().min(1).max(20), z.number().positive().max(1e11)]);

const ledgerName = z.string().trim().min(1).max(200);

/** How a party line is matched to bills (Tally bill-wise details). Default: On Account. */
export const BillRefSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("onAccount") }),
  z.strictObject({ type: z.literal("against"), name: z.string().trim().min(1).max(60) }),
  z.strictObject({ type: z.literal("new"), name: z.string().trim().min(1).max(60) }),
  z.strictObject({ type: z.literal("advance"), name: z.string().trim().min(1).max(60) }),
]);
export type BillRef = z.infer<typeof BillRefSchema>;

export const LedgerEntryInputSchema = z.strictObject({
  ledger: ledgerName,
  side: z.enum(["Dr", "Cr"]),
  amount: RupeesInputSchema,
  billRef: BillRefSchema.optional(),
});
export type LedgerEntryInput = z.infer<typeof LedgerEntryInputSchema>;

/** Voucher classes the agent can create in Phase 2, step 1 (ledger-only vouchers). */
export const ACCOUNTING_VOUCHER_CLASSES = ["receipt", "payment", "contra", "journal"] as const;
export type AccountingVoucherClass = (typeof ACCOUNTING_VOUCHER_CLASSES)[number];

export const AccountingVoucherProposalSchema = z.strictObject({
  kind: z.literal("accountingVoucher"),
  voucherClass: z.enum(ACCOUNTING_VOUCHER_CLASSES),
  /** Exact Tally voucher type name, e.g. "Receipt" or a company-specific variant. */
  voucherType: z.string().trim().min(1).max(100),
  date: isoDate,
  entries: z.array(LedgerEntryInputSchema).min(2).max(30),
  narration: z.string().max(500).optional(),
});
export type AccountingVoucherProposal = z.infer<typeof AccountingVoucherProposalSchema>;

export const GST_REGISTRATION_TYPES = ["Regular", "Composition", "Unregistered", "Consumer"] as const;

/** A new party ledger (D24). Created only through this explicit proposal. */
export const PartyProposalSchema = z.strictObject({
  kind: z.literal("party"),
  name: z.string().trim().min(2).max(100),
  /** Exact group, e.g. "Sundry Debtors" or a sub-group under it. */
  group: z.string().trim().min(1).max(100),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[0-9A-Z]{15}$/, "GSTIN has 15 letters and digits")
    .optional(),
  gstRegistrationType: z.enum(GST_REGISTRATION_TYPES).optional(),
  /** Indian state name; worked out from the GSTIN when that is given. */
  state: z.string().trim().min(2).max(60).optional(),
  address: z.array(z.string().trim().min(1).max(100)).max(4).optional(),
  pincode: z
    .string()
    .regex(/^\d{6}$/, "PIN code has 6 digits")
    .optional(),
});
export type PartyProposal = z.infer<typeof PartyProposalSchema>;

/** Voucher classes with items, Phase 2 step 2 (sales side). */
export const ITEM_VOUCHER_CLASSES = ["sales", "creditNote", "salesOrder"] as const;
export type ItemVoucherClass = (typeof ITEM_VOUCHER_CLASSES)[number];

export const QuantityInputSchema = z.union([
  z.string().trim().min(1).max(20),
  z.number().positive().max(1e9),
]);

export const ItemLineInputSchema = z.strictObject({
  /** Exact Tally stock item name. */
  item: z.string().trim().min(1).max(200),
  quantity: QuantityInputSchema,
  /** Must be the item's base unit if given. */
  unit: z.string().trim().min(1).max(30).optional(),
  /** Exact Tally godown name (D3: required on every line). */
  godown: z.string().trim().min(1).max(100),
  /** The rate Claude or the user mentioned: only compared with Tally's rate, never used (rule 2). */
  rate: RupeesInputSchema.optional(),
});
export type ItemLineInput = z.infer<typeof ItemLineInputSchema>;

export const ItemVoucherProposalSchema = z.strictObject({
  kind: z.literal("itemVoucher"),
  voucherClass: z.enum(ITEM_VOUCHER_CLASSES),
  voucherType: z.string().trim().min(1).max(100),
  date: isoDate,
  /** Exact party ledger (customer), or a cash ledger for a cash sale. */
  party: ledgerName,
  /** Exact sales ledger (under Sales Accounts). */
  salesLedger: ledgerName,
  items: z.array(ItemLineInputSchema).min(1).max(100),
  /** Exact GST ledgers; only needed when Tally has more than one for a tax head. */
  gstLedgers: z
    .strictObject({
      central: ledgerName.optional(),
      state: ledgerName.optional(),
      integrated: ledgerName.optional(),
    })
    .optional(),
  /** Exact round-off ledger: the total is then rounded to the nearest rupee. */
  roundOffLedger: ledgerName.optional(),
  /** Bill-wise reference for the party; default: a new reference named after our TB- reference. */
  billRef: BillRefSchema.optional(),
  narration: z.string().max(500).optional(),
});
export type ItemVoucherProposal = z.infer<typeof ItemVoucherProposalSchema>;

/** Voucher classes with items, Phase 2 step 4 (purchase side). */
export const PURCHASE_VOUCHER_CLASSES = ["purchaseOrder", "purchase", "debitNote"] as const;
export type PurchaseVoucherClass = (typeof PURCHASE_VOUCHER_CLASSES)[number];
export type InventoryVoucherClass = ItemVoucherClass | PurchaseVoucherClass;

/** A voucher already in Tally, by its number and date (as shown in Tally). */
export const VoucherRefSchema = z.strictObject({
  voucherNumber: z.string().trim().min(1).max(60),
  date: isoDate,
});
export type VoucherRef = z.infer<typeof VoucherRefSchema>;

export const PurchaseVoucherProposalSchema = z.strictObject({
  kind: z.literal("purchaseVoucher"),
  voucherClass: z.enum(PURCHASE_VOUCHER_CLASSES),
  voucherType: z.string().trim().min(1).max(100),
  date: isoDate,
  /** Exact supplier ledger (Sundry Creditors). */
  party: ledgerName,
  /** Exact purchase ledger (under Purchase Accounts). */
  purchaseLedger: ledgerName,
  items: z.array(ItemLineInputSchema).min(1).max(100),
  gstLedgers: z
    .strictObject({
      central: ledgerName.optional(),
      state: ledgerName.optional(),
      integrated: ledgerName.optional(),
    })
    .optional(),
  roundOffLedger: ledgerName.optional(),
  /** Purchase invoice: the purchase order it is against (required, D7). Rates come from the PO. */
  purchaseOrder: VoucherRefSchema.optional(),
  /** Purchase invoice: the supplier's own invoice number and date (required). */
  supplierInvoice: z.strictObject({ number: z.string().trim().min(1).max(50), date: isoDate }).optional(),
  /** Debit note: the purchase invoice the goods are returned against (required). Rates come from it. */
  purchaseInvoice: VoucherRefSchema.optional(),
  /** Bill-wise reference for the supplier; default: the supplier's invoice number. */
  billRef: BillRefSchema.optional(),
  narration: z.string().max(500).optional(),
});
export type PurchaseVoucherProposal = z.infer<typeof PurchaseVoucherProposalSchema>;

export const ProposalSchema = z.discriminatedUnion("kind", [
  AccountingVoucherProposalSchema,
  ItemVoucherProposalSchema,
  PurchaseVoucherProposalSchema,
  PartyProposalSchema,
]);
export type Proposal = z.infer<typeof ProposalSchema>;

/**
 * Validate a write and return the exact preview (voucher, numbers, required level). Nothing is
 * posted. The agent keeps the preview; the cloud keeps nothing (D26).
 */
export const PrepareParamsSchema = z.strictObject({
  requestId: id,
  requestedBy: userId,
  /** Defaults to the agent's configured company. */
  company: companyName.optional(),
  proposal: ProposalSchema,
});
export type PrepareParams = z.infer<typeof PrepareParamsSchema>;

/**
 * Post a preview the user confirmed (level Direct). The agent re-validates everything against
 * Tally, recomputes the preview and refuses if the hash differs.
 */
export const PostParamsSchema = z.strictObject({
  requestId: id,
  requestedBy: userId,
  previewId: id,
  previewHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type PostParams = z.infer<typeof PostParamsSchema>;

/** Approval Centre decision on a pending request. Approving needs the approver's code. */
export const DecideParamsSchema = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("approve"),
    requestId: id,
    requestHash: z.string().regex(/^[0-9a-f]{64}$/),
    approver: CodeEntrySchema,
  }),
  z.strictObject({
    decision: z.literal("reject"),
    requestId: id,
    rejectedBy: userId,
    reason: z.string().min(3).max(500),
  }),
]);
export type DecideParams = z.infer<typeof DecideParamsSchema>;

/* ------------------------------------------------------------ agent policy */

/**
 * What the policy governs, one key per kind of entry (Phase 2). Modify/cancel/delete and master
 * changes join in Phase 3 with their fixed floors (rule 4).
 */
export const OPERATION_KEYS = [
  "create:receipt",
  "create:payment",
  "create:contra",
  "create:journal",
  "create:sales",
  "create:creditNote",
  "create:salesOrder",
  "create:purchaseOrder",
  "create:purchase",
  "create:debitNote",
  "create:party",
] as const;
export type OperationKey = (typeof OPERATION_KEYS)[number];

const paise = z.number().int().nonnegative().max(1e13);

export const OperationRuleSchema = z.strictObject({
  level: z.enum(AUTH_LEVELS),
  /** For "direct": the largest entry (paise) that may post without approval; null = no cap. */
  directCapPaise: paise.nullable(),
});
export type OperationRule = z.infer<typeof OperationRuleSchema>;

const rulesShape = Object.fromEntries(OPERATION_KEYS.map((k) => [k, OperationRuleSchema])) as Record<
  OperationKey,
  typeof OperationRuleSchema
>;
const overrideShape = Object.fromEntries(
  OPERATION_KEYS.map((k) => [k, OperationRuleSchema.optional()]),
) as Record<OperationKey, z.ZodOptional<typeof OperationRuleSchema>>;

/**
 * The permission policy. It lives in the agent and changes only through `policy.apply` with the
 * Super Admin's authenticator code (safety rule 1). The agent's local settings on the Tally
 * computer (write switch, allowed companies, TEST guard) still apply on top and can't be loosened
 * from here.
 */
export const AgentPolicySchema = z.strictObject({
  version: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
  /** userId of whoever applied it, or "local" for the first version made from the agent's settings. */
  updatedBy: z.string().max(64),
  /** null until the first device is paired from the Tally computer. */
  superAdmin: userId.nullable(),
  admins: z.array(userId).max(50),
  /** Exact Tally voucher type names entries may be created in. */
  allowedVoucherTypes: z.array(z.string().trim().min(1).max(200)).max(200),
  operations: z.strictObject(rulesShape),
  /** Per-person rules; only ever stricter than `operations`. */
  users: z.record(userId, z.strictObject(overrideShape)).default({}),
  /** Above this amount an approval needs two approvers (D20, Phase 3). null = never. */
  secondApprovalThresholdPaise: paise.nullable(),
});
export type AgentPolicy = z.infer<typeof AgentPolicySchema>;

/** What the Super Admin edits; the agent fills in version, time and author. */
export const PolicyDraftSchema = AgentPolicySchema.omit({ version: true, updatedAt: true, updatedBy: true });
export type PolicyDraft = z.infer<typeof PolicyDraftSchema>;

/* ------------------------------------------------- devices and the secure channel */

const b64url = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);
/** A raw P-256 public key, base64url (65 bytes). */
export const PublicKeySchema = b64url(87, 87);

/** An end-to-end encrypted message (packages/crypto). The cloud can't read or change it. */
export const EnvelopeSchema = z.strictObject({
  v: z.literal(1),
  salt: b64url(22, 22),
  iv: b64url(16, 16),
  ct: b64url(22, 400_000),
});

/**
 * Pair an app installation with the agent. The pairing code itself never leaves the device or the
 * Tally computer: the app proves it knows the code with `mac` (HMAC over both public keys).
 */
export const PairParamsSchema = z.strictObject({
  devicePublicKey: PublicKeySchema,
  /** The agent key the app was given by the cloud; the agent checks it's really its own. */
  agentPublicKey: PublicKeySchema,
  deviceName: z.string().trim().min(1).max(80),
  mac: b64url(43, 43),
});
export type PairParams = z.infer<typeof PairParamsSchema>;

export const SecureParamsSchema = z.strictObject({
  deviceId: id,
  envelope: EnvelopeSchema,
});
export type SecureParams = z.infer<typeof SecureParamsSchema>;

const ownCode = { code: totp };

/**
 * Calls an app may make inside the encrypted channel. Codes go only here, never through Claude
 * (rule 12); each is checked by the agent against secrets only it holds.
 */
export const SecureCallSchema = z.discriminatedUnion("call", [
  z.strictObject({ call: z.literal("whoami") }),
  z.strictObject({ call: z.literal("authenticator.begin") }),
  z.strictObject({ call: z.literal("authenticator.confirm"), ...ownCode }),
  /** Forgotten phone: a one-time backup code clears your own authenticator so you can set it up again. */
  z.strictObject({
    call: z.literal("authenticator.recover"),
    backupCode: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9 -]{8,20}$/),
  }),
  /** Super Admin only: clear someone else's authenticator. */
  z.strictObject({ call: z.literal("authenticator.reset"), userId, ...ownCode }),
  z.strictObject({ call: z.literal("policy.get") }),
  z.strictObject({
    call: z.literal("policy.apply"),
    /** The version the edit started from; a newer policy in between → refused. */
    baseVersion: z.number().int().positive(),
    policy: PolicyDraftSchema,
    ...ownCode,
  }),
  z.strictObject({ call: z.literal("devices.list") }),
  /** Super Admin only: a one-time pairing code for this person's new phone or computer. */
  z.strictObject({ call: z.literal("devices.invite"), userId, ...ownCode }),
  z.strictObject({ call: z.literal("devices.revoke"), deviceId: id }),
]);
export type SecureCall = z.infer<typeof SecureCallSchema>;
export type SecureCallName = SecureCall["call"];

/** Inside the envelope, app → agent. `nonce` and `at` stop a recorded request being replayed. */
export const SecureRequestSchema = z.strictObject({
  nonce: id,
  at: z.iso.datetime(),
  body: SecureCallSchema,
});
export type SecureRequest = z.infer<typeof SecureRequestSchema>;

/** Inside the envelope, agent → app. Echoes the nonce so an old answer can't be passed off as new. */
export const SecureResponseSchema = z.strictObject({
  nonce: id,
  ok: z.boolean(),
  data: z.unknown().optional(),
  error: z
    .strictObject({
      code: z.enum([
        "BAD_REQUEST",
        "NOT_ALLOWED",
        "CODE_INVALID",
        "LOCKED",
        "STALE",
        "NOT_FOUND",
        "INTERNAL",
      ]),
      message: z.string().max(1000),
    })
    .optional(),
});
export type SecureResponse = z.infer<typeof SecureResponseSchema>;

/* ------------------------------------------------------------- read queries */

const searchText = z.string().trim().min(1).max(100);

/**
 * Read-only questions the agent answers from Tally (Phase 1 tools). The agent parses and
 * summarises; the cloud only forwards. `company` defaults to the agent's configured company.
 */
export const ReadQuerySchema = z.discriminatedUnion("query", [
  z.strictObject({ query: z.literal("status") }),
  z.strictObject({
    query: z.literal("searchLedgers"),
    company: companyName.optional(),
    text: searchText,
    group: z.string().max(100).optional(),
    limit: z.number().int().min(1).max(50).default(10),
  }),
  z.strictObject({
    query: z.literal("ledgerBalance"),
    company: companyName.optional(),
    ledger: z.string().min(1).max(200),
  }),
  z.strictObject({
    query: z.literal("searchStockItems"),
    company: companyName.optional(),
    text: searchText,
    limit: z.number().int().min(1).max(50).default(10),
  }),
  z.strictObject({
    query: z.literal("listVouchers"),
    company: companyName.optional(),
    from: isoDate,
    to: isoDate,
    voucherType: z.string().max(100).optional(),
    party: z.string().max(200).optional(),
    limit: z.number().int().min(1).max(200).default(50),
  }),
  z.strictObject({ query: z.literal("voucherTypes"), company: companyName.optional() }),
  z.strictObject({ query: z.literal("godowns"), company: companyName.optional() }),
  z.strictObject({ query: z.literal("entryStatus"), previewId: id }),
  /** Purchase orders in a range (light list), optionally for one supplier. */
  z.strictObject({
    query: z.literal("purchaseOrders"),
    company: companyName.optional(),
    from: isoDate,
    to: isoDate,
    party: z.string().max(200).optional(),
    limit: z.number().int().min(1).max(200).default(50),
  }),
  /** One purchase order with what is still pending on each line. */
  z.strictObject({
    query: z.literal("purchaseOrder"),
    company: companyName.optional(),
    voucherNumber: z.string().trim().min(1).max(60),
    date: isoDate,
  }),
  z.strictObject({
    query: z.literal("getVoucher"),
    company: companyName.optional(),
    date: isoDate,
    voucherType: z.string().min(1).max(100),
    voucherNumber: z.string().min(1).max(60),
  }),
]);
export type ReadQuery = z.infer<typeof ReadQuerySchema>;
export type ReadQueryInput = z.input<typeof ReadQuerySchema>;

/** The agent's own activity history, for the desktop/mobile apps. */
export const HistoryParamsSchema = z.strictObject({
  limit: z.number().int().min(1).max(200).default(50),
  beforeSeq: z.number().int().positive().optional(),
  /** Only this user's entries (Users and Viewers see their own history). */
  userId: userId.optional(),
});
export type HistoryParams = z.infer<typeof HistoryParamsSchema>;

/* ------------------------------------------------------------------- messages */

export const OperationSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("health") }),
  z.strictObject({ op: z.literal("export"), params: ExportParamsSchema }),
  z.strictObject({ op: z.literal("read"), params: ReadQuerySchema }),
  z.strictObject({ op: z.literal("history"), params: HistoryParamsSchema }),
  z.strictObject({ op: z.literal("prepare"), params: PrepareParamsSchema }),
  z.strictObject({ op: z.literal("post"), params: PostParamsSchema }),
  z.strictObject({ op: z.literal("execute"), params: ExecuteParamsSchema }),
  z.strictObject({ op: z.literal("decide"), params: DecideParamsSchema }),
  z.strictObject({ op: z.literal("pair"), params: PairParamsSchema }),
  z.strictObject({ op: z.literal("secure"), params: SecureParamsSchema }),
]);
export type Operation = z.infer<typeof OperationSchema>;
export const OPERATION_NAMES = [
  "health",
  "export",
  "read",
  "history",
  "prepare",
  "post",
  "execute",
  "decide",
  "pair",
  "secure",
] as const;

/** Who caused a request: recorded in the agent's history. */
export const ActorSchema = z.strictObject({
  userId,
  via: z.enum(["claude", "app", "system"]),
  /** Claude's tool name or the app screen, for the history. */
  source: z.string().max(80).optional(),
  /** Claude's one-line summary of what the user asked, when Claude gives one. */
  summary: z.string().max(300).optional(),
});
export type Actor = z.infer<typeof ActorSchema>;

/** cloud → agent */
export const RequestSchema = z.strictObject({
  type: z.literal("request"),
  id,
  sentAt: z.iso.datetime(),
  actor: ActorSchema.optional(),
  operation: OperationSchema,
});
export type Request = z.infer<typeof RequestSchema>;

export const ErrorSchema = z.strictObject({
  code: z.enum([
    "TALLY_UNREACHABLE",
    "TALLY_TIMEOUT",
    "TALLY_ERROR",
    "BAD_REQUEST",
    "NOT_ALLOWED",
    "APPROVAL_INVALID",
    "POLICY_DENIED",
    "RECORD_CHANGED",
    "DUPLICATE",
    "VALIDATION_FAILED",
    /** Posted, but the read-back differs: a person must check it in Tally (rule 7). */
    "FAILED_VERIFY",
    /** Tally didn't answer: the entry may or may not be in Tally; checked by reference on retry. */
    "OUTCOME_UNKNOWN",
    "LOW_MEMORY",
    "INTERNAL",
  ]),
  message: z.string(),
});

/** agent → cloud */
export const ResponseSchema = z.strictObject({
  type: z.literal("response"),
  id,
  ok: z.boolean(),
  durationMs: z.number().int().nonnegative(),
  data: z.unknown().optional(),
  error: ErrorSchema.optional(),
});
export type Response = z.infer<typeof ResponseSchema>;

/** agent → cloud, first message after connecting */
export const HelloSchema = z.strictObject({
  type: z.literal("hello"),
  protocolVersion: z.literal(PROTOCOL_VERSION),
  agentId: id,
  /** The business this agent belongs to (also bound to its token on the cloud side). */
  businessId: id,
  agentVersion: z.string().max(40),
  /** Version of the permission policy the agent is enforcing. */
  policyVersion: z.number().int().nonnegative(),
  /** The agent's end-to-end encryption key; apps pin it at pairing. */
  agentPublicKey: PublicKeySchema,
  /** True until the first app is paired from the Tally computer. */
  pairingOpen: z.boolean(),
  tallyReachable: z.boolean(),
  companies: z.array(z.string()).max(50),
});
export type Hello = z.infer<typeof HelloSchema>;

/** agent → cloud, unsolicited */
export const EventSchema = z.strictObject({
  type: z.literal("event"),
  event: z.enum([
    "tallyOnline",
    "tallyOffline",
    "executeStarted",
    "executeFinished",
    "policyApplied",
    "devicePaired",
    "deviceRevoked",
    "lowMemory",
  ]),
  at: z.iso.datetime(),
  detail: z.string().max(500).optional(),
});
export type Event = z.infer<typeof EventSchema>;

export const PingSchema = z.strictObject({ type: z.literal("ping"), at: z.iso.datetime() });

export const AgentToCloudSchema = z.discriminatedUnion("type", [
  HelloSchema,
  ResponseSchema,
  EventSchema,
  PingSchema,
]);
/** cloud → agent, after a valid hello: the agent is accepted. */
export const WelcomeSchema = z.strictObject({
  type: z.literal("welcome"),
  companyName: z.string().max(200),
  serverTime: z.iso.datetime(),
});

export const CloudToAgentSchema = z.discriminatedUnion("type", [RequestSchema, PingSchema, WelcomeSchema]);
export type AgentToCloud = z.infer<typeof AgentToCloudSchema>;
export type CloudToAgent = z.infer<typeof CloudToAgentSchema>;

/** Parse an incoming frame on the agent side. Never throws; invalid frames are reported. */
export function parseCloudToAgent(
  raw: string,
): { ok: true; message: CloudToAgent } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: "not JSON" };
  }
  const r = CloudToAgentSchema.safeParse(json);
  return r.success ? { ok: true, message: r.data } : { ok: false, error: z.prettifyError(r.error) };
}
