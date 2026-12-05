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
  type NewParty,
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

export function voucherImportXml(v: AccountingVoucher, reference: string): string {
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
    `<${V.VOUCHER} ${V.ATTR_VCHTYPE}="${escapeXml(v.voucherType)}" ${V.ATTR_ACTION}="${V.ACTION_CREATE}" ${V.ATTR_OBJVIEW}="${V.ACCOUNTING_VIEW}">` +
    el(V.DATE, date) +
    el(V.EFFECTIVEDATE, date) +
    el(V.VOUCHERTYPENAME, v.voucherType) +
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
export function itemVoucherImportXml(v: ItemVoucher, reference: string): string {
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
    `<${V.VOUCHER} ${V.ATTR_VCHTYPE}="${escapeXml(v.voucherType)}" ${V.ATTR_ACTION}="${V.ACTION_CREATE}" ${V.ATTR_OBJVIEW}="${V.INVOICE_VIEW}">` +
    el(V.DATE, date) +
    el(V.EFFECTIVEDATE, date) +
    el(V.VOUCHERTYPENAME, v.voucherType) +
    el(V.REFERENCE, head.reference) +
    (head.referenceDate ? el(V.REFERENCEDATE, toTallyDate(head.referenceDate)) : "") +
    (head.narration ? el(V.NARRATION, head.narration) : "") +
    el(V.PARTYLEDGERNAME, v.party) +
    el(V.PARTYNAME, v.party) +
    el(V.STATENAME, v.partyState) +
    el(V.PLACEOFSUPPLY, v.partyState) +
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
