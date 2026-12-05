import { useState, type FormEvent } from "react";
import { api } from "../api";
import { Banner, PageHead } from "../ui";

type Kind = "searchLedgers" | "ledgerBalance" | "searchStockItems" | "listVouchers";
type Result = Record<string, unknown> & { summary?: string };

const today = new Date().toISOString().slice(0, 10);
const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);

/** Ask Tally the same questions Claude can, through the agent, without needing Claude. */
export function CheckTally({ companyId, agentOnline }: { companyId: string; agentOnline: boolean }) {
  const [kind, setKind] = useState<Kind>("searchLedgers");
  const [text, setText] = useState("");
  const [from, setFrom] = useState(monthAgo);
  const [to, setTo] = useState(today);
  const [type, setType] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    const body =
      kind === "ledgerBalance"
        ? { query: kind, ledger: text }
        : kind === "listVouchers"
          ? {
              query: kind,
              from,
              to,
              ...(type ? { voucherType: type } : {}),
              ...(text ? { party: text } : {}),
            }
          : { query: kind, text };
    try {
      setResult(await api<Result>(`/companies/${companyId}/tally/read`, { body }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const rows = (result?.ledgers ?? result?.items ?? result?.vouchers) as
    Record<string, unknown>[] | undefined;
  const columns = rows?.[0]
    ? Object.keys(rows[0]).filter((k) => typeof rows[0]![k] !== "object" || rows[0]![k] === null)
    : [];

  return (
    <>
      <PageHead
        title="Check Tally"
        subtitle="Ask Tally the same questions Claude can, to check the connection. Read-only."
      />
      {!agentOnline && (
        <Banner kind="warn">
          The agent isn't connected, so Tally can't be asked right now. Connect it first.
        </Banner>
      )}
      <form className="card" onSubmit={run} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="segmented" role="group" aria-label="Question">
          {(
            [
              ["searchLedgers", "Find ledger"],
              ["ledgerBalance", "Ledger balance"],
              ["searchStockItems", "Find item"],
              ["listVouchers", "Vouchers"],
            ] as [Kind, string][]
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => {
                setKind(k);
                setResult(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="form-row">
          <div className="field">
            <label htmlFor="t">
              {kind === "ledgerBalance"
                ? "Exact ledger name"
                : kind === "listVouchers"
                  ? "Party contains (optional)"
                  : "Name contains"}
            </label>
            <input
              id="t"
              className="input"
              required={kind !== "listVouchers"}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          {kind === "listVouchers" && (
            <>
              <div className="field" style={{ flex: "0 1 160px" }}>
                <label htmlFor="f">From</label>
                <input
                  id="f"
                  className="input"
                  type="date"
                  required
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                />
              </div>
              <div className="field" style={{ flex: "0 1 160px" }}>
                <label htmlFor="to">To</label>
                <input
                  id="to"
                  className="input"
                  type="date"
                  required
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
              </div>
              <div className="field" style={{ flex: "0 1 180px" }}>
                <label htmlFor="vt">Voucher type (optional)</label>
                <input
                  id="vt"
                  className="input"
                  placeholder="e.g. Sales"
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                />
              </div>
            </>
          )}
          <button className="btn" type="submit" disabled={busy || !agentOnline}>
            {busy ? "Asking Tally…" : "Ask"}
          </button>
        </div>
      </form>

      {error && <Banner kind="bad">{error}</Banner>}
      {result && (
        <section className="section">
          <p style={{ fontWeight: 500 }}>{result.summary}</p>
          {Array.isArray(result.candidates) && result.candidates.length > 0 && (
            <p className="muted">Exact names you might mean: {(result.candidates as string[]).join(" · ")}</p>
          )}
          {typeof result.closingBalance === "string" && (
            <div className="card stat">
              <span className="label">{String(result.ledger)}</span>
              <span className="value num">{result.closingBalance}</span>
              <span className="note">{String(result.group ?? "")}</span>
            </div>
          )}
          {rows && rows.length > 0 && (
            <div className="list scroll-x">
              <table className="table">
                <thead>
                  <tr>
                    {columns.map((c) => (
                      <th key={c} scope="col">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i}>
                      {columns.map((c) => (
                        <td key={c} className="num">
                          {r[c] === null || r[c] === undefined
                            ? "–"
                            : typeof r[c] === "boolean"
                              ? r[c]
                                ? "Yes"
                                : "No"
                              : String(r[c])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </>
  );
}
