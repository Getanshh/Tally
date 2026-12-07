/**
 * Bulk import (Phase 4): turn the rows of a CSV or XLSX file into entries for the agent.
 *
 * Only the shape is checked here (columns present, dates and kinds readable, one header per
 * invoice). Every name, rate, tax and total is checked by the agent against Tally, row by row,
 * exactly as for a single entry (safety rules 1–3). Nothing here talks to Tally or the cloud.
 */
import {
  BULK_MAX_ROWS,
  BulkProposalSchema,
  type BillRef,
  type BulkProposal,
  type BulkRow,
} from "@tally-bridge/protocol";

export { BULK_MAX_ROWS };

export type BulkKind = "receiptsPayments" | "salesInvoices" | "parties";

export interface BulkColumn {
  name: string;
  required: boolean;
  /** Shown as the second line of the template and in the app. */
  help: string;
  example: string;
}

export interface BulkTemplate {
  kind: BulkKind;
  title: string;
  fileName: string;
  about: string;
  columns: readonly BulkColumn[];
  /** Example rows (synthetic names; never real party data). */
  examples: readonly (readonly string[])[];
}

const col = (name: string, required: boolean, help: string, example = ""): BulkColumn => ({
  name,
  required,
  help,
  example,
});

export const BULK_TEMPLATES: Readonly<Record<BulkKind, BulkTemplate>> = {
  receiptsPayments: {
    kind: "receiptsPayments",
    title: "Receipts and payments",
    fileName: "TallyBridge receipts and payments.xlsx",
    about: "One row per receipt or payment between a party and a bank or cash ledger.",
    columns: [
      col("Date", true, "DD-MM-YYYY", "15-06-2026"),
      col("Kind", true, "Receipt or Payment", "Receipt"),
      col("Voucher type", true, "Exactly as in Tally", "Receipt"),
      col("Party ledger", true, "Exactly as in Tally", "Sample Traders"),
      col("Bank or cash ledger", true, "Exactly as in Tally", "Sample Bank"),
      col("Amount", true, "Rupees, e.g. 1,000.50", "1000"),
      col("Bill type", false, "On Account, Against, New Ref or Advance", "Against"),
      col("Bill name", false, "Needed unless On Account", "INV-001"),
      col("Narration", false, "Optional", "Cheque 000123"),
    ],
    examples: [
      ["15-06-2026", "Receipt", "Receipt", "Sample Traders", "Sample Bank", "1000", "Against", "INV-001", ""],
      ["16-06-2026", "Payment", "Payment", "Sample Supplier", "Cash", "250.50", "On Account", "", "Freight"],
    ],
  },
  salesInvoices: {
    kind: "salesInvoices",
    title: "Sales invoices",
    fileName: "TallyBridge sales invoices.xlsx",
    about:
      "One row per item. Rows with the same Entry no. make one invoice; its date, party and ledgers come from its first row. Rates, discounts and GST always come from Tally.",
    columns: [
      col("Entry no.", true, "Groups the rows of one invoice", "1"),
      col("Date", true, "DD-MM-YYYY", "15-06-2026"),
      col("Kind", true, "Sales, Credit Note or Sales Order", "Sales"),
      col("Voucher type", true, "Exactly as in Tally", "Sales"),
      col("Party ledger", true, "Exactly as in Tally", "Sample Traders"),
      col("Sales ledger", true, "Exactly as in Tally", "Sample Sales"),
      col("Item", true, "Stock item, exactly as in Tally", "SAMPLE ITEM A"),
      col("Quantity", true, "In the item's unit", "10"),
      col("Godown", true, "Exactly as in Tally", "Main Location"),
      col("Rate", false, "Only compared with Tally's rate, never used", ""),
      col("Round off ledger", false, "Rounds the total to the rupee", ""),
      col("Narration", false, "Optional", ""),
    ],
    examples: [
      [
        "1",
        "15-06-2026",
        "Sales",
        "Sales",
        "Sample Traders",
        "Sample Sales",
        "SAMPLE ITEM A",
        "10",
        "Main Location",
        "",
        "",
        "By phone",
      ],
      [
        "1",
        "15-06-2026",
        "Sales",
        "Sales",
        "Sample Traders",
        "Sample Sales",
        "SAMPLE ITEM B",
        "5",
        "Main Location",
        "",
        "",
        "",
      ],
      [
        "2",
        "16-06-2026",
        "Sales",
        "Sales",
        "Sample Stores",
        "Sample Sales",
        "SAMPLE ITEM A",
        "24",
        "Main Location",
        "",
        "",
        "",
      ],
    ],
  },
  parties: {
    kind: "parties",
    title: "New parties",
    fileName: "TallyBridge new parties.xlsx",
    about:
      "One row per new customer or supplier ledger. A party with the same or a very similar name, or the same GSTIN, is refused.",
    columns: [
      col("Name", true, "New ledger name", "Sample Traders"),
      col("Group", true, "Exactly as in Tally", "Sundry Debtors"),
      col("GSTIN", false, "15 letters and digits", ""),
      col("Registration type", false, "Regular, Composition, Unregistered or Consumer", "Unregistered"),
      col("State", false, "Worked out from the GSTIN if given", "Gujarat"),
      col("Address 1", false, "", "1 Sample Road"),
      col("Address 2", false, "", ""),
      col("Address 3", false, "", ""),
      col("PIN code", false, "6 digits", "380001"),
    ],
    examples: [
      ["Sample Traders", "Sundry Debtors", "", "Unregistered", "Gujarat", "1 Sample Road", "", "", "380001"],
    ],
  },
};

