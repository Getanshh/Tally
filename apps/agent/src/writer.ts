/**
 * Writes to Tally: ledger vouchers (receipt, payment, contra, journal), vouchers with items (sales
 * invoice, credit note, sales order; purchase order, purchase invoice against a PO, debit note),
 * new parties, and (Phase 3) changes to what is already there: alter, cancel or delete a voucher,
 * change a party's GST details. prepare → the user confirms the preview in Claude → post (Direct),
 * or → the Approval Centre (Confirm / Approval), where it is posted once signed off with codes.
 *
 * Everything is decided HERE, on the Tally computer (safety rule 1): masters are matched exactly
 * (rule 3), amounts are our own (rule 2), the local write policy applies (rule 5), every entry
 * carries a unique reference checked before posting (rule 6), and every post is read back and
 * compared (rule 7).
 */
import { createHash, randomBytes } from "node:crypto";
import {
  checkAccountingVoucher,
  checkItemVoucher,
  checkLedgerChange,
  checkVoucherChange,
  type ChangeOperation,
  type LedgerChange,
  type LedgerImage,
  type VoucherChange,
  type VoucherImage,
  checkNewParty,
  checkPurchaseVoucher,
  decideWrite,
  formatPercent,
  formatQuantity,
  formatRate,
  formatRupees,
  issuesText,
  itemVoucherSentence,
  roleOf,
  type PolicyDecision,
  type AccountingVoucher,
  type ItemVoucher,
  type Checked,
  type Issue,
  type NewParty,
  seedPolicy,
  type WritePolicy,
} from "@tally-bridge/core";
import {
  type Poster,
  compareItemVoucher,
  compareLedgerChange,
  compareParty,
  compareVoucher,
  compareVoucherChange,
  itemVoucherImportXml,
  ledgerChangeXml,
  partyImportXml,
  voucherChangeXml,
  voucherImportXml,
  type Mismatch,
} from "@tally-bridge/poster";
import type { AgentPolicy, PostParams, PrepareParams, Proposal } from "@tally-bridge/protocol";
import {
  TallyTimeoutError,
  TallyUnreachableError,
  type ImportResult,
  type LedgerRecord,
  type VoucherRecord,
} from "@tally-bridge/tally-client";
import type { ApprovalRow, EntryRow, EntryStore } from "./entries";
import type { TallyService } from "./tally-service";

export type WriteErrorCode =
  | "BAD_REQUEST"
  | "NOT_ALLOWED"
  | "POLICY_DENIED"
  | "RECORD_CHANGED"
  | "TALLY_ERROR"
  | "TALLY_TIMEOUT"
  | "FAILED_VERIFY"
  | "OUTCOME_UNKNOWN";

export type WriteOutcome =
  | { ok: true; data: Record<string, unknown>; detail: Record<string, unknown> }
  | { ok: false; code: WriteErrorCode; message: string; detail: Record<string, unknown> };

type Normalized = AccountingVoucher | ItemVoucher | NewParty | VoucherChange | LedgerChange;
type NewEntry = AccountingVoucher | ItemVoucher;
const isChange = (n: Normalized): n is VoucherChange | LedgerChange =>
  n.kind === "voucherChange" || n.kind === "ledgerChange";
/** Amount used for caps and the two-approver threshold; null for ledgers. */
const amountOf = (n: Normalized): number | null =>
  n.kind === "party" || n.kind === "ledgerChange"
    ? null
    : n.kind === "voucherChange"
      ? n.amountPaise
      : n.totalPaise;

/** The before image of a voucher: only what Tally holds, in a stable shape (it is hashed). */
export function voucherImage(v: VoucherRecord): VoucherImage {
  return {
    guid: v.guid,
    alterId: v.alterId,
    voucherType: v.voucherType,
    voucherNumber: v.voucherNumber,
    date: v.date ?? "",
    party: v.party ?? null,
    reference: v.reference ?? null,
    narration: v.narration ?? null,
    cancelled: v.cancelled,
    optional: v.optional,
    totalPaise: v.totalPaise,
    ledgerLines: v.ledgerLines.map((l) => ({
      ledger: l.ledger,
      amountPaise: l.amountPaise,
      isPartyLedger: l.isPartyLedger,
    })),
    itemLines: v.itemLines.map((l) => ({
      item: l.item,
      quantity: l.quantity,
      rate: l.rate,
      amountPaise: l.amountPaise,
      godown: l.godown,
      ledger: l.ledger,
      discount: l.discount,
      orderNo: l.orderNo,
    })),
  };
}

const ledgerImage = (l: LedgerRecord): LedgerImage => ({
  name: l.name,
  guid: l.guid,
  alterId: l.alterId,
  group: l.group,
  gstin: l.gstin,
  state: l.state,
  registrationType: l.gstRegistrationType,
});

const ACTION_WORDS = {
  alter: { what: "Change a voucher", verb: "change", done: "was changed in Tally and checked line by line" },
  cancel: { what: "Cancel a voucher", verb: "cancel", done: "is cancelled in Tally (checked)" },
  delete: {
    what: "Delete a voucher",
    verb: "delete",
    done: "was deleted from Tally (checked). The full voucher is kept in TallyBridge's history",
  },
} as const;

function imagePreview(v: VoucherImage) {
  return {
    party: v.party,
    total: formatRupees(v.totalPaise),
    lines: v.ledgerLines.map((l) => ({
      ledger: l.ledger,
      side: l.amountPaise < 0 ? "Dr" : "Cr",
      amount: formatRupees(Math.abs(l.amountPaise)),
    })),
    ...(v.itemLines.length
      ? {
          items: v.itemLines.map((l) => ({
            item: l.item,
            quantity: l.quantity,
            rate: l.rate,
            amount: formatRupees(Math.abs(l.amountPaise)),
          })),
        }
      : {}),
    reference: v.reference,
    narration: v.narration,
    ...(v.cancelled ? { cancelled: true } : {}),
  };
}

