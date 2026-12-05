/**
 * Reports (Phase 4): read what Tally computes (balances as of a date, stock values, open bills,
 * the period's vouchers), work the report out with packages/core and return it in rupees for
 * Claude and the apps. Read-only; nothing here writes to Tally.
 */
import type { ReadQuery } from "@tally-bridge/protocol";
import {
  AGEING_BUCKETS,
  balanceSheet,
  balanceText,
  formatQuantity,
  formatRupees,
  gstSummary,
  ledgerStatement,
  outstanding,
  profitAndLoss,
  register,
  stockSummary,
  trialBalance,
  type BalanceRow,
  type PlSection,
  type ReportVoucher,
} from "@tally-bridge/core";
import type { VoucherRecord } from "@tally-bridge/tally-client";
import { QueryError, type TallyService } from "./tally-service";

type ReportQuery = Extract<ReadQuery, { query: "report" }>;

const MAX_ROWS = 500;
const rupees = formatRupees;
const today = () => new Date().toISOString().slice(0, 10);
const dayBefore = (iso: string) => new Date(Date.parse(iso) - 86_400_000).toISOString().slice(0, 10);
const NOTE =
  "Worked out by TallyBridge from Tally's own balances and vouchers; Tally's reports remain the reference.";

const toReportVoucher = (v: VoucherRecord): ReportVoucher => ({
  date: v.date,
  voucherType: v.voucherType,
  voucherNumber: v.voucherNumber,
  party: v.party,
  narration: v.narration,
  cancelled: v.cancelled,
  optional: v.optional,
  ledgerLines: v.ledgerLines.map((l) => ({ ledger: l.ledger, amountPaise: l.amountPaise })),
  itemLines: v.itemLines.map((l) => ({ item: l.item, amountPaise: l.amountPaise })),
  totalPaise: v.totalPaise,
});

const sections = (list: PlSection[], detailed: boolean) =>
  list.map((s) => ({
    group: s.group,
    amount: rupees(s.amountPaise),
    ...(detailed
      ? { ledgers: s.ledgers.map((l) => ({ ledger: l.name, amount: rupees(l.amountPaise) })) }
      : {}),
  }));

