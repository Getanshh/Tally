/**
 * Parsers that turn Tally export responses into compact, typed records.
 * Shapes observed on the real TallyPrime 6 TEST company (2026-12-02); see docs/VERIFY.md.
 */
import { attrOf, asArray, findAll, isNode, textOf, type XmlNode, type XmlValue } from "./xml/parse";
import {
  fromTallyDate,
  parseScaledDecimal,
  parseTallyAmount,
  parseTallyQuantity,
  parseTallyRate,
} from "./values";
import { RESPONSE_ELEMENTS } from "./names";

const txt = (node: XmlNode, tag: string): string => (textOf(node[tag]) ?? "").trim();
/** Tally prefixes reserved names with &#4; which we strip; trim what is left. */
const clean = (s: string): string => s.replace(/\s+/g, " ").trim();
const amount = (node: XmlNode, tag: string): number => {
  const t = txt(node, tag);
  try {
    return t ? parseTallyAmount(t) : 0;
  } catch {
    return 0;
  }
};
const isoOrNull = (s: string): string | null => {
  if (!s) return null;
  try {
    return fromTallyDate(s);
  } catch {
    return null;
  }
};
const yes = (node: XmlNode, tag: string): boolean => txt(node, tag).toLowerCase() === "yes";
const nameOf = (node: XmlNode): string => clean(attrOf(node, "NAME") ?? txt(node, "NAME"));

/** The entry of a dated list (e.g. GST or HSN history) with the latest APPLICABLEFROM. */
function latest(list: XmlValue | undefined): XmlNode | undefined {
  let best: XmlNode | undefined;
  let bestDate = "";
  for (const e of asArray(list)) {
    if (!isNode(e)) continue;
    const d = txt(e, "APPLICABLEFROM");
    if (!best || d >= bestDate) {
      best = e;
      bestDate = d;
    }
  }
  return best;
}

/* ---------------------------------------------------------------- ledgers */

export interface LedgerRecord {
  name: string;
  guid: string | null;
  group: string;
  gstin: string | null;
  state: string | null;
  priceLevel: string | null;
  /** Signed paise: negative = Debit (e.g. a customer who owes us), positive = Credit. */
  closingBalancePaise: number;
  /** Bill-wise details on; null when the response didn't include the flag. */
  billWise: boolean | null;
  /** Tax ledgers: e.g. "GST". */
  taxType: string | null;
  /** GST tax ledgers: "Central Tax", "State Tax", "Integrated Tax" (W13). */
  gstDutyHead: string | null;
  /** Changes on every alteration; a change request is refused if it moved (rule 4). */
  alterId: string | null;
  /** Latest GST registration type, e.g. "Regular" or "Unregistered". */
  gstRegistrationType: string | null;
}

export function parseLedgers(root: XmlNode): LedgerRecord[] {
  return findAll(root, RESPONSE_ELEMENTS.LEDGER)
    .filter(isNode)
    .map((n) => {
      const reg = latest(n["LEDGSTREGDETAILS.LIST"]);
      const gstin = (reg ? txt(reg, "GSTIN") : "") || txt(n, "PARTYGSTIN");
      return {
        name: nameOf(n),
        guid: txt(n, "GUID") || null,
        group: clean(txt(n, "PARENT")),
        gstin: gstin || null,
        state: clean(txt(n, "LEDSTATENAME")) || null,
        priceLevel: clean(txt(n, "PRICELEVEL")) || null,
        closingBalancePaise: amount(n, "CLOSINGBALANCE"),
        billWise: txt(n, "ISBILLWISEON") ? yes(n, "ISBILLWISEON") : null,
        taxType: clean(txt(n, "TAXTYPE")) || null,
        gstDutyHead: clean(txt(n, "GSTDUTYHEAD")) || null,
        alterId: txt(n, "ALTERID").trim() || null,
        gstRegistrationType: (reg ? clean(txt(reg, "GSTREGISTRATIONTYPE")) : "") || null,
      };
    })
    .filter((l) => l.name !== "");
}

/* ---------------------------------------------------- groups, voucher types */

/** Reserved names of predefined masters; Tally marks the "Primary" root with &#4; (stripped). */
const reserved = (n: XmlNode): string | null => clean(attrOf(n, "RESERVEDNAME") ?? "") || null;
const parentOf = (n: XmlNode): string | null => clean(txt(n, "PARENT")) || null;

export interface GroupRecord {
  name: string;
  parent: string | null;
  reservedName: string | null;
}