const PREVIEW_MINUTES = 15;
/** A request waiting in the Approval Centre lapses after this long. */
export const APPROVAL_HOURS = 72;
/** Raw XML kept in the history is capped so one entry can't bloat it. */
const MAX_RAW = 20_000;

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** "TB-" + 10 characters: unique per proposal, written into the voucher's Reference (D8). */
export function newReference(): string {
  const bytes = randomBytes(10);
  return `TB-${Array.from(bytes, (b) => CROCKFORD[b % 32]).join("")}`;
}
const newPreviewId = (): string =>
  `pv_${randomBytes(12)
    .toString("base64url")
    .replace(/[^A-Za-z0-9]/g, "x")}`;

/** Stable JSON (sorted keys) for hashing. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}
export const entryHash = (normalized: Normalized, reference: string): string =>
  createHash("sha256").update(canonical({ normalized, reference })).digest("hex");

const today = (): string => new Date().toLocaleDateString("en-CA");
const clip = (s: string): string => (s.length > MAX_RAW ? `${s.slice(0, MAX_RAW)}…[cut]` : s);

const CLASS_NAMES = {
  receipt: "Receipt",
  payment: "Payment",
  contra: "Contra",
  journal: "Journal",
  sales: "Sales invoice",
  creditNote: "Credit note (sales return)",
  salesOrder: "Sales order",
  purchaseOrder: "Purchase order",
  purchase: "Purchase invoice",
  debitNote: "Debit note (purchase return)",
} as const;

const HEAD_LABEL = { central: "CGST", state: "SGST", integrated: "IGST" } as const;

const billText = (b: NonNullable<ItemVoucher["billRef"]>): string =>
  b.type === "onAccount"
    ? "On Account"
    : `${{ against: "Against", new: "New Ref", advance: "Advance" }[b.type]} ${b.name}`;

/** What Claude shows the user before they say yes. */
function previewOf(n: Normalized, reference: string): Record<string, unknown> {
  if (n.kind === "voucherChange") {
    return {
      what: ACTION_WORDS[n.action].what,
      voucher: `${n.voucherType} no. ${n.voucherNumber} of ${n.date}`,
      reason: n.reason,
      nowInTally: imagePreview(n.before),
      ...(n.replacement ? { correctedTo: previewOf(n.replacement, reference) } : {}),
      reference,
    };
  }
  if (n.kind === "ledgerChange") {
    return {
      what: "Change a party's GST details",
      party: n.ledger,
      from: n.effectiveFrom,
      now: { gstin: n.before.gstin, gstRegistrationType: n.before.registrationType, state: n.before.state },
      after: { gstin: n.after.gstin, gstRegistrationType: n.after.registrationType, state: n.after.state },
      reason: n.reason,
    };
  }
  if (n.kind === "party") {
    return {
      what: "New party ledger",
      name: n.name,
      group: n.group,
      gstin: n.gstin,
      gstRegistrationType: n.registrationType,
      state: n.state,
      address: n.address,
      pincode: n.pincode,
      billWise: true,
    };
  }
  if (n.kind === "itemVoucher") {
    const half = (e2: number) => formatPercent(e2 / 2);
    return {
      what: CLASS_NAMES[n.voucherClass],
      voucherType: n.voucherType,
      date: n.date,
      party: n.party,
      ...(n.partyGstin ? { partyGstin: n.partyGstin } : {}),
      ...(n.companyGstin ? { companyGstin: n.companyGstin } : {}),
      placeOfSupply: n.partyState,
      gst: n.interState ? `IGST (${n.partyState} ≠ ${n.companyState})` : `CGST + SGST (${n.companyState})`,
      [n.voucherClass === "sales" || n.voucherClass === "creditNote" || n.voucherClass === "salesOrder"
        ? "salesLedger"
        : "purchaseLedger"]: n.itemLedger,
      ...(n.supplierInvoice
        ? { supplierInvoice: `${n.supplierInvoice.number} of ${n.supplierInvoice.date}` }
        : {}),
      ...(n.order ? { againstPurchaseOrder: `${n.order.voucherNumber} of ${n.order.date}` } : {}),
      ...(n.againstInvoice
        ? { againstPurchaseInvoice: `${n.againstInvoice.voucherNumber} of ${n.againstInvoice.date}` }
        : {}),
      items: n.items.map((l) => ({
        item: l.item,
        quantity: `${formatQuantity(l.qtyE4)} ${l.unit}`,
        rate: formatRate(l.rateE4),
        ...(l.discountE2 ? { discount: formatPercent(l.discountE2) } : {}),
        amount: formatRupees(l.amountPaise),
        godown: l.godown,
        hsn: l.hsn ?? "not set",
        gstRate: n.interState ? formatPercent(l.gstRateE2) : `${half(l.gstRateE2)} + ${half(l.gstRateE2)}`,
        rateFrom: l.rateSource,
      })),
      taxable: formatRupees(n.taxablePaise),
      hsnSummary: n.hsnSummary.map((r) => ({
        hsn: r.hsn ?? "not set",
        gstRate: formatPercent(r.gstRateE2),
        taxable: formatRupees(r.taxablePaise),
        ...(n.interState
          ? { igst: formatRupees(r.integratedPaise) }
          : { cgst: formatRupees(r.centralPaise), sgst: formatRupees(r.statePaise) }),
      })),
      taxes: n.taxes.map((t) => ({
        ledger: t.ledger,
        tax: HEAD_LABEL[t.head],
        amount: formatRupees(t.amountPaise),
      })),
      ...(n.roundOff
        ? { roundOff: { ledger: n.roundOff.ledger, amount: formatRupees(n.roundOff.amountPaise) } }
        : {}),
      total: formatRupees(n.totalPaise),
      ...(n.billRef ? { bill: billText(n.billRef) } : {}),
      narration: n.narration,
      reference,
    };
  }
  return {
    what: CLASS_NAMES[n.voucherClass],
    voucherType: n.voucherType,
    date: n.date,
    party: n.partyLedger,
    lines: n.lines.map((l) => ({
      ledger: l.ledger,
      side: l.side,
      amount: formatRupees(l.amountPaise),
      ...(l.billRef
        ? { bill: l.billRef.type === "onAccount" ? "On Account" : `${l.billRef.type} ${l.billRef.name}` }
        : {}),
    })),
    total: formatRupees(n.totalPaise),
    narration: n.narration,
    reference,
  };
}

