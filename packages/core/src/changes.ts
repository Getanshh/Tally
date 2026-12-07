/**
 * Changes to what is already in Tally (Phase 3, safety rule 4): alter, cancel or delete a voucher,
 * and change a party's GST details. No I/O here: the agent reads the record from Tally just now
 * and passes it in. The record's ALTERID and full "before" image become part of the request, so
 * if anyone changes it in Tally before the change is approved and posted, the agent refuses.
 */
import type {
  AlterLedgerProposal,
  AlterVoucherProposal,
  CancelVoucherProposal,
  DeleteVoucherProposal,
} from "@tally-bridge/protocol";
import type { AccountingVoucher, VoucherCheckOptions } from "./accounting-voucher";
import type { Checked, Issue } from "./check";
import { STATES_BY_CODE, canonicalState, checkGstin } from "./gstin";
import type { ItemVoucher } from "./item-voucher";
import { isParty, type Masters } from "./masters";
import { candidates } from "./names";

/** A voucher exactly as read from Tally: kept as the before image in the history. */
export interface VoucherImage {
  guid: string | null;
  alterId: string | null;
  voucherType: string;
  voucherNumber: string;
  date: string;
  party: string | null;
  reference: string | null;
  narration: string | null;
  cancelled: boolean;
  optional: boolean;
  totalPaise: number;
  ledgerLines: { ledger: string; amountPaise: number; isPartyLedger: boolean }[];
  itemLines: {
    item: string;
    quantity: string | null;
    rate: string | null;
    amountPaise: number;
    godown: string | null;
    ledger: string | null;
    discount: string | null;
    orderNo: string | null;
  }[];
}

export type VoucherAction = "alter" | "cancel" | "delete";

export interface VoucherChange {
  kind: "voucherChange";
  action: VoucherAction;
  company: string;
  voucherType: string;
  voucherNumber: string;
  date: string;
  guid: string;
  alterId: string | null;
  reason: string;
  before: VoucherImage;
  /** Alter only: the corrected voucher, checked like a new entry. */
  replacement: AccountingVoucher | ItemVoucher | null;
  /** The larger of before and after (two approvers above the threshold, D20). */
  amountPaise: number;
}

export type VoucherChangeProposal = CancelVoucherProposal | DeleteVoucherProposal | AlterVoucherProposal;

const ACTION: Record<VoucherChangeProposal["kind"], VoucherAction> = {
  cancelVoucher: "cancel",
  deleteVoucher: "delete",
  alterVoucher: "alter",
};

/**
 * Find the voucher (exact type, number and date) among that day's vouchers and build the change.
 * For an alteration, `replacement` is the result of checking the corrected voucher.
 */
export function checkVoucherChange(
  p: VoucherChangeProposal,
  sameDay: readonly VoucherImage[],
  m: Masters,
  replacement: Checked<AccountingVoucher | ItemVoucher> | null,
): Checked<VoucherChange> {
  const issues: Issue[] = [];
  const warnings: string[] = [];
  const action = ACTION[p.kind];
  const { voucherType, voucherNumber, date } = p.voucher;

  if (!m.voucherType(voucherType)) {
    issues.push({
      field: "voucher.voucherType",
      message: `There is no voucher type named exactly "${voucherType}".`,
      candidates: candidates(m.voucherTypeNames, voucherType),
    });
    return { ok: false, issues, warnings };
  }
  const ofType = sameDay.filter((v) => v.voucherType === voucherType);
  const matches = ofType.filter((v) => v.voucherNumber === voucherNumber);
  if (matches.length === 0) {
    issues.push({
      field: "voucher.voucherNumber",
      message: `There is no ${voucherType} voucher no. ${voucherNumber} on ${date} in Tally.`,
      candidates: ofType.map((v) => v.voucherNumber).slice(0, 10),
    });
    return { ok: false, issues, warnings };
  }
  if (matches.length > 1) {
    issues.push({
      field: "voucher.voucherNumber",
      message: `There are ${matches.length} ${voucherType} vouchers numbered ${voucherNumber} on ${date}, so TallyBridge can't tell which one is meant. Change it in Tally directly.`,
    });
    return { ok: false, issues, warnings };
  }
  const before = matches[0]!;
  if (!before.guid)
    issues.push({
      field: "voucher",
      message: "Tally didn't give this voucher's GUID, so it can't be picked safely.",
    });
  if (before.cancelled && action !== "delete")
    issues.push({ field: "voucher", message: "This voucher is already cancelled." });

  let after: AccountingVoucher | ItemVoucher | null = null;
  if (action === "alter") {
    if (!replacement) throw new Error("an alteration needs its checked replacement");
    if (!replacement.ok)
      issues.push(...replacement.issues.map((i) => ({ ...i, field: `replacement.${i.field}` })));
    else {
      after = replacement.value;
      warnings.push(...replacement.warnings);
      if (after.voucherType !== voucherType)
        issues.push({
          field: "replacement.voucherType",
          message: `The corrected voucher must stay a ${voucherType} voucher (it says ${after.voucherType}). To change the type, cancel this one and make a new entry.`,
        });
    }
  }
  if (issues.length) return { ok: false, issues, warnings };
  return {
    ok: true,
    warnings,
    value: {
      kind: "voucherChange",
      action,
      company: m.snapshot.company,
      voucherType,
      voucherNumber,
      date,
      guid: before.guid!,
      alterId: before.alterId,
      reason: p.reason,
      before,
      replacement: after,
      amountPaise: Math.max(before.totalPaise, after?.totalPaise ?? 0),
    },
  };
}

/* ------------------------------------------------------------------ ledgers */

export interface LedgerImage {
  name: string;
  guid: string | null;
  alterId: string | null;
  group: string;
  gstin: string | null;
  state: string | null;
  registrationType: string | null;
}