export function parseGroups(root: XmlNode): GroupRecord[] {
  return findAll(root, RESPONSE_ELEMENTS.GROUP)
    .filter(isNode)
    .map((n) => ({ name: nameOf(n), parent: parentOf(n), reservedName: reserved(n) }))
    .filter((g) => g.name !== "");
}

export interface VoucherTypeRecord {
  name: string;
  parent: string | null;
  reservedName: string | null;
  /** Tally omits ISACTIVE on some types; treated as active then. */
  active: boolean;
  numbering: string | null;
}

export function parseVoucherTypes(root: XmlNode): VoucherTypeRecord[] {
  return findAll(root, RESPONSE_ELEMENTS.VOUCHER_TYPE)
    .filter(isNode)
    .map((n) => ({
      name: nameOf(n),
      parent: parentOf(n),
      reservedName: reserved(n),
      active: txt(n, "ISACTIVE") ? yes(n, "ISACTIVE") : true,
      numbering: clean(txt(n, "NUMBERINGMETHOD")) || null,
    }))
    .filter((v) => v.name !== "");
}

/* ------------------------------------------------------------ stock items */

export interface StockItemRecord {
  name: string;
  guid: string | null;
  group: string;
  baseUnit: string | null;
  hsn: string | null;
  /** Latest IGST rate in percent (e.g. 18), or null if not set on the item. */
  gstRatePercent: number | null;
  /** As Tally writes it, e.g. "-8 UNIT". */
  closingQuantity: string | null;
  closingValuePaise: number;
}

function igstRate(item: XmlNode): number | null {
  const g = latest(item["GSTDETAILS.LIST"]);
  if (!g) return null;
  for (const sw of asArray(g["STATEWISEDETAILS.LIST"])) {
    if (!isNode(sw)) continue;
    for (const r of asArray(sw["RATEDETAILS.LIST"])) {
      if (!isNode(r) || txt(r, "GSTRATEDUTYHEAD") !== "IGST") continue;
      const n = Number(txt(r, "GSTRATE"));
      return Number.isFinite(n) ? n : null;
    }
  }
  return null;
}

export function parseStockItems(root: XmlNode): StockItemRecord[] {
  return findAll(root, RESPONSE_ELEMENTS.STOCK_ITEM)
    .filter(isNode)
    .map((n) => {
      const hsn = latest(n["HSNDETAILS.LIST"]);
      return {
        name: nameOf(n),
        guid: txt(n, "GUID") || null,
        group: clean(txt(n, "PARENT")),
        baseUnit: clean(txt(n, "BASEUNITS")) || null,
        hsn: (hsn ? txt(hsn, "HSNCODE") : "") || null,
        gstRatePercent: igstRate(n),
        closingQuantity: clean(txt(n, "CLOSINGBALANCE")) || null,
        closingValuePaise: amount(n, "CLOSINGVALUE"),
      };
    })
    .filter((i) => i.name !== "");
}

/* ------------------------------------------------- stock item details */

export interface GstRateEntry {
  /** ISO date the rate applies from. */
  from: string;
  taxability: string | null;
  /** IGST rate ×100 (5% → 500); null when the entry has no IGST rate. */
  igstE2: number | null;
}

export interface DatedRate {
  from: string;
  /** Rupees ×10⁴ per unit. */
  rateE4: number;
  unit: string | null;
}

/** HSN/SAC code applicable from a date (Tally: Stock Item → HSN/SAC details). */
export interface HsnEntry {
  from: string;
  code: string;
}

export interface PriceSlab {
  /** Quantity ×10⁴ the slab starts at (inclusive); null = from zero. */
  fromE4: number | null;
  /** Quantity ×10⁴ the slab ends before (exclusive); null = no upper limit. */
  belowE4: number | null;
  rateE4: number;
  unit: string | null;
  /** Discount percent ×100 (2.5% → 250). */
  discountE2: number;
}

export interface PriceListEntry {
  priceLevel: string;
  from: string;
  slabs: PriceSlab[];
}

export interface StockItemDetailRecord {
  name: string;
  guid: string | null;
  baseUnit: string | null;
  batchWise: boolean;
  gst: GstRateEntry[];
  /** Dated HSN/SAC codes. VERIFY-ON-TALLY (W30): HSNDETAILS.LIST shape. */
  hsn: HsnEntry[];
  standardPrices: DatedRate[];
  /** Standard purchase cost (STANDARDCOSTLIST), dated: the rate of a purchase order. */
  standardCosts: DatedRate[];
  priceLists: PriceListEntry[];
}

