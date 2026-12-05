/**
 * EVERY Tally-specific identifier used by this project lives in this file.
 *
 * Tally's XML interface is only partly documented, so anything below marked
 * VERIFY-ON-TALLY has been written from general TallyPrime knowledge and must be
 * confirmed against fixtures captured from the TEST company (see docs/VERIFY.md).
 * If something turns out to be wrong, change it HERE — nowhere else should hard-code
 * a Tally tag, report name or TDL expression.
 */

/** Header values for request envelopes (TallyPrime "Version 1" request format). */
export const ENVELOPE = {
  VERSION: "1",
  REQUEST_EXPORT: "Export",
  /** Only the poster package (desktop app) may ever build envelopes with this value. */
  REQUEST_IMPORT: "Import",
  TYPE_COLLECTION: "Collection",
  TYPE_DATA: "Data",
  TYPE_OBJECT: "Object",
} as const;

/** Static variables sent in <STATICVARIABLES>. */
export const STATIC_VARS = {
  EXPORT_FORMAT: "SVEXPORTFORMAT",
  EXPORT_FORMAT_XML: "$$SysName:XML",
  /** Set on EVERY company-scoped request so a user switching companies in Tally can't redirect us. */
  CURRENT_COMPANY: "SVCURRENTCOMPANY",
  FROM_DATE: "SVFROMDATE",
  TO_DATE: "SVTODATE",
  CURRENT_DATE: "SVCURRENTDATE",
} as const;

/**
 * Names of our own inline-TDL collections. Prefixed so they never collide with
 * Tally's built-in collections (e.g. the built-in "List of Companies").
 */
export const COLLECTIONS = {
  COMPANIES: "TBCompanies",
  COMPANY_DETAILS: "TBCompanyDetails",
  LEDGERS: "TBLedgers",
  GROUPS: "TBGroups",
  STOCK_ITEMS: "TBStockItems",
  STOCK_GROUPS: "TBStockGroups",
  UNITS: "TBUnits",
  GODOWNS: "TBGodowns",
  VOUCHER_TYPES: "TBVoucherTypes",
  CURRENCIES: "TBCurrencies",
  VOUCHERS: "TBVouchers",
  VOUCHER_INDEX: "TBVoucherIndex",
  LEDGERS_LITE: "TBLedgersLite",
  STOCK_ITEMS_LITE: "TBStockItemsLite",
  /** Full details (GST history, standard rates, price lists) of a few items picked by GUID. */
  STOCK_ITEM_DETAILS: "TBStockItemDetails",
  /* Reports (Phase 4): balances as of a date, computed by Tally. VERIFY-ON-TALLY (R20–R23). */
  LEDGER_BALANCES: "TBLedgerBalances",
  STOCK_BALANCES: "TBStockBalances",
  BILLS: "TBBills",
} as const;

/**
 * Pick masters by GUID. GUIDs are checked to contain only letters, digits and "-" first, so no
 * TDL string quoting is involved (R10). VERIFY-ON-TALLY (W14).
 */
export const PICK_BY_GUID = {
  name: "TBPickGuid",
  expr: (guids: readonly string[]) => guids.map((g) => `$GUID = "${g}"`).join(" OR "),
} as const;

/** Tally object type names used in <TYPE> of inline collections. */
export const OBJECT_TYPES = {
  COMPANY: "Company",
  LEDGER: "Ledger",
  GROUP: "Group",
  STOCK_ITEM: "StockItem",
  STOCK_GROUP: "StockGroup",
  UNIT: "Unit",
  GODOWN: "Godown",
  VOUCHER_TYPE: "VoucherType",
  CURRENCY: "Currency",
  VOUCHER: "Voucher",
  /** Outstanding bill-wise references of party ledgers. VERIFY-ON-TALLY (R22). */
  BILL: "Bill",
} as const;