function sentence(n: Normalized): string {
  if (n.kind === "voucherChange")
    return `${ACTION_WORDS[n.action].verb} ${n.voucherType} no. ${n.voucherNumber} of ${n.date} (${formatRupees(
      n.before.totalPaise,
    )}${n.before.party ? ` — ${n.before.party}` : ""})${n.replacement ? ` to: ${sentence(n.replacement)}` : ""}; reason: ${n.reason}`;
  if (n.kind === "ledgerChange") {
    const diff = (["gstin", "registrationType", "state"] as const)
      .filter((k) => (n.before[k] ?? null) !== (n.after[k] ?? null))
      .map(
        (k) =>
          `${k === "registrationType" ? "GST registration" : k === "gstin" ? "GSTIN" : "state"} ${n.before[k] ?? "(none)"} → ${n.after[k] ?? "(none)"}`,
      )
      .join(", ");
    return `change the GST details of "${n.ledger}" from ${n.effectiveFrom}: ${diff}; reason: ${n.reason}`;
  }
  if (n.kind === "itemVoucher") return itemVoucherSentence(n);
  if (n.kind === "party")
    return `new party "${n.name}" under ${n.group} (${n.state}${n.gstin ? `, GSTIN ${n.gstin}` : ""})`;
  return `${CLASS_NAMES[n.voucherClass]} (${n.voucherType}) on ${n.date} for ${formatRupees(n.totalPaise)}${
    n.partyLedger ? ` — ${n.partyLedger}` : ""
  }`;
}

export class Writer {
  constructor(
    private readonly tally: TallyService,
    private readonly entries: EntryStore,
    private readonly local: WritePolicy,
    private readonly poster: Poster,
    /** The permission policy in force (changed only with the Super Admin's code). */
    private readonly policy: () => AgentPolicy = () => seedPolicy(local),
    /** Tells the apps (through the cloud) who should look at the Approval Centre. Never Tally data. */
    private readonly notify: (event: "approvalPending" | "approvalDecided", userIds: string[]) => void = () =>
      undefined,
  ) {}

  /** What may be written, for status screens (no secrets in it). */
  get policySummary() {
    const p = this.policy();
    return {
      writeEnabled: this.local.writeEnabled,
      writeAllowedCompanies: this.local.writeAllowedCompanies,
      policyVersion: p.version,
      allowedVoucherTypes: p.allowedVoucherTypes,
      operations: Object.fromEntries(
        Object.entries(p.operations).map(([k, r]) => [
          k,
          r.level === "direct" && r.directCapPaise !== null
            ? `direct up to ${formatRupees(r.directCapPaise)}`
            : r.level,
        ]),
      ),
    };
  }

  /** Check a proposal against Tally's masters (`fresh`: re-read everything first). */
  private async check(
    p: Proposal,
    company: string,
    reference: string,
    fresh: boolean,
    /** GUID of the voucher a replacement is for (it doesn't count against itself). */
    replacing: string | null = null,
  ): Promise<Checked<Normalized>> {
    const m = await this.tally.masters(company, { fresh });
    const opts = { educational: this.tally.educational, today: today() };
    switch (p.kind) {
      case "cancelVoucher":
      case "deleteVoucher":
      case "alterVoucher": {
        // The voucher as it is in Tally right now: its ALTERID and lines are part of the request.
        const day = (await this.tally.vouchersOfDay(company, p.voucher.date)).map(voucherImage);
        let replacement: Checked<NewEntry> | null = null;
        if (p.kind === "alterVoucher") {
          const target = day.filter(
            (v) => v.voucherType === p.voucher.voucherType && v.voucherNumber === p.voucher.voucherNumber,
          );
          const r = await this.check(p.replacement, company, reference, fresh, target[0]?.guid ?? null);
          replacement = r as Checked<NewEntry>;
        }
        return checkVoucherChange(p, day, m, replacement);
      }
      case "alterLedger": {
        const l = await this.tally.ledgerFresh(company, p.ledger);
        return checkLedgerChange(p, m, l ? ledgerImage(l) : null, opts);
      }
      case "party":
        return checkNewParty(p, m);
      case "accountingVoucher":
        return checkAccountingVoucher(p, m, opts);
      case "itemVoucher": {
        // Rates live in the item details, so those are always read fresh from Tally.
        const im = await this.tally.itemMasters(
          company,
          p.items.map((i) => i.item),
          { fresh: false },
        );
        return checkItemVoucher(p, m, im, { ...opts, reference });
      }
      case "purchaseVoucher": {
        const im = await this.tally.itemMasters(
          company,
          p.items.map((i) => i.item),
          { fresh: false },
        );
        // The PO, its invoiced quantities and the original purchase are always read now.
        const { links, warnings } = await this.tally.purchaseLinks(company, p, m, opts.today, replacing);
        const r = checkPurchaseVoucher(p, m, im, links, { ...opts, reference });
        return { ...r, warnings: [...warnings, ...r.warnings] };
      }
    }
  }