const tryOr = <T>(f: () => T, fallback: T): T => {
  try {
    return f();
  } catch {
    return fallback;
  }
};

/**
 * Items with their dated GST rates, standard selling rates and price lists.
 * VERIFY-ON-TALLY (W12): STANDARDPRICELIST / FULLPRICELIST / PRICELEVELLIST shapes.
 */
export function parseStockItemDetails(root: XmlNode): StockItemDetailRecord[] {
  return findAll(root, RESPONSE_ELEMENTS.STOCK_ITEM)
    .filter(isNode)
    .map((n) => {
      const gst: GstRateEntry[] = asArray(n["GSTDETAILS.LIST"])
        .filter(isNode)
        .map((g) => {
          let igst: number | null = null;
          for (const sw of asArray(g["STATEWISEDETAILS.LIST"]).filter(isNode))
            for (const r of asArray(sw["RATEDETAILS.LIST"]).filter(isNode))
              if (txt(r, "GSTRATEDUTYHEAD") === "IGST")
                igst = tryOr(() => parseScaledDecimal(txt(r, "GSTRATE") || "0", 2), null);
          return {
            from: isoOrNull(txt(g, "APPLICABLEFROM")) ?? "1900-01-01",
            taxability: clean(txt(g, "TAXABILITY")) || null,
            igstE2: igst,
          };
        });
      const dated = (tag: string): DatedRate[] =>
        asArray(n[tag])
          .filter(isNode)
          .flatMap((e) => {
            const r = tryOr(() => parseTallyRate(txt(e, "RATE")), null);
            return r ? [{ from: isoOrNull(txt(e, "DATE")) ?? "1900-01-01", rateE4: r.e4, unit: r.unit }] : [];
          });
      const hsn: HsnEntry[] = asArray(n["HSNDETAILS.LIST"])
        .filter(isNode)
        .map((h) => ({
          from: isoOrNull(txt(h, "APPLICABLEFROM")) ?? "1900-01-01",
          code: clean(txt(h, "HSNCODE")),
        }))
        .filter((h) => h.code !== "");
      const standardPrices = dated("STANDARDPRICELIST.LIST");
      // VERIFY-ON-TALLY (W18): standard cost list shape.
      const standardCosts = dated("STANDARDCOSTLIST.LIST");
      const priceLists: PriceListEntry[] = asArray(n["FULLPRICELIST.LIST"])
        .filter(isNode)
        .map((pl) => ({
          priceLevel: clean(txt(pl, "PRICELEVEL")),
          from: isoOrNull(txt(pl, "DATE")) ?? "1900-01-01",
          slabs: asArray(pl["PRICELEVELLIST.LIST"])
            .filter(isNode)
            .flatMap((sl) => {
              const r = tryOr(() => parseTallyRate(txt(sl, "RATE")), null);
              if (!r) return [];
              const q = (tag: string) =>
                txt(sl, tag) ? tryOr(() => parseTallyQuantity(txt(sl, tag)).e4, null) : null;
              return [
                {
                  fromE4: q("STARTINGFROM"),
                  belowE4: q("ENDINGAT"),
                  rateE4: r.e4,
                  unit: r.unit,
                  discountE2: tryOr(() => parseScaledDecimal(txt(sl, "DISCOUNT") || "0", 2), 0),
                },
              ];
            }),
        }))
        .filter((pl) => pl.priceLevel !== "");
      return {
        name: nameOf(n),
        guid: txt(n, "GUID") || null,
        baseUnit: clean(txt(n, "BASEUNITS")) || null,
        batchWise: yes(n, "ISBATCHWISEON"),
        gst,
        hsn,
        standardPrices,
        standardCosts,
        priceLists,
      };
    })
    .filter((i) => i.name !== "");
}

/* ------------------------------------------------------ godowns, company */

export function parseGodowns(root: XmlNode): string[] {
  return findAll(root, RESPONSE_ELEMENTS.GODOWN)
    .filter(isNode)
    .map(nameOf)
    .filter((g) => g !== "");
}

export interface CompanyDetailsRecord {
  name: string;
  state: string | null;
  gstin: string | null;
  booksFrom: string | null;
}

