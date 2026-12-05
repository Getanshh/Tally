/**
 * Receipts, payments, contras and journals: ledger-only vouchers. Every name must match a Tally
 * master exactly; amounts are converted to paise by our code; debits must equal credits.
 */
import type { AccountingVoucherClass, AccountingVoucherProposal, BillRef } from "@tally-bridge/protocol";
import type { Checked, Issue } from "./check";
import { isCashOrBank, isParty, type LedgerNature, type Masters, type VoucherTypeMaster } from "./masters";
import { MoneyError, formatRupees, parseRupees } from "./money";
import { candidates } from "./names";

export interface VoucherLine {
  ledger: string;
  side: "Dr" | "Cr";
  amountPaise: number;
  nature: LedgerNature;
  /** Bill-wise allocation for party ledgers with bill-wise details on; null otherwise. */
  billRef: BillRef | null;
}

export interface AccountingVoucher {
  kind: "accountingVoucher";
  company: string;
  voucherClass: AccountingVoucherClass;
  voucherType: string;
  date: string;
  narration: string | null;
  /** The party shown on the voucher (Tally's PARTYLEDGERNAME), if any. */
  partyLedger: string | null;
  lines: VoucherLine[];
  /** Sum of the debits (= sum of the credits). */
  totalPaise: number;
}

const BASE_FOR_CLASS: Readonly<Record<AccountingVoucherClass, string>> = {
  receipt: "Receipt",
  payment: "Payment",
  contra: "Contra",
  journal: "Journal",
};

export interface VoucherCheckOptions {
  /** Educational TallyPrime only accepts entries dated the 1st, 2nd or 31st (VERIFY R12/W7). */
  educational: boolean;
  /** Today's date (ISO), for the future-date warning. */
  today: string;
}

/** The voucher type must exist exactly, be based on `expectedBase` and be active. */
export function checkVoucherType(
  name: string,
  expectedBase: string,
  m: Masters,
  issues: Issue[],
): VoucherTypeMaster | undefined {
  const vt = m.voucherType(name);
  if (!vt) {
    issues.push({
      field: "voucherType",
      message: `There is no voucher type named exactly "${name}".`,
      candidates: candidates(
        m.voucherTypeNames.filter((n) => m.baseVoucherType(n) === expectedBase),
        name,
      ),
    });
    return undefined;
  }
  const base = m.baseVoucherType(vt.name);
  if (base !== expectedBase)
    issues.push({
      field: "voucherType",
      message: `"${vt.name}" is a ${base ?? "unknown"} voucher type, not a ${expectedBase} type.`,
    });
  if (!vt.active) issues.push({ field: "voucherType", message: `Voucher type "${vt.name}" is not active.` });
  return vt;
}

/** Not before the books start; Educational Tally only takes the 1st, 2nd or 31st; future = warning. */
export function checkVoucherDate(
  date: string,
  m: Masters,
  opts: VoucherCheckOptions,
  issues: Issue[],
  warnings: string[],
): void {
  const booksFrom = m.snapshot.booksFrom;
  if (booksFrom && date < booksFrom)
    issues.push({ field: "date", message: `${date} is before the books start (${booksFrom}).` });
  if (opts.educational && !["01", "02", "31"].includes(date.slice(8, 10)))
    issues.push({
      field: "date",
      message: `Educational TallyPrime only accepts entries dated the 1st, 2nd or 31st of a month; ${date} would be refused.`,
    });
  if (date > opts.today) warnings.push(`The date ${date} is in the future.`);
}

