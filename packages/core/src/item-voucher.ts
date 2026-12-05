/**
 * Vouchers with items, sales side (Phase 2 step 2): sales invoices, credit notes (sales returns)
 * and sales orders. Every name must match Tally exactly (rule 3); quantities are Claude's, but the
 * rate, discount, GST and totals are computed here from Tally's masters (rule 2, D2, D5). Godown
 * on every line (D3). Batch-tracked items are refused until batches are supported (D4, D13).
 */
import type { BillRef, ItemVoucherClass, ItemVoucherProposal } from "@tally-bridge/protocol";
import { checkVoucherDate, checkVoucherType, type VoucherCheckOptions } from "./accounting-voucher";
import type { Checked, Issue } from "./check";
import { STATES_BY_CODE } from "./gstin";
import { isParty, type Masters } from "./masters";
import { MoneyError, formatRupees } from "./money";
import { candidates } from "./names";
import { gstRateFor, isGstLedgerFor, rateFor, type GstHead, type ItemMasters } from "./pricing";
import { formatRate, lineAmountPaise, parseQuantity, parseRateInput, percentOf } from "./quantity";

export interface ItemLine {
  item: string;
  unit: string;
  qtyE4: number;
  /** Rupees ×10⁴ per unit, from Tally. */
  rateE4: number;
  /** Percent ×100, from Tally's price list. */
  discountE2: number;
  amountPaise: number;
  godown: string;
  /** IGST-equivalent GST rate ×100 on the voucher date (0 when exempt). */
  gstRateE2: number;
  /** Where the rate came from, for the preview. */
  rateSource: string;
}

export interface TaxLine {
  ledger: string;
  head: GstHead;
  amountPaise: number;
}

export interface ItemVoucher {
  kind: "itemVoucher";
  company: string;
  voucherClass: ItemVoucherClass;
  voucherType: string;
  date: string;
  narration: string | null;
  party: string;
  partyState: string;
  companyState: string;
  interState: boolean;
  salesLedger: string;
  /** Party's bill-wise allocation; null for orders or parties without bill-wise details. */
  billRef: BillRef | null;
  items: ItemLine[];
  taxes: TaxLine[];
  /** Signed paise added to the total (positive = rounded up). */
  roundOff: { ledger: string; amountPaise: number } | null;
  taxablePaise: number;
  taxPaise: number;
  totalPaise: number;
}

export const BASE_FOR_ITEM_CLASS: Readonly<Record<ItemVoucherClass, string>> = {
  sales: "Sales",
  creditNote: "Credit Note",
  salesOrder: "Sales Order",
};

export interface ItemCheckOptions extends VoucherCheckOptions {
  /** Our TB- reference: the default bill name of a sales invoice. */
  reference: string;
}

const HEAD_NAMES: Readonly<Record<GstHead, string>> = {
  central: "CGST (Central Tax)",
  state: "SGST (State Tax)",
  integrated: "IGST (Integrated Tax)",
};

