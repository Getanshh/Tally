/**
 * Vouchers with items.
 *   Sales side (Phase 2 step 2): sales invoices, credit notes (sales returns), sales orders.
 *   Purchase side (step 4): purchase orders, purchase invoices against a PO (D7), debit notes
 *   (purchase returns) against a purchase invoice.
 * Every name must match Tally exactly (rule 3); quantities are Claude's, but the rate, discount, GST
 * and totals are computed here from Tally (rule 2, D2, D5, D7). Godown on every line (D3).
 * Batch-tracked items are refused until batches are supported (D4, D13).
 */
import type {
  BillRef,
  InventoryVoucherClass,
  ItemLineInput,
  ItemVoucherClass,
  ItemVoucherProposal,
  PurchaseVoucherProposal,
  VoucherRef,
} from "@tally-bridge/protocol";
import { checkVoucherDate, checkVoucherType, type VoucherCheckOptions } from "./accounting-voucher";
import type { Checked, Issue } from "./check";
import { STATES_BY_CODE } from "./gstin";
import { isParty, type LedgerNature, type Masters } from "./masters";
import { MoneyError, formatRupees } from "./money";
import { candidates } from "./names";
import {
  costFor,
  gstRateFor,
  hsnFor,
  isGstLedgerFor,
  rateFor,
  type GstHead,
  type ItemMasters,
  type RateResult,
  type StockItemMaster,
} from "./pricing";
import {
  formatQuantity,
  formatRate,
  lineAmountPaise,
  parseQuantity,
  parseRateInput,
  percentOf,
} from "./quantity";

export interface ItemLine {
  item: string;
  unit: string;
  qtyE4: number;
  /** Rupees ×10⁴ per unit, from Tally. */
  rateE4: number;
  /** Percent ×100, from Tally. */
  discountE2: number;
  amountPaise: number;
  godown: string;
  /** IGST-equivalent GST rate ×100 on the voucher date (0 when exempt). */
  gstRateE2: number;
  /** HSN/SAC code on the voucher date, from the stock item; null when the item has none. */
  hsn: string | null;
  /** Where the rate came from, for the preview. */
  rateSource: string;
}

/** One row of the HSN/SAC summary printed on a GST invoice (display only; Tally keeps its own). */
export interface HsnSummaryLine {
  hsn: string | null;
  gstRateE2: number;
  taxablePaise: number;
  integratedPaise: number;
  centralPaise: number;
  statePaise: number;
}

export interface TaxLine {
  ledger: string;
  head: GstHead;
  amountPaise: number;
}

export interface ItemVoucher {
  kind: "itemVoucher";
  company: string;
  voucherClass: InventoryVoucherClass;
  voucherType: string;
  date: string;
  narration: string | null;
  party: string;
  partyState: string;
  companyState: string;
  interState: boolean;
  /** Party's GSTIN from its ledger (null for unregistered parties and cash). */
  partyGstin: string | null;
  /** Party's GST registration type from its ledger, if Tally gave one. */
  partyRegistrationType: string | null;
  /** Company's GSTIN from Tally's company details. */
  companyGstin: string | null;
  /** Sales ledger (sales side) or purchase ledger (purchase side) the items are booked to. */
  itemLedger: string;
  /** Party's bill-wise allocation; null for orders or parties without bill-wise details. */
  billRef: BillRef | null;
  /** Purchase invoice: the supplier's invoice number and date (Tally's Reference field). */
  supplierInvoice: { number: string; date: string } | null;
  /** Purchase invoice: the purchase order every line is against. */
  order: VoucherRef | null;
  /** Debit note: the purchase invoice the goods go back against. */
  againstInvoice: VoucherRef | null;
  items: ItemLine[];
  taxes: TaxLine[];
  /** Signed paise added to the total (positive = rounded up). */
  roundOff: { ledger: string; amountPaise: number } | null;
  taxablePaise: number;
  taxPaise: number;
  totalPaise: number;
  /** Per HSN/SAC and rate, for the preview and the printed invoice's summary. */
  hsnSummary: HsnSummaryLine[];
}

/**
 * HSN/SAC summary: taxable value and tax per (HSN, rate). Each row's tax is rounded on its own,
 * so the rows can differ from the voucher's tax lines by a paisa; the tax lines are authoritative.
 */