  private decide(n: Normalized, userId: string): PolicyDecision {
    const policy = this.policy();
    if (n.kind === "party")
      return decideWrite(this.local, { kind: "party", company: n.company, userId }, policy);
    if (n.kind === "voucherChange" || n.kind === "ledgerChange")
      return decideWrite(
        this.local,
        {
          kind: "change",
          operation: (n.kind === "ledgerChange" ? "alter:ledger" : `${n.action}:voucher`) as ChangeOperation,
          company: n.company,
          voucherType: n.kind === "voucherChange" ? n.voucherType : null,
          amountPaise: n.kind === "voucherChange" ? n.amountPaise : 0,
          userId,
        },
        policy,
      );
    return n.kind === "itemVoucher"
      ? decideWrite(
          this.local,
          {
            kind: n.kind,
            voucherClass: n.voucherClass,
            company: n.company,
            voucherType: n.voucherType,
            amountPaise: n.totalPaise,
            userId,
          },
          policy,
        )
      : decideWrite(
          this.local,
          {
            kind: n.kind,
            voucherClass: n.voucherClass,
            company: n.company,
            voucherType: n.voucherType,
            amountPaise: n.totalPaise,
            userId,
          },
          policy,
        );
  }

  /* --------------------------------------------------------------- prepare */

  async prepare(params: PrepareParams): Promise<WriteOutcome> {
    const company = await this.tally.company(params.company);
    const reference = newReference();
    const checked = await this.check(params.proposal, company, reference, false);
    const base = { kind: params.proposal.kind, company };
    if (!checked.ok) {
      return {
        ok: true,
        data: {
          status: "invalid",
          company,
          issues: checked.issues,
          warnings: checked.warnings,
          summary: `Not ready: ${issuesText(checked.issues)} Nothing was posted.`,
        },
        detail: { ...base, outcome: "INVALID", issues: checked.issues },
      };
    }
    const n = checked.value;
    const decision = this.decide(n, params.requestedBy);
    if (!decision.allowed) {
      return {
        ok: true,
        data: {
          status: "blocked",
          level: decision.level,
          company,
          preview: previewOf(n, reference),
          reason: decision.reason,
          summary: `Checked, but it can't be posted: ${decision.reason}`,
        },
        detail: { ...base, outcome: "BLOCKED", level: decision.level, reason: decision.reason },
      };
    }
    // Parties have no Reference field in Tally: the reference still identifies the preview here.
    const ref = reference;
    const hash = entryHash(n, ref);
    const previewId = newPreviewId();
    const expiresAt = new Date(Date.now() + PREVIEW_MINUTES * 60_000).toISOString();
    this.entries.create({
      previewId,
      userId: params.requestedBy,
      company,
      kind: n.kind,
      proposal: params.proposal,
      normalized: n,
      hash,
      reference: ref,
      amountPaise: amountOf(n),
      expiresAt,
    });
    const signOff = decision.level !== "direct";
    return {
      ok: true,
      data: {
        status: "ready",
        level: decision.level,
        ...(signOff ? { needs: decision.reason } : {}),
        previewId,
        previewHash: hash,
        expiresAt,
        company,
        preview: previewOf(n, ref),
        warnings: checked.warnings,
        summary: signOff
          ? `Preview only — nothing is in Tally yet: ${sentence(n)}. ${decision.reason} Show this to the user exactly; if they say yes, post_entry sends it to the TallyBridge Approval Centre, and it is posted only after ${decision.level === "confirm" ? "they confirm it there with their own code" : "it is approved there"}. The preview expires in ${PREVIEW_MINUTES} minutes.`
          : `Preview only — nothing is in Tally yet: ${sentence(n)}. Show this to the user exactly and post it only if they say yes. The preview expires in ${PREVIEW_MINUTES} minutes.`,
      },
      detail: {
        ...base,
        outcome: "PREVIEWED",
        previewId,
        reference: ref,
        hash,
        amountPaise: amountOf(n),
        // Rule 4: the full record as it was before the change.
        ...(isChange(n) ? { before: n.before } : {}),
      },
    };
  }

  /* ------------------------------------------------------------------ post */

  async post(params: PostParams): Promise<WriteOutcome> {
    const entry = this.entries.get(params.previewId);
    const detail: Record<string, unknown> = { previewId: params.previewId };
    if (!entry)
      return {
        ok: false,
        code: "BAD_REQUEST",
        message: "There is no such preview. Prepare the entry again.",
        detail,
      };
    detail.reference = entry.reference;
    detail.kind = entry.kind;
    if (entry.userId !== params.requestedBy)
      return {
        ok: false,
        code: "NOT_ALLOWED",
        message: "Only the person who prepared this entry can post it.",
        detail,
      };
    if (entry.hash !== params.previewHash)
      return {
        ok: false,
        code: "BAD_REQUEST",
        message: "This isn't the preview that was shown. Prepare the entry again.",
        detail,
      };

    switch (entry.status) {
      case "posted":
        return {
          ok: true,
          data: { ...entry.result, alreadyPosted: true },
          detail: { ...detail, outcome: "ALREADY_POSTED" },
        };
      case "failed_verify":
        return {
          ok: false,
          code: "FAILED_VERIFY",
          message: `This entry is in Tally but didn't match when read back (reference ${entry.reference}). A person must check it in Tally; TallyBridge won't post it again.`,
          detail: { ...detail, outcome: "FAILED_VERIFY" },
        };
      case "posting":
        return { ok: false, code: "BAD_REQUEST", message: "This entry is being posted right now.", detail };
      case "pending":
        return { ok: true, data: this.pendingData(entry), detail: { ...detail, outcome: "STILL_PENDING" } };
      case "rejected":
        return {
          ok: false,
          code: "NOT_ALLOWED",
          message:
            "This entry was rejected (or withdrawn, or it expired) in the Approval Centre. Nothing was posted.",
          detail: { ...detail, outcome: "REJECTED" },
        };
      case "previewed":
      case "failed":
        if (Date.parse(entry.expiresAt) < Date.now())
          return {
            ok: false,
            code: "BAD_REQUEST",
            message: "This preview has expired. Prepare the entry again.",
            detail,
          };
        break;
      case "unknown":
        break; // allowed: we look for it in Tally before sending anything
    }
    // Needs a code in the Approval Centre: the user's "yes" sends it there; nothing is posted yet.
    if (entry.status === "previewed" || entry.status === "failed") {
      const decision = this.decide(entry.normalized as Normalized, entry.userId);
      if (!decision.allowed)
        return {
          ok: false,
          code: "POLICY_DENIED",
          message: decision.reason,
          detail: { ...detail, outcome: "POLICY_DENIED" },
        };
      if (decision.level !== "direct") return this.submitForApproval(entry, decision, detail);
    }
    const previous = entry.status;
    if (!this.entries.claim(entry.previewId, ["previewed", "failed", "unknown"]))
      return { ok: false, code: "BAD_REQUEST", message: "This entry is being posted right now.", detail };

    try {
      return await this.postClaimed(entry, previous, detail);
    } catch (err) {
      // Anything unexpected before Tally answered: put it back as it was.
      this.entries.setStatus(entry.previewId, previous, entry.result);
      throw err;
    }
  }