export function checkItemVoucher(
  p: ItemVoucherProposal,
  m: Masters,
  im: ItemMasters,
  opts: ItemCheckOptions,
): Checked<ItemVoucher> {
  const issues: Issue[] = [];
  const warnings: string[] = [];

  const vt = checkVoucherType(p.voucherType, BASE_FOR_ITEM_CLASS[p.voucherClass], m, issues);
  checkVoucherDate(p.date, m, opts, issues, warnings);

  /* party */
  const party = m.ledger(p.party);
  let partyState: string | null = null;
  let billRef: BillRef | null = null;
  if (!party) {
    issues.push({
      field: "party",
      message: `There is no ledger named exactly "${p.party}".`,
      candidates: candidates(
        m.ledgerNames.filter((n) => isParty(m.ledgerNature(n))),
        p.party,
      ),
    });
  } else {
    const nature = m.ledgerNature(party.name);
    if (!isParty(nature) && nature !== "cash") {
      issues.push({
        field: "party",
        message: `${party.name} isn't a customer or cash ledger (it is under ${party.group}).`,
      });
    }
    partyState =
      nature === "cash"
        ? im.companyState
        : party.state || (party.gstin ? (STATES_BY_CODE[party.gstin.slice(0, 2)] ?? null) : null);
    if (!partyState && nature !== "cash")
      issues.push({
        field: "party",
        message: `${party.name} has no state or GSTIN in Tally, so CGST/SGST vs IGST can't be decided. Set the party's state in Tally first.`,
      });
    const billWise = isParty(nature) && party.billWise === true;
    if (p.voucherClass === "salesOrder") {
      if (p.billRef) issues.push({ field: "billRef", message: "Orders don't take a bill reference." });
    } else if (billWise) {
      if (p.billRef) billRef = p.billRef;
      else if (p.voucherClass === "sales") billRef = { type: "new", name: opts.reference };
      else {
        billRef = { type: "onAccount" };
        warnings.push(`${party.name}: credit note recorded "On Account" (no invoice reference given).`);
      }
    } else if (p.billRef && p.billRef.type !== "onAccount") {
      issues.push({
        field: "billRef",
        message: `${party.name} doesn't keep bill-wise details, so a bill reference can't be used.`,
      });
    }
  }

  /* sales ledger */
  const sales = m.ledger(p.salesLedger);
  const salesLedgers = () => m.ledgerNames.filter((n) => m.ledgerNature(n) === "sales");
  if (!sales)
    issues.push({
      field: "salesLedger",
      message: `There is no ledger named exactly "${p.salesLedger}".`,
      candidates: candidates(salesLedgers(), p.salesLedger),
    });
  else if (m.ledgerNature(sales.name) !== "sales")
    issues.push({
      field: "salesLedger",
      message: `${sales.name} isn't a sales ledger (it is under ${sales.group}).`,
      candidates: candidates(salesLedgers(), p.salesLedger),
    });

  /* company state (D5) */
  if (!im.companyState)
    issues.push({
      field: "company",
      message: "The company's state isn't set in Tally, so GST can't be worked out.",
    });

  /* items */
  const lines: ItemLine[] = [];
  const priceLevel = party?.priceLevel ?? null;
  p.items.forEach((li, i) => {
    const field = `items[${i}]`;
    const item = im.items.get(li.item);
    if (!im.itemNames.includes(li.item)) {
      issues.push({
        field: `${field}.item`,
        message: `There is no stock item named exactly "${li.item}".`,
        candidates: candidates(im.itemNames, li.item),
      });
      return;
    }
    if (!item) {
      issues.push({ field: `${field}.item`, message: `Couldn't read ${li.item}'s details from Tally.` });
      return;
    }
    const godown = im.godowns.includes(li.godown) ? li.godown : null;
    if (!godown)
      issues.push({
        field: `${field}.godown`,
        message: `There is no godown named exactly "${li.godown}".`,
        candidates: candidates(im.godowns, li.godown),
      });
    if (item.batchWise)
      issues.push({
        field: `${field}.item`,
        message: `${item.name} tracks batches; batch-wise items aren't supported by TallyBridge yet.`,
      });
    if (!item.baseUnit) {
      issues.push({ field: `${field}.item`, message: `${item.name} has no unit in Tally.` });
      return;
    }
    if (li.unit && li.unit !== item.baseUnit)
      issues.push({
        field: `${field}.unit`,
        message: `${item.name} is counted in ${item.baseUnit}, not "${li.unit}". Give the quantity in ${item.baseUnit}.`,
      });
    let qtyE4: number;
    try {
      qtyE4 = parseQuantity(li.quantity);
    } catch (err) {
      issues.push({
        field: `${field}.quantity`,
        message: `${item.name}: ${err instanceof MoneyError ? err.message : String(err)}`,
      });
      return;
    }
    const rate = rateFor(item, priceLevel, p.date, qtyE4);
    if (!rate.ok) {
      issues.push({ field: `${field}.rate`, message: rate.message });
      return;
    }
    if (rate.fallback)
      warnings.push(
        `${item.name} isn't in ${party?.name}'s price level ${priceLevel}; the standard rate is used.`,
      );
    if (li.rate !== undefined) {
      try {
        const claimed = parseRateInput(li.rate);
        if (claimed !== rate.rateE4)
          warnings.push(
            `${item.name}: the rate mentioned (${formatRate(claimed)}) differs from Tally's (${formatRate(rate.rateE4)}, ${rate.source}). Tally's rate is used.`,
          );
      } catch {
        warnings.push(
          `${item.name}: the rate mentioned (${String(li.rate)}) isn't a number; Tally's rate is used.`,
        );
      }
    }
    const gst = gstRateFor(item, p.date);
    if (!gst.ok) {
      issues.push({ field: `${field}.item`, message: gst.message });
      return;
    }
    const amountPaise = lineAmountPaise(qtyE4, rate.rateE4, rate.discountE2);
    if (amountPaise <= 0) {
      issues.push({ field: `${field}.quantity`, message: `${item.name}: the line amount comes to zero.` });
      return;
    }
    if (!godown) return;
    lines.push({
      item: item.name,
      unit: item.baseUnit,
      qtyE4,
      rateE4: rate.rateE4,
      discountE2: rate.discountE2,
      amountPaise,
      godown,
      gstRateE2: gst.rateE2,
      rateSource: rate.source,
    });
  });

  if (issues.length > 0 || lines.length !== p.items.length || !party || !sales || !vt)
    return { ok: false, issues, warnings };

  /* GST: per rate, then per head (W13: Tally's rounding per ledger, VERIFY V5) */
  const companyState = im.companyState!;
  const interState = partyState !== companyState;
  const byRate = new Map<number, number>();
  for (const l of lines) byRate.set(l.gstRateE2, (byRate.get(l.gstRateE2) ?? 0) + l.amountPaise);
  const headTotals = new Map<GstHead, number>();
  for (const [rateE2, taxable] of byRate) {
    if (rateE2 === 0) continue;
    if (interState)
      headTotals.set("integrated", (headTotals.get("integrated") ?? 0) + percentOf(taxable, rateE2));
    else {
      const half = percentOf(taxable, rateE2, 2);
      headTotals.set("central", (headTotals.get("central") ?? 0) + half);
      headTotals.set("state", (headTotals.get("state") ?? 0) + half);
    }
  }
  const taxes: TaxLine[] = [];
  for (const [head, amountPaise] of headTotals) {
    if (amountPaise === 0) continue;
    const named = p.gstLedgers?.[head];
    const all = m.snapshot.ledgers.filter((l) => isGstLedgerFor(l, head)).map((l) => l.name);
    let ledger: string | undefined;
    if (named) {
      const l = m.ledger(named);
      if (!l || !isGstLedgerFor(l, head))
        issues.push({
          field: `gstLedgers.${head}`,
          message: `"${named}" isn't a ${HEAD_NAMES[head]} ledger in Tally.`,
          candidates: all.length ? all : candidates(m.ledgerNames, named),
        });
      else ledger = l.name;
    } else if (all.length === 1) ledger = all[0];
    else
      issues.push({
        field: `gstLedgers.${head}`,
        message: all.length
          ? `Tally has several ${HEAD_NAMES[head]} ledgers; say which one to use.`
          : `Tally has no ${HEAD_NAMES[head]} ledger (Duties & Taxes, type GST).`,
        ...(all.length ? { candidates: all } : {}),
      });
    if (ledger) taxes.push({ ledger, head, amountPaise });
  }

  const taxablePaise = lines.reduce((s, l) => s + l.amountPaise, 0);
  const taxPaise = taxes.reduce((s, t) => s + t.amountPaise, 0);
  let roundOff: ItemVoucher["roundOff"] = null;
  let totalPaise = taxablePaise + taxPaise;
  if (p.roundOffLedger) {
    const ro = m.ledger(p.roundOffLedger);
    const bad = (n: string) => ["debtor", "creditor", "cash", "bank", "bankOD", "tax", "sales"].includes(n);
    if (!ro)
      issues.push({
        field: "roundOffLedger",
        message: `There is no ledger named exactly "${p.roundOffLedger}".`,
        candidates: candidates(m.ledgerNames, p.roundOffLedger),
      });
    else if (bad(m.ledgerNature(ro.name)))
      issues.push({ field: "roundOffLedger", message: `${ro.name} can't be used for rounding off.` });
    else {
      const rounded = Math.floor((totalPaise + 50) / 100) * 100;
      if (rounded !== totalPaise) roundOff = { ledger: ro.name, amountPaise: rounded - totalPaise };
      totalPaise = rounded;
    }
  }
  if (issues.length > 0) return { ok: false, issues, warnings };

  return {
    ok: true,
    warnings,
    value: {
      kind: "itemVoucher",
      company: m.snapshot.company,
      voucherClass: p.voucherClass,
      voucherType: vt.name,
      date: p.date,
      narration: p.narration?.trim() || null,
      party: party.name,
      partyState: partyState ?? companyState,
      companyState,
      interState,
      salesLedger: sales.name,
      billRef,
      items: lines,
      taxes,
      roundOff,
      taxablePaise,
      taxPaise,
      totalPaise,
    },
  };
}

/** One line for Claude and the history. */
export function itemVoucherSentence(v: ItemVoucher): string {
  const what = { sales: "Sales invoice", creditNote: "Credit note", salesOrder: "Sales order" }[
    v.voucherClass
  ];
  return `${what} (${v.voucherType}) on ${v.date} to ${v.party}: ${v.items.length} item(s), taxable ${formatRupees(
    v.taxablePaise,
  )}, GST ${formatRupees(v.taxPaise)}, total ${formatRupees(v.totalPaise)}`;
}