export function hsnSummaryOf(items: readonly ItemLine[], interState: boolean): HsnSummaryLine[] {
  const rows = new Map<string, HsnSummaryLine>();
  for (const l of items) {
    const key = `${l.hsn ?? ""}|${l.gstRateE2}`;
    const r = rows.get(key) ?? {
      hsn: l.hsn,
      gstRateE2: l.gstRateE2,
      taxablePaise: 0,
      integratedPaise: 0,
      centralPaise: 0,
      statePaise: 0,
    };
    r.taxablePaise += l.amountPaise;
    rows.set(key, r);
  }
  for (const r of rows.values()) {
    if (r.gstRateE2 === 0) continue;
    if (interState) r.integratedPaise = percentOf(r.taxablePaise, r.gstRateE2);
    else {
      r.centralPaise = percentOf(r.taxablePaise, r.gstRateE2, 2);
      r.statePaise = r.centralPaise;
    }
  }
  const byHsn = (a: string | null, b: string | null) =>
    a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1;
  return [...rows.values()].sort((a, b) => byHsn(a.hsn, b.hsn) || a.gstRateE2 - b.gstRateE2);
}

export const BASE_FOR_ITEM_CLASS: Readonly<Record<InventoryVoucherClass, string>> = {
  sales: "Sales",
  creditNote: "Credit Note",
  salesOrder: "Sales Order",
  purchaseOrder: "Purchase Order",
  purchase: "Purchase",
  debitNote: "Debit Note",
};

/** Sign of the item (and tax) lines in Tally: +1 = Credit (a sale), −1 = Debit (a purchase). VERIFY-ON-TALLY (W21). */
export const ITEM_SIGN: Readonly<Record<InventoryVoucherClass, 1 | -1>> = {
  sales: 1,
  salesOrder: 1,
  creditNote: -1,
  purchase: -1,
  purchaseOrder: -1,
  debitNote: 1,
};

const isPurchaseSide = (c: InventoryVoucherClass) =>
  c === "purchase" || c === "purchaseOrder" || c === "debitNote";
const isOrder = (c: InventoryVoucherClass) => c === "salesOrder" || c === "purchaseOrder";

export interface ItemCheckOptions extends VoucherCheckOptions {
  /** Our TB- reference: the default bill name of a sales invoice. */
  reference: string;
}

const HEAD_NAMES: Readonly<Record<GstHead, string>> = {
  central: "CGST (Central Tax)",
  state: "SGST (State Tax)",
  integrated: "IGST (Integrated Tax)",
};

/* ------------------------------------------------------------------ shared */

interface InventoryInput {
  voucherClass: InventoryVoucherClass;
  voucherType: string;
  date: string;
  party: string;
  ledger: string;
  items: readonly ItemLineInput[];
  gstLedgers?: Partial<Record<GstHead, string>> | undefined;
  roundOffLedger?: string | undefined;
  billRef?: BillRef | undefined;
  narration?: string | undefined;
}

interface InventoryRules {
  ledgerField: "salesLedger" | "purchaseLedger";
  ledgerNature: Extract<LedgerNature, "sales" | "purchase">;
  /** Bill reference when the party is bill-wise and none was given. */
  defaultBillRef: () => { ref: BillRef; warning?: string };
  /** The rate of one line, from Tally. */
  price: (item: StockItemMaster, qtyE4: number, priceLevel: string | null) => RateResult;
  issues: Issue[];
  warnings: string[];
  links: Pick<ItemVoucher, "supplierInvoice" | "order" | "againstInvoice">;
}

