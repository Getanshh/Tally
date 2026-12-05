/**
 * Parsers that turn Tally export responses into compact, typed records.
 * Shapes observed on the real TallyPrime 6 TEST company (2026-12-02); see docs/VERIFY.md.
 */
import { attrOf, asArray, findAll, isNode, textOf, type XmlNode, type XmlValue } from "./xml/parse";
import { fromTallyDate, parseTallyAmount } from "./values";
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

/* --------------------------------------------------------- voucher index */

export interface VoucherIndexRecord {
  date: string | null;
  voucherType: string;
  voucherNumber: string;
  reference: string | null;
  party: string | null;
  narration: string | null;
  optional: boolean;
  cancelled: boolean;
  guid: string | null;
}

export function parseVoucherIndex(root: XmlNode): VoucherIndexRecord[] {
  return findAll(root, RESPONSE_ELEMENTS.VOUCHER)
    .filter(isNode)
    .map((n) => ({
      date: isoOrNull(txt(n, "DATE")),
      voucherType: clean(txt(n, "VOUCHERTYPENAME")),
      voucherNumber: clean(txt(n, "VOUCHERNUMBER")),
      reference: clean(txt(n, "REFERENCE")) || null,
      party: clean(txt(n, "PARTYLEDGERNAME")) || null,
      narration: clean(txt(n, "NARRATION")) || null,
      optional: yes(n, "ISOPTIONAL"),
      cancelled: yes(n, "ISCANCELLED"),
      guid: txt(n, "GUID") || null,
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
  amountPaise: number;
  godown: string | null;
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
          return {
            item: clean(txt(e, "STOCKITEMNAME")),
            quantity: clean(txt(e, "BILLEDQTY") || txt(e, "ACTUALQTY")) || null,
            rate: clean(txt(e, "RATE")) || null,
            amountPaise: amount(e, "AMOUNT"),
            godown: clean(txt(e, "GODOWNNAME") || (batch ? txt(batch, "GODOWNNAME") : "")) || null,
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
