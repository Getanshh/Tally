/**
 * Answers the Phase 1 read queries from Tally. All parsing and summarising happens here, on
 * the Tally computer; the cloud only forwards (thin cloud, D26).
 */
import {
  REPORTS,
  TallyError,
  TallyReadClient,
  parseBills,
  parseCompanyDetails,
  parseLedgerBalances,
  parseStockBalances,
  parseGodowns,
  parseGroups,
  parseLedgers,
  parseStockItemDetails,
  parseStockItems,
  parseVoucherIndex,
  parseVoucherTypes,
  parseVouchers,
  parseScaledDecimal,
  parseTallyQuantity,
  parseTallyRate,
  requestCatalog,
  type BillRecord,
  type GroupRecord,
  type LedgerBalanceRecord,
  type StockBalanceRecord,
  type LedgerRecord,
  type StockItemRecord,
  type TallyConnectionConfig,
  type VoucherIndexRecord,
  type VoucherItemLine,
  type VoucherRecord,
  type VoucherTypeRecord,
} from "@tally-bridge/tally-client";
import type { PurchaseVoucherProposal, ReadQuery, VoucherRef } from "@tally-bridge/protocol";
import { TallyTransport, type FetchLike } from "@tally-bridge/tally-client/transport";
import { runReport } from "./reports";
import {
  Masters,
  balanceText,
  formatQuantity,
  formatRate,
  formatRupees,
  rankByName,
  type ItemMasters,
  type LinkedVoucher,
  type MasterSnapshot,
  type PurchaseLinks,
  type StockItemMaster,
} from "@tally-bridge/core";

export interface TallyServiceOptions {
  tally: TallyConnectionConfig;
  /** Exact Tally company name to use when a request names none. */
  defaultCompany?: string;
  /** Educational-mode Tally only accepts the 1st, 2nd or 31st as "current date" (VERIFY R12). */
  educational: boolean;
  /** How long master lists are cached, in ms. */
  cacheTtlMs?: number;
  fetchImpl?: FetchLike;
}

export class QueryError extends Error {
  constructor(
    message: string,
    public readonly code: "BAD_REQUEST" | "TALLY_ERROR",
  ) {
    super(message);
  }
}

const MAX_RANGE_DAYS = 92;
const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

const rank = rankByName;

const daysBetween = (a: string, b: string): number => (Date.parse(b) - Date.parse(a)) / 86_400_000;
const addDays = (iso: string, days: number): string =>
  new Date(Date.parse(iso) + days * 86_400_000).toISOString().slice(0, 10);
/** How far after a PO (or a supplier's invoice) purchases are looked at. */
const MAX_LINK_DAYS = 366;

const qtyOf = (l: VoucherItemLine): number => {
  try {
    return Math.abs(parseTallyQuantity(l.quantity ?? "").e4);
  } catch {
    throw new QueryError(
      `Couldn't read the quantity "${l.quantity ?? ""}" of ${l.item} from Tally.`,
      "TALLY_ERROR",
    );
  }
};

/** A PO or purchase invoice from Tally, as the core check wants it. Unreadable numbers are an error, never 0. */
function linkedVoucher(v: VoucherRecord, usedE4: Map<string, number>): LinkedVoucher {
  return {
    voucherNumber: v.voucherNumber,
    date: v.date ?? "",
    voucherType: v.voucherType,
    party: v.party,
    reference: v.reference,
    cancelled: v.cancelled,
    lines: v.itemLines.map((l) => {
      try {
        return {
          item: l.item,
          qtyE4: qtyOf(l),
          rateE4: parseTallyRate(l.rate ?? "").e4,
          discountE2: l.discount ? parseScaledDecimal(l.discount, 2) : 0,
        };
      } catch (err) {
        if (err instanceof QueryError) throw err;
        throw new QueryError(
          `Couldn't read the rate "${l.rate ?? ""}" of ${l.item} on ${v.voucherType} ${v.voucherNumber} from Tally.`,
          "TALLY_ERROR",
        );
      }
    }),
    usedE4,
  };
}