/**
 * Element names of objects inside a collection export response, e.g.
 * <DATA><COLLECTION><COMPANY NAME="..">..</COMPANY></COLLECTION></DATA>.
 * VERIFY-ON-TALLY: element names are upper-cased object type names.
 */
export const RESPONSE_ELEMENTS = {
  COMPANY: "COMPANY",
  LEDGER: "LEDGER",
  GROUP: "GROUP",
  STOCK_ITEM: "STOCKITEM",
  STOCK_GROUP: "STOCKGROUP",
  UNIT: "UNIT",
  GODOWN: "GODOWN",
  VOUCHER_TYPE: "VOUCHERTYPE",
  CURRENCY: "CURRENCY",
  VOUCHER: "VOUCHER",
  BILL: "BILL",
} as const;

/** Built-in Tally report names used with TYPE=Data. VERIFY-ON-TALLY: exact report IDs. */
export const REPORTS = {
  TRIAL_BALANCE: "Trial Balance",
  PROFIT_AND_LOSS: "Profit and Loss",
  BALANCE_SHEET: "Balance Sheet",
  STOCK_SUMMARY: "Stock Summary",
  DAY_BOOK: "Day Book",
  BILLS_RECEIVABLE: "Bills Receivable",
  BILLS_PAYABLE: "Bills Payable",
  LEDGER_VOUCHERS: "Ledger Vouchers",
  SALES_REGISTER: "Sales Register",
  PURCHASE_REGISTER: "Purchase Register",
} as const;

/**
 * Fields fetched for the health-check company collection.
 * COMPUTE expressions are VERIFY-ON-TALLY: if Tally rejects them, health() still
 * works and simply reports `activeCompany: null` / `version: null`.
 */
export const HEALTH_COMPANY_FETCH = ["NAME", "GUID", "STARTINGFROM", "BOOKSFROM", "ENDINGAT"] as const;
export const HEALTH_COMPUTE = {
  /** True for the company currently selected in the Tally UI. VERIFY-ON-TALLY */
  IS_ACTIVE: "TBISACTIVE : $$IsEqual:$Name:##SVCurrentCompany",
  /** Tally product/release string. VERIFY-ON-TALLY: function name unconfirmed. */
  VERSION: "TBVERSION : $$SysInfo:Version",
} as const;

/** Banner returned by a plain GET to the Tally port. VERIFY-ON-TALLY */
export const SERVER_BANNER_PATTERN = /(Tally\S*(?:\s?Prime)?|Tally\.ERP\s*9)[^<]*Server is Running/i;

/**
 * Filters for the voucher collection. A Voucher collection may ignore SVFROMDATE/SVTODATE
 * and return the whole company (R9) — on a real company that ran a laptop out of memory —
 * so the date range is also enforced with an explicit filter. VERIFY-ON-TALLY: both formulas.
 */
export const VOUCHER_FILTERS = {
  DATE_RANGE: { name: "TBInDateRange", expr: "$Date >= ##SVFromDate AND $Date <= ##SVToDate" },
  /** Only vouchers whose Reference or Narration contains the marker (e.g. "SAMPLE"). */
  marker: (marker: string) => ({
    name: "TBHasMarker",
    expr: `$Reference CONTAINS "${marker}" OR $Narration CONTAINS "${marker}"`,
  }),
} as const;

/**
 * How dates are sent in static variables. Probed on TallyPrime 6 (2026-12-02) with a one-day
 * Day Book: ymd, ymd-typed and dmy-typed were IGNORED (Tally returned the company's last date);
 * only dmy-typed-current was honoured. VERIFY-ON-TALLY: still to confirm for multi-day ranges
 * and for collections (not just Day Book).
 *   ymd               <SVFROMDATE>20250401</SVFROMDATE>
 *   ymd-typed         <SVFROMDATE TYPE="Date">20250401</SVFROMDATE>
 *   dmy-typed         <SVFROMDATE TYPE="Date">1-Apr-2025</SVFROMDATE>
 *   dmy-typed-current as dmy-typed, plus SVCURRENTDATE = the "to" date
 */