export function checkAccountingVoucher(
  p: AccountingVoucherProposal,
  m: Masters,
  opts: VoucherCheckOptions,
): Checked<AccountingVoucher> {
  const issues: Issue[] = [];
  const warnings: string[] = [];

  const vt = checkVoucherType(p.voucherType, BASE_FOR_CLASS[p.voucherClass], m, issues);
  checkVoucherDate(p.date, m, opts, issues, warnings);

  /* lines */
  const lines: VoucherLine[] = [];
  p.entries.forEach((e, i) => {
    const field = `entries[${i}]`;
    const ledger = m.ledger(e.ledger);
    if (!ledger) {
      issues.push({
        field: `${field}.ledger`,
        message: `There is no ledger named exactly "${e.ledger}".`,
        candidates: candidates(m.ledgerNames, e.ledger),
      });
      return;
    }
    let amountPaise: number;
    try {
      amountPaise = parseRupees(e.amount);
    } catch (err) {
      issues.push({
        field: `${field}.amount`,
        message: `${ledger.name}: ${err instanceof MoneyError ? err.message : String(err)}`,
      });
      return;
    }
    const nature = m.groupNature(ledger.group);
    let billRef: BillRef | null = null;
    if (isParty(nature) && ledger.billWise === true) {
      billRef = e.billRef ?? { type: "onAccount" };
      if (!e.billRef) warnings.push(`${ledger.name}: recorded "On Account" (no bill reference given).`);
    } else if (e.billRef && e.billRef.type !== "onAccount") {
      issues.push({
        field: `${field}.billRef`,
        message: `${ledger.name} doesn't keep bill-wise details, so a bill reference can't be used.`,
      });
    }
    lines.push({ ledger: ledger.name, side: e.side, amountPaise, nature, billRef });
  });

  /* totals and voucher-class rules (only meaningful when every line resolved) */
  if (lines.length === p.entries.length) {
    const dr = lines.filter((l) => l.side === "Dr").reduce((s, l) => s + l.amountPaise, 0);
    const cr = lines.filter((l) => l.side === "Cr").reduce((s, l) => s + l.amountPaise, 0);
    if (dr !== cr) {
      issues.push({
        field: "entries",
        message: `Debits (${formatRupees(dr)}) and credits (${formatRupees(cr)}) must be equal.`,
      });
    }
    if (!lines.some((l) => l.side === "Dr") || !lines.some((l) => l.side === "Cr")) {
      issues.push({ field: "entries", message: "A voucher needs at least one debit and one credit." });
    }
    const cashBank = (l: VoucherLine) => isCashOrBank(l.nature);
    switch (p.voucherClass) {
      case "receipt":
        if (!lines.some((l) => l.side === "Dr" && cashBank(l)))
          issues.push({ field: "entries", message: "A receipt must debit a cash or bank ledger." });
        if (!lines.some((l) => l.side === "Cr" && !cashBank(l)))
          issues.push({
            field: "entries",
            message: "A receipt must credit someone (e.g. the customer); cash ↔ bank is a contra.",
          });
        break;
      case "payment":
        if (!lines.some((l) => l.side === "Cr" && cashBank(l)))
          issues.push({ field: "entries", message: "A payment must credit a cash or bank ledger." });
        if (!lines.some((l) => l.side === "Dr" && !cashBank(l)))
          issues.push({
            field: "entries",
            message: "A payment must debit someone or an expense; cash ↔ bank is a contra.",
          });
        break;
      case "contra":
        for (const l of lines.filter((x) => !cashBank(x)))
          issues.push({
            field: "entries",
            message: `A contra only moves money between cash and bank ledgers; ${l.ledger} is neither.`,
          });
        break;
      case "journal":
        // TallyPrime's default: cash and bank ledgers aren't allowed in a journal. VERIFY-ON-TALLY (W5).
        for (const l of lines.filter(cashBank))
          issues.push({
            field: "entries",
            message: `${l.ledger} is a cash/bank ledger: use a receipt, payment or contra instead of a journal.`,
          });
        break;
    }
    if (issues.length === 0) {
      const partyLine =
        p.voucherClass === "receipt"
          ? lines.find((l) => l.side === "Cr" && !cashBank(l))
          : p.voucherClass === "payment"
            ? lines.find((l) => l.side === "Dr" && !cashBank(l))
            : undefined;
      return {
        ok: true,
        warnings,
        value: {
          kind: "accountingVoucher",
          company: m.snapshot.company,
          voucherClass: p.voucherClass,
          voucherType: vt!.name,
          date: p.date,
          narration: p.narration?.trim() || null,
          partyLedger: partyLine?.ledger ?? null,
          lines,
          totalPaise: dr,
        },
      };
    }
  }
  return { ok: false, issues, warnings };
}