/* --------------------------------------------------------------------- CSV */

/** RFC 4180 CSV (commas, quotes, CRLF or LF); a UTF-8 BOM is ignored. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/* ------------------------------------------------------------------ values */

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/** "15-06-2026", "15/06/2026", "15.06.2026", "15-Jun-2026" or "2026-06-15" → "2026-06-15". */
export function parseDate(text: string): string | null {
  const t = text.trim();
  let y: number, m: number, d: number;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (r) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t)))
    [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[- ]([A-Za-z]{3})[A-Za-z]*[- ](\d{4})$/.exec(t))) {
    const mm = MONTHS[r[2]!.toLowerCase()];
    if (!mm) return null;
    [d, m, y] = [Number(r[1]), mm, Number(r[3])];
  } else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ").replace(/\.$/, "");

const BILL_TYPES: Readonly<Record<string, BillRef["type"]>> = {
  "on account": "onAccount",
  against: "against",
  "agst ref": "against",
  "new ref": "new",
  new: "new",
  advance: "advance",
};

const SALES_KINDS: Readonly<Record<string, "sales" | "creditNote" | "salesOrder">> = {
  sales: "sales",
  "sales invoice": "sales",
  "credit note": "creditNote",
  "sales return": "creditNote",
  "sales order": "salesOrder",
};

/* -------------------------------------------------------------------- rows */

export interface BulkProblem {
  rows: string;
  message: string;
}

export interface BulkParse {
  entries: BulkRow[];
  problems: BulkProblem[];
}

type Row = { line: number; get: (column: string) => string };

/**
 * Rows of a sheet (first row = headers; a second row of help text, as in our templates, is skipped)
 * into entries. Empty rows are ignored.
 */