export const DATE_STYLES = ["ymd", "ymd-typed", "dmy-typed", "dmy-typed-current"] as const;
export type DateStyle = (typeof DATE_STYLES)[number];
export const DEFAULT_DATE_STYLE: DateStyle = "dmy-typed-current";
export const DATE_VAR_TYPE = "Date";

/** Response tags of an import (write) result. Parsing only — this package never sends imports. */
export const IMPORT_RESULT_TAGS = {
  CREATED: "CREATED",
  ALTERED: "ALTERED",
  DELETED: "DELETED",
  LAST_VOUCHER_ID: "LASTVCHID",
  LAST_MASTER_ID: "LASTMID",
  COMBINED: "COMBINED",
  IGNORED: "IGNORED",
  ERRORS: "ERRORS",
  CANCELLED: "CANCELLED",
  EXCEPTIONS: "EXCEPTIONS",
  LINE_ERROR: "LINEERROR",
} as const;

/**
 * Import (write) envelopes and tags. Used ONLY by packages/poster, which only apps/agent may use.
 * Written from TallyPrime's XML import format; VERIFY-ON-TALLY (W1, W2) on the TEST company.
 */
export const IMPORT_IDS = { VOUCHERS: "Vouchers", MASTERS: "All Masters" } as const;

export const VOUCHER_TAGS = {
  VOUCHER: "VOUCHER",
  ATTR_VCHTYPE: "VCHTYPE",
  ATTR_ACTION: "ACTION",
  ATTR_OBJVIEW: "OBJVIEW",
  ACTION_CREATE: "Create",
  /* Changes to an existing voucher (Phase 3), picked by its GUID. VERIFY-ON-TALLY (W25). */
  ATTR_REMOTEID: "REMOTEID",
  ACTION_ALTER: "Alter",
  ACTION_CANCEL: "Cancel",
  ACTION_DELETE: "Delete",
  VOUCHERNUMBER: "VOUCHERNUMBER",
  ACCOUNTING_VIEW: "Accounting Voucher View",
  DATE: "DATE",
  EFFECTIVEDATE: "EFFECTIVEDATE",
  VOUCHERTYPENAME: "VOUCHERTYPENAME",
  REFERENCE: "REFERENCE",
  NARRATION: "NARRATION",
  PARTYLEDGERNAME: "PARTYLEDGERNAME",
  PERSISTEDVIEW: "PERSISTEDVIEW",
  ISINVOICE: "ISINVOICE",
  ISOPTIONAL: "ISOPTIONAL",
  LEDGER_ENTRY: "ALLLEDGERENTRIES.LIST",
  LEDGERNAME: "LEDGERNAME",
  ISDEEMEDPOSITIVE: "ISDEEMEDPOSITIVE",
  ISPARTYLEDGER: "ISPARTYLEDGER",
  AMOUNT: "AMOUNT",
  BILL_ALLOCATION: "BILLALLOCATIONS.LIST",
  BILL_NAME: "NAME",
  BILL_TYPE: "BILLTYPE",
  /* Invoices with items. VERIFY-ON-TALLY (W11). */
  INVOICE_VIEW: "Invoice Voucher View",
  INVOICE_LEDGER_ENTRY: "LEDGERENTRIES.LIST",
  PARTYNAME: "PARTYNAME",
  STATENAME: "STATENAME",
  PLACEOFSUPPLY: "PLACEOFSUPPLY",
  INVENTORY_ENTRY: "ALLINVENTORYENTRIES.LIST",
  STOCKITEMNAME: "STOCKITEMNAME",
  RATE: "RATE",
  DISCOUNT: "DISCOUNT",
  ACTUALQTY: "ACTUALQTY",
  BILLEDQTY: "BILLEDQTY",
  BATCH_ALLOCATION: "BATCHALLOCATIONS.LIST",
  GODOWNNAME: "GODOWNNAME",
  BATCHNAME: "BATCHNAME",
  /** Batch name Tally uses for items that don't track batches. */
  PRIMARY_BATCH: "Primary Batch",
  ACCOUNTING_ALLOCATION: "ACCOUNTINGALLOCATIONS.LIST",
  /* Purchase side. VERIFY-ON-TALLY (W19, W20). */
  /** On purchase vouchers REFERENCE is the supplier's invoice number, REFERENCEDATE its date. */
  REFERENCEDATE: "REFERENCEDATE",
  /** In a line's batch allocation: the order it is against. */
  ORDERNO: "ORDERNO",
  ORDERDUEDATE: "ORDERDUEDATE",
  TRACKINGNUMBER: "TRACKINGNUMBER",
  /** Tracking number when there is no receipt note. */
  NOT_APPLICABLE: "Not Applicable",
  /** Voucher-level list of the orders an invoice is against. */
  INVOICE_ORDER_LIST: "INVOICEORDERLIST.LIST",
  BASICORDERDATE: "BASICORDERDATE",
  BASICPURCHASEORDERNO: "BASICPURCHASEORDERNO",
  /* GST details on invoices (Phase 4). VERIFY-ON-TALLY (W30, W31). */
  PARTYGSTIN: "PARTYGSTIN",
  GSTREGISTRATIONTYPE: "GSTREGISTRATIONTYPE",
  CMPGSTIN: "CMPGSTIN",
  CMPGSTSTATE: "CMPGSTSTATE",
  /** On an inventory line: the HSN/SAC code and where it came from. */
  GSTHSNNAME: "GSTHSNNAME",
  HSNSOURCETYPE: "HSNSOURCETYPE",
  HSN_SOURCE_STOCK_ITEM: "Stock Item",
} as const;