function checkInventory(
  p: InventoryInput,
  rules: InventoryRules,
  m: Masters,
  im: ItemMasters,
  opts: VoucherCheckOptions,
): Checked<ItemVoucher> {
  const issues = rules.issues;
  const warnings = rules.warnings;
  const purchaseSide = isPurchaseSide(p.voucherClass);
  const who = purchaseSide ? "supplier" : "customer";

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
        message: `${party.name} isn't a ${who} or cash ledger (it is under ${party.group}).`,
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
    if (isOrder(p.voucherClass)) {
      if (p.billRef) issues.push({ field: "billRef", message: "Orders don't take a bill reference." });
    } else if (billWise) {
      if (p.billRef) billRef = p.billRef;
      else {
        const d = rules.defaultBillRef();
        billRef = d.ref;
        if (d.warning) warnings.push(`${party.name}: ${d.warning}`);
      }
    } else if (p.billRef && p.billRef.type !== "onAccount") {
      issues.push({
        field: "billRef",
        message: `${party.name} doesn't keep bill-wise details, so a bill reference can't be used.`,
      });
    }
  }

  /* sales or purchase ledger */
  const field = rules.ledgerField;
  const kindWord = rules.ledgerNature;
  const ledger = m.ledger(p.ledger);
  const ledgersOfKind = () => m.ledgerNames.filter((n) => m.ledgerNature(n) === kindWord);
  if (!ledger)
    issues.push({
      field,
      message: `There is no ledger named exactly "${p.ledger}".`,
      candidates: candidates(ledgersOfKind(), p.ledger),
    });
  else if (m.ledgerNature(ledger.name) !== kindWord)
    issues.push({
      field,
      message: `${ledger.name} isn't a ${kindWord} ledger (it is under ${ledger.group}).`,
      candidates: candidates(ledgersOfKind(), p.ledger),
    });

  /* company state (D5) */
  if (!im.companyState)
    issues.push({
      field: "company",
      message: "The company's state isn't set in Tally, so GST can't be worked out.",
    });

  /* items */
  const lines: ItemLine[] = [];
  const priceLevel = purchaseSide ? null : (party?.priceLevel ?? null);
  p.items.forEach((li, i) => {
    const f = `items[${i}]`;
    const item = im.items.get(li.item);
    if (!im.itemNames.includes(li.item)) {
      issues.push({
        field: `${f}.item`,
        message: `There is no stock item named exactly "${li.item}".`,
        candidates: candidates(im.itemNames, li.item),
      });
      return;
    }
    if (!item) {
      issues.push({ field: `${f}.item`, message: `Couldn't read ${li.item}'s details from Tally.` });
      return;
    }
    const godown = im.godowns.includes(li.godown) ? li.godown : null;
    if (!godown)
      issues.push({
        field: `${f}.godown`,
        message: `There is no godown named exactly "${li.godown}".`,
        candidates: candidates(im.godowns, li.godown),
      });
    if (item.batchWise)
      issues.push({
        field: `${f}.item`,
        message: `${item.name} tracks batches; batch-wise items aren't supported by TallyBridge yet.`,
      });
    if (!item.baseUnit) {
      issues.push({ field: `${f}.item`, message: `${item.name} has no unit in Tally.` });
      return;
    }
    if (li.unit && li.unit !== item.baseUnit)
      issues.push({
        field: `${f}.unit`,
        message: `${item.name} is counted in ${item.baseUnit}, not "${li.unit}". Give the quantity in ${item.baseUnit}.`,
      });
    let qtyE4: number;
    try {
      qtyE4 = parseQuantity(li.quantity);
    } catch (err) {
      issues.push({
        field: `${f}.quantity`,
        message: `${item.name}: ${err instanceof MoneyError ? err.message : String(err)}`,
      });
      return;
    }
    const rate = rules.price(item, qtyE4, priceLevel);
    if (!rate.ok) {
      issues.push({ field: `${f}.rate`, message: rate.message });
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
      issues.push({ field: `${f}.item`, message: gst.message });
      return;
    }
    const amountPaise = lineAmountPaise(qtyE4, rate.rateE4, rate.discountE2);
    if (amountPaise <= 0) {
      issues.push({ field: `${f}.quantity`, message: `${item.name}: the line amount comes to zero.` });
      return;
    }
    if (!godown) return;
    const hsn = hsnFor(item, p.date);
    if (!hsn && gst.rateE2 > 0)
      warnings.push(
        `${item.name} has no HSN/SAC code on its stock item; Tally may take it from the stock group or company. Check the printed invoice.`,
      );
    lines.push({
      item: item.name,
      unit: item.baseUnit,
      qtyE4,
      rateE4: rate.rateE4,
      discountE2: rate.discountE2,
      amountPaise,
      godown,
      gstRateE2: gst.rateE2,
      hsn,
      rateSource: rate.source,
    });
  });

  if (issues.length > 0 || lines.length !== p.items.length || !party || !ledger || !vt)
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
    let taxLedger: string | undefined;
    if (named) {
      const l = m.ledger(named);
      if (!l || !isGstLedgerFor(l, head))
        issues.push({
          field: `gstLedgers.${head}`,
          message: `"${named}" isn't a ${HEAD_NAMES[head]} ledger in Tally.`,
          candidates: all.length ? all : candidates(m.ledgerNames, named),
        });
      else taxLedger = l.name;
    } else if (all.length === 1) taxLedger = all[0];
    else
      issues.push({
        field: `gstLedgers.${head}`,
        message: all.length
          ? `Tally has several ${HEAD_NAMES[head]} ledgers; say which one to use.`
          : `Tally has no ${HEAD_NAMES[head]} ledger (Duties & Taxes, type GST).`,
        ...(all.length ? { candidates: all } : {}),
      });
    if (taxLedger) taxes.push({ ledger: taxLedger, head, amountPaise });
  }

  const taxablePaise = lines.reduce((s, l) => s + l.amountPaise, 0);
  const taxPaise = taxes.reduce((s, t) => s + t.amountPaise, 0);
  let roundOff: ItemVoucher["roundOff"] = null;
  let totalPaise = taxablePaise + taxPaise;
  if (p.roundOffLedger) {
    const ro = m.ledger(p.roundOffLedger);
    const bad = (n: string) =>
      ["debtor", "creditor", "cash", "bank", "bankOD", "tax", "sales", "purchase"].includes(n);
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
      partyGstin: party.gstin ?? null,
      partyRegistrationType: party.gstRegistrationType ?? null,
      companyGstin: im.companyGstin ?? null,
      itemLedger: ledger.name,
      billRef,
      ...rules.links,
      items: lines,
      taxes,
      roundOff,
      taxablePaise,
      taxPaise,
      totalPaise,
      hsnSummary: hsnSummaryOf(lines, interState),
    },
  };
}

