/**
 * Safety rule 7: after every post, read it back and compare. Any difference is FAILED_VERIFY,
 * shown loudly; nothing is ever fixed automatically.
 */
import {
  ITEM_SIGN,
  voucherHeaderFor,
  type AccountingVoucher,
  type ItemVoucher,
  type LedgerChange,
  type NewParty,
  type VoucherChange,
} from "@tally-bridge/core";
import {
  parseTallyQuantity,
  parseTallyRate,
  type LedgerRecord,
  type VoucherRecord,
} from "@tally-bridge/tally-client";
import { signedPaise } from "./xml";

export interface Mismatch {
  field: string;
  expected: string;
  actual: string;
}

const same = (a: string | null, b: string | null) => (a ?? "") === (b ?? "");

export function compareVoucher(
  expected: AccountingVoucher,
  reference: string,
  actual: VoucherRecord,
): Mismatch[] {
  const out: Mismatch[] = [];
  const check = (field: string, e: string | null, a: string | null) => {
    if (!same(e, a)) out.push({ field, expected: e ?? "(none)", actual: a ?? "(none)" });
  };
  check("date", expected.date, actual.date);
  check("voucherType", expected.voucherType, actual.voucherType);
  check("reference", reference, actual.reference);
  if (expected.partyLedger) check("party", expected.partyLedger, actual.party);
  if (actual.cancelled) out.push({ field: "cancelled", expected: "No", actual: "Yes" });
  if (actual.optional) out.push({ field: "optional", expected: "No", actual: "Yes" });

  // Every line, as a multiset of (ledger, signed amount).
  const key = (ledger: string, paise: number) => `${ledger} | ${paise}`;
  const want = expected.lines.map((l) => key(l.ledger, signedPaise(l.side, l.amountPaise))).sort();
  const got = actual.ledgerLines.map((l) => key(l.ledger, l.amountPaise)).sort();
  const remaining = [...got];
  for (const w of want) {
    const i = remaining.indexOf(w);
    if (i >= 0) remaining.splice(i, 1);
    else out.push({ field: "line", expected: w, actual: "(missing)" });
  }
  for (const r of remaining) out.push({ field: "line", expected: "(none)", actual: r });

  const total = actual.ledgerLines.filter((l) => l.amountPaise < 0).reduce((s, l) => s - l.amountPaise, 0);
  if (total !== expected.totalPaise)
    out.push({ field: "total", expected: String(expected.totalPaise), actual: String(total) });
  return out;
}

export function compareParty(expected: NewParty, actual: LedgerRecord): Mismatch[] {
  const out: Mismatch[] = [];
  const check = (field: string, e: string | null, a: string | null) => {
    if (!same(e, a)) out.push({ field, expected: e ?? "(none)", actual: a ?? "(none)" });
  };
  check("name", expected.name, actual.name);
  check("group", expected.group, actual.group);
  check("gstin", expected.gstin, actual.gstin);
  check("state", expected.state, actual.state);
  return out;
}

/** Compare two multisets of keys; report what's missing and what's extra. */
function multiset(field: string, want: string[], got: string[], out: Mismatch[]): void {
  const remaining = [...got];
  for (const w of want) {
    const i = remaining.indexOf(w);
    if (i >= 0) remaining.splice(i, 1);
    else out.push({ field, expected: w, actual: "(missing)" });
  }
  for (const r of remaining) out.push({ field, expected: "(none)", actual: r });
}

/**
 * Invoice read-back (rule 7): party, date, reference (and, on a purchase invoice, the supplier's
 * invoice date and our reference in the narration), every item line (item, quantity, rate,
 * amount, godown, sales/purchase ledger, order), every tax and round-off line, and the total.
 */