type RegistrationType = "Regular" | "Composition" | "Unregistered" | "Consumer";

export interface LedgerChange {
  kind: "ledgerChange";
  company: string;
  ledger: string;
  group: string;
  alterId: string | null;
  reason: string;
  before: LedgerImage;
  after: { gstin: string | null; registrationType: RegistrationType; state: string };
  /** The new GST and address details apply from this date (ISO). */
  effectiveFrom: string;
  /** The state changes: Tally starts new address details from effectiveFrom. */
  stateChanged: boolean;
}

const GST_START = "2017-07-01";

export function checkLedgerChange(
  p: AlterLedgerProposal,
  m: Masters,
  current: LedgerImage | null,
  opts: Pick<VoucherCheckOptions, "today">,
): Checked<LedgerChange> {
  const issues: Issue[] = [];
  const warnings: string[] = [];
  if (!current) {
    issues.push({
      field: "ledger",
      message: `There is no ledger named exactly "${p.ledger}".`,
      candidates: candidates(
        m.ledgerNames.filter((n) => isParty(m.ledgerNature(n))),
        p.ledger,
      ),
    });
    return { ok: false, issues, warnings };
  }
  if (!isParty(m.groupNature(current.group))) {
    issues.push({
      field: "ledger",
      message: `"${current.name}" isn't a party (Sundry Debtors or Sundry Creditors); only parties' GST details can be changed here.`,
    });
    return { ok: false, issues, warnings };
  }
  const c = p.changes;

  let gstin = current.gstin?.toUpperCase() ?? null;
  let gstinState: string | null = null;
  if (c.gstin !== undefined) gstin = c.gstin;
  if (gstin && c.gstin === undefined) {
    // Unchanged GSTIN from Tally: not re-validated (that is Tally's record), only its state code read.
    gstinState = STATES_BY_CODE[gstin.slice(0, 2)] ?? null;
  } else if (gstin) {
    const g = checkGstin(gstin);
    if (!g.ok) issues.push({ field: "changes.gstin", message: g.message });
    else {
      gstin = g.gstin;
      gstinState = g.state;
    }
  }
  let state = gstinState ?? (current.state ? canonicalState(current.state) : null);
  if (c.state !== undefined) {
    const s = canonicalState(c.state);
    if (!s)
      issues.push({
        field: "changes.state",
        message: `"${c.state}" isn't an Indian state or union territory.`,
      });
    else if (gstinState && s !== gstinState)
      issues.push({
        field: "changes.state",
        message: `The GSTIN is from ${gstinState}, but the state given is ${s}.`,
      });
    else state = s;
  }
  if (!state && !issues.length)
    issues.push({ field: "changes.state", message: "Say which state the party is in." });

  const known = (t: string | null): RegistrationType | null =>
    t === "Regular" || t === "Composition" || t === "Unregistered" || t === "Consumer" ? t : null;
  const registrationType: RegistrationType =
    c.gstRegistrationType ??
    (c.gstin === null
      ? known(current.registrationType) === "Consumer"
        ? "Consumer"
        : "Unregistered"
      : gstin
        ? known(current.registrationType) === "Composition"
          ? "Composition"
          : "Regular"
        : (known(current.registrationType) ?? "Unregistered"));
  if ((registrationType === "Regular" || registrationType === "Composition") && !gstin)
    issues.push({ field: "changes.gstin", message: `A ${registrationType} GST registration needs a GSTIN.` });
  if ((registrationType === "Unregistered" || registrationType === "Consumer") && gstin)
    issues.push({
      field: "changes.gstRegistrationType",
      message: `A party with a GSTIN can't be ${registrationType}. Remove the GSTIN too (gstin: null).`,
    });
  if (gstin && gstin !== current.gstin?.toUpperCase()) {
    const others = m.snapshot.ledgers.filter(
      (l) => l.name !== current.name && l.gstin?.toUpperCase() === gstin,
    );
    if (others.length)
      issues.push({
        field: "changes.gstin",
        message: `GSTIN ${gstin} already belongs to ${others.map((l) => l.name).join(", ")}.`,
        candidates: others.map((l) => l.name),
      });
  }

  const effectiveFrom = p.effectiveFrom ?? opts.today;
  const booksFrom = m.snapshot.booksFrom ?? GST_START;
  if (effectiveFrom < GST_START || effectiveFrom < booksFrom)
    issues.push({
      field: "effectiveFrom",
      message: `The change can't apply before ${booksFrom < GST_START ? GST_START : booksFrom}.`,
    });
  if (issues.length) return { ok: false, issues, warnings };

  const currentState = current.state ? canonicalState(current.state) : null;
  const stateChanged = state !== currentState;
  if (
    gstin === (current.gstin?.toUpperCase() ?? null) &&
    !stateChanged &&
    registrationType === (known(current.registrationType) ?? (current.gstin ? "Regular" : "Unregistered"))
  ) {
    issues.push({
      field: "changes",
      message: "That is already how this party is in Tally; nothing would change.",
    });
    return { ok: false, issues, warnings };
  }
  if (stateChanged)
    warnings.push(
      `The state changes, so Tally starts new address details for ${current.name} from ${effectiveFrom}. Check the address in Tally afterwards.`,
    );
  if (effectiveFrom < opts.today)
    warnings.push(`The new details apply from ${effectiveFrom}, so entries since then will use them.`);
  return {
    ok: true,
    warnings,
    value: {
      kind: "ledgerChange",
      company: m.snapshot.company,
      ledger: current.name,
      group: current.group,
      alterId: current.alterId,
      reason: p.reason,
      before: current,
      after: { gstin, registrationType, state: state! },
      effectiveFrom,
      stateChanged,
    },
  };
}