/* -------------------------------------------------------------- sales side */

export function checkItemVoucher(
  p: ItemVoucherProposal,
  m: Masters,
  im: ItemMasters,
  opts: ItemCheckOptions,
): Checked<ItemVoucher> {
  const cls: ItemVoucherClass = p.voucherClass;
  return checkInventory(
    { ...p, ledger: p.salesLedger },
    {
      ledgerField: "salesLedger",
      ledgerNature: "sales",
      defaultBillRef: () =>
        cls === "sales"
          ? { ref: { type: "new", name: opts.reference } }
          : {
              ref: { type: "onAccount" },
              warning: 'credit note recorded "On Account" (no invoice reference given).',
            },
      price: (item, qtyE4, priceLevel) => rateFor(item, priceLevel, p.date, qtyE4),
      issues: [],
      warnings: [],
      links: { supplierInvoice: null, order: null, againstInvoice: null },
    },
    m,
    im,
    opts,
  );
}

/* ----------------------------------------------------------- purchase side */

/** One item line of a voucher already in Tally (a PO, or a purchase invoice). */
export interface LinkedLine {
  item: string;
  qtyE4: number;
  rateE4: number;
  discountE2: number;
}

/** A purchase order or purchase invoice read from Tally by the agent. */
export interface LinkedVoucher {
  voucherNumber: string;
  date: string;
  voucherType: string;
  party: string | null;
  /** Supplier's invoice number (purchase invoices). */
  reference: string | null;
  cancelled: boolean;
  lines: readonly LinkedLine[];
  /** Quantity per item already used: invoiced against the PO, or returned against the invoice. */
  usedE4: ReadonlyMap<string, number>;
}

export interface PurchaseLinks {
  /** The PO named by a purchase invoice; null = not found in Tally. */
  order?: LinkedVoucher | null;
  /** The purchase invoice named by a debit note; null = not found in Tally. */
  original?: LinkedVoucher | null;
  /** An existing purchase from the same supplier with the same supplier invoice number. */
  supplierInvoiceTaken?: { voucherNumber: string; date: string } | null;
}

