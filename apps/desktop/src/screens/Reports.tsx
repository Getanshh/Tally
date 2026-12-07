/**
 * Reports (Phase 4): the same reports Claude can ask for, worked out by the agent from Tally's own
 * balances and vouchers. Read-only. Download any report as an Excel file (Verdana).
 */
import { useState, type FormEvent } from "react";
import { api } from "../api";
import { Banner, PageHead } from "../ui";
import { Details } from "./Approvals";

type ReportName =
  | "trialBalance"
  | "profitAndLoss"
  | "balanceSheet"
  | "stockSummary"
  | "outstanding"
  | "ledgerStatement"
  | "register"
  | "gstSummary";
type Result = Record<string, unknown> & { summary?: string; note?: string; caution?: string };

const REPORTS: { id: ReportName; label: string; period: boolean; ledger?: "required" | "optional" }[] = [
  { id: "trialBalance", label: "Trial balance", period: false },
  { id: "profitAndLoss", label: "Profit & loss", period: true },
  { id: "balanceSheet", label: "Balance sheet", period: false },
  { id: "stockSummary", label: "Stock summary", period: false },
  { id: "outstanding", label: "Outstanding bills", period: false, ledger: "optional" },
  { id: "ledgerStatement", label: "Ledger statement", period: true, ledger: "required" },
  { id: "register", label: "Sales / purchase register", period: true },
  { id: "gstSummary", label: "GST summary", period: true },
];

const today = new Date().toISOString().slice(0, 10);
const monthStart = `${today.slice(0, 8)}01`;
const FONT = "Verdana";

const label = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

/** Flatten a report into sheet rows: scalars as "Label | value", lists of objects as tables. */
function sheetRows(value: unknown, out: (string | number)[][] = [], depth = 0): (string | number)[][] {
  if (!value || typeof value !== "object") return out;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === "company" || k === "report") continue;
    if (Array.isArray(v)) {
      if (v.length === 0) continue;
      out.push([]);
      out.push([label(k)]);
      if (v.every((x) => x && typeof x === "object" && !Array.isArray(x))) {
        const cols = [...new Set(v.flatMap((x) => Object.keys(x as object)))].filter((c) =>
          v.some((x) => typeof (x as Record<string, unknown>)[c] !== "object"),
        );
        out.push(cols.map(label));
        for (const x of v) out.push(cols.map((c) => String((x as Record<string, unknown>)[c] ?? "")));
        // Ledger-wise detail under a group
        for (const x of v)
          for (const [ck, cv] of Object.entries(x as Record<string, unknown>))
            if (Array.isArray(cv) && cv.length && depth < 1) {
              out.push([`${label(ck)} — ${String((x as Record<string, unknown>)[cols[0]!] ?? "")}`]);
              sheetRows({ [ck]: cv }, out, depth + 1);
            }
      } else out.push([v.map(String).join(", ")]);
    } else if (v && typeof v === "object") {
      out.push([]);
      out.push([label(k)]);
      for (const [ik, iv] of Object.entries(v as Record<string, unknown>)) out.push([label(ik), String(iv)]);
    } else if (v !== undefined && v !== null && v !== "") out.push([label(k), String(v)]);
  }
  return out;
}

