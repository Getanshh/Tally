/**
 * Safety rule 7: after every post, read it back and compare. Any difference is FAILED_VERIFY,
 * shown loudly; nothing is ever fixed automatically.
 */
import type { AccountingVoucher, NewParty } from "@tally-bridge/core";
import type { LedgerRecord, VoucherRecord } from "@tally-bridge/tally-client";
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
