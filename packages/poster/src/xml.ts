/**
 * Import XML for checked entries. Input is always a value produced by packages/core from Tally's
 * own masters, never raw text from Claude; every value is XML-escaped.
 * VERIFY-ON-TALLY (W1, W2): exact import shapes accepted by TallyPrime 6.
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
  BILL_TYPES,
  ENVELOPE,
  IMPORT_IDS,
  LEDGER_TAGS as L,
  STATIC_VARS,
  VOUCHER_TAGS as V,
  escapeXml,
  formatPaise,
  formatScaledDecimal,
  formatTallyQuantity,
  formatTallyRate,
  toTallyDate,
} from "@tally-bridge/tally-client";

const el = (tag: string, value: string): string => `<${tag}>${escapeXml(value)}</${tag}>`;

export function importEnvelope(company: string, id: string, message: string): string {
  return (
    `<ENVELOPE><HEADER>` +
    `<VERSION>${ENVELOPE.VERSION}</VERSION>` +
    `<TALLYREQUEST>${ENVELOPE.REQUEST_IMPORT}</TALLYREQUEST>` +
    `<TYPE>${ENVELOPE.TYPE_DATA}</TYPE>` +
    `<ID>${escapeXml(id)}</ID>` +
    `</HEADER><BODY><DESC><STATICVARIABLES>` +
    el(STATIC_VARS.CURRENT_COMPANY, company) +
    `</STATICVARIABLES></DESC><DATA><TALLYMESSAGE>${message}</TALLYMESSAGE></DATA></BODY></ENVELOPE>`
  );
}

/** Tally's sign convention: Dr = ISDEEMEDPOSITIVE Yes with a negative amount; Cr = No, positive. */
export const signedPaise = (side: "Dr" | "Cr", paise: number): number => (side === "Dr" ? -paise : paise);

/** An existing voucher an import alters, picked by its GUID; it keeps its number. */
export interface AlterTarget {
  guid: string;
  voucherNumber: string;
}

/** The opening VOUCHER tag: a new voucher, or an alteration of `target`. VERIFY-ON-TALLY (W25). */
function voucherOpen(voucherType: string, view: string, target?: AlterTarget): string {
  const pick = target
    ? `${V.ATTR_REMOTEID}="${escapeXml(target.guid)}" ${V.ATTR_ACTION}="${V.ACTION_ALTER}"`
    : `${V.ATTR_ACTION}="${V.ACTION_CREATE}"`;
  return `<${V.VOUCHER} ${pick} ${V.ATTR_VCHTYPE}="${escapeXml(voucherType)}" ${V.ATTR_OBJVIEW}="${view}">`;
}

export function voucherImportXml(v: AccountingVoucher, reference: string, target?: AlterTarget): string {
  const date = toTallyDate(v.date);
  let partyMarked = false;
  const lines = v.lines
    .map((l) => {
      const amount = formatPaise(signedPaise(l.side, l.amountPaise));
      const isParty = !partyMarked && l.ledger === v.partyLedger;
      if (isParty) partyMarked = true;
      const bill = l.billRef
        ? `<${V.BILL_ALLOCATION}>` +
          (l.billRef.type === "onAccount" ? "" : el(V.BILL_NAME, l.billRef.name)) +
          el(V.BILL_TYPE, BILL_TYPES[l.billRef.type]) +
          el(V.AMOUNT, amount) +
          `</${V.BILL_ALLOCATION}>`
        : "";
      return (
        `<${V.LEDGER_ENTRY}>` +
        el(V.LEDGERNAME, l.ledger) +
        el(V.ISDEEMEDPOSITIVE, l.side === "Dr" ? "Yes" : "No") +
        el(V.ISPARTYLEDGER, isParty ? "Yes" : "No") +
        el(V.AMOUNT, amount) +
        bill +
        `</${V.LEDGER_ENTRY}>`
      );
    })
    .join("");
  const voucher =
    voucherOpen(v.voucherType, V.ACCOUNTING_VIEW, target) +
    el(V.DATE, date) +
    el(V.EFFECTIVEDATE, date) +
    el(V.VOUCHERTYPENAME, v.voucherType) +
    (target ? el(V.VOUCHERNUMBER, target.voucherNumber) : "") +
    el(V.REFERENCE, reference) +
    (v.narration ? el(V.NARRATION, v.narration) : "") +
    (v.partyLedger ? el(V.PARTYLEDGERNAME, v.partyLedger) : "") +
    el(V.PERSISTEDVIEW, V.ACCOUNTING_VIEW) +
    el(V.ISINVOICE, "No") +
    el(V.ISOPTIONAL, "No") +
    lines +
    `</${V.VOUCHER}>`;
  return importEnvelope(v.company, IMPORT_IDS.VOUCHERS, voucher);
}