export class TallyService {
  private readonly client: TallyReadClient;
  /** ONE serialised connection, shared by reads and the poster: Tally never gets two at once. */
  readonly transport: TallyTransport;
  private readonly ttl: number;
  private readonly cache = new Map<
    string,
    {
      at: number;
      ledgers?: LedgerRecord[];
      items?: StockItemRecord[];
      groups?: GroupRecord[];
      voucherTypes?: VoucherTypeRecord[];
      godowns?: string[];
      companyState?: string | null;
      companyGstin?: string | null;
    }
  >();

  constructor(private readonly opts: TallyServiceOptions) {
    this.transport = new TallyTransport(opts.tally, opts.fetchImpl);
    this.client = new TallyReadClient(opts.tally, undefined, this.transport);
    this.ttl = opts.cacheTtlMs ?? 10 * 60_000;
  }

  get educational(): boolean {
    return this.opts.educational;
  }

  /** Forget cached masters (after a write, or before re-checking one). */
  invalidate(company: string): void {
    this.cache.delete(company);
  }

  /** Tally's "current date" for a range, honouring the Educational-mode limit. */
  private cur(fromIso: string): string | undefined {
    return this.opts.educational ? `${fromIso.slice(0, 8)}01` : undefined;
  }

  /* ---------------------------------------------------------------- reports */

  /** The company's books start (ISO), from Tally. */
  async booksFrom(company: string): Promise<string | null> {
    const h = await this.client.health();
    return h.companies.find((c) => c.name === company)?.booksFrom ?? null;
  }

  /** Every ledger's balance as of `asOf`, computed by Tally. */
  async ledgerBalancesAt(company: string, from: string, asOf: string): Promise<LedgerBalanceRecord[]> {
    const { root } = await this.client.export(
      requestCatalog.ledgerBalances(company, from, asOf, { currentDate: this.cur(asOf) }),
    );
    return parseLedgerBalances(root);
  }

  /** Every stock item's quantity and value as of `asOf`, computed by Tally. */
  async stockBalancesAt(company: string, from: string, asOf: string): Promise<StockBalanceRecord[]> {
    const { root } = await this.client.export(
      requestCatalog.stockBalances(company, from, asOf, { currentDate: this.cur(asOf) }),
    );
    return parseStockBalances(root);
  }

  /** Bills still open on `asOf`. */
  async billsAt(company: string, from: string, asOf: string): Promise<BillRecord[]> {
    const { root } = await this.client.export(
      requestCatalog.bills(company, from, asOf, { currentDate: this.cur(asOf) }),
    );
    return parseBills(root);
  }

