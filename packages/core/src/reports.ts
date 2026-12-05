/**
 * Reports (Phase 4), worked out from balances and vouchers Tally itself computed and returned:
 * trial balance, profit & loss, balance sheet, stock summary, outstanding bills with ageing, ledger
 * statement, sales/purchase registers and a GST summary. Pure functions; money in integer paise.
 *
 * Signs follow Tally: a negative balance or line amount is a Debit, a positive one a Credit.
 * These are summaries for reading in Claude or the app, not statutory reports: Tally's own reports
 * (and GSTR-1/3B) remain the reference. VERIFY-ON-TALLY (R20–R24).
 */
import type { GroupMaster } from "./masters";
import type { Masters } from "./masters";
import { isGstLedgerFor, type GstHead } from "./pricing";

export interface BalanceRow {
  name: string;
  group: string;
  openingPaise: number;
  closingPaise: number;
}

export interface StockRow {
  name: string;
  group: string;
  unit: string | null;
  closingQtyE4: number | null;
  closingValuePaise: number;
  openingQtyE4: number | null;
  openingValuePaise: number;
}

export type Side = "asset" | "liability" | "income" | "expense";

interface PrimaryInfo {
  side: Side;
  /** Income/expense groups: in the trading account (gross profit) or below it. */
  trading?: boolean;
}

/** Tally's predefined primary groups (by reserved name). VERIFY-ON-TALLY (R24). */
export const PRIMARY_GROUPS: Readonly<Record<string, PrimaryInfo>> = {
  "capital account": { side: "liability" },
  "loans (liability)": { side: "liability" },
  "current liabilities": { side: "liability" },
  "suspense a/c": { side: "liability" },
  "branch / divisions": { side: "liability" },
  "fixed assets": { side: "asset" },
  investments: { side: "asset" },
  "current assets": { side: "asset" },
  "misc. expenses (asset)": { side: "asset" },
  "sales accounts": { side: "income", trading: true },
  "direct incomes": { side: "income", trading: true },
  "indirect incomes": { side: "income" },
  "purchase accounts": { side: "expense", trading: true },
  "direct expenses": { side: "expense", trading: true },
  "indirect expenses": { side: "expense" },
};

/** Ledgers directly under Primary (e.g. Tally's "Profit & Loss A/c"). */
const isPrimaryMarker = (group: string) =>
  group === "" ||
  /primary$/i.test(
    [...group]
      .filter((c) => c.charCodeAt(0) > 31)
      .join("")
      .trim(),
  );

/** The top-level group a group sits under, with its reserved name if Tally gave one. */
export function primaryGroup(
  groups: readonly GroupMaster[],
  group: string,
): { name: string; info: PrimaryInfo | null } {
  const byName = new Map(groups.map((g) => [g.name, g]));
  let current = group;
  for (let i = 0; i < 25; i++) {
    const g = byName.get(current);
    if (!g || !g.parent || g.parent === current || isPrimaryMarker(g.parent)) {
      const key = (g?.reservedName || current).toLowerCase();
      return { name: current, info: PRIMARY_GROUPS[key] ?? PRIMARY_GROUPS[current.toLowerCase()] ?? null };
    }
    current = g.parent;
  }
  return { name: current, info: null };
}

const dr = (signed: number) => (signed < 0 ? -signed : 0);
const cr = (signed: number) => (signed > 0 ? signed : 0);

/* ----------------------------------------------------------- trial balance */

export interface TrialBalanceGroup {
  group: string;
  debitPaise: number;
  creditPaise: number;
  ledgers: { name: string; debitPaise: number; creditPaise: number }[];
}
export interface TrialBalance {
  groups: TrialBalanceGroup[];
  debitPaise: number;
  creditPaise: number;
  /** Debit minus credit; non-zero means an opening difference in Tally. */
  differencePaise: number;
}

