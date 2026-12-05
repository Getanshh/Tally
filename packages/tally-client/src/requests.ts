import { buildCollectionTdl } from "./tdl";
import {
  COLLECTIONS,
  ENVELOPE,
  HEALTH_COMPANY_FETCH,
  HEALTH_COMPUTE,
  OBJECT_TYPES,
  PICK_BY_GUID,
  REPORTS,
  STATIC_VARS,
  VOUCHER_FILTERS,
  DATE_VAR_TYPE,
  DEFAULT_DATE_STYLE,
  type DateStyle,
} from "./names";
import type { StaticVarValue } from "./envelope";
import { TallyInputError } from "./errors";
import type { ExportRequest } from "./envelope";
import { toTallyDate, toTallyDisplayDate } from "./values";

/** Static variables for a date range in the given style (see DATE_STYLES in names.ts). */
export function dateVars(
  fromIso: string | undefined,
  toIso: string | undefined,
  style: DateStyle = DEFAULT_DATE_STYLE,
  /**
   * Override for Tally's "current date" (dmy-typed-current only). Educational-mode TallyPrime
   * accepts only the 1st, 2nd or 31st as current date and returns nothing (or another day)
   * otherwise, so callers pass e.g. the 1st of the month there. Default: the "to" date.
   */
  currentIso?: string,
): Record<string, StaticVarValue> {
  const fmt = (iso: string): StaticVarValue => {
    switch (style) {
      case "ymd":
        return toTallyDate(iso);
      case "ymd-typed":
        return { value: toTallyDate(iso), type: DATE_VAR_TYPE };
      case "dmy-typed":
      case "dmy-typed-current":
        return { value: toTallyDisplayDate(iso), type: DATE_VAR_TYPE };
    }
  };
  const out: Record<string, StaticVarValue> = {};
  if (fromIso) out[STATIC_VARS.FROM_DATE] = fmt(fromIso);
  if (toIso) out[STATIC_VARS.TO_DATE] = fmt(toIso);
  const current = currentIso ?? toIso;
  if (style === "dmy-typed-current" && current) out[STATIC_VARS.CURRENT_DATE] = fmt(current);
  return out;
}

/**
 * Catalogue of read requests. Used by the fixture-capture script now and by the Phase 1
 * read tools later. Field lists are deliberately generous during capture so we can see
 * what Tally actually returns. VERIFY-ON-TALLY: every FETCH field name below.
 */
