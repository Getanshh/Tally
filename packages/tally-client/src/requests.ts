import { buildCollectionTdl } from "./tdl";
import {
  COLLECTIONS,
  ENVELOPE,
  HEALTH_COMPANY_FETCH,
  HEALTH_COMPUTE,
  OBJECT_TYPES,
  REPORTS,
  STATIC_VARS,
  VOUCHER_FILTERS,
} from "./names";
import { TallyInputError } from "./errors";
import type { ExportRequest } from "./envelope";
import { toTallyDate } from "./values";

/**
 * Catalogue of read requests. Used by the fixture-capture script now and by the Phase 1
 * read tools later. Field lists are deliberately generous during capture so we can see
 * what Tally actually returns. VERIFY-ON-TALLY: every FETCH field name below.
 */
export const requestCatalog = {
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
    opts: { marker?: string } = {},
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
      staticVariables: {
        [STATIC_VARS.FROM_DATE]: toTallyDate(fromIso),
        [STATIC_VARS.TO_DATE]: toTallyDate(toIso),
      },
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
  report: (company: string, reportName: string, fromIso?: string, toIso?: string): ExportRequest => ({
    type: ENVELOPE.TYPE_DATA,
    id: reportName,
    company,
    staticVariables: {
      ...(fromIso ? { [STATIC_VARS.FROM_DATE]: toTallyDate(fromIso) } : {}),
      ...(toIso ? { [STATIC_VARS.TO_DATE]: toTallyDate(toIso) } : {}),
    },
  }),
} as const;

export const REPORTS_TO_CAPTURE: readonly string[] = Object.values(REPORTS);