/** Closing balances by primary group; ledgers with a zero balance are left out. */
export function trialBalance(groups: readonly GroupMaster[], rows: readonly BalanceRow[]): TrialBalance {
  const out = new Map<string, TrialBalanceGroup>();
  for (const r of rows) {
    if (r.closingPaise === 0) continue;
    const top = isPrimaryMarker(r.group) ? r.name : primaryGroup(groups, r.group).name;
    const g = out.get(top) ?? { group: top, debitPaise: 0, creditPaise: 0, ledgers: [] };
    g.ledgers.push({ name: r.name, debitPaise: dr(r.closingPaise), creditPaise: cr(r.closingPaise) });
    g.debitPaise += dr(r.closingPaise);
    g.creditPaise += cr(r.closingPaise);
    out.set(top, g);
  }
  const list = [...out.values()].map((g) => {
    // Show each group net, as Tally's condensed trial balance does.
    const net = g.creditPaise - g.debitPaise;
    g.ledgers.sort((a, b) => a.name.localeCompare(b.name));
    return { ...g, debitPaise: dr(net), creditPaise: cr(net) };
  });
  list.sort((a, b) => a.group.localeCompare(b.group));
  const debitPaise = list.reduce((s, g) => s + g.debitPaise, 0);
  const creditPaise = list.reduce((s, g) => s + g.creditPaise, 0);
  return { groups: list, debitPaise, creditPaise, differencePaise: debitPaise - creditPaise };
}

/* ----------------------------------------------------------- profit & loss */

export interface PlSection {
  group: string;
  amountPaise: number;
  ledgers: { name: string; amountPaise: number }[];
}
export interface ProfitAndLoss {
  openingStockPaise: number;
  closingStockPaise: number;
  trading: { income: PlSection[]; expense: PlSection[] };
  grossProfitPaise: number;
  indirect: { income: PlSection[]; expense: PlSection[] };
  netProfitPaise: number;
}

/**
 * Profit and loss for a period: each income/expense ledger's movement in the period (closing at
 * the end minus closing the day before the start), plus opening and closing stock values.
 */
