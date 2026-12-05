/**
 * Writes to Tally, Phase 2: ledger vouchers (receipt, payment, contra, journal), vouchers with
 * items (sales invoice, credit note, sales order; purchase order, purchase invoice against a PO,
 * debit note) and new parties, at level Direct:
 * prepare → the user confirms the preview in Claude → post.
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
  checkNewParty,
  checkPurchaseVoucher,
  decideWrite,
  formatPercent,
  formatQuantity,
  formatRate,
  formatRupees,
  issuesText,
  itemVoucherSentence,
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
  compareParty,
  compareVoucher,
  itemVoucherImportXml,
  partyImportXml,
  voucherImportXml,
  type Mismatch,
} from "@tally-bridge/poster";
import type { AgentPolicy, PostParams, PrepareParams, Proposal } from "@tally-bridge/protocol";
import { TallyTimeoutError, TallyUnreachableError, type ImportResult } from "@tally-bridge/tally-client";
import type { EntryRow, EntryStore } from "./entries";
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

type Normalized = AccountingVoucher | ItemVoucher | NewParty;

const PREVIEW_MINUTES = 15;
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
function previewOf(n: Normalized, reference: string) {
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
        gstRate: n.interState ? formatPercent(l.gstRateE2) : `${half(l.gstRateE2)} + ${half(l.gstRateE2)}`,
        rateFrom: l.rateSource,
      })),
      taxable: formatRupees(n.taxablePaise),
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
  ): Promise<Checked<Normalized>> {
    const m = await this.tally.masters(company, { fresh });
    const opts = { educational: this.tally.educational, today: today() };
    switch (p.kind) {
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
        const { links, warnings } = await this.tally.purchaseLinks(company, p, m, opts.today);
        const r = checkPurchaseVoucher(p, m, im, links, { ...opts, reference });
        return { ...r, warnings: [...warnings, ...r.warnings] };
      }
    }
  }

  private decide(n: Normalized, userId: string) {
    const policy = this.policy();
    if (n.kind === "party")
      return decideWrite(this.local, { kind: "party", company: n.company, userId }, policy);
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
      amountPaise: n.kind === "party" ? null : n.totalPaise,
      expiresAt,
    });
    return {
      ok: true,
      data: {
        status: "ready",
        level: "direct",
        previewId,
        previewHash: hash,
        expiresAt,
        company,
        preview: previewOf(n, ref),
        warnings: checked.warnings,
        summary: `Preview only — nothing is in Tally yet: ${sentence(n)}. Show this to the user exactly and post it only if they say yes. The preview expires in ${PREVIEW_MINUTES} minutes.`,
      },
      detail: {
        ...base,
        outcome: "PREVIEWED",
        previewId,
        reference: ref,
        hash,
        amountPaise: n.kind === "party" ? null : n.totalPaise,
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
  ): Promise<WriteOutcome> {
    const stored = entry.normalized as Normalized;
    const refuse = (
      code: WriteErrorCode,
      message: string,
      extra: Record<string, unknown> = {},
    ): WriteOutcome => {
      this.entries.setStatus(entry.previewId, previous, entry.result);
      return { ok: false, code, message, detail: { ...detail, ...extra } };
    };

    // 1. Is it already in Tally? (a retry after a timeout must never post twice)
    const existing = await this.findInTally(stored, entry.reference);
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

    // 2. Policy, from the agent's own settings and current permissions, again.
    const decision = this.decide(stored, entry.userId);
    if (!decision.allowed) return refuse("POLICY_DENIED", decision.reason, { outcome: "POLICY_DENIED" });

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
        "Tally changed since the preview, so the entry would differ. Prepare it again.",
        {
          outcome: "HASH_CHANGED",
        },
      );

    // 4. Post. Never retried; a timeout leaves it "unknown".
    const xml =
      stored.kind === "party"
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
    if (!result.ok || result.created < 1) {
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
    const back = await this.findInTally(stored, entry.reference);
    const mismatches = back.found
      ? back.mismatches
      : [{ field: "readBack", expected: "the new entry", actual: "not found in Tally" }];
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
  ): Promise<{ found: false } | { found: true; mismatches: Mismatch[]; voucherNumber: string | null }> {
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
      ...(n.kind === "party"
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
    };
    return {
      ok: true,
      data: {
        previewId,
        status: e.status,
        reference: e.reference,
        result: e.result,
        summary: words[e.status],
      },
      detail: { previewId },
    };
  }
}