export function partyImportXml(p: NewParty): string {
  const from = toTallyDate(p.applicableFrom);
  const address = p.address.length
    ? `<${L.ADDRESS_LIST}>${p.address.map((a) => el(L.ADDRESS, a)).join("")}</${L.ADDRESS_LIST}>`
    : "";
  const ledger =
    `<${L.LEDGER} ${L.ATTR_NAME}="${escapeXml(p.name)}" ${L.ATTR_ACTION}="${L.ACTION_CREATE}">` +
    `<${L.NAME_LIST}>${el(L.NAME, p.name)}</${L.NAME_LIST}>` +
    el(L.PARENT, p.group) +
    el(L.ISBILLWISEON, "Yes") +
    el(L.COUNTRYOFRESIDENCE, p.country) +
    `<${L.MAILING}>` +
    el(L.APPLICABLEFROM, from) +
    el(L.MAILINGNAME, p.name) +
    address +
    el(L.STATE, p.state) +
    el(L.COUNTRY, p.country) +
    (p.pincode ? el(L.PINCODE, p.pincode) : "") +
    `</${L.MAILING}>` +
    `<${L.GST_REG}>` +
    el(L.APPLICABLEFROM, from) +
    el(L.GSTREGISTRATIONTYPE, p.registrationType) +
    el(L.PLACEOFSUPPLY, p.state) +
    (p.gstin ? el(L.GSTIN, p.gstin) : "") +
    `</${L.GST_REG}>` +
    `</${L.LEDGER}>`;
  return importEnvelope(p.company, IMPORT_IDS.MASTERS, ledger);
}

/**
 * Voucher with items, in Tally's invoice view: sales invoice, credit note, sales order, purchase
 * order, purchase invoice or debit note.
 * Sales: party Dr (negative), items, tax and round-off Cr (positive). Purchase: the reverse.
 * A purchase invoice carries the supplier's invoice number as Reference and links each line to
 * its purchase order (ORDERNO in the batch allocation, plus INVOICEORDERLIST).
 * VERIFY-ON-TALLY (W11, W19, W20): inventory, batch and accounting allocation shapes; orders;
 * the order-link tags.
 */