export async function runReport(t: TallyService, q: ReportQuery): Promise<Record<string, unknown>> {
  const company = await t.company(q.company);
  const booksFrom = (await t.booksFrom(company)) ?? "1900-01-01";
  const to = q.to ?? today();
  if (to < booksFrom)
    throw new QueryError(
      `The books of ${company} start on ${booksFrom}; ask for a later date.`,
      "BAD_REQUEST",
    );
  const from = q.from && q.from > booksFrom ? q.from : booksFrom;
  if (from > to) throw new QueryError("The start date is after the end date.", "BAD_REQUEST");
  const base = { company, report: q.report, note: NOTE };

  /** Balances the day before `from`: Tally's opening balances when `from` is the books' start. */
  const openingRows = async (): Promise<BalanceRow[]> =>
    from <= booksFrom
      ? (await t.ledgerBalancesAt(company, booksFrom, to)).map((r) => ({
          ...r,
          closingPaise: r.openingPaise,
        }))
      : t.ledgerBalancesAt(company, booksFrom, dayBefore(from));
  const stockValue = async (asOf: string | null): Promise<number> => {
    const rows = await t.stockBalancesAt(company, booksFrom, asOf ?? booksFrom);
    return rows.reduce((s, r) => s + (asOf === null ? r.openingValuePaise : r.closingValuePaise), 0);
  };

  switch (q.report) {
    case "trialBalance": {
      const tb = trialBalance(await t.groups(company), await t.ledgerBalancesAt(company, booksFrom, to));
      return {
        ...base,
        asOf: to,
        groups: tb.groups.map((g) => ({
          group: g.group,
          debit: g.debitPaise ? rupees(g.debitPaise) : "",
          credit: g.creditPaise ? rupees(g.creditPaise) : "",
          ...(q.detailed
            ? {
                ledgers: g.ledgers.map((l) => ({
                  ledger: l.name,
                  balance: balanceText(l.creditPaise - l.debitPaise),
                })),
              }
            : {}),
        })),
        totalDebit: rupees(tb.debitPaise),
        totalCredit: rupees(tb.creditPaise),
        ...(tb.differencePaise ? { difference: balanceText(-tb.differencePaise) } : {}),
        summary: `Trial balance of ${company} as of ${to}: debit ${rupees(tb.debitPaise)}, credit ${rupees(tb.creditPaise)}${
          tb.differencePaise
            ? `, difference ${balanceText(-tb.differencePaise)} (opening difference in Tally)`
            : ""
        }.`,
      };
    }

    case "profitAndLoss": {
      const pl = profitAndLoss(
        await t.groups(company),
        await openingRows(),
        await t.ledgerBalancesAt(company, booksFrom, to),
        {
          openingPaise: await stockValue(from <= booksFrom ? null : dayBefore(from)),
          closingPaise: await stockValue(to),
        },
      );
      return {
        ...base,
        from,
        to,
        openingStock: rupees(pl.openingStockPaise),
        tradingIncome: sections(pl.trading.income, q.detailed),
        tradingExpenses: sections(pl.trading.expense, q.detailed),
        closingStock: rupees(pl.closingStockPaise),
        grossProfit: rupees(pl.grossProfitPaise),
        indirectIncome: sections(pl.indirect.income, q.detailed),
        indirectExpenses: sections(pl.indirect.expense, q.detailed),
        netProfit: rupees(pl.netProfitPaise),
        summary: `${company}, ${from} to ${to}: gross ${pl.grossProfitPaise >= 0 ? "profit" : "loss"} ${rupees(
          Math.abs(pl.grossProfitPaise),
        )}, net ${pl.netProfitPaise >= 0 ? "profit" : "loss"} ${rupees(Math.abs(pl.netProfitPaise))}.`,
      };
    }

    case "balanceSheet": {
      const groups = await t.groups(company);
      const atEnd = await t.ledgerBalancesAt(company, booksFrom, to);
      const atStart = atEnd.map((r) => ({ ...r, closingPaise: r.openingPaise }));
      const closingStock = await stockValue(to);
      const pl = profitAndLoss(groups, atStart, atEnd, {
        openingPaise: await stockValue(null),
        closingPaise: closingStock,
      });
      const bs = balanceSheet(groups, atEnd, pl.netProfitPaise, closingStock);
      return {
        ...base,
        asOf: to,
        liabilities: [
          ...sections(bs.liabilities, q.detailed),
          { group: "Profit & Loss A/c", amount: rupees(bs.profitAndLossPaise) },
        ],
        assets: [
          ...sections(bs.assets, q.detailed),
          { group: "Closing stock", amount: rupees(bs.closingStockPaise) },
        ],
        totalLiabilities: rupees(bs.liabilitiesPaise),
        totalAssets: rupees(bs.assetsPaise),
        ...(bs.differencePaise ? { difference: rupees(bs.differencePaise) } : {}),
        summary: `Balance sheet of ${company} as of ${to}: total ${rupees(bs.assetsPaise)}${
          bs.differencePaise
            ? ` (liabilities ${rupees(bs.liabilitiesPaise)}; difference ${rupees(bs.differencePaise)})`
            : ""
        }.`,
      };
    }

    case "stockSummary": {
      const s = stockSummary(await t.stockBalancesAt(company, booksFrom, to));
      const rows = s.groups.flatMap((g) => g.items).length;
      return {
        ...base,
        asOf: to,
        groups: s.groups.map((g) => ({
          group: g.group,
          value: rupees(g.valuePaise),
          items: g.items.slice(0, MAX_ROWS).map((i) => ({
            item: i.name,
            quantity:
              i.closingQtyE4 === null ? "" : `${formatQuantity(i.closingQtyE4)}${i.unit ? ` ${i.unit}` : ""}`,
            value: rupees(i.closingValuePaise),
          })),
        })),
        totalValue: rupees(s.valuePaise),
        ...(s.negative.length ? { negativeStock: s.negative } : {}),
        summary: `Stock of ${company} as of ${to}: ${rows} item(s), value ${rupees(s.valuePaise)}${
          s.negative.length ? `; ${s.negative.length} item(s) below zero` : ""
        }.`,
      };
    }

    case "outstanding": {
      const side = q.side ?? "receivable";
      const o = outstanding(await t.billsAt(company, booksFrom, to), side, to, q.ledger);
      return {
        ...base,
        side,
        asOf: to,
        ...(q.ledger ? { party: q.ledger } : {}),
        total: rupees(o.totalPaise),
        ageing: Object.fromEntries(AGEING_BUCKETS.map((b) => [`${b} days`, rupees(o.buckets[b])])),
        parties: o.parties.slice(0, 100).map((p) => ({
          party: p.party,
          amount: rupees(p.amountPaise),
          ...Object.fromEntries(AGEING_BUCKETS.map((b) => [`${b} days`, rupees(p.buckets[b])])),
          ...(p.undated ? { undated: rupees(p.undated) } : {}),
        })),
        bills: o.bills.slice(0, MAX_ROWS).map((b) => ({
          party: b.party,
          bill: b.name,
          date: b.date,
          amount: rupees(b.amountPaise),
          ageDays: b.ageDays,
          ...(b.dueDate ? { due: b.dueDate, overdueDays: b.overdueDays } : {}),
        })),
        ...(o.bills.length > MAX_ROWS ? { shown: MAX_ROWS, of: o.bills.length } : {}),
        summary: `${side === "receivable" ? "Owed to" : "Owed by"} ${company} as of ${to}${q.ledger ? ` (${q.ledger})` : ""}: ${rupees(
          o.totalPaise,
        )} in ${o.bills.length} bill(s); over 90 days ${rupees(o.buckets["91–180"] + o.buckets["over 180"])}.`,
      };
    }

    case "ledgerStatement": {
      if (!q.ledger) throw new QueryError("Say which ledger.", "BAD_REQUEST");
      if (!q.from)
        throw new QueryError("Give a start date (at most 92 days before the end date).", "BAD_REQUEST");
      const m = await t.masters(company, { fresh: false });
      if (!m.ledger(q.ledger)) {
        const near = m.ledgerNames
          .filter((n) => n.toLowerCase().includes(q.ledger!.toLowerCase().slice(0, 4)))
          .slice(0, 5);
        throw new QueryError(
          `There is no ledger named exactly "${q.ledger}".${near.length ? ` Did you mean: ${near.join(", ")}?` : ""}`,
          "BAD_REQUEST",
        );
      }
      const opening = (await openingRows()).find((r) => r.name === q.ledger)?.closingPaise ?? 0;
      const st = ledgerStatement(
        q.ledger,
        opening,
        (await t.vouchersBetween(company, from, to)).map(toReportVoucher),
      );
      return {
        ...base,
        ledger: q.ledger,
        from,
        to,
        opening: balanceText(st.openingPaise),
        rows: st.rows.slice(0, MAX_ROWS).map((r) => ({
          date: r.date,
          type: r.voucherType,
          number: r.voucherNumber,
          particulars: r.particulars,
          debit: r.debitPaise ? rupees(r.debitPaise) : "",
          credit: r.creditPaise ? rupees(r.creditPaise) : "",
          balance: balanceText(r.balancePaise),
          ...(r.narration ? { narration: r.narration } : {}),
        })),
        ...(st.rows.length > MAX_ROWS ? { shown: MAX_ROWS, of: st.rows.length } : {}),
        totalDebit: rupees(st.debitPaise),
        totalCredit: rupees(st.creditPaise),
        closing: balanceText(st.closingPaise),
        summary: `${q.ledger}, ${from} to ${to}: opening ${balanceText(st.openingPaise)}, ${st.rows.length} entr${
          st.rows.length === 1 ? "y" : "ies"
        }, closing ${balanceText(st.closingPaise)}.`,
      };
    }

    case "register": {
      if (!q.from)
        throw new QueryError("Give a start date (at most 92 days before the end date).", "BAD_REQUEST");
      const kind = q.register ?? "sales";
      const r = register(
        await t.masters(company, { fresh: false }),
        kind,
        (await t.vouchersBetween(company, from, to)).map(toReportVoucher),
      );
      return {
        ...base,
        register: kind,
        from,
        to,
        months: r.months.map((x) => ({
          month: x.month,
          vouchers: x.count,
          taxable: rupees(x.taxablePaise),
          tax: rupees(x.taxPaise),
          total: rupees(x.totalPaise),
        })),
        rows: r.rows.slice(0, MAX_ROWS).map((x) => ({
          date: x.date,
          type: x.voucherType,
          number: x.voucherNumber,
          party: x.party,
          taxable: rupees(x.taxablePaise),
          tax: rupees(x.taxPaise),
          total: rupees(x.totalPaise),
        })),
        ...(r.rows.length > MAX_ROWS ? { shown: MAX_ROWS, of: r.rows.length } : {}),
        taxable: rupees(r.taxablePaise),
        tax: rupees(r.taxPaise),
        total: rupees(r.totalPaise),
        summary: `${kind === "sales" ? "Sales" : "Purchase"} register ${from} to ${to}: ${r.rows.length} voucher(s), taxable ${rupees(
          r.taxablePaise,
        )}, tax ${rupees(r.taxPaise)}, total ${rupees(r.totalPaise)} (returns deducted).`,
      };
    }

    case "gstSummary": {
      if (!q.from)
        throw new QueryError("Give a start date (at most 92 days before the end date).", "BAD_REQUEST");
      const g = gstSummary(
        await t.masters(company, { fresh: false }),
        (await t.vouchersBetween(company, from, to)).map(toReportVoucher),
      );
      const heads = (r: Record<"central" | "state" | "integrated", number>) => ({
        cgst: rupees(r.central),
        sgst: rupees(r.state),
        igst: rupees(r.integrated),
      });
      const net = g.net.central + g.net.state + g.net.integrated;
      return {
        ...base,
        from,
        to,
        outputTaxable: rupees(g.outputTaxablePaise),
        outputTax: heads(g.output),
        inputTaxable: rupees(g.inputTaxablePaise),
        inputTax: heads(g.input),
        net: heads(g.net),
        caution:
          "Not a GST return: set-off order, reverse charge and ITC eligibility are not applied. File from Tally's GSTR-1/3B.",
        summary: `GST ${from} to ${to}: output tax ${rupees(g.output.central + g.output.state + g.output.integrated)}, input tax ${rupees(
          g.input.central + g.input.state + g.input.integrated,
        )}, net ${net >= 0 ? "payable" : "credit"} ${rupees(Math.abs(net))} before set-off rules.`,
      };
    }
  }
}