export function parseCompanyDetails(root: XmlNode): CompanyDetailsRecord[] {
  return findAll(root, RESPONSE_ELEMENTS.COMPANY)
    .filter(isNode)
    .map((n) => {
      const reg = latest(n["GSTREGISTRATIONDETAILS.LIST"]);
      return {
        name: nameOf(n),
        state: clean(txt(n, "STATENAME")) || (reg ? clean(txt(reg, "STATE")) : "") || null,
        gstin: txt(n, "GSTIN") || txt(n, "GSTREGISTRATIONNUMBER") || (reg ? txt(reg, "GSTIN") : "") || null,
        booksFrom: isoOrNull(txt(n, "BOOKSFROM")),
      };
    })
    .filter((c) => c.name !== "");
}

/* --------------------------------------------------------- voucher index */

export interface VoucherIndexRecord {
  date: string | null;
  voucherType: string;
  voucherNumber: string;
  reference: string | null;
  /** Purchase vouchers: the supplier's invoice date (REFERENCEDATE). */
  referenceDate: string | null;
  party: string | null;
  narration: string | null;
  optional: boolean;
  cancelled: boolean;
  guid: string | null;
  /** Changes on every alteration (rule 4). */
  alterId: string | null;
}

export function parseVoucherIndex(root: XmlNode): VoucherIndexRecord[] {
  return findAll(root, RESPONSE_ELEMENTS.VOUCHER)
    .filter(isNode)
    .map((n) => ({
      date: isoOrNull(txt(n, "DATE")),
      voucherType: clean(txt(n, "VOUCHERTYPENAME")),
      voucherNumber: clean(txt(n, "VOUCHERNUMBER")),
      reference: clean(txt(n, "REFERENCE")) || null,
      referenceDate: isoOrNull(txt(n, "REFERENCEDATE")),
      party: clean(txt(n, "PARTYLEDGERNAME")) || null,
      narration: clean(txt(n, "NARRATION")) || null,
      optional: yes(n, "ISOPTIONAL"),
      cancelled: yes(n, "ISCANCELLED"),
      guid: txt(n, "GUID") || null,
      alterId: txt(n, "ALTERID").trim() || null,
    }));
}

/* --------------------------------------------------------- full vouchers */

export interface VoucherLedgerLine {
  ledger: string;
  /** Signed paise as Tally stores it: negative = Debit, positive = Credit. */
  amountPaise: number;
  isPartyLedger: boolean;
}

export interface VoucherItemLine {
  item: string;
  quantity: string | null;
  rate: string | null;
  /** Signed paise as Tally stores it (positive = Credit, e.g. a sale). */
  amountPaise: number;
  godown: string | null;
  /** Sales/purchase ledger of the line (its accounting allocation), if any. */
  ledger: string | null;
  discount: string | null;
  /** Purchase/sales order this line is against (ORDERNO in the batch allocation), if any. */
  orderNo: string | null;
}

export interface VoucherRecord extends VoucherIndexRecord {
  ledgerLines: VoucherLedgerLine[];
  itemLines: VoucherItemLine[];
  /** Absolute value of the party line, or the largest ledger line if there is no party. */
  totalPaise: number;
}

export function parseVouchers(root: XmlNode): VoucherRecord[] {
  return findAll(root, RESPONSE_ELEMENTS.VOUCHER)
    .filter(isNode)
    .map((n) => {
      const base = parseVoucherIndex({ X: { [RESPONSE_ELEMENTS.VOUCHER]: n } })[0]!;
      // ALLLEDGERENTRIES is the full set; LEDGERENTRIES only when ALL is absent (avoids doubles).
      const allLedger = asArray(n["ALLLEDGERENTRIES.LIST"]).filter(isNode);
      const ledgerNodes = allLedger.length ? allLedger : asArray(n["LEDGERENTRIES.LIST"]).filter(isNode);
      const ledgerLines: VoucherLedgerLine[] = ledgerNodes
        .map((e) => ({
          ledger: clean(txt(e, "LEDGERNAME")),
          amountPaise: amount(e, "AMOUNT"),
          isPartyLedger: yes(e, "ISPARTYLEDGER"),
        }))
        .filter((l) => l.ledger !== "");
      const allItems = asArray(n["ALLINVENTORYENTRIES.LIST"]).filter(isNode);
      const itemNodes = allItems.length ? allItems : asArray(n["INVENTORYENTRIES.LIST"]).filter(isNode);
      const itemLines: VoucherItemLine[] = itemNodes
        .map((e) => {
          const batch = asArray(e["BATCHALLOCATIONS.LIST"]).find(isNode);
          const alloc = asArray(e["ACCOUNTINGALLOCATIONS.LIST"]).find(isNode);
          return {
            item: clean(txt(e, "STOCKITEMNAME")),
            quantity: clean(txt(e, "BILLEDQTY") || txt(e, "ACTUALQTY")) || null,
            rate: clean(txt(e, "RATE")) || null,
            amountPaise: amount(e, "AMOUNT"),
            godown: clean(txt(e, "GODOWNNAME") || (batch ? txt(batch, "GODOWNNAME") : "")) || null,
            ledger: alloc ? clean(txt(alloc, "LEDGERNAME")) || null : null,
            discount: clean(txt(e, "DISCOUNT")) || null,
            // VERIFY-ON-TALLY (W19): ORDERNO sits in the batch allocation of a line against an order.
            orderNo: batch ? clean(txt(batch, "ORDERNO")) || null : null,
          };
        })
        .filter((l) => l.item !== "");
      const party = ledgerLines.find((l) => l.isPartyLedger);
      const totalPaise = party
        ? Math.abs(party.amountPaise)
        : ledgerLines.reduce((m, l) => Math.max(m, Math.abs(l.amountPaise)), 0);
      return { ...base, ledgerLines, itemLines, totalPaise };
    });
}