  /**
   * Full vouchers between two dates (at most 92 days): the Day Book, a month at a time, on licensed
   * Tally; the voucher collection in Educational mode (its Day Book only answers on a few days).
   */
  async vouchersBetween(company: string, from: string, to: string): Promise<VoucherRecord[]> {
    if (to < from) throw new QueryError("The end date is before the start date.", "BAD_REQUEST");
    if (daysBetween(from, to) > MAX_RANGE_DAYS)
      throw new QueryError(`Ask for at most ${MAX_RANGE_DAYS} days at a time.`, "BAD_REQUEST");
    const inRange = (v: VoucherRecord) => v.date !== null && v.date >= from && v.date <= to;
    if (this.opts.educational) {
      const { root } = await this.client.export(
        requestCatalog.vouchers(company, from, to, { currentDate: this.cur(from) }),
      );
      return parseVouchers(root).filter(inRange);
    }
    const out: VoucherRecord[] = [];
    for (let start = from; start <= to;) {
      const monthEnd = new Date(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(5, 7)), 0))
        .toISOString()
        .slice(0, 10);
      const end = monthEnd < to ? monthEnd : to;
      const { root } = await this.client.export(requestCatalog.report(company, REPORTS.DAY_BOOK, start, end));
      out.push(...parseVouchers(root).filter((v) => v.date !== null && v.date >= start && v.date <= end));
      start = new Date(Date.parse(end) + 86_400_000).toISOString().slice(0, 10);
    }
    return out.filter(inRange);
  }

  async health() {
    const h = await this.client.health();
    return { ...h, defaultCompany: this.opts.defaultCompany ?? null, educational: this.opts.educational };
  }

  /** Resolve which Tally company a request is for. Never guesses between several. */
  async company(requested?: string): Promise<string> {
    const h = await this.client.health();
    if (!h.reachable) throw new QueryError(h.error ?? "Tally isn't reachable.", "TALLY_ERROR");
    const loaded = h.companies.map((c) => c.name);
    const wanted = requested ?? this.opts.defaultCompany;
    if (wanted) {
      if (!loaded.includes(wanted)) {
        throw new QueryError(
          `Company "${wanted}" isn't open in Tally. Open companies: ${loaded.join(", ") || "none"}.`,
          "BAD_REQUEST",
        );
      }
      return wanted;
    }
    if (loaded.length === 1) return loaded[0]!;
    throw new QueryError(
      loaded.length === 0
        ? "No company is open in Tally."
        : `Several companies are open in Tally (${loaded.join(", ")}); say which one.`,
      "BAD_REQUEST",
    );
  }

  private entry(company: string) {
    let e = this.cache.get(company);
    if (!e || Date.now() - e.at > this.ttl) {
      e = { at: Date.now() };
      this.cache.set(company, e);
    }
    return e;
  }

  async ledgers(company: string): Promise<LedgerRecord[]> {
    const e = this.entry(company);
    e.ledgers ??= parseLedgers((await this.client.export(requestCatalog.ledgersLite(company))).root);
    return e.ledgers;
  }

  async groups(company: string): Promise<GroupRecord[]> {
    const e = this.entry(company);
    e.groups ??= parseGroups((await this.client.export(requestCatalog.groups(company))).root);
    return e.groups;
  }

  async voucherTypes(company: string): Promise<VoucherTypeRecord[]> {
    const e = this.entry(company);
    e.voucherTypes ??= parseVoucherTypes(
      (await this.client.export(requestCatalog.voucherTypes(company))).root,
    );
    return e.voucherTypes;
  }

  /**
   * The masters a write is checked against. `fresh` re-reads everything from Tally (always before
   * posting: safety rule 7); otherwise the 10-minute cache may be used for a preview.
   */
  async masters(company: string, opts: { fresh: boolean }): Promise<Masters> {
    if (opts.fresh) this.invalidate(company);
    const h = await this.client.health();
    const booksFrom = h.companies.find((c) => c.name === company)?.booksFrom ?? null;
    const snapshot: MasterSnapshot = {
      company,
      booksFrom,
      ledgers: (await this.ledgers(company)).map((l) => ({
        name: l.name,
        group: l.group,
        gstin: l.gstin,
        state: l.state,
        gstRegistrationType: l.gstRegistrationType,
        billWise: l.billWise,
        priceLevel: l.priceLevel,
        taxType: l.taxType,
        gstDutyHead: l.gstDutyHead,
      })),
      groups: await this.groups(company),
      voucherTypes: await this.voucherTypes(company),
    };
    return new Masters(snapshot);
  }

  async godowns(company: string): Promise<string[]> {
    const e = this.entry(company);
    e.godowns ??= parseGodowns((await this.client.export(requestCatalog.godowns(company))).root);
    return e.godowns;
  }

  /** The company's state from Tally (D5: decides CGST+SGST vs IGST). */
  async companyState(company: string): Promise<string | null> {
    const e = this.entry(company);
    if (e.companyState === undefined) {
      const details = parseCompanyDetails(
        (await this.client.export(requestCatalog.companyDetails(company))).root,
      );
      const mine = details.find((c) => c.name === company);
      e.companyState = mine?.state ?? null;
      e.companyGstin = mine?.gstin ?? null;
    }
    return e.companyState;
  }

  /** The company's GSTIN from Tally (written on invoices). */
  async companyGstin(company: string): Promise<string | null> {
    await this.companyState(company);
    return this.entry(company).companyGstin ?? null;
  }

  /**
   * What an invoice is checked against besides the ledgers: company state, godowns, every item
   * name, and full details (GST, rates, price lists) of the named items. Item details are always
   * read from Tally (they hold the rates); the rest may come from the cache unless `fresh`.
   */
  async itemMasters(
    company: string,
    names: readonly string[],
    opts: { fresh: boolean },
  ): Promise<ItemMasters> {
    if (opts.fresh) this.invalidate(company);
    const all = await this.stockItems(company);
    const wanted = all.filter((i) => names.includes(i.name) && i.guid && /^[A-Za-z0-9-]{1,80}$/.test(i.guid));
    const items = new Map<string, StockItemMaster>();
    if (wanted.length) {
      const { root } = await this.client.export(
        requestCatalog.stockItemDetails(company, [...new Set(wanted.map((i) => i.guid!))]),
      );
      for (const d of parseStockItemDetails(root))
        if (names.includes(d.name))
          items.set(d.name, {
            name: d.name,
            baseUnit: d.baseUnit,
            batchWise: d.batchWise,
            gst: d.gst,
            hsn: d.hsn,
            standardPrices: d.standardPrices,
            standardCosts: d.standardCosts,
            priceLists: d.priceLists,
          });
    }
    return {
      companyState: await this.companyState(company),
      companyGstin: await this.companyGstin(company),
      godowns: await this.godowns(company),
      itemNames: all.map((i) => i.name),
      items,
    };
  }

  /**
   * Vouchers on `date` carrying our reference (duplicate check and read-back): in Reference, or,
   * on a purchase invoice whose Reference is the supplier's number, in the narration (W20).
   */
  async vouchersWithReference(company: string, date: string, reference: string): Promise<VoucherRecord[]> {
    const { root } = await this.client.export(
      requestCatalog.vouchers(company, date, date, { marker: reference, currentDate: this.cur(date) }),
    );
    return parseVouchers(root).filter(
      (v) => v.date === date && (v.reference === reference || (v.narration ?? "").includes(`[${reference}]`)),
    );
  }

  /**
   * What a purchase-side entry is linked to, read from Tally for the core check (which has no I/O):
   * - purchase invoice: the PO with the quantity already invoiced against it, and any purchase
   *   from the same supplier with the same supplier invoice number;
   * - debit note: the purchase invoice the goods go back against.
   * VERIFY-ON-TALLY (W19): invoiced quantity = purchase lines whose ORDERNO is the PO's number.
   */
  async purchaseLinks(
    company: string,
    p: PurchaseVoucherProposal,
    m: Masters,
    today: string,
    /** GUID of a voucher being altered: it doesn't count against itself. */
    exclude: string | null = null,
  ): Promise<{ links: PurchaseLinks; warnings: string[] }> {
    const warnings: string[] = [];
    const links: PurchaseLinks = {};
    const find = async (ref: VoucherRef, base: string) =>
      (await this.vouchersOn(company, ref.date)).find(
        (v) => v.voucherNumber === ref.voucherNumber && m.baseVoucherType(v.voucherType) === base,
      ) ?? null;

    if (p.voucherClass === "debitNote" && p.purchaseInvoice) {
      const v = await find(p.purchaseInvoice, "Purchase");
      links.original = v ? linkedVoucher(v, new Map()) : null;
    }
    if (p.voucherClass !== "purchase") return { links, warnings };

    const po = p.purchaseOrder ? await find(p.purchaseOrder, "Purchase Order") : null;
    if (p.purchaseOrder) links.order = null;
    const starts = [
      p.date,
      ...(po?.date ? [po.date] : []),
      ...(p.supplierInvoice ? [p.supplierInvoice.date] : []),
    ];
    const from = starts.reduce((a, b) => (a < b ? a : b));
    let to = p.date > today ? p.date : today;
    if (daysBetween(from, to) > MAX_LINK_DAYS) {
      to = addDays(from, MAX_LINK_DAYS);
      warnings.push(
        `Only purchases up to ${to} were checked against the purchase order and the supplier's invoice number (TallyBridge looks at most ${MAX_LINK_DAYS} days).`,
      );
    }
    const purchases = (await this.purchasesOf(company, m, p.party, from, to)).filter(
      (v) => !exclude || v.guid !== exclude,
    );
    if (p.supplierInvoice) {
      const taken = purchases.find((v) => v.reference === p.supplierInvoice!.number);
      if (taken) links.supplierInvoiceTaken = { voucherNumber: taken.voucherNumber, date: taken.date! };
    }
    if (po) links.order = linkedVoucher(po, await this.invoicedAgainst(company, m, po, purchases, exclude));
    return { links, warnings };
  }

  /** Light list of a party's purchases (not cancelled) in a range. */
  private async purchasesOf(company: string, m: Masters, party: string | null, from: string, to: string) {
    const { root } = await this.client.export(
      requestCatalog.voucherIndex(company, from, to, { currentDate: this.cur(from) }),
    );
    return parseVoucherIndex(root).filter(
      (v) =>
        (party === null || v.party === party) &&
        !v.cancelled &&
        v.date !== null &&
        v.date >= from &&
        v.date <= to &&
        m.baseVoucherType(v.voucherType) === "Purchase",
    );
  }

  /** Quantity per item already invoiced against a PO: lines of the supplier's purchases with its ORDERNO. */
  private async invoicedAgainst(
    company: string,
    m: Masters,
    po: VoucherRecord,
    purchases: readonly VoucherIndexRecord[],
    exclude: string | null,
  ): Promise<Map<string, number>> {
    const used = new Map<string, number>();
    const days = [
      ...new Set(purchases.filter((v) => v.party === po.party && v.date! >= po.date!).map((v) => v.date!)),
    ];
    for (const day of days)
      for (const v of await this.vouchersOn(company, day)) {
        if (v.party !== po.party || v.cancelled || m.baseVoucherType(v.voucherType) !== "Purchase") continue;
        if (exclude && v.guid === exclude) continue;
        for (const l of v.itemLines)
          if (l.orderNo === po.voucherNumber) used.set(l.item, (used.get(l.item) ?? 0) + qtyOf(l));
      }
    return used;
  }

  /**
   * Every voucher of one day, read now from a voucher collection (not the Day Book), cancelled ones
   * included: to find a voucher to change and to read the change back.
   * VERIFY-ON-TALLY (W26): the collection lists cancelled vouchers with ISCANCELLED = Yes.
   */
  async vouchersOfDay(company: string, day: string): Promise<VoucherRecord[]> {
    const { root } = await this.client.export(
      requestCatalog.vouchers(company, day, day, { currentDate: this.cur(day) }),
    );
    return parseVouchers(root).filter((v) => v.date === day);
  }

  /** Fresh read of one ledger by exact name (read-back of a new party). */
  async ledgerFresh(company: string, name: string): Promise<LedgerRecord | null> {
    this.invalidate(company);
    return (await this.ledgers(company)).find((l) => l.name === name) ?? null;
  }

  async stockItems(company: string): Promise<StockItemRecord[]> {
    const e = this.entry(company);
    e.items ??= parseStockItems((await this.client.export(requestCatalog.stockItemsLite(company))).root);
    return e.items;
  }

  async read(q: ReadQuery): Promise<Record<string, unknown>> {
    switch (q.query) {
      case "status": {
        const h = await this.health();
        return {
          tallyReachable: h.reachable,
          product: h.product,
          companies: h.companies.map((c) => c.name),
          activeCompany: h.activeCompany,
          defaultCompany: h.defaultCompany,
          error: h.error,
          summary: h.reachable
            ? `Tally is reachable. Open companies: ${h.companies.map((c) => c.name).join(", ") || "none"}.`
            : `Tally isn't reachable: ${h.error ?? "unknown reason"}.`,
        };
      }
      case "searchLedgers": {
        const company = await this.company(q.company);
        let all = await this.ledgers(company);
        if (q.group) all = all.filter((l) => norm(l.group).includes(norm(q.group!)));
        const { matches, total } = rank(all, q.text, q.limit);
        return {
          company,
          total,
          ledgers: matches.map((l) => ({
            name: l.name,
            group: l.group,
            gstin: l.gstin,
            state: l.state,
            priceLevel: l.priceLevel,
            balance: balanceText(l.closingBalancePaise),
          })),
          summary:
            total === 0
              ? `No ledger in ${company} matches "${q.text}".`
              : `${total} ledger(s) match "${q.text}"${total > matches.length ? `; showing ${matches.length}` : ""}.`,
        };
      }
      case "ledgerBalance": {
        const company = await this.company(q.company);
        const all = await this.ledgers(company);
        const exact = all.find((l) => l.name === q.ledger);
        if (!exact) {
          // Safety rule 3: no guessing. Return candidates instead.
          const { matches } = rank(all, q.ledger, 5);
          return {
            company,
            found: false,
            candidates: matches.map((l) => l.name),
            summary: `There is no ledger named exactly "${q.ledger}". ${
              matches.length
                ? `Did you mean: ${matches.map((l) => l.name).join("; ")}?`
                : "No similar names found."
            }`,
          };
        }
        return {
          company,
          found: true,
          ledger: exact.name,
          group: exact.group,
          gstin: exact.gstin,
          closingBalancePaise: exact.closingBalancePaise,
          closingBalance: balanceText(exact.closingBalancePaise),
          summary: `${exact.name} (${exact.group}): closing balance ${balanceText(exact.closingBalancePaise)}${
            exact.closingBalancePaise < 0
              ? " (owes us)"
              : exact.closingBalancePaise > 0
                ? " (we owe them)"
                : ""
          }.`,
        };
      }
      case "searchStockItems": {
        const company = await this.company(q.company);
        const { matches, total } = rank(await this.stockItems(company), q.text, q.limit);
        return {
          company,
          total,
          items: matches.map((i) => ({
            name: i.name,
            group: i.group,
            unit: i.baseUnit,
            hsn: i.hsn,
            gstRatePercent: i.gstRatePercent,
            closingQuantity: i.closingQuantity,
            closingValue: formatRupees(Math.abs(i.closingValuePaise)),
          })),
          summary: total === 0 ? `No stock item matches "${q.text}".` : `${total} item(s) match "${q.text}".`,
        };
      }
      case "listVouchers": {
        if (q.to < q.from) throw new QueryError("The end date is before the start date.", "BAD_REQUEST");
        if (daysBetween(q.from, q.to) > MAX_RANGE_DAYS) {
          throw new QueryError(`Ask for at most ${MAX_RANGE_DAYS} days at a time.`, "BAD_REQUEST");
        }
        const company = await this.company(q.company);
        const { root } = await this.client.export(
          requestCatalog.voucherIndex(company, q.from, q.to, { currentDate: this.cur(q.from) }),
        );
        let rows = parseVoucherIndex(root).filter(
          (v) => v.date !== null && v.date >= q.from && v.date <= q.to,
        );
        if (q.voucherType) rows = rows.filter((v) => norm(v.voucherType) === norm(q.voucherType!));
        if (q.party) rows = rows.filter((v) => v.party !== null && norm(v.party).includes(norm(q.party!)));
        rows.sort(
          (a, b) =>
            (b.date ?? "").localeCompare(a.date ?? "") || b.voucherNumber.localeCompare(a.voucherNumber),
        );
        const shown = rows.slice(0, q.limit);
        return {
          company,
          from: q.from,
          to: q.to,
          total: rows.length,
          vouchers: shown.map((v) => ({
            date: v.date,
            type: v.voucherType,
            number: v.voucherNumber,
            party: v.party,
            reference: v.reference,
            cancelled: v.cancelled,
            optional: v.optional,
          })),
          summary: `${rows.length} voucher(s) from ${q.from} to ${q.to}${q.voucherType ? ` of type ${q.voucherType}` : ""}${
            q.party ? ` for "${q.party}"` : ""
          }${rows.length > shown.length ? `; showing the latest ${shown.length}` : ""}.`,
        };
      }
      case "voucherTypes": {
        const company = await this.company(q.company);
        const m = await this.masters(company, { fresh: false });
        const types = (await this.voucherTypes(company)).map((t) => ({
          name: t.name,
          baseType: m.baseVoucherType(t.name),
          active: t.active,
        }));
        return {
          company,
          voucherTypes: types,
          summary: `${types.length} voucher type(s) in ${company}.`,
        };
      }
      case "godowns": {
        const company = await this.company(q.company);
        const godowns = await this.godowns(company);
        return {
          company,
          godowns,
          summary: `${godowns.length} godown(s) in ${company}: ${godowns.join(", ")}.`,
        };
      }
      case "purchaseOrders": {
        if (q.to < q.from) throw new QueryError("The end date is before the start date.", "BAD_REQUEST");
        if (daysBetween(q.from, q.to) > MAX_RANGE_DAYS)
          throw new QueryError(`Ask for at most ${MAX_RANGE_DAYS} days at a time.`, "BAD_REQUEST");
        const company = await this.company(q.company);
        const m = await this.masters(company, { fresh: false });
        const { root } = await this.client.export(
          requestCatalog.voucherIndex(company, q.from, q.to, { currentDate: this.cur(q.from) }),
        );
        let rows = parseVoucherIndex(root).filter(
          (v) =>
            v.date !== null &&
            v.date >= q.from &&
            v.date <= q.to &&
            m.baseVoucherType(v.voucherType) === "Purchase Order",
        );
        if (q.party) rows = rows.filter((v) => v.party !== null && norm(v.party).includes(norm(q.party!)));
        rows.sort(
          (a, b) =>
            (b.date ?? "").localeCompare(a.date ?? "") || b.voucherNumber.localeCompare(a.voucherNumber),
        );
        const shown = rows.slice(0, q.limit);
        return {
          company,
          from: q.from,
          to: q.to,
          total: rows.length,
          purchaseOrders: shown.map((v) => ({
            date: v.date,
            type: v.voucherType,
            number: v.voucherNumber,
            party: v.party,
            cancelled: v.cancelled,
          })),
          summary: `${rows.length} purchase order(s) from ${q.from} to ${q.to}${q.party ? ` for "${q.party}"` : ""}${
            rows.length > shown.length ? `; showing the latest ${shown.length}` : ""
          }. Ask for one to see what is still pending.`,
        };
      }
      case "purchaseOrder": {
        const company = await this.company(q.company);
        const m = await this.masters(company, { fresh: false });
        const po = (await this.vouchersOn(company, q.date)).find(
          (v) => v.voucherNumber === q.voucherNumber && m.baseVoucherType(v.voucherType) === "Purchase Order",
        );
        if (!po)
          return {
            company,
            found: false,
            summary: `There is no purchase order number ${q.voucherNumber} dated ${q.date} in ${company}.`,
          };
        const todayIso = new Date().toLocaleDateString("en-CA");
        let to = todayIso > q.date ? todayIso : q.date;
        let note = "";
        if (daysBetween(q.date, to) > MAX_LINK_DAYS) {
          to = addDays(q.date, MAX_LINK_DAYS);
          note = ` Only purchases up to ${to} were counted.`;
        }
        const linked = linkedVoucher(
          po,
          await this.invoicedAgainst(
            company,
            m,
            po,
            await this.purchasesOf(company, m, po.party, q.date, to),
            null,
          ),
        );
        const byItem = new Map<string, { ordered: number; rateE4: number }>();
        for (const l of linked.lines) {
          const e = byItem.get(l.item);
          byItem.set(l.item, { ordered: (e?.ordered ?? 0) + l.qtyE4, rateE4: l.rateE4 });
        }
        const lines = [...byItem].map(([item, e]) => {
          const invoiced = linked.usedE4.get(item) ?? 0;
          return {
            item,
            ordered: formatQuantity(e.ordered),
            invoiced: formatQuantity(invoiced),
            pending: formatQuantity(Math.max(e.ordered - invoiced, 0)),
            rate: formatRate(e.rateE4),
          };
        });
        const open = lines.filter((l) => l.pending !== "0");
        return {
          company,
          found: true,
          purchaseOrder: {
            date: po.date,
            type: po.voucherType,
            number: po.voucherNumber,
            party: po.party,
            cancelled: po.cancelled,
            lines,
          },
          summary: `Purchase order ${po.voucherNumber} of ${po.date} for ${po.party ?? "(no party)"}${
            po.cancelled ? " (cancelled)" : ""
          }: ${open.length ? `${open.length} of ${lines.length} item(s) still pending` : "fully invoiced"}.${note}`,
        };
      }
      case "entryStatus":
        throw new QueryError("Entry status is answered by the writer.", "BAD_REQUEST");
      case "report":
        return runReport(this, q);
      case "getVoucher": {
        const company = await this.company(q.company);
        const v = (await this.vouchersOn(company, q.date)).find(
          (x) => norm(x.voucherType) === norm(q.voucherType) && x.voucherNumber === q.voucherNumber,
        );
        if (!v) {
          return {
            company,
            found: false,
            summary: `No ${q.voucherType} voucher number ${q.voucherNumber} on ${q.date}.`,
          };
        }
        return {
          company,
          found: true,
          voucher: {
            date: v.date,
            type: v.voucherType,
            number: v.voucherNumber,
            party: v.party,
            reference: v.reference,
            narration: v.narration,
            cancelled: v.cancelled,
            optional: v.optional,
            total: formatRupees(v.totalPaise),
            items: v.itemLines.map((i) => ({ ...i, amount: formatRupees(i.amountPaise) })),
            ledgers: v.ledgerLines.map((l) => ({
              ledger: l.ledger,
              amount: `${formatRupees(Math.abs(l.amountPaise))} ${l.amountPaise < 0 ? "Dr" : "Cr"}`,
            })),
          },
          summary: `${v.voucherType} ${v.voucherNumber} on ${v.date}${v.party ? ` for ${v.party}` : ""}, total ${formatRupees(v.totalPaise)}${
            v.cancelled ? " (cancelled)" : ""
          }.`,
        };
      }
    }
  }

  /**
   * Full vouchers of one day. Day Book on licensed Tally (and on the 1st/2nd/31st in
   * Educational mode), checked to really be that day; otherwise a one-day voucher collection.
   */
  private async vouchersOn(company: string, day: string): Promise<VoucherRecord[]> {
    const canUseDayBook = !this.opts.educational || ["01", "02", "31"].includes(day.slice(8, 10));
    if (canUseDayBook) {
      const { root } = await this.client.export(requestCatalog.report(company, REPORTS.DAY_BOOK, day, day));
      const list = parseVouchers(root);
      if (list.length > 0 && list.every((v) => v.date === day)) return list;
    }
    try {
      const { root } = await this.client.export(
        requestCatalog.vouchers(company, day, day, { currentDate: this.cur(day) }),
      );
      return parseVouchers(root).filter((v) => v.date === day);
    } catch (err) {
      if (err instanceof TallyError) throw err;
      throw new QueryError(`Couldn't read vouchers for ${day}: ${String(err)}`, "TALLY_ERROR");
    }
  }
}