  private async postClaimed(
    entry: EntryRow,
    previous: EntryRow["status"],
    detail: Record<string, unknown>,
    approval: ApprovalRow | null = null,
  ): Promise<WriteOutcome> {
    const stored = entry.normalized as Normalized;
    const refuse = (
      code: WriteErrorCode,
      message: string,
      extra: Record<string, unknown> = {},
    ): WriteOutcome => {
      // After an approval the request is used up: a changed entry needs a new request and approval.
      if (approval) this.entries.setStatus(entry.previewId, "failed", { error: message });
      else this.entries.setStatus(entry.previewId, previous, entry.result);
      return { ok: false, code, message, detail: { ...detail, ...extra } };
    };

    // 1. Is it already in Tally? (a retry after a timeout must never post twice). A change is
    //    looked for only after a timeout: otherwise someone else's identical change isn't ours.
    const existing =
      isChange(stored) && previous !== "unknown"
        ? ({ found: false } as const)
        : await this.findInTally(stored, entry.reference);
    if (existing.found) {
      return this.finish(
        entry,
        stored,
        existing.mismatches,
        existing.voucherNumber,
        { ...detail, outcome: "FOUND_EXISTING" },
        null,
        null,
      );
    }

    // 2. Policy, from the agent's own settings and current permissions, again. Without an approval
    //    only Direct may post; with one, the approval must cover what the policy asks for now.
    const decision = this.decide(stored, entry.userId);
    if (!decision.allowed) return refuse("POLICY_DENIED", decision.reason, { outcome: "POLICY_DENIED" });
    if (!approval && decision.level !== "direct")
      return refuse("POLICY_DENIED", decision.reason ?? "This entry needs approval.", {
        outcome: "NEEDS_APPROVAL",
      });
    if (approval && !approvalCovers(approval, decision))
      return refuse(
        "POLICY_DENIED",
        "Permissions became stricter after this request was approved, so the approval no longer covers it. Ask for it again.",
        { outcome: "APPROVAL_INSUFFICIENT" },
      );

    // 3. Re-check against FRESH masters and recompute; it must be exactly what the user saw.
    const checked = await this.check(entry.proposal as Proposal, stored.company, entry.reference, true);
    if (!checked.ok)
      return refuse(
        "RECORD_CHANGED",
        `Tally changed since the preview: ${issuesText(checked.issues as Issue[])} Prepare the entry again.`,
        {
          outcome: "RECHECK_FAILED",
          issues: checked.issues,
        },
      );
    if (entryHash(checked.value, entry.reference) !== entry.hash)
      return refuse(
        "RECORD_CHANGED",
        isChange(stored)
          ? `The ${stored.kind === "ledgerChange" ? "ledger" : "voucher"} was changed in Tally after this was requested (its ALTERID or contents differ), so nothing was done. Ask for the change again.`
          : "Tally changed since the preview, so the entry would differ. Prepare it again.",
        {
          outcome: "HASH_CHANGED",
        },
      );

    // 4. Post. Never retried; a timeout leaves it "unknown".
    const xml =
      stored.kind === "voucherChange"
        ? voucherChangeXml(stored, entry.reference)
        : stored.kind === "ledgerChange"
          ? ledgerChangeXml(stored)
          : stored.kind === "party"
            ? partyImportXml(stored)
            : stored.kind === "itemVoucher"
              ? itemVoucherImportXml(stored, entry.reference)
              : voucherImportXml(stored, entry.reference);
    let result: ImportResult;
    let raw: string;
    try {
      ({ result, raw } = await this.poster.send(xml));
    } catch (err) {
      if (err instanceof TallyTimeoutError || err instanceof TallyUnreachableError) {
        const message = `Tally didn't answer, so this entry may or may not be in Tally (reference ${entry.reference}). Ask to post it again: TallyBridge will look for it in Tally first and never post it twice.`;
        this.entries.setStatus(entry.previewId, "unknown", { error: err.message });
        return {
          ok: false,
          code: "OUTCOME_UNKNOWN",
          message,
          detail: { ...detail, outcome: "UNKNOWN", xml: clip(xml), error: err.message },
        };
      }
      throw err;
    }
    // VERIFY-ON-TALLY (W25, W26): which counter Tally raises for an alter, cancel or delete; the
    // read-back below is what decides.
    const applied = isChange(stored)
      ? result.created + result.altered + result.deleted + result.cancelled
      : result.created;
    if (!result.ok || applied < 1) {
      const why = result.lineErrors.join("; ") || `created ${result.created}, errors ${result.errors}`;
      this.entries.setStatus(entry.previewId, "failed", { error: why });
      return {
        ok: false,
        code: "TALLY_ERROR",
        message: `Tally refused the entry: ${why}. Nothing was posted.`,
        detail: {
          ...detail,
          outcome: "TALLY_REFUSED",
          xml: clip(xml),
          tallyResponse: clip(raw),
          importResult: result,
        },
      };
    }

    // 5. Read back and compare.
    const back = await this.findInTally(stored, entry.reference, true);
    const mismatches = back.found
      ? back.mismatches
      : [
          isChange(stored)
            ? { field: "readBack", expected: "the change", actual: "not seen in Tally" }
            : { field: "readBack", expected: "the new entry", actual: "not found in Tally" },
        ];
    return this.finish(
      entry,
      stored,
      mismatches,
      back.found ? back.voucherNumber : null,
      { ...detail, outcome: "POSTED" },
      xml,
      raw,
      result,
    );
  }