/* ---------------------------------------------------------------- reports */

export interface LedgerBalanceRecord {
  name: string;
  group: string;
  /** Signed paise as Tally writes them: negative = Debit, positive = Credit. */
  openingPaise: number;
  closingPaise: number;
}

/** Ledger balances as of a date (reports). VERIFY-ON-TALLY (R20). */
export function parseLedgerBalances(root: XmlNode): LedgerBalanceRecord[] {
  return findAll(root, RESPONSE_ELEMENTS.LEDGER)
    .filter(isNode)
    .map((n) => ({
      name: nameOf(n),
      group: clean(txt(n, "PARENT")),
      openingPaise: amount(n, "OPENINGBALANCE"),
      closingPaise: amount(n, "CLOSINGBALANCE"),
    }))
    .filter((l) => l.name !== "");
}

export interface StockBalanceRecord {
  name: string;
  group: string;
  unit: string | null;
  /** Quantity ×10⁴ (negative when Tally shows a negative stock); null when Tally gave none. */
  closingQtyE4: number | null;
  closingValuePaise: number;
  openingQtyE4: number | null;
  openingValuePaise: number;
}

const qtyOrNull = (n: XmlNode, tag: string): number | null => {
  const t = txt(n, tag);
  if (!t) return null;
  try {
    return parseTallyQuantity(t).e4;
  } catch {
    return null;
  }
};

/**
 * Stock items with closing quantity and value as of a date. Tally writes stock values with the
 * same sign as a Debit balance (negative); we return them as positive paise. VERIFY-ON-TALLY (R21).
 */
export function parseStockBalances(root: XmlNode): StockBalanceRecord[] {
  return findAll(root, RESPONSE_ELEMENTS.STOCK_ITEM)
    .filter(isNode)
    .map((n) => ({
      name: nameOf(n),
      group: clean(txt(n, "PARENT")),
      unit: clean(txt(n, "BASEUNITS")) || null,
      closingQtyE4: qtyOrNull(n, "CLOSINGBALANCE"),
      closingValuePaise: Math.abs(amount(n, "CLOSINGVALUE")),
      openingQtyE4: qtyOrNull(n, "OPENINGBALANCE"),
      openingValuePaise: Math.abs(amount(n, "OPENINGVALUE")),
    }))
    .filter((i) => i.name !== "");
}

export interface BillRecord {
  name: string;
  party: string;
  date: string | null;
  /** Credit period in days, when Tally gave one ("30 Days" → 30). */
  creditDays: number | null;
  /** Signed paise: negative = Debit (receivable), positive = Credit (payable). */
  pendingPaise: number;
}

/** Outstanding bills. VERIFY-ON-TALLY (R22). */
export function parseBills(root: XmlNode): BillRecord[] {
  return findAll(root, RESPONSE_ELEMENTS.BILL)
    .filter(isNode)
    .map((n) => {
      const days = /(\d+)/.exec(txt(n, "BILLCREDITPERIOD"));
      return {
        name: nameOf(n),
        party: clean(txt(n, "PARENT")),
        date: isoOrNull(txt(n, "BILLDATE")),
        creditDays: days ? Number(days[1]) : null,
        pendingPaise: amount(n, "CLOSINGBALANCE"),
      };
    })
    .filter((b) => b.name !== "" && b.party !== "" && b.pendingPaise !== 0);
}
