/**
 * Bulk import (Phase 4): fill a TallyBridge template, or any CSV/XLSX with the same columns, and
 * the agent checks every row against Tally exactly as a single entry. You tick the previews to
 * post; entries that need a code go to the Approval Centre. The file is read on this device and
 * sent only through the end-to-end encrypted channel; the cloud never sees it.
 */
import { useState } from "react";
import {
  BULK_TEMPLATES,
  batches,
  parseCsv,
  rowsToEntries,
  type BulkKind,
  type BulkProblem,
  type BulkRow,
} from "@tally-bridge/app-client";
import type { Overview } from "../api";
import { Banner, PageHead } from "../ui";
import { Details } from "./Approvals";
import { useDevice } from "./Devices";

/** Most rows one file may have (the agent takes them 25 at a time). */
const MAX_FILE_ROWS = 500;

type Checked = Record<string, unknown> & {
  rows: string;
  status: string;
  previewId?: string;
  previewHash?: string;
  preview?: Record<string, unknown>;
  issues?: { field: string; message: string; candidates?: string[] }[];
  warnings?: string[];
  message?: string;
  reason?: string;
  level?: string;
};
type Posted = Record<string, unknown> & { previewId: string; status: string; message?: string };

const FONT = "Verdana";

/** The template as an .xlsx in Verdana: headers, a help row, synthetic examples. */
async function downloadTemplate(kind: BulkKind) {
  const t = BULK_TEMPLATES[kind];
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "TallyBridge";
  const ws = wb.addWorksheet(t.title, { views: [{ state: "frozen", ySplit: 2 }] });
  ws.addRow(t.columns.map((c) => c.name));
  ws.addRow(t.columns.map((c) => c.help));
  for (const ex of t.examples) ws.addRow([...ex]);
  ws.columns.forEach((c, i) => {
    const col = t.columns[i]!;
    c.width = Math.max(14, col.name.length + 4, Math.min(40, col.help.length + 2));
  });
  ws.eachRow((row, n) => {
    row.eachCell({ includeEmpty: true }, (cell, ci) => {
      cell.numFmt = "@"; // text: dates and amounts stay as typed
      cell.font =
        n === 1
          ? {
              name: FONT,
              size: 10,
              bold: true,
              color: { argb: t.columns[ci - 1]?.required ? "FF1D1D1F" : "FF6E6E73" },
            }
          : n === 2
            ? { name: FONT, size: 9, italic: true, color: { argb: "FF6E6E73" } }
            : { name: FONT, size: 10 };
    });
  });
  // Empty rows to fill, already in Verdana and text format.
  for (let r = ws.rowCount + 1; r <= 200; r++)
    for (let c = 1; c <= t.columns.length; c++) {
      const cell = ws.getCell(r, c);
      cell.numFmt = "@";
      cell.font = { name: FONT, size: 10 };
    }
  const about = wb.addWorksheet("Read me");
  [
    t.title,
    "",
    t.about,
    "Bold black headers are required; grey ones are optional.",
    "Names must match Tally exactly. Rates, discounts, GST and totals are always taken from Tally.",
    "Replace the example rows (they use made-up names) with your own. The second row is help text and is skipped.",
    "In TallyBridge: Import → choose this file → check with Tally → tick the rows to post.",
  ].forEach((line, i) => {
    about.getCell(i + 1, 1).value = line;
    about.getCell(i + 1, 1).font = { name: FONT, size: i === 0 ? 12 : 10, bold: i === 0 };
  });
  about.getColumn(1).width = 110;
  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
  );
  a.download = t.fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const two = (n: number) => String(n).padStart(2, "0");

/** A spreadsheet cell as text: dates as DD-MM-YYYY, formulas by their result. */
function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return `${two(v.getUTCDate())}-${two(v.getUTCMonth() + 1)}-${v.getUTCFullYear()}`;
  if (typeof v === "object") {
    const o = v as { result?: unknown; richText?: { text: string }[]; text?: unknown };
    if ("result" in o) return cellText(o.result);
    if (o.richText) return o.richText.map((r) => r.text).join("");
    if (o.text !== undefined) return cellText(o.text);
    return "";
  }
  return String(v);
}

async function readSheet(file: File): Promise<string[][]> {
  if (/\.csv$/i.test(file.name)) return parseCsv(await file.text());
  if (!/\.xlsx$/i.test(file.name)) throw new Error("Choose a .csv or .xlsx file.");
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const ws = wb.worksheets.find((w) => w.name !== "Read me") ?? wb.worksheets[0];
  if (!ws) throw new Error("The file has no sheets.");
  const out: string[][] = [];
  ws.eachRow({ includeEmpty: true }, (row, n) => {
    const cells: string[] = [];
    for (let c = 1; c <= ws.columnCount; c++) cells.push(cellText(row.getCell(c).value).trim());
    out[n - 1] = cells;
  });
  return Array.from(out, (r) => r ?? []);
}