async function downloadExcel(title: string, result: Result) {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "TallyBridge";
  const ws = wb.addWorksheet(title.slice(0, 31));
  ws.addRow([`${title} — ${String(result.company ?? "")}`]);
  for (const r of sheetRows(result)) ws.addRow(r);
  ws.eachRow({ includeEmpty: true }, (row, n) =>
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.font = { name: FONT, size: n === 1 ? 12 : 10, bold: n === 1 };
    }),
  );
  ws.columns.forEach((c) => (c.width = 22));
  ws.getColumn(1).width = 32;
  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
  );
  a.download = `${title} ${String(result.to ?? result.asOf ?? today)}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function Reports({ companyId, agentOnline }: { companyId: string; agentOnline: boolean }) {
  const [report, setReport] = useState<ReportName>("trialBalance");
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [ledger, setLedger] = useState("");
  const [side, setSide] = useState<"receivable" | "payable">("receivable");
  const [register, setRegister] = useState<"sales" | "purchase">("sales");
  const [detailed, setDetailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const def = REPORTS.find((r) => r.id === report)!;

  async function run(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    const body = {
      query: "report",
      report,
      to,
      ...(def.period ? { from } : {}),
      ...(def.ledger && ledger.trim() ? { ledger: ledger.trim() } : {}),
      ...(report === "outstanding" ? { side } : {}),
      ...(report === "register" ? { register } : {}),
      ...(["trialBalance", "profitAndLoss", "balanceSheet"].includes(report) && detailed
        ? { detailed: true }
        : {}),
    };
    try {
      setResult(await api<Result>(`/companies/${companyId}/tally/read`, { body }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const { summary, note, caution, company: _c, report: _r, ...rest } = result ?? {};

  return (
    <>
      <PageHead title="Reports" subtitle="Worked out from Tally's own balances and vouchers. Read-only." />
      {!agentOnline && (
        <Banner kind="warn">Reports need the agent on your Tally computer to be connected.</Banner>
      )}
      <form className="card" onSubmit={run} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="field">
          <label htmlFor="rep" className="muted">
            Report
          </label>
          <select
            id="rep"
            className="input"
            value={report}
            onChange={(e) => {
              setReport(e.target.value as ReportName);
              setResult(null);
            }}
          >
            {REPORTS.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        <div className="form-row">
          {def.period && (
            <div className="field">
              <label htmlFor="rfrom" className="muted">
                From
              </label>
              <input
                id="rfrom"
                type="date"
                className="input"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
          )}
          <div className="field">
            <label htmlFor="rto" className="muted">
              {def.period ? "To" : "As of"}
            </label>
            <input
              id="rto"
              type="date"
              className="input"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
          {def.ledger && (
            <div className="field">
              <label htmlFor="rled" className="muted">
                {def.ledger === "required" ? "Ledger (exact name)" : "Only this party (optional)"}
              </label>
              <input
                id="rled"
                className="input"
                value={ledger}
                required={def.ledger === "required"}
                onChange={(e) => setLedger(e.target.value)}
              />
            </div>
          )}
          {report === "outstanding" && (
            <div className="field">
              <label htmlFor="rside" className="muted">
                Bills
              </label>
              <select
                id="rside"
                className="input"
                value={side}
                onChange={(e) => setSide(e.target.value as typeof side)}
              >
                <option value="receivable">Owed to us (receivable)</option>
                <option value="payable">Owed by us (payable)</option>
              </select>
            </div>
          )}
          {report === "register" && (
            <div className="field">
              <label htmlFor="rreg" className="muted">
                Register
              </label>
              <select
                id="rreg"
                className="input"
                value={register}
                onChange={(e) => setRegister(e.target.value as typeof register)}
              >
                <option value="sales">Sales (with credit notes)</option>
                <option value="purchase">Purchase (with debit notes)</option>
              </select>
            </div>
          )}
        </div>
        {["trialBalance", "profitAndLoss", "balanceSheet"].includes(report) && (
          <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input type="checkbox" checked={detailed} onChange={(e) => setDetailed(e.target.checked)} />
            Show each ledger under its group
          </label>
        )}
        {def.period && (
          <p className="muted" style={{ fontSize: 13, margin: 0 }}>
            {report === "profitAndLoss" ? "Any period within the books." : "At most 92 days at a time."}
          </p>
        )}
        <div>
          <button type="submit" className="btn" disabled={busy || !agentOnline}>
            {busy ? "Asking Tally…" : "Show report"}
          </button>
        </div>
      </form>
      {error && <Banner kind="bad">{error}</Banner>}
      {result && (
        <section className="card" aria-label={def.label}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "start" }}>
            <p style={{ margin: 0, fontWeight: 600 }}>{summary}</p>
            <button
              type="button"
              className="btn secondary small"
              onClick={() => void downloadExcel(def.label, result)}
            >
              Download Excel
            </button>
          </div>
          {caution && <Banner kind="warn">{caution}</Banner>}
          <Details value={rest} />
          {note && (
            <p className="muted" style={{ fontSize: 12 }}>
              {note}
            </p>
          )}
        </section>
      )}
    </>
  );
}