/**
 * GST duty heads on tax ledgers (Duties & Taxes, TAXTYPE "GST"). TallyPrime writes the long
 * names; older releases the short ones. VERIFY-ON-TALLY (W13).
 */
export const GST_TAX_TYPE = "GST";
export const GST_DUTY_HEADS = {
  central: ["Central Tax", "CGST"],
  state: ["State Tax", "SGST", "SGST/UTGST", "UT Tax"],
  integrated: ["Integrated Tax", "IGST"],
} as const;
/** GST taxability values on stock items that mean "no GST". VERIFY-ON-TALLY (W12). */
export const NON_TAXABLE = ["Exempt", "Nil Rated", "Non-GST"] as const;

/** Tally's bill types in BILLALLOCATIONS. VERIFY-ON-TALLY (W2). */
export const BILL_TYPES = {
  onAccount: "On Account",
  against: "Agst Ref",
  new: "New Ref",
  advance: "Advance",
} as const;

export const LEDGER_TAGS = {
  LEDGER: "LEDGER",
  ATTR_NAME: "NAME",
  ATTR_ACTION: "ACTION",
  ACTION_CREATE: "Create",
  /** Change an existing ledger, picked by NAME. VERIFY-ON-TALLY (W27). */
  ACTION_ALTER: "Alter",
  NAME_LIST: "NAME.LIST",
  NAME: "NAME",
  PARENT: "PARENT",
  ISBILLWISEON: "ISBILLWISEON",
  COUNTRYOFRESIDENCE: "COUNTRYOFRESIDENCE",
  MAILING: "LEDMAILINGDETAILS.LIST",
  MAILINGNAME: "MAILINGNAME",
  ADDRESS_LIST: "ADDRESS.LIST",
  ADDRESS: "ADDRESS",
  STATE: "STATE",
  COUNTRY: "COUNTRY",
  PINCODE: "PINCODE",
  APPLICABLEFROM: "APPLICABLEFROM",
  GST_REG: "LEDGSTREGDETAILS.LIST",
  GSTREGISTRATIONTYPE: "GSTREGISTRATIONTYPE",
  PLACEOFSUPPLY: "PLACEOFSUPPLY",
  GSTIN: "GSTIN",
} as const;