  private async findInTally(
    n: Normalized,
    reference: string,
    afterPost = false,
  ): Promise<{ found: false } | { found: true; mismatches: Mismatch[]; voucherNumber: string | null }> {
    if (n.kind === "voucherChange") {
      const byRef =
        n.action === "alter"
          ? await this.tally.vouchersWithReference(n.company, n.replacement!.date, reference)
          : [];
      const same =
        n.action === "alter"
          ? null
          : ((await this.tally.vouchersOfDay(n.company, n.date)).find((v) => v.guid === n.guid) ?? null);
      const mismatches = compareVoucherChange(n, reference, same, byRef);
      return mismatches === null
        ? { found: false }
        : { found: true, mismatches, voucherNumber: n.voucherNumber };
    }
    if (n.kind === "ledgerChange") {
      const l = await this.tally.ledgerFresh(n.company, n.ledger);
      if (!l)
        return {
          found: true,
          mismatches: [{ field: "ledger", expected: n.ledger, actual: "no longer in Tally" }],
          voucherNumber: null,
        };
      const mismatches = compareLedgerChange(n, l);
      return mismatches.length === 0 || afterPost
        ? { found: true, mismatches, voucherNumber: null }
        : { found: false };
    }
    if (n.kind === "party") {
      const l = await this.tally.ledgerFresh(n.company, n.name);
      return l ? { found: true, mismatches: compareParty(n, l), voucherNumber: null } : { found: false };
    }
    const vs = await this.tally.vouchersWithReference(n.company, n.date, reference);
    if (vs.length === 0) return { found: false };
    const mismatches =
      n.kind === "itemVoucher"
        ? compareItemVoucher(n, reference, vs[0]!)
        : compareVoucher(n, reference, vs[0]!);
    if (vs.length > 1)
      mismatches.push({
        field: "count",
        expected: "1 voucher",
        actual: `${vs.length} vouchers with this reference`,
      });
    return { found: true, mismatches, voucherNumber: vs[0]!.voucherNumber || null };
  }

  private finish(
    entry: EntryRow,
    n: Normalized,
    mismatches: Mismatch[],
    voucherNumber: string | null,
    detail: Record<string, unknown>,
    xml: string | null,
    raw: string | null,
    result?: ImportResult,
  ): WriteOutcome {
    this.tally.invalidate(n.company);
    const audit = {
      ...detail,
      ...(isChange(n) ? { before: n.before } : {}),
      ...(xml ? { xml: clip(xml) } : {}),
      ...(raw ? { tallyResponse: clip(raw) } : {}),
      ...(result ? { importResult: result } : {}),
      verify: { ok: mismatches.length === 0, mismatches },
      voucherNumber,
    };
    if (mismatches.length) {
      this.entries.setStatus(entry.previewId, "failed_verify", { mismatches, voucherNumber });
      return {
        ok: false,
        code: "FAILED_VERIFY",
        message: `⚠ The entry was sent to Tally but what Tally holds doesn't match (reference ${entry.reference}${
          voucherNumber ? `, voucher no. ${voucherNumber}` : ""
        }): ${mismatches.map((x) => `${x.field}: expected ${x.expected}, found ${x.actual}`).join("; ")}. A person must check it in Tally. TallyBridge won't change or repost it.`,
        detail: { ...audit, outcome: "FAILED_VERIFY" },
      };
    }
    const data = {
      status: "posted",
      verified: true,
      company: n.company,
      reference: entry.reference,
      ...(n.kind === "voucherChange"
        ? {
            action: n.action,
            voucherType: n.voucherType,
            voucherNumber: n.voucherNumber,
            date: n.date,
            summary: `Done: ${n.voucherType} no. ${n.voucherNumber} of ${n.date} ${ACTION_WORDS[n.action].done} (${n.company}).`,
          }
        : n.kind === "ledgerChange"
          ? {
              party: n.ledger,
              summary: `Done: the GST details of "${n.ledger}" were changed in Tally (${n.company}) from ${n.effectiveFrom} and checked.`,
            }
          : n.kind === "party"
            ? {
                party: n.name,
                summary: `Done: created the party "${n.name}" in ${n.company} and checked it in Tally.`,
              }
            : {
                voucherType: n.voucherType,
                voucherNumber,
                date: n.date,
                total: formatRupees(n.totalPaise),
                summary: `Done: ${n.voucherType} no. ${voucherNumber ?? "?"} on ${n.date} for ${formatRupees(n.totalPaise)} is in Tally (${n.company}) and was checked line by line.`,
              }),
    };
    this.entries.setStatus(entry.previewId, "posted", data);
    return {
      ok: true,
      data,
      detail: {
        ...audit,
        outcome: detail.outcome === "FOUND_EXISTING" ? "FOUND_EXISTING_VERIFIED" : "POSTED_VERIFIED",
      },
    };
  }

  /* ---------------------------------------------------------------- status */