export function compareItemVoucher(
  expected: ItemVoucher,
  reference: string,
  actual: VoucherRecord,
): Mismatch[] {
  const out: Mismatch[] = [];
  const check = (field: string, e: string | null, a: string | null) => {
    if (!same(e, a)) out.push({ field, expected: e ?? "(none)", actual: a ?? "(none)" });
  };
  const s = ITEM_SIGN[expected.voucherClass];
  const head = voucherHeaderFor(expected, reference);
  check("date", expected.date, actual.date);
  check("voucherType", expected.voucherType, actual.voucherType);
  check("reference", head.reference, actual.reference);
  if (head.referenceDate) check("referenceDate", head.referenceDate, actual.referenceDate);
  if (head.reference !== reference && !(actual.narration ?? "").includes(reference))
    out.push({ field: "narration", expected: `contains ${reference}`, actual: actual.narration ?? "(none)" });
  check("party", expected.party, actual.party);
  if (actual.cancelled) out.push({ field: "cancelled", expected: "No", actual: "Yes" });
  if (actual.optional) out.push({ field: "optional", expected: "No", actual: "Yes" });

  const itemKey = (item: string, qty: string, rate: string, paise: number, godown: string | null) =>
    `${item} | ${qty} | ${rate} | ${paise} | ${godown ?? "(no godown)"}`;
  const want = expected.items.map((l) =>
    itemKey(l.item, String(l.qtyE4), String(l.rateE4), s * l.amountPaise, l.godown),
  );
  const got = actual.itemLines.map((l) => {
    let qty = l.quantity ?? "?";
    let rate = l.rate ?? "?";
    try {
      qty = String(parseTallyQuantity(l.quantity ?? "").e4);
    } catch {
      /* kept as written: it will show as a mismatch */
    }
    try {
      rate = String(parseTallyRate(l.rate ?? "").e4);
    } catch {
      /* as above */
    }
    return itemKey(l.item, qty, rate, l.amountPaise, l.godown);
  });
  multiset("item", want, got, out);
  for (const l of actual.itemLines) {
    if (l.ledger !== null && l.ledger !== expected.itemLedger)
      out.push({ field: "itemLedger", expected: expected.itemLedger, actual: l.ledger });
    if (expected.order && l.orderNo !== expected.order.voucherNumber)
      out.push({ field: "order", expected: expected.order.voucherNumber, actual: l.orderNo ?? "(none)" });
  }

  // Ledger lines: party, taxes, round-off. Tally may also list the sales ledger as a line.
  const key = (ledger: string, paise: number) => `${ledger} | ${paise}`;
  const wantLedgers = [
    key(expected.party, -s * expected.totalPaise),
    ...expected.taxes.map((t) => key(t.ledger, s * t.amountPaise)),
    ...(expected.roundOff ? [key(expected.roundOff.ledger, s * expected.roundOff.amountPaise)] : []),
  ];
  const itemLedgerLines = actual.ledgerLines.filter((l) => l.ledger === expected.itemLedger);
  if (itemLedgerLines.length) {
    const sum = itemLedgerLines.reduce((t, l) => t + l.amountPaise, 0);
    if (sum !== s * expected.taxablePaise)
      out.push({ field: "itemLedger", expected: String(s * expected.taxablePaise), actual: String(sum) });
  }
  multiset(
    "line",
    wantLedgers,
    actual.ledgerLines
      .filter((l) => l.ledger !== expected.itemLedger)
      .map((l) => key(l.ledger, l.amountPaise)),
    out,
  );
  const party = actual.ledgerLines.find((l) => l.ledger === expected.party);
  const total = party ? Math.abs(party.amountPaise) : actual.totalPaise;
  if (total !== expected.totalPaise)
    out.push({ field: "total", expected: String(expected.totalPaise), actual: String(total) });
  return out;
}

/**
 * Read-back of a voucher change (rules 4 and 7). `found` is the voucher with the same GUID as read
 * now (null if it is gone); for an alteration, `byReference` is the voucher carrying our reference.
 * Returns null when the change isn't in Tally (yet), otherwise the differences (empty = verified).
 */
export function compareVoucherChange(
  c: VoucherChange,
  reference: string,
  found: VoucherRecord | null,
  byReference: VoucherRecord[],
): Mismatch[] | null {
  if (c.action === "delete") return found ? null : [];
  if (c.action === "cancel") {
    if (!found) return [{ field: "voucher", expected: "cancelled", actual: "no longer in Tally" }];
    if (!found.cancelled) return null;
    const out: Mismatch[] = [];
    if (found.voucherNumber !== c.voucherNumber)
      out.push({ field: "voucherNumber", expected: c.voucherNumber, actual: found.voucherNumber });
    return out;
  }
  // Alteration: the corrected voucher, with our reference, in place of the old one.
  const v = byReference[0];
  if (!v) return null;
  const r = c.replacement!;
  const out =
    r.kind === "itemVoucher" ? compareItemVoucher(r, reference, v) : compareVoucher(r, reference, v);
  if (v.guid !== c.guid)
    out.push({ field: "guid", expected: `${c.guid} (the original voucher)`, actual: v.guid ?? "(none)" });
  if (v.voucherNumber !== c.voucherNumber)
    out.push({ field: "voucherNumber", expected: c.voucherNumber, actual: v.voucherNumber });
  if (byReference.length > 1)
    out.push({
      field: "count",
      expected: "1 voucher",
      actual: `${byReference.length} vouchers with this reference`,
    });
  return out;
}

/** Read-back of a party's changed GST details. */
export function compareLedgerChange(expected: LedgerChange, actual: LedgerRecord): Mismatch[] {
  const out: Mismatch[] = [];
  const check = (field: string, e: string | null, a: string | null) => {
    if (!same(e, a)) out.push({ field, expected: e ?? "(none)", actual: a ?? "(none)" });
  };
  check("group", expected.group, actual.group);
  check("gstin", expected.after.gstin, actual.gstin?.toUpperCase() ?? null);
  check("state", expected.after.state, actual.state);
  check("gstRegistrationType", expected.after.registrationType, actual.gstRegistrationType);
  return out;
}