export function itemVoucherImportXml(v: ItemVoucher, reference: string, target?: AlterTarget): string {
  const date = toTallyDate(v.date);
  // Sales, sales orders and debit notes credit the items; credit notes, purchases and POs debit them.
  const s = ITEM_SIGN[v.voucherClass];
  const head = voucherHeaderFor(v, reference);
  const order = v.order;
  const orderLink = order
    ? el(V.ORDERNO, order.voucherNumber) +
      el(V.ORDERDUEDATE, toTallyDate(order.date)) +
      el(V.TRACKINGNUMBER, V.NOT_APPLICABLE)
    : "";
  const ledgerLine = (ledger: string, signed: number, isParty: boolean, bill = "") =>
    `<${V.INVOICE_LEDGER_ENTRY}>` +
    el(V.LEDGERNAME, ledger) +
    el(V.ISDEEMEDPOSITIVE, signed < 0 ? "Yes" : "No") +
    el(V.ISPARTYLEDGER, isParty ? "Yes" : "No") +
    el(V.AMOUNT, formatPaise(signed)) +
    bill +
    `</${V.INVOICE_LEDGER_ENTRY}>`;
  const partyAmount = formatPaise(-s * v.totalPaise);
  const bill = v.billRef
    ? `<${V.BILL_ALLOCATION}>` +
      (v.billRef.type === "onAccount" ? "" : el(V.BILL_NAME, v.billRef.name)) +
      el(V.BILL_TYPE, BILL_TYPES[v.billRef.type]) +
      el(V.AMOUNT, partyAmount) +
      `</${V.BILL_ALLOCATION}>`
    : "";
  const items = v.items
    .map((l) => {
      const amount = formatPaise(s * l.amountPaise);
      const qty = formatTallyQuantity(l.qtyE4, l.unit);
      const deemed = s < 0 ? "Yes" : "No";
      return (
        `<${V.INVENTORY_ENTRY}>` +
        el(V.STOCKITEMNAME, l.item) +
        (l.hsn ? el(V.HSNSOURCETYPE, V.HSN_SOURCE_STOCK_ITEM) + el(V.GSTHSNNAME, l.hsn) : "") +
        el(V.ISDEEMEDPOSITIVE, deemed) +
        el(V.RATE, formatTallyRate(l.rateE4, l.unit)) +
        (l.discountE2 ? el(V.DISCOUNT, formatScaledDecimal(l.discountE2, 2)) : "") +
        el(V.AMOUNT, amount) +
        el(V.ACTUALQTY, qty) +
        el(V.BILLEDQTY, qty) +
        `<${V.BATCH_ALLOCATION}>` +
        el(V.GODOWNNAME, l.godown) +
        el(V.BATCHNAME, V.PRIMARY_BATCH) +
        orderLink +
        el(V.AMOUNT, amount) +
        el(V.ACTUALQTY, qty) +
        el(V.BILLEDQTY, qty) +
        `</${V.BATCH_ALLOCATION}>` +
        `<${V.ACCOUNTING_ALLOCATION}>` +
        el(V.LEDGERNAME, v.itemLedger) +
        el(V.ISDEEMEDPOSITIVE, deemed) +
        el(V.AMOUNT, amount) +
        `</${V.ACCOUNTING_ALLOCATION}>` +
        `</${V.INVENTORY_ENTRY}>`
      );
    })
    .join("");
  const voucher =
    voucherOpen(v.voucherType, V.INVOICE_VIEW, target) +
    el(V.DATE, date) +
    el(V.EFFECTIVEDATE, date) +
    el(V.VOUCHERTYPENAME, v.voucherType) +
    (target ? el(V.VOUCHERNUMBER, target.voucherNumber) : "") +
    el(V.REFERENCE, head.reference) +
    (head.referenceDate ? el(V.REFERENCEDATE, toTallyDate(head.referenceDate)) : "") +
    (head.narration ? el(V.NARRATION, head.narration) : "") +
    el(V.PARTYLEDGERNAME, v.party) +
    el(V.PARTYNAME, v.party) +
    el(V.STATENAME, v.partyState) +
    el(V.PLACEOFSUPPLY, v.partyState) +
    // VERIFY-ON-TALLY (W31): GSTINs on the voucher; Tally may also fill them from the masters.
    (v.partyGstin ? el(V.PARTYGSTIN, v.partyGstin) : "") +
    (v.partyRegistrationType ? el(V.GSTREGISTRATIONTYPE, v.partyRegistrationType) : "") +
    (v.companyGstin ? el(V.CMPGSTIN, v.companyGstin) : "") +
    el(V.CMPGSTSTATE, v.companyState) +
    el(V.PERSISTEDVIEW, V.INVOICE_VIEW) +
    el(V.ISINVOICE, "Yes") +
    el(V.ISOPTIONAL, "No") +
    (order
      ? `<${V.INVOICE_ORDER_LIST}>` +
        el(V.BASICORDERDATE, toTallyDate(order.date)) +
        el(V.BASICPURCHASEORDERNO, order.voucherNumber) +
        `</${V.INVOICE_ORDER_LIST}>`
      : "") +
    ledgerLine(v.party, -s * v.totalPaise, true, bill) +
    items +
    v.taxes.map((t) => ledgerLine(t.ledger, s * t.amountPaise, false)).join("") +
    (v.roundOff ? ledgerLine(v.roundOff.ledger, s * v.roundOff.amountPaise, false) : "") +
    `</${V.VOUCHER}>`;
  return importEnvelope(v.company, IMPORT_IDS.VOUCHERS, voucher);
}