export function rowsToEntries(kind: BulkKind, sheet: readonly (readonly string[])[]): BulkParse {
  const template = BULK_TEMPLATES[kind];
  const problems: BulkProblem[] = [];
  const header = (sheet[0] ?? []).map(key);
  const index = new Map<string, number>();
  header.forEach((h, i) => {
    if (h && !index.has(h)) index.set(h, i);
  });
  const missing = template.columns.filter((c) => c.required && !index.has(key(c.name))).map((c) => c.name);
  if (missing.length)
    return {
      entries: [],
      problems: [
        {
          rows: "1",
          message: `Missing column(s): ${missing.join(", ")}. Use the ${template.title} template.`,
        },
      ],
    };
  const helpRow = (r: readonly string[]) =>
    template.columns.every((c) => {
      const i = index.get(key(c.name));
      return i === undefined || (r[i] ?? "").trim() === c.help;
    });
  const rows: Row[] = [];
  sheet.slice(1).forEach((r, i) => {
    if (r.every((c) => c.trim() === "")) return;
    if (i === 0 && helpRow(r)) return;
    rows.push({
      line: i + 2,
      get: (column) => {
        const at = index.get(key(column));
        return at === undefined ? "" : (r[at] ?? "").trim();
      },
    });
  });
  if (rows.length === 0)
    return { entries: [], problems: [{ rows: "—", message: "The file has no rows to import." }] };

  const entries: BulkRow[] = [];
  const add = (rowsText: string, proposal: unknown) => {
    const parsed = BulkProposalSchema.safeParse(proposal);
    if (parsed.success) entries.push({ rows: rowsText, proposal: parsed.data });
    else
      problems.push({
        rows: rowsText,
        message: parsed.error.issues.map((i) => `${i.path.join(".") || "row"}: ${i.message}`).join("; "),
      });
  };
  const need = (r: Row, columns: readonly string[]): boolean => {
    const empty = columns.filter((c) => r.get(c) === "");
    if (empty.length) problems.push({ rows: String(r.line), message: `Empty: ${empty.join(", ")}.` });
    return empty.length === 0;
  };
  const date = (r: Row): string | null => {
    const d = parseDate(r.get("Date"));
    if (!d)
      problems.push({ rows: String(r.line), message: `"${r.get("Date")}" isn't a date (use DD-MM-YYYY).` });
    return d;
  };

  if (kind === "receiptsPayments") {
    for (const r of rows) {
      if (!need(r, ["Date", "Kind", "Voucher type", "Party ledger", "Bank or cash ledger", "Amount"]))
        continue;
      const d = date(r);
      const k = key(r.get("Kind"));
      if (k !== "receipt" && k !== "payment") {
        problems.push({
          rows: String(r.line),
          message: `Kind must be Receipt or Payment, not "${r.get("Kind")}".`,
        });
        continue;
      }
      if (!d) continue;
      let billRef: BillRef | undefined;
      const bt = r.get("Bill type");
      if (bt) {
        const t = BILL_TYPES[key(bt)];
        if (!t) {
          problems.push({
            rows: String(r.line),
            message: `Bill type "${bt}" isn't On Account, Against, New Ref or Advance.`,
          });
          continue;
        }
        if (t === "onAccount") billRef = { type: "onAccount" };
        else if (!r.get("Bill name")) {
          problems.push({ rows: String(r.line), message: `Bill type ${bt} needs a bill name.` });
          continue;
        } else billRef = { type: t, name: r.get("Bill name") };
      }
      const amount = r.get("Amount");
      const party = {
        ledger: r.get("Party ledger"),
        side: k === "receipt" ? "Cr" : "Dr",
        amount,
        ...(billRef ? { billRef } : {}),
      };
      const bank = { ledger: r.get("Bank or cash ledger"), side: k === "receipt" ? "Dr" : "Cr", amount };
      add(String(r.line), {
        kind: "accountingVoucher",
        voucherClass: k,
        voucherType: r.get("Voucher type"),
        date: d,
        entries: k === "receipt" ? [bank, party] : [party, bank],
        ...(r.get("Narration") ? { narration: r.get("Narration") } : {}),
      });
    }
  } else if (kind === "parties") {
    for (const r of rows) {
      if (!need(r, ["Name", "Group"])) continue;
      const address = ["Address 1", "Address 2", "Address 3"].map((c) => r.get(c)).filter(Boolean);
      add(String(r.line), {
        kind: "party",
        name: r.get("Name"),
        group: r.get("Group"),
        ...(r.get("GSTIN") ? { gstin: r.get("GSTIN") } : {}),
        ...(r.get("Registration type") ? { gstRegistrationType: r.get("Registration type") } : {}),
        ...(r.get("State") ? { state: r.get("State") } : {}),
        ...(address.length ? { address } : {}),
        ...(r.get("PIN code") ? { pincode: r.get("PIN code") } : {}),
      });
    }
  } else {
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      if (
        !need(r, [
          "Entry no.",
          "Date",
          "Kind",
          "Voucher type",
          "Party ledger",
          "Sales ledger",
          "Item",
          "Quantity",
          "Godown",
        ])
      )
        continue;
      const g = groups.get(r.get("Entry no.")) ?? [];
      g.push(r);
      groups.set(r.get("Entry no."), g);
    }
    const HEADER = [
      "Date",
      "Kind",
      "Voucher type",
      "Party ledger",
      "Sales ledger",
      "Round off ledger",
      "Narration",
    ];
    for (const [no, g] of groups) {
      const first = g[0]!;
      const rowsText = g.length === 1 ? String(first.line) : `${first.line}–${g[g.length - 1]!.line}`;
      const differs = g
        .slice(1)
        .flatMap((r) =>
          HEADER.filter((c) => r.get(c) !== "" && r.get(c) !== first.get(c)).map(
            (c) => `${c} on row ${r.line}`,
          ),
        );
      if (differs.length) {
        problems.push({
          rows: rowsText,
          message: `Entry ${no}: ${differs.join(", ")} differs from its first row.`,
        });
        continue;
      }
      const d = date(first);
      const k = SALES_KINDS[key(first.get("Kind"))];
      if (!k) {
        problems.push({
          rows: rowsText,
          message: `Kind must be Sales, Credit Note or Sales Order, not "${first.get("Kind")}".`,
        });
        continue;
      }
      if (!d) continue;
      add(rowsText, {
        kind: "itemVoucher",
        voucherClass: k,
        voucherType: first.get("Voucher type"),
        date: d,
        party: first.get("Party ledger"),
        salesLedger: first.get("Sales ledger"),
        items: g.map((r) => ({
          item: r.get("Item"),
          quantity: r.get("Quantity"),
          godown: r.get("Godown"),
          ...(r.get("Rate") ? { rate: r.get("Rate") } : {}),
        })),
        ...(first.get("Round off ledger") ? { roundOffLedger: first.get("Round off ledger") } : {}),
        ...(first.get("Narration") ? { narration: first.get("Narration") } : {}),
      });
    }
  }
  return { entries, problems };
}

/** Split entries into batches the agent takes in one call. */
export function batches<T>(list: readonly T[], size = BULK_MAX_ROWS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export type { BulkProposal, BulkRow };