export function profitAndLoss(
  groups: readonly GroupMaster[],
  atStart: readonly BalanceRow[],
  atEnd: readonly BalanceRow[],
  stock: { openingPaise: number; closingPaise: number },
): ProfitAndLoss {
  const before = new Map(atStart.map((r) => [r.name, r.closingPaise]));
  const sections = new Map<string, PlSection & { info: PrimaryInfo }>();
  for (const r of atEnd) {
    if (isPrimaryMarker(r.group)) continue;
    const top = primaryGroup(groups, r.group);
    if (!top.info || (top.info.side !== "income" && top.info.side !== "expense")) continue;
    const movement = r.closingPaise - (before.get(r.name) ?? 0);
    if (movement === 0) continue;
    // Income: credits are positive; expenses: debits are positive.
    const amountPaise = top.info.side === "income" ? movement : -movement;
    const s = sections.get(top.name) ?? { group: top.name, amountPaise: 0, ledgers: [], info: top.info };
    s.ledgers.push({ name: r.name, amountPaise });
    s.amountPaise += amountPaise;
    sections.set(top.name, s);
  }
  const pick = (side: Side, trading: boolean): PlSection[] =>
    [...sections.values()]
      .filter((s) => s.info.side === side && Boolean(s.info.trading) === trading)
      .map(({ info: _i, ...s }) => ({
        ...s,
        ledgers: s.ledgers.sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => a.group.localeCompare(b.group));
  const sum = (l: PlSection[]) => l.reduce((s, x) => s + x.amountPaise, 0);
  const trading = { income: pick("income", true), expense: pick("expense", true) };
  const indirect = { income: pick("income", false), expense: pick("expense", false) };
  const grossProfitPaise =
    sum(trading.income) + stock.closingPaise - stock.openingPaise - sum(trading.expense);
  return {
    openingStockPaise: stock.openingPaise,
    closingStockPaise: stock.closingPaise,
    trading,
    grossProfitPaise,
    indirect,
    netProfitPaise: grossProfitPaise + sum(indirect.income) - sum(indirect.expense),
  };
}

/* ----------------------------------------------------------- balance sheet */

export interface BalanceSheet {
  liabilities: PlSection[];
  assets: PlSection[];
  /** Profit since the books began, plus the opening balance of Tally's Profit & Loss A/c. */
  profitAndLossPaise: number;
  closingStockPaise: number;
  liabilitiesPaise: number;
  assetsPaise: number;
  differencePaise: number;
}

export function balanceSheet(
  groups: readonly GroupMaster[],
  atEnd: readonly BalanceRow[],
  profitSinceBooksPaise: number,
  closingStockPaise: number,
): BalanceSheet {
  const sections = new Map<string, PlSection & { side: Side }>();
  let plLedgers = 0;
  for (const r of atEnd) {
    if (isPrimaryMarker(r.group)) {
      plLedgers += r.closingPaise; // e.g. Profit & Loss A/c: credit = profit brought forward
      continue;
    }
    if (r.closingPaise === 0) continue;
    const top = primaryGroup(groups, r.group);
    const side: Side | null = top.info?.side ?? null;
    if (side === "income" || side === "expense") continue;
    // Unknown top groups go by their balance: debit → assets, credit → liabilities.
    const s2: Side = side ?? (r.closingPaise < 0 ? "asset" : "liability");
    const amountPaise = s2 === "liability" ? r.closingPaise : -r.closingPaise;
    const s = sections.get(top.name) ?? { group: top.name, amountPaise: 0, ledgers: [], side: s2 };
    s.ledgers.push({ name: r.name, amountPaise });
    s.amountPaise += amountPaise;
    sections.set(top.name, s);
  }
  const list = (side: Side) =>
    [...sections.values()]
      .filter((s) => s.side === side)
      .map(({ side: _s, ...s }) => ({
        ...s,
        ledgers: s.ledgers.sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => a.group.localeCompare(b.group));
  const liabilities = list("liability");
  const assets = list("asset");
  const profitAndLossPaise = profitSinceBooksPaise + plLedgers;
  const liabilitiesPaise = liabilities.reduce((s, x) => s + x.amountPaise, 0) + profitAndLossPaise;
  const assetsPaise = assets.reduce((s, x) => s + x.amountPaise, 0) + closingStockPaise;
  return {
    liabilities,
    assets,
    profitAndLossPaise,
    closingStockPaise,
    liabilitiesPaise,
    assetsPaise,
    differencePaise: assetsPaise - liabilitiesPaise,
  };
}

/* ----------------------------------------------------------- stock summary */

export interface StockSummary {
  groups: { group: string; valuePaise: number; items: StockRow[] }[];
  valuePaise: number;
  /** Items Tally shows with a negative quantity (sold more than received). */
  negative: string[];
}

export function stockSummary(rows: readonly StockRow[]): StockSummary {
  const out = new Map<string, { group: string; valuePaise: number; items: StockRow[] }>();
  for (const r of rows) {
    if (!r.closingQtyE4 && !r.closingValuePaise) continue;
    const key = r.group && !isPrimaryMarker(r.group) ? r.group : "(no group)";
    const g = out.get(key) ?? { group: key, valuePaise: 0, items: [] };
    g.items.push(r);
    g.valuePaise += r.closingValuePaise;
    out.set(key, g);
  }
  const groups = [...out.values()]
    .map((g) => ({ ...g, items: g.items.sort((a, b) => a.name.localeCompare(b.name)) }))
    .sort((a, b) => a.group.localeCompare(b.group));
  return {
    groups,
    valuePaise: groups.reduce((s, g) => s + g.valuePaise, 0),
    negative: rows.filter((r) => (r.closingQtyE4 ?? 0) < 0).map((r) => r.name),
  };
}

/* ------------------------------------------------------- outstanding bills */

export interface BillRow {
  name: string;
  party: string;
  date: string | null;
  creditDays: number | null;
  pendingPaise: number;
}

export const AGEING_BUCKETS = ["0–30", "31–60", "61–90", "91–180", "over 180"] as const;
export type AgeingBucket = (typeof AGEING_BUCKETS)[number];

const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const addDays = (iso: string, days: number) =>
  new Date(Date.parse(iso) + days * 86_400_000).toISOString().slice(0, 10);

function bucketOf(days: number): AgeingBucket {
  return days <= 30
    ? "0–30"
    : days <= 60
      ? "31–60"
      : days <= 90
        ? "61–90"
        : days <= 180
          ? "91–180"
          : "over 180";
}

export interface Outstanding {
  side: "receivable" | "payable";
  asOf: string;
  bills: (BillRow & {
    amountPaise: number;
    ageDays: number | null;
    dueDate: string | null;
    overdueDays: number | null;
    bucket: AgeingBucket | null;
  })[];
  parties: { party: string; amountPaise: number; buckets: Record<AgeingBucket, number>; undated: number }[];
  buckets: Record<AgeingBucket, number>;
  totalPaise: number;
}

/**
 * Bills still open on `asOf`, aged from the bill date (Tally's default), with the due date and days
 * overdue where a credit period is set. Receivables are Debit balances, payables Credit.
 */
export function outstanding(
  rows: readonly BillRow[],
  side: "receivable" | "payable",
  asOf: string,
  party?: string,
): Outstanding {
  const zero = (): Record<AgeingBucket, number> =>
    Object.fromEntries(AGEING_BUCKETS.map((b) => [b, 0])) as Record<AgeingBucket, number>;
  const bills = rows
    .filter((b) => (side === "receivable" ? b.pendingPaise < 0 : b.pendingPaise > 0))
    .filter((b) => !party || b.party === party)
    .map((b) => {
      const ageDays = b.date ? Math.max(0, daysBetween(b.date, asOf)) : null;
      const dueDate = b.date && b.creditDays !== null ? addDays(b.date, b.creditDays) : null;
      return {
        ...b,
        amountPaise: Math.abs(b.pendingPaise),
        ageDays,
        dueDate,
        overdueDays: dueDate ? Math.max(0, daysBetween(dueDate, asOf)) : null,
        bucket: ageDays === null ? null : bucketOf(ageDays),
      };
    })
    .sort((a, b) => a.party.localeCompare(b.party) || (a.date ?? "").localeCompare(b.date ?? ""));
  const byParty = new Map<string, Outstanding["parties"][number]>();
  const buckets = zero();
  for (const b of bills) {
    const p = byParty.get(b.party) ?? { party: b.party, amountPaise: 0, buckets: zero(), undated: 0 };
    p.amountPaise += b.amountPaise;
    if (b.bucket) {
      p.buckets[b.bucket] += b.amountPaise;
      buckets[b.bucket] += b.amountPaise;
    } else p.undated += b.amountPaise;
    byParty.set(b.party, p);
  }
  return {
    side,
    asOf,
    bills,
    parties: [...byParty.values()].sort((a, b) => b.amountPaise - a.amountPaise),
    buckets,
    totalPaise: bills.reduce((s, b) => s + b.amountPaise, 0),
  };
}

/* ------------------------------------------------- vouchers: statements etc. */

export interface ReportVoucher {
  date: string | null;
  voucherType: string;
  voucherNumber: string;
  party: string | null;
  narration: string | null;
  cancelled: boolean;
  optional: boolean;
  ledgerLines: { ledger: string; amountPaise: number }[];
  itemLines: { item: string; amountPaise: number }[];
  totalPaise: number;
}

const counts = (v: ReportVoucher) => !v.cancelled && !v.optional && v.date !== null;

export interface LedgerStatement {
  ledger: string;
  openingPaise: number;
  rows: {
    date: string;
    voucherType: string;
    voucherNumber: string;
    particulars: string;
    narration: string | null;
    debitPaise: number;
    creditPaise: number;
    balancePaise: number;
  }[];
  debitPaise: number;
  creditPaise: number;
  closingPaise: number;
}

/** A ledger's vouchers in a period with a running balance (signed: negative = Dr). */
export function ledgerStatement(
  ledger: string,
  openingPaise: number,
  vouchers: readonly ReportVoucher[],
): LedgerStatement {
  let balance = openingPaise;
  let debitPaise = 0;
  let creditPaise = 0;
  const rows: LedgerStatement["rows"] = [];
  const list = vouchers
    .filter(counts)
    .filter((v) => v.ledgerLines.some((l) => l.ledger === ledger))
    .sort(
      (a, b) =>
        a.date!.localeCompare(b.date!) ||
        a.voucherNumber.localeCompare(b.voucherNumber, undefined, { numeric: true }),
    );
  for (const v of list) {
    const amount = v.ledgerLines.filter((l) => l.ledger === ledger).reduce((s, l) => s + l.amountPaise, 0);
    if (amount === 0) continue;
    balance += amount;
    debitPaise += dr(amount);
    creditPaise += cr(amount);
    const others = [...new Set(v.ledgerLines.filter((l) => l.ledger !== ledger).map((l) => l.ledger))];
    rows.push({
      date: v.date!,
      voucherType: v.voucherType,
      voucherNumber: v.voucherNumber,
      particulars: others.length > 2 ? `${others[0]} and ${others.length - 1} more` : others.join(", "),
      narration: v.narration,
      debitPaise: dr(amount),
      creditPaise: cr(amount),
      balancePaise: balance,
    });
  }
  return { ledger, openingPaise, rows, debitPaise, creditPaise, closingPaise: balance };
}

export interface Register {
  kind: "sales" | "purchase";
  rows: {
    date: string;
    voucherType: string;
    voucherNumber: string;
    party: string | null;
    taxablePaise: number;
    taxPaise: number;
    totalPaise: number;
    returns: boolean;
  }[];
  months: { month: string; count: number; taxablePaise: number; taxPaise: number; totalPaise: number }[];
  taxablePaise: number;
  taxPaise: number;
  totalPaise: number;
}

const GST_HEADS: readonly GstHead[] = ["central", "state", "integrated"];
const taxHeadOf = (m: Masters, ledger: string): GstHead | null => {
  const l = m.ledger(ledger);
  return l ? (GST_HEADS.find((h) => isGstLedgerFor(l, h)) ?? null) : null;
};

/**
 * Sales register (Sales and Credit Notes) or purchase register (Purchases and Debit Notes) for a
 * period. Returns are shown negative. Taxable = sales/purchase ledger lines; tax = GST ledger lines.
 */
export function register(
  m: Masters,
  kind: "sales" | "purchase",
  vouchers: readonly ReportVoucher[],
): Register {
  const types =
    kind === "sales" ? { main: "Sales", ret: "Credit Note" } : { main: "Purchase", ret: "Debit Note" };
  const nature = kind === "sales" ? "sales" : "purchase";
  const rows: Register["rows"] = [];
  for (const v of vouchers.filter(counts)) {
    const base = m.baseVoucherType(v.voucherType);
    if (base !== types.main && base !== types.ret) continue;
    const returns = base === types.ret;
    const sign = returns ? -1 : 1;
    const taxable = v.itemLines.length
      ? v.itemLines.reduce((s, l) => s + Math.abs(l.amountPaise), 0)
      : v.ledgerLines
          .filter((l) => m.ledgerNature(l.ledger) === nature)
          .reduce((s, l) => s + Math.abs(l.amountPaise), 0);
    const tax = v.ledgerLines
      .filter((l) => taxHeadOf(m, l.ledger))
      .reduce((s, l) => s + Math.abs(l.amountPaise), 0);
    rows.push({
      date: v.date!,
      voucherType: v.voucherType,
      voucherNumber: v.voucherNumber,
      party: v.party,
      taxablePaise: sign * taxable,
      taxPaise: sign * tax,
      totalPaise: sign * v.totalPaise,
      returns,
    });
  }
  rows.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.voucherNumber.localeCompare(b.voucherNumber, undefined, { numeric: true }),
  );
  const months = new Map<string, Register["months"][number]>();
  for (const r of rows) {
    const k = r.date.slice(0, 7);
    const x = months.get(k) ?? { month: k, count: 0, taxablePaise: 0, taxPaise: 0, totalPaise: 0 };
    x.count++;
    x.taxablePaise += r.taxablePaise;
    x.taxPaise += r.taxPaise;
    x.totalPaise += r.totalPaise;
    months.set(k, x);
  }
  const sum = (f: (r: Register["rows"][number]) => number) => rows.reduce((s, r) => s + f(r), 0);
  return {
    kind,
    rows,
    months: [...months.values()],
    taxablePaise: sum((r) => r.taxablePaise),
    taxPaise: sum((r) => r.taxPaise),
    totalPaise: sum((r) => r.totalPaise),
  };
}

export interface GstSummary {
  output: Record<GstHead, number>;
  input: Record<GstHead, number>;
  /** Output minus input per head: positive = payable before set-off rules. */
  net: Record<GstHead, number>;
  outputTaxablePaise: number;
  inputTaxablePaise: number;
  vouchers: number;
}

/**
 * Output tax (Sales less Credit Notes) and input tax (Purchases less Debit Notes) per head, from
 * the GST ledger lines of the period's vouchers. Not a GST return: no set-off order, RCM or ITC rules.
 */
export function gstSummary(m: Masters, vouchers: readonly ReportVoucher[]): GstSummary {
  const z = (): Record<GstHead, number> => ({ central: 0, state: 0, integrated: 0 });
  const output = z();
  const input = z();
  let outputTaxablePaise = 0;
  let inputTaxablePaise = 0;
  let count = 0;
  const sales = register(m, "sales", vouchers);
  const purchases = register(m, "purchase", vouchers);
  outputTaxablePaise = sales.taxablePaise;
  inputTaxablePaise = purchases.taxablePaise;
  for (const v of vouchers.filter(counts)) {
    const base = m.baseVoucherType(v.voucherType);
    const target =
      base === "Sales" || base === "Credit Note"
        ? output
        : base === "Purchase" || base === "Debit Note"
          ? input
          : null;
    if (!target) continue;
    const sign = base === "Credit Note" || base === "Debit Note" ? -1 : 1;
    let any = false;
    for (const l of v.ledgerLines) {
      const h = taxHeadOf(m, l.ledger);
      if (!h) continue;
      target[h] += sign * Math.abs(l.amountPaise);
      any = true;
    }
    if (any) count++;
  }
  const net = z();
  for (const h of GST_HEADS) net[h] = output[h] - input[h];
  return { output, input, net, outputTaxablePaise, inputTaxablePaise, vouchers: count };
}