/**
 * Alter, cancel or delete an existing voucher, picked by its GUID (REMOTEID). An alteration sends
 * the whole corrected voucher with our reference; cancel and delete send only what identifies it.
 * VERIFY-ON-TALLY (W25, W26): ACTION="Alter"/"Cancel"/"Delete" with REMOTEID on TallyPrime 6.
 */
export function voucherChangeXml(c: VoucherChange, reference: string): string {
  const target = { guid: c.guid, voucherNumber: c.voucherNumber };
  if (c.action === "alter") {
    const r = c.replacement!;
    return r.kind === "itemVoucher"
      ? itemVoucherImportXml(r, reference, target)
      : voucherImportXml(r, reference, target);
  }
  const date = toTallyDate(c.date);
  const action = c.action === "cancel" ? V.ACTION_CANCEL : V.ACTION_DELETE;
  const voucher =
    `<${V.VOUCHER} ${V.ATTR_REMOTEID}="${escapeXml(c.guid)}" ${V.ATTR_VCHTYPE}="${escapeXml(c.voucherType)}" ${V.ATTR_ACTION}="${action}">` +
    el(V.DATE, date) +
    el(V.VOUCHERTYPENAME, c.voucherType) +
    el(V.VOUCHERNUMBER, c.voucherNumber) +
    (c.action === "cancel"
      ? el(V.NARRATION, `Cancelled through TallyBridge [${reference}]: ${c.reason}`)
      : "") +
    `</${V.VOUCHER}>`;
  return importEnvelope(c.company, IMPORT_IDS.VOUCHERS, voucher);
}

/**
 * Change a party's GST details: a new dated GST registration entry (and new address details when
 * the state changes) from `effectiveFrom`. VERIFY-ON-TALLY (W27): ACTION="Alter" on a ledger keeps
 * everything not sent; dated lists get a new entry rather than replacing the old one.
 */
export function ledgerChangeXml(c: LedgerChange): string {
  const from = toTallyDate(c.effectiveFrom);
  const ledger =
    `<${L.LEDGER} ${L.ATTR_NAME}="${escapeXml(c.ledger)}" ${L.ATTR_ACTION}="${L.ACTION_ALTER}">` +
    `<${L.NAME_LIST}>${el(L.NAME, c.ledger)}</${L.NAME_LIST}>` +
    el(L.PARENT, c.group) +
    (c.stateChanged
      ? `<${L.MAILING}>` +
        el(L.APPLICABLEFROM, from) +
        el(L.MAILINGNAME, c.ledger) +
        el(L.STATE, c.after.state) +
        el(L.COUNTRY, "India") +
        `</${L.MAILING}>`
      : "") +
    `<${L.GST_REG}>` +
    el(L.APPLICABLEFROM, from) +
    el(L.GSTREGISTRATIONTYPE, c.after.registrationType) +
    el(L.PLACEOFSUPPLY, c.after.state) +
    (c.after.gstin ? el(L.GSTIN, c.after.gstin) : "") +
    `</${L.GST_REG}>` +
    `</${L.LEDGER}>`;
  return importEnvelope(c.company, IMPORT_IDS.MASTERS, ledger);
}