  status(previewId: string, userId: string): WriteOutcome {
    const e = this.entries.get(previewId);
    if (!e || e.userId !== userId)
      return {
        ok: false,
        code: "BAD_REQUEST",
        message: "There is no such entry for you.",
        detail: { previewId },
      };
    const words: Record<EntryRow["status"], string> = {
      previewed: "Prepared, not posted yet.",
      posting: "Being posted right now.",
      posted: "Posted to Tally and checked.",
      failed: "Tally refused it; nothing was posted.",
      failed_verify: "In Tally, but it didn't match when read back. A person must check it.",
      unknown: "Tally didn't answer; it may or may not be in Tally. Posting it again checks Tally first.",
      pending: "Waiting in the TallyBridge Approval Centre; nothing is in Tally yet.",
      rejected: "Rejected (or withdrawn, or expired) in the Approval Centre; nothing was posted.",
    };
    return {
      ok: true,
      data: {
        previewId,
        ...(e.status === "pending" ? this.pendingData(e) : {}),
        ...(this.entries.approval(e.previewId)
          ? { approval: this.approvalSummary(this.entries.approval(e.previewId)!) }
          : {}),
        status: e.status,
        reference: e.reference,
        result: e.result,
        summary: e.status === "pending" ? (this.pendingData(e).summary as string) : words[e.status],
      },
      detail: { previewId },
    };
  }

  /* ------------------------------------------------------------- approvals */

  private submitForApproval(
    entry: EntryRow,
    decision: Extract<PolicyDecision, { allowed: true }>,
    detail: Record<string, unknown>,
  ): WriteOutcome {
    const level = decision.level as "confirm" | "approval";
    const policy = this.policy();
    const approvers =
      level === "confirm"
        ? [entry.userId]
        : (decision.superAdminOnly ? [policy.superAdmin] : [policy.superAdmin, ...policy.admins]).filter(
            (u): u is string => !!u && u !== entry.userId,
          );
    const needed = level === "confirm" ? 1 : decision.approvers;
    if (approvers.length < needed)
      return {
        ok: false,
        code: "POLICY_DENIED",
        message:
          level === "approval" && decision.superAdminOnly
            ? "Only the Super Admin can approve this, and nobody approves their own request. Ask another person to request it, for the Super Admin to approve."
            : `This needs ${needed} approver(s) other than you, but only ${approvers.length} person(s) can approve. The Super Admin can add Admins in Permissions.`,
        detail: { ...detail, outcome: "NO_APPROVER" },
      };
    if (!this.entries.claim(entry.previewId, ["previewed", "failed"]))
      return { ok: false, code: "BAD_REQUEST", message: "This entry is being handled right now.", detail };
    const expiresAt = new Date(Date.now() + APPROVAL_HOURS * 3_600_000).toISOString();
    this.entries.createApproval({
      previewId: entry.previewId,
      level,
      needed,
      superAdminOnly: decision.superAdminOnly,
      requestedBy: entry.userId,
      expiresAt,
      reason: decision.reason ?? "",
    });
    this.entries.setStatus(entry.previewId, "pending", null);
    this.notify("approvalPending", approvers);
    const fresh = this.entries.get(entry.previewId)!;
    return {
      ok: true,
      data: this.pendingData(fresh),
      detail: { ...detail, outcome: "SENT_FOR_APPROVAL", level, needed, approvers, hash: entry.hash },
    };
  }

  private pendingData(e: EntryRow): Record<string, unknown> {
    const a = this.entries.approval(e.previewId);
    const confirm = a?.level === "confirm";
    return {
      status: "pending_approval",
      level: a?.level ?? "approval",
      previewId: e.previewId,
      reference: e.reference,
      ...(a ? { approval: this.approvalSummary(a) } : {}),
      summary: confirm
        ? `Sent to the TallyBridge Approval Centre. Nothing is in Tally yet: the user must open the TallyBridge app and confirm it with their own authenticator code. They can then ask "did it go through?".`
        : `Sent to the TallyBridge Approval Centre for approval (${a?.needed ?? 1} approver(s)). Nothing is in Tally yet; it is posted only after approval, and the user gets a TallyBridge notification. They can ask "did it go through?" later.`,
    };
  }

  private approvalSummary(a: ApprovalRow) {
    const approved = a.decisions.filter((d) => d.decision === "approve").length;
    return {
      level: a.level,
      state: this.effectiveState(a),
      needed: a.needed,
      approved,
      superAdminOnly: a.superAdminOnly,
      expiresAt: a.expiresAt,
      decisions: a.decisions.map(({ userId, at, decision, reason }) => ({
        userId,
        at,
        decision,
        ...(reason ? { reason } : {}),
      })),
    };
  }

  /** Lapse requests past their time (rejected, never posted). */
  private effectiveState(a: ApprovalRow): ApprovalRow["state"] {
    if (a.state === "pending" && Date.parse(a.expiresAt) < Date.now()) {
      this.entries.setApprovalState(a.previewId, "expired");
      const e = this.entries.get(a.previewId);
      if (e?.status === "pending") this.entries.setStatus(a.previewId, "rejected", { error: "expired" });
      return "expired";
    }
    return a.state;
  }

  /** May `userId` decide on this request? null = yes; otherwise why not. */
  private whyNot(a: ApprovalRow, e: EntryRow, userId: string, approving: boolean): string | null {
    const policy = this.policy();
    const role = roleOf(policy, userId);
    if (this.effectiveState(a) !== "pending") return "This request isn't waiting for a decision any more.";
    if (e.status !== "pending") return "This request isn't waiting for a decision any more.";
    if (a.level === "confirm") {
      if (userId !== a.requestedBy) return "Only the person who asked can confirm this with their own code.";
      return null;
    }
    if (!approving && userId === a.requestedBy) return null; // withdrawing your own request
    if (userId === a.requestedBy) return "Nobody approves their own request.";
    if (a.superAdminOnly && role !== "superAdmin") return "Only the Super Admin can approve this.";
    if (role === "user") return "Only an Admin or the Super Admin can approve or reject requests.";
    if (a.decisions.some((d) => d.userId === userId))
      return "You have already approved this; a second approver must be someone else.";
    return null;
  }