/** Rate and remaining quantity of an item on a linked voucher. */
function fromLinked(
  doc: LinkedVoucher,
  what: string,
  item: StockItemMaster,
  qtyE4: number,
  requested: Map<string, number>,
): RateResult {
  const ls = doc.lines.filter((l) => l.item === item.name);
  if (ls.length === 0)
    return { ok: false, message: `${item.name} isn't on ${what} ${doc.voucherNumber} (${doc.date}).` };
  const first = ls[0]!;
  if (ls.some((l) => l.rateE4 !== first.rateE4 || l.discountE2 !== first.discountE2))
    return {
      ok: false,
      message: `${item.name} is on ${what} ${doc.voucherNumber} at more than one rate; TallyBridge can't tell which applies yet.`,
    };
  const total = ls.reduce((s, l) => s + l.qtyE4, 0);
  const left = total - (doc.usedE4.get(item.name) ?? 0);
  const asked = (requested.get(item.name) ?? 0) + qtyE4;
  requested.set(item.name, asked);
  if (asked > left)
    return {
      ok: false,
      message:
        `${item.name}: only ${formatQuantity(Math.max(left, 0))} ${item.baseUnit ?? ""} left on ${what} ${doc.voucherNumber} (of ${formatQuantity(total)}), but ${formatQuantity(asked)} asked.`.replace(
          /\s+,/g,
          ",",
        ),
    };
  return {
    ok: true,
    rateE4: first.rateE4,
    discountE2: first.discountE2,
    source: `${what} ${doc.voucherNumber} of ${doc.date}`,
    fallback: false,
  };
}

export function checkPurchaseVoucher(
  p: PurchaseVoucherProposal,
  m: Masters,
  im: ItemMasters,
  links: PurchaseLinks,
  opts: ItemCheckOptions,
): Checked<ItemVoucher> {
  const issues: Issue[] = [];
  const warnings: string[] = [];
  const requested = new Map<string, number>();
  const sameParty = (doc: LinkedVoucher) => (doc.party ?? "") === p.party;
  let price: InventoryRules["price"] = () => ({ ok: false, message: "No rate source." });
  let defaultBillRef: InventoryRules["defaultBillRef"] = () => ({ ref: { type: "onAccount" } });
  const notFor = (field: string, label: string) =>
    issues.push({
      field,
      message: `${label} only applies to ${field === "purchaseOrder" || field === "supplierInvoice" ? "purchase invoices" : "debit notes"}.`,
    });

  if (p.voucherClass !== "purchase") {
    if (p.purchaseOrder) notFor("purchaseOrder", "A purchase order");
    if (p.supplierInvoice) notFor("supplierInvoice", "A supplier invoice number");
  }
  if (p.voucherClass !== "debitNote" && p.purchaseInvoice)
    notFor("purchaseInvoice", "The purchase invoice returned against");

  switch (p.voucherClass) {
    case "purchaseOrder":
      price = (item) => costFor(item, p.date);
      break;

    case "purchase": {
      if (!p.purchaseOrder)
        issues.push({
          field: "purchaseOrder",
          message: "Purchase invoices must be against a purchase order (D7): give the PO's number and date.",
        });
      if (!p.supplierInvoice)
        issues.push({ field: "supplierInvoice", message: "Give the supplier's invoice number and date." });
      else {
        if (p.supplierInvoice.date > p.date)
          issues.push({
            field: "supplierInvoice.date",
            message: `The supplier's invoice date (${p.supplierInvoice.date}) is after the entry date (${p.date}).`,
          });
        if (links.supplierInvoiceTaken)
          issues.push({
            field: "supplierInvoice.number",
            message: `Supplier invoice ${p.supplierInvoice.number} from ${p.party} is already in Tally (voucher ${links.supplierInvoiceTaken.voucherNumber} of ${links.supplierInvoiceTaken.date}). Nothing is entered twice.`,
          });
      }
      const order = links.order;
      if (p.purchaseOrder && !order)
        issues.push({
          field: "purchaseOrder",
          message: `There is no purchase order number ${p.purchaseOrder.voucherNumber} dated ${p.purchaseOrder.date} in Tally.`,
        });
      if (order) {
        if (m.baseVoucherType(order.voucherType) !== "Purchase Order")
          issues.push({
            field: "purchaseOrder",
            message: `${order.voucherType} ${order.voucherNumber} isn't a purchase order.`,
          });
        if (order.cancelled)
          issues.push({
            field: "purchaseOrder",
            message: `Purchase order ${order.voucherNumber} is cancelled.`,
          });
        if (!sameParty(order))
          issues.push({
            field: "purchaseOrder",
            message: `Purchase order ${order.voucherNumber} is for ${order.party ?? "another party"}, not ${p.party}.`,
          });
        if (order.date > p.date)
          issues.push({
            field: "purchaseOrder",
            message: `Purchase order ${order.voucherNumber} is dated after this invoice.`,
          });
        price = (item, qtyE4) => fromLinked(order, "purchase order", item, qtyE4, requested);
      }
      const inv = p.supplierInvoice;
      defaultBillRef = () => ({ ref: inv ? { type: "new", name: inv.number } : { type: "onAccount" } });
      break;
    }

    case "debitNote": {
      const orig = links.original;
      if (!p.purchaseInvoice)
        issues.push({
          field: "purchaseInvoice",
          message:
            "Give the purchase invoice the goods go back against (its voucher number and date in Tally): the rates come from it.",
        });
      else if (!orig)
        issues.push({
          field: "purchaseInvoice",
          message: `There is no purchase invoice number ${p.purchaseInvoice.voucherNumber} dated ${p.purchaseInvoice.date} in Tally.`,
        });
      if (orig) {
        if (m.baseVoucherType(orig.voucherType) !== "Purchase")
          issues.push({
            field: "purchaseInvoice",
            message: `${orig.voucherType} ${orig.voucherNumber} isn't a purchase invoice.`,
          });
        if (orig.cancelled)
          issues.push({
            field: "purchaseInvoice",
            message: `Purchase invoice ${orig.voucherNumber} is cancelled.`,
          });
        if (!sameParty(orig))
          issues.push({
            field: "purchaseInvoice",
            message: `Purchase invoice ${orig.voucherNumber} is from ${orig.party ?? "another party"}, not ${p.party}.`,
          });
        if (orig.date > p.date)
          issues.push({
            field: "purchaseInvoice",
            message: `Purchase invoice ${orig.voucherNumber} is dated after this debit note.`,
          });
        price = (item, qtyE4) => fromLinked(orig, "purchase invoice", item, qtyE4, requested);
        warnings.push(
          "Earlier debit notes against the same purchase invoice aren't subtracted yet: check that these goods weren't returned already.",
        );
      }
      defaultBillRef = () =>
        orig?.reference
          ? { ref: { type: "against", name: orig.reference } }
          : {
              ref: { type: "onAccount" },
              warning: 'debit note recorded "On Account" (the purchase invoice has no bill reference).',
            };
      break;
    }
  }

  return checkInventory(
    { ...p, ledger: p.purchaseLedger },
    {
      ledgerField: "purchaseLedger",
      ledgerNature: "purchase",
      defaultBillRef,
      price,
      issues,
      warnings,
      links: {
        supplierInvoice: p.voucherClass === "purchase" ? (p.supplierInvoice ?? null) : null,
        order: p.voucherClass === "purchase" ? (p.purchaseOrder ?? null) : null,
        againstInvoice: p.voucherClass === "debitNote" ? (p.purchaseInvoice ?? null) : null,
      },
    },
    m,
    im,
    opts,
  );
}