export const requestCatalog = {
  /**
   * Every ledger's opening (as at the books' start) and closing balance as of `toIso`, from Tally's
   * own computation with SVTODATE (reports, Phase 4). VERIFY-ON-TALLY (R20).
   */
  ledgerBalances: (
    company: string,
    fromIso: string,
    toIso: string,
    opts: { dateStyle?: DateStyle; currentDate?: string } = {},
  ): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.LEDGER_BALANCES,
    company,
    staticVariables: dateVars(fromIso, toIso, opts.dateStyle, opts.currentDate),
    tdl: buildCollectionTdl({
      name: COLLECTIONS.LEDGER_BALANCES,
      type: OBJECT_TYPES.LEDGER,
      fetch: ["NAME", "PARENT", "OPENINGBALANCE", "CLOSINGBALANCE"],
    }),
  }),
  /** Every stock item's closing quantity and value as of `toIso` (stock summary). VERIFY-ON-TALLY (R21). */
  stockBalances: (
    company: string,
    fromIso: string,
    toIso: string,
    opts: { dateStyle?: DateStyle; currentDate?: string } = {},
  ): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.STOCK_BALANCES,
    company,
    staticVariables: dateVars(fromIso, toIso, opts.dateStyle, opts.currentDate),
    tdl: buildCollectionTdl({
      name: COLLECTIONS.STOCK_BALANCES,
      type: OBJECT_TYPES.STOCK_ITEM,
      fetch: [
        "NAME",
        "PARENT",
        "BASEUNITS",
        "OPENINGBALANCE",
        "OPENINGVALUE",
        "CLOSINGBALANCE",
        "CLOSINGVALUE",
      ],
    }),
  }),
  /**
   * Outstanding bills of all party ledgers as of `toIso`: name, party, bill date, credit period and
   * pending amount. VERIFY-ON-TALLY (R22): object type and field names.
   */
  bills: (
    company: string,
    fromIso: string,
    toIso: string,
    opts: { dateStyle?: DateStyle; currentDate?: string } = {},
  ): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.BILLS,
    company,
    staticVariables: dateVars(fromIso, toIso, opts.dateStyle, opts.currentDate),
    tdl: buildCollectionTdl({
      name: COLLECTIONS.BILLS,
      type: OBJECT_TYPES.BILL,
      fetch: ["NAME", "PARENT", "BILLDATE", "BILLCREDITPERIOD", "CLOSINGBALANCE"],
    }),
  }),
  /** Ledgers with just what searches and balances need (agent use). VERIFY-ON-TALLY: R8 fields. */
  ledgersLite: (company: string): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.LEDGERS_LITE,
    company,
    tdl: buildCollectionTdl({
      name: COLLECTIONS.LEDGERS_LITE,
      type: OBJECT_TYPES.LEDGER,
      fetch: [
        "NAME",
        "GUID",
        "PARENT",
        "CLOSINGBALANCE",
        "LEDSTATENAME",
        "PRICELEVEL",
        "PARTYGSTIN",
        "ISBILLWISEON",
        "TAXTYPE",
        "GSTDUTYHEAD",
        "LEDGSTREGDETAILS.*",
        "ALTERID",
      ],
    }),
  }),
  /**
   * Full details of a few stock items, picked by GUID (from the light list): dated GST rates,
   * standard selling rates and price lists. Used to price an invoice. VERIFY-ON-TALLY (W12, W14).
   */
  stockItemDetails: (company: string, guids: readonly string[]): ExportRequest => {
    if (guids.length === 0 || guids.length > 100)
      throw new TallyInputError("Pick between 1 and 100 stock items.");
    for (const g of guids)
      if (!/^[A-Za-z0-9-]{1,80}$/.test(g)) throw new TallyInputError(`Unexpected GUID: ${g}`);
    return {
      type: ENVELOPE.TYPE_COLLECTION,
      id: COLLECTIONS.STOCK_ITEM_DETAILS,
      company,
      tdl: buildCollectionTdl({
        name: COLLECTIONS.STOCK_ITEM_DETAILS,
        type: OBJECT_TYPES.STOCK_ITEM,
        fetch: [
          "NAME",
          "GUID",
          "BASEUNITS",
          "ISBATCHWISEON",
          "GSTDETAILS.*",
          "HSNDETAILS.*",
          "STANDARDPRICELIST.*",
          "STANDARDCOSTLIST.*",
          "FULLPRICELIST.*",
        ],
        filters: [PICK_BY_GUID.name],
        formulas: { [PICK_BY_GUID.name]: PICK_BY_GUID.expr(guids) },
      }),
    };
  },
  /** Stock items with just what searches need (agent use). */
  stockItemsLite: (company: string): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.STOCK_ITEMS_LITE,
    company,
    tdl: buildCollectionTdl({
      name: COLLECTIONS.STOCK_ITEMS_LITE,
      type: OBJECT_TYPES.STOCK_ITEM,
      fetch: [
        "NAME",
        "GUID",
        "PARENT",
        "BASEUNITS",
        "CLOSINGBALANCE",
        "CLOSINGVALUE",
        "HSNDETAILS.*",
        "GSTDETAILS.*",
      ],
    }),
  }),
  /** Companies currently loaded in Tally (no company scope: this is cross-company). */
  loadedCompanies: (): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.COMPANIES,
    tdl: buildCollectionTdl({
      name: COLLECTIONS.COMPANIES,
      type: OBJECT_TYPES.COMPANY,
      fetch: HEALTH_COMPANY_FETCH,
      compute: [HEALTH_COMPUTE.IS_ACTIVE, HEALTH_COMPUTE.VERSION],
    }),
  }),
  companyDetails: (company: string): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.COMPANY_DETAILS,
    company,
    tdl: buildCollectionTdl({
      name: COLLECTIONS.COMPANY_DETAILS,
      type: OBJECT_TYPES.COMPANY,
      fetch: [
        "NAME",
        "GUID",
        "STARTINGFROM",
        "BOOKSFROM",
        "ENDINGAT",
        "STATENAME",
        "COUNTRYNAME",
        "PINCODE",
        "GSTREGISTRATIONTYPE",
        "GSTIN",
        "GSTREGISTRATIONNUMBER",
        "ISGSTON",
        "ISINVENTORYON",
        "ISBATCHENABLED",
        "ISMULTIGODOWN",
        "ISPRICELEVELSON",
        "USEPRICELEVELS",
        "BASECURRENCYSYMBOL",
        "ISSECURITYON",
        "LOCKDATE",
        "GSTREGISTRATIONDETAILS.*",
      ],
    }),
  }),
  ledgers: (company: string): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.LEDGERS,
    company,
    tdl: buildCollectionTdl({
      name: COLLECTIONS.LEDGERS,
      type: OBJECT_TYPES.LEDGER,
      fetch: [
        "NAME",
        "GUID",
        "PARENT",
        "ALTERID",
        "MASTERID",
        "ISBILLWISEON",
        "AFFECTSSTOCK",
        "OPENINGBALANCE",
        "CLOSINGBALANCE",
        "PARTYGSTIN",
        "GSTREGISTRATIONTYPE",
        "LEDSTATENAME",
        "STATENAME",
        "COUNTRYNAME",
        "PRICELEVEL",
        "LEDGERMAILINGDETAILS.*",
        "LEDGSTREGDETAILS.*",
        "TAXTYPE",
        "GSTDUTYHEAD",
        "RATEOFTAXCALCULATION",
        "LANGUAGENAME.*",
      ],
    }),
  }),
  groups: (company: string): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.GROUPS,
    company,
    tdl: buildCollectionTdl({
      name: COLLECTIONS.GROUPS,
      type: OBJECT_TYPES.GROUP,
      fetch: [
        "NAME",
        "GUID",
        "PARENT",
        "ISREVENUE",
        "ISDEEMEDPOSITIVE",
        "AFFECTSGROSSPROFIT",
        "_PRIMARYGROUP",
      ],
    }),
  }),
  stockItems: (company: string): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.STOCK_ITEMS,
    company,
    tdl: buildCollectionTdl({
      name: COLLECTIONS.STOCK_ITEMS,
      type: OBJECT_TYPES.STOCK_ITEM,
      fetch: [
        "NAME",
        "GUID",
        "PARENT",
        "CATEGORY",
        "BASEUNITS",
        "ADDITIONALUNITS",
        "DENOMINATOR",
        "CONVERSION",
        "GSTAPPLICABLE",
        "GSTTYPEOFSUPPLY",
        "ISBATCHWISEON",
        "HASMFGDATE",
        "ISPERISHABLEON",
        "OPENINGBALANCE",
        "OPENINGRATE",
        "OPENINGVALUE",
        "CLOSINGBALANCE",
        "CLOSINGRATE",
        "CLOSINGVALUE",
        "GSTDETAILS.*",
        "HSNDETAILS.*",
        "STANDARDCOSTLIST.*",
        "STANDARDPRICELIST.*",
        "FULLPRICELIST.*",
        "MRPDETAILS.*",
        // Bill of Materials. VERIFY-ON-TALLY: TallyPrime stores BOMs per item; exact list names unconfirmed.
        "MULTICOMPONENTLIST.*",
        "COMPONENTLIST.*",
        "LANGUAGENAME.*",
      ],
    }),
  }),
  stockGroups: (company: string): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.STOCK_GROUPS,
    company,
    tdl: buildCollectionTdl({
      name: COLLECTIONS.STOCK_GROUPS,
      type: OBJECT_TYPES.STOCK_GROUP,
      fetch: ["NAME", "GUID", "PARENT", "GSTDETAILS.*", "HSNDETAILS.*"],
    }),
  }),
  units: (company: string): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.UNITS,
    company,
    tdl: buildCollectionTdl({
      name: COLLECTIONS.UNITS,
      type: OBJECT_TYPES.UNIT,
      fetch: [
        "NAME",
        "GUID",
        "ORIGINALNAME",
        "ISSIMPLEUNIT",
        "BASEUNITS",
        "ADDITIONALUNITS",
        "CONVERSION",
        "DECIMALPLACES",
        "GSTREPUOM",
      ],
    }),
  }),
  godowns: (company: string): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.GODOWNS,
    company,
    tdl: buildCollectionTdl({
      name: COLLECTIONS.GODOWNS,
      type: OBJECT_TYPES.GODOWN,
      fetch: ["NAME", "GUID", "PARENT", "HASNOSPACE", "ISEXTERNAL", "ISINTERNAL"],
    }),
  }),
  voucherTypes: (company: string): ExportRequest => ({
    type: ENVELOPE.TYPE_COLLECTION,
    id: COLLECTIONS.VOUCHER_TYPES,
    company,
    tdl: buildCollectionTdl({
      name: COLLECTIONS.VOUCHER_TYPES,
      type: OBJECT_TYPES.VOUCHER_TYPE,
      fetch: [
        "NAME",
        "GUID",
        "PARENT",
        "NUMBERINGMETHOD",
        "ISACTIVE",
        "ISOPTIONAL",
        "ISDEEMEDPOSITIVE",
        "AFFECTSSTOCK",
        "VOUCHERCLASSLIST.*",
      ],
    }),
  }),
  /** Full vouchers of all types in a date range — used to learn sign conventions & optional flag. */
  /**
   * Full vouchers in a date range — used to learn sign conventions & the optional flag.
   * `marker` (letters, digits, "-" only) keeps only vouchers whose Reference/Narration contains it.
   */
  vouchers: (
    company: string,
    fromIso: string,
    toIso: string,
    opts: { marker?: string; dateStyle?: DateStyle; currentDate?: string } = {},
  ): ExportRequest => {
    if (opts.marker !== undefined && !/^[A-Za-z0-9-]{1,30}$/.test(opts.marker)) {
      throw new TallyInputError(`Voucher marker may only contain letters, digits and "-": ${opts.marker}`);
    }
    const filters = [
      VOUCHER_FILTERS.DATE_RANGE,
      ...(opts.marker ? [VOUCHER_FILTERS.marker(opts.marker)] : []),
    ];
    return {
      type: ENVELOPE.TYPE_COLLECTION,
      id: COLLECTIONS.VOUCHERS,
      company,
      staticVariables: dateVars(fromIso, toIso, opts.dateStyle, opts.currentDate),
      tdl: buildCollectionTdl({
        name: COLLECTIONS.VOUCHERS,
        type: OBJECT_TYPES.VOUCHER,
        filters: filters.map((f) => f.name),
        formulas: Object.fromEntries(filters.map((f) => [f.name, f.expr])),
        fetch: [
          "DATE",
          "GUID",
          "ALTERID",
          "MASTERID",
          "VOUCHERTYPENAME",
          "VOUCHERNUMBER",
          "REFERENCE",
          "REFERENCEDATE",
          "PARTYLEDGERNAME",
          "PARTYGSTIN",
          "PLACEOFSUPPLY",
          "STATENAME",
          "NARRATION",
          "ISOPTIONAL",
          "ISCANCELLED",
          "ISINVOICE",
          "PERSISTEDVIEW",
          "VCHENTRYMODE",
          "AMOUNT",
          "ALLLEDGERENTRIES.*",
          "LEDGERENTRIES.*",
          "ALLINVENTORYENTRIES.*",
          "INVENTORYENTRIES.*",
        ],
      }),
    };
  },
  /**
   * LIGHT list of vouchers in a range: identity fields only, no ledger or inventory lines.
   * Used to find vouchers (e.g. the SAMPLE ones) without the heavy full-voucher export that
   * hung Tally. `marker` keeps only vouchers whose Reference/Narration contains it.
   */
  voucherIndex: (
    company: string,
    fromIso: string,
    toIso: string,
    opts: { marker?: string; dateStyle?: DateStyle; currentDate?: string } = {},
  ): ExportRequest => {
    if (opts.marker !== undefined && !/^[A-Za-z0-9-]{1,30}$/.test(opts.marker)) {
      throw new TallyInputError(`Voucher marker may only contain letters, digits and "-": ${opts.marker}`);
    }
    const filters = [
      VOUCHER_FILTERS.DATE_RANGE,
      ...(opts.marker ? [VOUCHER_FILTERS.marker(opts.marker)] : []),
    ];
    return {
      type: ENVELOPE.TYPE_COLLECTION,
      id: COLLECTIONS.VOUCHER_INDEX,
      company,
      staticVariables: dateVars(fromIso, toIso, opts.dateStyle, opts.currentDate),
      tdl: buildCollectionTdl({
        name: COLLECTIONS.VOUCHER_INDEX,
        type: OBJECT_TYPES.VOUCHER,
        fetch: [
          "DATE",
          "VOUCHERTYPENAME",
          "VOUCHERNUMBER",
          "REFERENCE",
          "REFERENCEDATE",
          "NARRATION",
          "PARTYLEDGERNAME",
          "ISOPTIONAL",
          "ISCANCELLED",
          "GUID",
          "MASTERID",
          "ALTERID",
        ],
        filters: filters.map((f) => f.name),
        formulas: Object.fromEntries(filters.map((f) => [f.name, f.expr])),
      }),
    };
  },
  report: (
    company: string,
    reportName: string,
    fromIso?: string,
    toIso?: string,
    dateStyle?: DateStyle,
    currentDate?: string,
  ): ExportRequest => ({
    type: ENVELOPE.TYPE_DATA,
    id: reportName,
    company,
    staticVariables: dateVars(fromIso, toIso, dateStyle, currentDate),
  }),
} as const;

export const REPORTS_TO_CAPTURE: readonly string[] = Object.values(REPORTS);