  /** The Approval Centre list for one person. */
  approvalsFor(userId: string, filter: "toDecide" | "mine" | "recent", limit: number) {
    const role = roleOf(this.policy(), userId);
    const out: Record<string, unknown>[] = [];
    for (const a of this.entries.approvals(500)) {
      const e = this.entries.get(a.previewId);
      if (!e) continue;
      const state = this.effectiveState(a);
      const mine = a.requestedBy === userId;
      const canDecide = state === "pending" && this.whyNot({ ...a, state }, e, userId, true) === null;
      if (filter === "toDecide" && !canDecide) continue;
      if (filter === "mine" && !mine) continue;
      if (filter === "recent" && !mine && role === "user") continue;
      out.push({
        previewId: a.previewId,
        requestHash: e.hash,
        requestedBy: a.requestedBy,
        requestedAt: a.requestedAt,
        reason: a.reason,
        canDecide,
        entryStatus: this.entries.get(a.previewId)!.status,
        result: e.result,
        preview: previewOf(e.normalized as Normalized, e.reference),
        sentence: sentence(e.normalized as Normalized),
        ...this.approvalSummary({ ...a, state }),
      });
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Checks before the approver's code is verified (so a code isn't spent on a request they can't decide). */
  canDecide(
    previewId: string,
    requestHash: string,
    userId: string,
    approving: boolean,
  ): { ok: true } | { ok: false; code: "NOT_FOUND" | "STALE" | "NOT_ALLOWED"; message: string } {
    const a = this.entries.approval(previewId);
    const e = this.entries.get(previewId);
    if (!a || !e) return { ok: false, code: "NOT_FOUND", message: "No such request." };
    if (e.hash !== requestHash)
      return {
        ok: false,
        code: "STALE",
        message: "This isn't the request you looked at. Reload the Approval Centre.",
      };
    const why = this.whyNot(a, e, userId, approving);
    return why ? { ok: false, code: "NOT_ALLOWED", message: why } : { ok: true };
  }

  /**
   * Record an approval whose code the agent has just verified. With enough approvals the entry is
   * re-checked against Tally and posted now (same steps as Direct, rule 7).
   */
  async approve(previewId: string, userId: string): Promise<WriteOutcome> {
    const a = this.entries.approval(previewId)!;
    const approvedSoFar = a.decisions.filter((d) => d.decision === "approve").length + 1;
    const complete = approvedSoFar >= a.needed;
    const ok = this.entries.addDecision(
      previewId,
      { userId, at: new Date().toISOString(), decision: "approve", codeChecked: true },
      complete ? "approved" : "pending",
    );
    const detail: Record<string, unknown> = {
      previewId,
      approvedBy: userId,
      codeChecked: true,
      level: a.level,
    };
    if (!ok)
      return {
        ok: false,
        code: "BAD_REQUEST",
        message: "Someone decided on this request at the same moment. Reload.",
        detail,
      };
    if (!complete) {
      this.notify("approvalPending", []);
      return {
        ok: true,
        data: {
          status: "pending_approval",
          approved: approvedSoFar,
          needed: a.needed,
          summary: `Approved by you. It needs ${a.needed - approvedSoFar} more approval(s) from someone else before it is posted.`,
        },
        detail: { ...detail, outcome: "APPROVAL_RECORDED" },
      };
    }
    const entry = this.entries.get(previewId)!;
    if (!this.entries.claim(previewId, ["pending"]))
      return { ok: false, code: "BAD_REQUEST", message: "This entry is being posted right now.", detail };
    const approval = this.entries.approval(previewId)!;
    let out: WriteOutcome;
    try {
      out = await this.postClaimed(
        entry,
        "pending",
        { ...detail, reference: entry.reference, kind: entry.kind },
        approval,
      );
    } catch (err) {
      this.entries.setStatus(previewId, "unknown", {
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
    this.notify("approvalDecided", [a.requestedBy]);
    return out;
  }

  /** Reject (an approver) or withdraw (the requester). Never posted. */
  reject(previewId: string, userId: string, reason: string): WriteOutcome {
    const a = this.entries.approval(previewId)!;
    const ok = this.entries.addDecision(
      previewId,
      { userId, at: new Date().toISOString(), decision: "reject", codeChecked: false, reason },
      "rejected",
    );
    const detail = { previewId, rejectedBy: userId, reason, withdrawn: userId === a.requestedBy };
    if (!ok)
      return {
        ok: false,
        code: "BAD_REQUEST",
        message: "Someone decided on this request at the same moment. Reload.",
        detail,
      };
    this.entries.setStatus(previewId, "rejected", { rejectedBy: userId, reason });
    if (userId !== a.requestedBy) this.notify("approvalDecided", [a.requestedBy]);
    return {
      ok: true,
      data: {
        status: "rejected",
        summary:
          userId === a.requestedBy
            ? "Withdrawn. Nothing was posted."
            : "Rejected. Nothing was posted; the requester is told.",
      },
      detail: { ...detail, outcome: userId === a.requestedBy ? "WITHDRAWN" : "REJECTED" },
    };
  }
}

/** Does a recorded approval cover what the policy requires now? */
function approvalCovers(a: ApprovalRow, d: Extract<PolicyDecision, { allowed: true }>): boolean {
  const approvals = a.decisions.filter((x) => x.decision === "approve" && x.codeChecked);
  if (d.level === "direct") return approvals.length >= 1;
  if (d.level === "confirm")
    return approvals.some((x) => x.userId === a.requestedBy) || a.level === "approval";
  // Approval now: a Confirm-level sign-off isn't enough.
  if (a.level !== "approval") return false;
  if (d.superAdminOnly && !a.superAdminOnly) return false;
  return approvals.length >= d.approvers;
}