/* ------------------------------------------------------------------- words */

export const ITEM_CLASS_WORDS: Readonly<Record<InventoryVoucherClass, string>> = {
  sales: "Sales invoice",
  creditNote: "Credit note",
  salesOrder: "Sales order",
  purchaseOrder: "Purchase order",
  purchase: "Purchase invoice",
  debitNote: "Debit note",
};

/** One line for Claude and the history. */
export function itemVoucherSentence(v: ItemVoucher): string {
  const toFrom = isPurchaseSide(v.voucherClass) ? "from" : "to";
  return `${ITEM_CLASS_WORDS[v.voucherClass]} (${v.voucherType}) on ${v.date} ${toFrom} ${v.party}: ${v.items.length} item(s), taxable ${formatRupees(
    v.taxablePaise,
  )}, GST ${formatRupees(v.taxPaise)}, total ${formatRupees(v.totalPaise)}`;
}

/**
 * What goes in Tally's Reference, Reference date and Narration fields.
 * Normally Reference = our TB- reference (D8). On a purchase invoice Tally's Reference is the
 * supplier's invoice number (people search and print it), so our reference goes in the narration
 * instead and the agent's idempotency lookup matches either. VERIFY-ON-TALLY (W20).
 */
export function voucherHeaderFor(
  v: Pick<ItemVoucher, "voucherClass" | "supplierInvoice" | "narration">,
  reference: string,
): { reference: string; referenceDate: string | null; narration: string | null } {
  if (v.voucherClass === "purchase" && v.supplierInvoice)
    return {
      reference: v.supplierInvoice.number,
      referenceDate: v.supplierInvoice.date,
      narration: v.narration ? `${v.narration} [${reference}]` : `[${reference}]`,
    };
  return { reference, referenceDate: null, narration: v.narration };
}
