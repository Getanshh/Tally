/**
 * Rates and GST from Tally's own masters (safety rule 2): Claude never supplies them.
 *
 * Rate (D2): the party's price level → the item's standard selling rate → refused.
 * Purchase orders: the item's standard cost on the date → refused (W18). Purchase invoices take
 * the rate of their purchase order (D7), debit notes that of the purchase invoice.
 * GST (D5): company and party in the same state → CGST + SGST, otherwise IGST; the item's GST
 * rate is the one applicable on the voucher date.
 * VERIFY-ON-TALLY (W12): price list slabs ("from" inclusive, "less than" exclusive) and dates.
 */
import { GST_DUTY_HEADS, NON_TAXABLE } from "@tally-bridge/tally-client";
import type { LedgerMaster } from "./masters";

export interface GstRateEntry {
  from: string;
  taxability: string | null;
  igstE2: number | null;
}
export interface DatedRate {
  from: string;
  rateE4: number;
  unit: string | null;
}
/** HSN/SAC code applicable from a date. */
export interface HsnEntry {
  from: string;
  code: string;
}
export interface PriceSlab {
  fromE4: number | null;
  belowE4: number | null;
  rateE4: number;
  unit: string | null;
  discountE2: number;
}
export interface PriceListEntry {
  priceLevel: string;
  from: string;
  slabs: PriceSlab[];
}

/** A stock item with what pricing needs, read fresh from Tally by the agent. */
export interface StockItemMaster {
  name: string;
  baseUnit: string | null;
  batchWise: boolean;
  gst: readonly GstRateEntry[];
  /** Dated HSN/SAC codes on the stock item (may be empty: Tally can take it from the group). */
  hsn?: readonly HsnEntry[];
  standardPrices: readonly DatedRate[];
  /** Standard purchase cost, dated (Tally: Stock Item → Standard Rates → Cost). */
  standardCosts: readonly DatedRate[];
  priceLists: readonly PriceListEntry[];
}

/** What item vouchers are checked against, besides the ledger masters. */
export interface ItemMasters {
  /** Company's state (D5), from Tally's company details. */
  companyState: string | null;
  /** Company's GSTIN, from Tally's company details (written on the invoice). */
  companyGstin?: string | null;
  godowns: readonly string[];
  /** Every stock item name (for exact matching and candidates). */
  itemNames: readonly string[];
  /** Full details of the items named in the proposal that exist. */
  items: ReadonlyMap<string, StockItemMaster>;
}

export type RateResult =
  | { ok: true; rateE4: number; discountE2: number; source: string; fallback: boolean }
  | { ok: false; message: string };

/** The item's HSN/SAC code applicable on `date`, or null when the item has none. */
export function hsnFor(item: StockItemMaster, date: string): string | null {
  return asOf(item.hsn ?? [], date)?.code ?? null;
}

/** The latest dated entry on or before `date`. */
function asOf<T extends { from: string }>(list: readonly T[], date: string): T | undefined {
  let best: T | undefined;
  for (const e of list) if (e.from <= date && (!best || e.from >= best.from)) best = e;
  return best;
}

export function rateFor(
  item: StockItemMaster,
  priceLevel: string | null,
  date: string,
  qtyE4: number,
): RateResult {
  const unitOk = (u: string | null) => !u || !item.baseUnit || u === item.baseUnit;
  let fallback = false;
  if (priceLevel) {
    const list = asOf(
      item.priceLists.filter((p) => p.priceLevel === priceLevel),
      date,
    );
    if (list) {
      const slab = list.slabs.find(
        (s) => (s.fromE4 === null || qtyE4 >= s.fromE4) && (s.belowE4 === null || qtyE4 < s.belowE4),
      );
      if (slab && unitOk(slab.unit))
        return {
          ok: true,
          rateE4: slab.rateE4,
          discountE2: slab.discountE2,
          source: `price level ${priceLevel} (from ${list.from})`,
          fallback: false,
        };
    }
    fallback = true;
  }
  const std = asOf(item.standardPrices, date);
  if (std && std.rateE4 > 0 && unitOk(std.unit))
    return {
      ok: true,
      rateE4: std.rateE4,
      discountE2: 0,
      source: `standard selling rate (from ${std.from})`,
      fallback,
    };
  return {
    ok: false,
    message: `${item.name} has no selling rate in Tally on ${date}${
      priceLevel ? ` (not in price level ${priceLevel}, and no standard rate)` : " (no standard rate)"
    }. Set the rate in Tally first; TallyBridge doesn't take rates from Claude.`,
  };
}

/**
 * Purchase order rate: the item's standard cost on the date. Never Claude's rate (rule 2).
 * VERIFY-ON-TALLY (W18): the right source for PO rates is an owner question.
 */
export function costFor(item: StockItemMaster, date: string): RateResult {
  const c = asOf(item.standardCosts, date);
  if (c && c.rateE4 > 0 && (!c.unit || !item.baseUnit || c.unit === item.baseUnit))
    return {
      ok: true,
      rateE4: c.rateE4,
      discountE2: 0,
      source: `standard cost (from ${c.from})`,
      fallback: false,
    };
  return {
    ok: false,
    message: `${item.name} has no standard cost in Tally on ${date}. Set it in Tally (Stock Item → Standard Rates → Cost) first; TallyBridge doesn't take purchase rates from Claude.`,
  };
}

export type GstResult = { ok: true; rateE2: number; taxable: boolean } | { ok: false; message: string };

/** The item's GST rate on `date` (IGST rate; CGST and SGST are half each). */
export function gstRateFor(item: StockItemMaster, date: string): GstResult {
  const g = asOf(item.gst, date);
  if (!g)
    return {
      ok: false,
      message: `${item.name} has no GST details in Tally on ${date}. Set its GST rate (or "Exempt") in Tally first.`,
    };
  if (g.taxability && (NON_TAXABLE as readonly string[]).includes(g.taxability))
    return { ok: true, rateE2: 0, taxable: false };
  if (g.igstE2 === null)
    return { ok: false, message: `${item.name}'s GST details in Tally (from ${g.from}) have no rate.` };
  return { ok: true, rateE2: g.igstE2, taxable: true };
}

export type GstHead = keyof typeof GST_DUTY_HEADS;

/** Is this ledger a GST tax ledger for the given head (Central / State / Integrated)? */
export function isGstLedgerFor(l: LedgerMaster, head: GstHead): boolean {
  if (l.taxType && l.taxType.toUpperCase() !== "GST") return false;
  return (GST_DUTY_HEADS[head] as readonly string[]).some(
    (h) => h.toLowerCase() === (l.gstDutyHead ?? "").toLowerCase(),
  );
}
