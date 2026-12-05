/**
 * Answers the Phase 1 read queries from Tally. All parsing and summarising happens here, on
 * the Tally computer; the cloud only forwards (thin cloud, D26).
 */
import {
  REPORTS,
  TallyError,
  TallyReadClient,
  parseLedgers,
  parseStockItems,
  parseVoucherIndex,
  parseVouchers,
  requestCatalog,
  type LedgerRecord,
  type StockItemRecord,
  type TallyConnectionConfig,
  type VoucherRecord,
} from "@tally-bridge/tally-client";
import type { ReadQuery } from "@tally-bridge/protocol";
import type { FetchLike } from "@tally-bridge/tally-client/transport";
import { balanceText, formatRupees } from "./format";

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

/** Rank names for a search: exact > starts with > all words contained. */
function rank<T extends { name: string }>(
  items: readonly T[],
  text: string,
  limit: number,
): { matches: T[]; total: number } {
  const q = norm(text);
  const words = q.split(" ");
  const scored: [number, T][] = [];
  for (const it of items) {
    const n = norm(it.name);
    const score = n === q ? 0 : n.startsWith(q) ? 1 : words.every((w) => n.includes(w)) ? 2 : -1;
    if (score >= 0) scored.push([score, it]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name));
  return { matches: scored.slice(0, limit).map(([, it]) => it), total: scored.length };
}

const daysBetween = (a: string, b: string): number => (Date.parse(b) - Date.parse(a)) / 86_400_000;

export class TallyService {
  private readonly client: TallyReadClient;
  private readonly ttl: number;
  private readonly cache = new Map<
    string,
    { at: number; ledgers?: LedgerRecord[]; items?: StockItemRecord[] }
  >();

  constructor(private readonly opts: TallyServiceOptions) {
    this.client = new TallyReadClient(opts.tally, opts.fetchImpl);
    this.ttl = opts.cacheTtlMs ?? 10 * 60_000;
  }

  /** Tally's "current date" for a range, honouring the Educational-mode limit. */
  private cur(fromIso: string): string | undefined {
    return this.opts.educational ? `${fromIso.slice(0, 8)}01` : undefined;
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