function headline(r: Checked): string {
  const p = r.preview ?? {};
  const bits = [p.what, p.date, p.party ?? p.name, p.total].filter((x) => typeof x === "string" && x);
  return bits.join(" · ");
}

export function Import({
  companyId,
  userId,
  overview,
}: {
  companyId: string;
  userId: string;
  overview: Overview;
}) {
  const h = useDevice(companyId, userId, overview);
  const online = overview.agent.online;
  const [kind, setKind] = useState<BulkKind>("receiptsPayments");
  const [fileName, setFileName] = useState("");
  const [entries, setEntries] = useState<BulkRow[]>([]);
  const [problems, setProblems] = useState<BulkProblem[]>([]);
  const [checked, setChecked] = useState<Checked[]>([]);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [posted, setPosted] = useState<Map<string, Posted>>(new Map());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const t = BULK_TEMPLATES[kind];

  const reset = () => {
    setEntries([]);
    setProblems([]);
    setChecked([]);
    setTicked(new Set());
    setPosted(new Map());
    setConfirming(false);
    setError(null);
  };

  const onFile = async (file: File | undefined) => {
    reset();
    if (!file) return;
    setFileName(file.name);
    try {
      const sheet = await readSheet(file);
      if (sheet.length - 1 > MAX_FILE_ROWS)
        throw new Error(`The file has more than ${MAX_FILE_ROWS} rows. Split it into smaller files.`);
      const r = rowsToEntries(kind, sheet);
      setEntries(r.entries);
      setProblems(r.problems);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const check = async () => {
    setError(null);
    setChecked([]);
    setPosted(new Map());
    const all: Checked[] = [];
    try {
      const parts = batches(entries);
      for (const [i, part] of parts.entries()) {
        setBusy(`Checking with Tally… ${i * 25 + 1}–${i * 25 + part.length} of ${entries.length}`);
        const r = await h.call<{ results: Checked[] }>({ call: "bulk.prepare", fileName, entries: part });
        all.push(...r.results);
        setChecked([...all]);
      }
      setTicked(new Set(all.filter((r) => r.status === "ready" && r.previewId).map((r) => r.previewId!)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const post = async () => {
    setConfirming(false);
    setError(null);
    const chosen = checked.filter((r) => r.previewId && ticked.has(r.previewId) && !posted.has(r.previewId));
    const done = new Map(posted);
    try {
      for (const part of batches(chosen)) {
        setBusy(`Posting… ${done.size - posted.size + 1} of ${chosen.length}`);
        const r = await h.call<{ results: Posted[]; stopped: boolean }>({
          call: "bulk.post",
          entries: part.map((c) => ({ previewId: c.previewId!, previewHash: c.previewHash! })),
        });
        for (const x of r.results) done.set(x.previewId, x);
        setPosted(new Map(done));
        if (r.stopped) break;
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const ready = checked.filter((r) => r.status === "ready");
  const toPost = ready.filter((r) => ticked.has(r.previewId!) && !posted.has(r.previewId!));
  const signOff = toPost.filter((r) => r.level && r.level !== "direct").length;
  const outcome = (r: Checked) => (r.previewId ? posted.get(r.previewId) : undefined);

  return (
    <>
      <PageHead
        title="Import"
        subtitle="Many entries at once from a spreadsheet, each checked against Tally."
      >
        <div className="segmented" role="group" aria-label="What to import">
          {(Object.keys(BULK_TEMPLATES) as BulkKind[]).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => {
                setKind(k);
                setFileName("");
                reset();
              }}
            >
              {BULK_TEMPLATES[k].title}
            </button>
          ))}
        </div>
      </PageHead>

      {!online && (
        <Banner kind="info">Import works when the agent on your Tally computer is connected.</Banner>
      )}
      {online && !h.loading && !h.device && (
        <Banner kind="info">
          Pair this device first (Devices): the file goes to the agent end-to-end encrypted.
        </Banner>
      )}

      <section className="card" aria-labelledby="tpl">
        <h2 id="tpl">1. Fill the template</h2>
        <p className="muted">{t.about}</p>
        <p className="muted" style={{ fontSize: 13 }}>
          Columns: {t.columns.map((c) => (c.required ? c.name : `${c.name} (optional)`)).join(", ")}.
        </p>
        <button type="button" className="btn secondary" onClick={() => void downloadTemplate(kind)}>
          Download the {t.title.toLowerCase()} template (.xlsx)
        </button>
      </section>

      <section className="card" aria-labelledby="file">
        <h2 id="file">2. Choose your file</h2>
        <input
          type="file"
          accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          aria-label="Spreadsheet to import"
          disabled={!h.device || !online || busy !== null}
          onChange={(e) => void onFile(e.target.files?.[0])}
        />
        {fileName && (
          <p className="muted" style={{ fontSize: 13 }}>
            {fileName}: {entries.length} entr{entries.length === 1 ? "y" : "ies"} read
            {problems.length ? `, ${problems.length} row problem(s)` : ""}.
          </p>
        )}
        {problems.length > 0 && (
          <Banner kind="warn">
            These rows can't be read and won't be sent:
            <ul>
              {problems.slice(0, 50).map((p, i) => (
                <li key={i}>
                  Row {p.rows}: {p.message}
                </li>
              ))}
            </ul>
          </Banner>
        )}
        {entries.length > 0 && (
          <button
            type="button"
            className="btn"
            disabled={busy !== null || !online}
            onClick={() => void check()}
          >
            Check {entries.length} entr{entries.length === 1 ? "y" : "ies"} with Tally
          </button>
        )}
      </section>

      {busy && <p role="status">{busy}</p>}
      {error && <Banner kind="bad">{error}</Banner>}

      {checked.length > 0 && (
        <section className="card" aria-labelledby="res">
          <h2 id="res">3. Check and post</h2>
          <p className="muted">
            {ready.length} ready · {checked.filter((r) => r.status === "invalid").length} need fixing ·{" "}
            {checked.filter((r) => r.status === "blocked").length} not allowed. Nothing is in Tally yet.
            Previews expire after a while; check again if posting says so.
          </p>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Post</th>
                <th scope="col">Row</th>
                <th scope="col">Entry</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {checked.map((r, i) => {
                const o = outcome(r);
                const id = r.previewId ?? `row-${i}`;
                return (
                  <tr key={id}>
                    <td>
                      {r.status === "ready" && !o && (
                        <input
                          type="checkbox"
                          aria-label={`Post row ${r.rows}`}
                          checked={ticked.has(r.previewId!)}
                          onChange={(e) => {
                            const next = new Set(ticked);
                            if (e.target.checked) next.add(r.previewId!);
                            else next.delete(r.previewId!);
                            setTicked(next);
                          }}
                        />
                      )}
                    </td>
                    <td>{r.rows}</td>
                    <td>
                      <button type="button" className="link" onClick={() => setOpen(open === id ? null : id)}>
                        {headline(r) || "Details"}
                      </button>
                      {open === id && r.preview && <Details value={r.preview} />}
                      {r.warnings?.map((w, j) => (
                        <div key={j} className="muted" style={{ fontSize: 12 }}>
                          ⚠ {w}
                        </div>
                      ))}
                    </td>
                    <td>
                      {o ? (
                        <span
                          className={`pill ${o.status === "posted" ? "ok" : o.status === "error" || o.status === "notSent" ? "bad" : "info"}`}
                        >
                          {o.status === "posted"
                            ? o.alreadyPosted
                              ? "Already in Tally"
                              : "Posted and checked"
                            : o.status === "pending_approval"
                              ? "Sent to Approvals"
                              : (o.message ?? o.status)}
                        </span>
                      ) : r.status === "ready" ? (
                        <span className="pill ok">
                          Ready
                          {r.level && r.level !== "direct"
                            ? ` · needs ${r.level === "confirm" ? "your code" : "approval"}`
                            : ""}
                        </span>
                      ) : r.status === "invalid" ? (
                        <div>
                          <span className="pill warn">Fix in the file</span>
                          <ul style={{ margin: "4px 0 0", paddingLeft: 18, fontSize: 13 }}>
                            {r.issues?.map((x, j) => (
                              <li key={j}>
                                {x.message}
                                {x.candidates?.length
                                  ? ` Did you mean: ${x.candidates.slice(0, 3).join(", ")}?`
                                  : ""}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : (
                        <span className="pill bad">{r.reason ?? r.message ?? r.status}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {toPost.length > 0 && !confirming && (
            <button
              type="button"
              className="btn"
              disabled={busy !== null}
              onClick={() => setConfirming(true)}
            >
              Post {toPost.length} ticked entr{toPost.length === 1 ? "y" : "ies"}
            </button>
          )}
          {confirming && (
            <Banner kind="warn">
              <p>
                Post {toPost.length - signOff} entr{toPost.length - signOff === 1 ? "y" : "ies"} to Tally now
                {signOff ? ` and send ${signOff} to the Approval Centre` : ""}? Each is checked again against
                Tally, posted one at a time and read back.
              </p>
              <button type="button" className="btn" onClick={() => void post()}>
                Yes, post them
              </button>{" "}
              <button type="button" className="btn secondary" onClick={() => setConfirming(false)}>
                Not yet
              </button>
            </Banner>
          )}
        </section>
      )}
    </>
  );
}
