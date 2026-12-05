import { useState } from "react";
import { api, canSeeAll, opName, type AuditEvent, type HistoryEntry, type Overview } from "../api";
import { Banner, PageHead, StatusPill, useAsync } from "../ui";
import { Details, useNames } from "./Approvals";
import { useDevice } from "./Devices";

/** One entry of the agent's own history, as the sealed channel returns it (everything). */
interface FullEntry {
  seq: number;
  at: string;
  userId: string | null;
  via: "claude" | "app" | "system";
  source: string | null;
  summary: string | null;
  op: string;
  detail: Record<string, unknown>;
  status: "ok" | "error" | "refused";
  durationMs: number;
  error: string | null;
  hash: string;
}

const csvCell = (v: unknown): string => {
  const t = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  // Cells starting with = + - @ would run as formulas in a spreadsheet: neutralise them.
  const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

function downloadCsv(rows: FullEntry[], name: (id: string | null) => string) {
  const head = [
    "Seq",
    "When",
    "Who",
    "From",
    "Request",
    "What was asked",
    "Status",
    "Outcome",
    "Error",
    "Time (ms)",
    "Hash",
  ];
  const lines = rows.map((e) =>
    [
      e.seq,
      new Date(e.at).toLocaleString("en-IN"),
      name(e.userId),
      e.via,
      opName(e.op),
      e.summary,
      e.status,
      e.detail.outcome,
      e.error,
      e.durationMs,
      e.hash,
    ]
      .map(csvCell)
      .join(","),
  );
  const blob = new Blob([`\ufeff${[head.join(","), ...lines].join("\r\n")}`], {
    type: "text/csv;charset=utf-8",
  });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `tallybridge-history-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const kindNames: Record<string, string> = {
  "company.created": "Company created",
  "member.added": "Person added",
  "member.updated": "Access changed",
  "agent.code_created": "Enrolment code created",
  "agent.enrolled": "Agent enrolled",
  "agent.revoked": "Agent revoked",
  "connector.authorised": "Claude connected",
  "tool.call": "Claude tool call",
};

export function Activity({
  companyId,
  userId,
  userName,
  overview,
}: {
  companyId: string;
  userId: string;
  userName: string;
  overview: Overview;
}) {
  const role = overview.role;
  const agentOnline = overview.agent.online;
  const [tab, setTab] = useState<"tally" | "cloud">("tally");
  const [q, setQ] = useState("");
  const [who, setWho] = useState("");
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [pages, setPages] = useState<FullEntry[][]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const h = useDevice(companyId, userId, overview);
  const name = useNames(companyId, overview, userId, userName);

  // Paired: the full history over the sealed channel. Otherwise: who did what, without Tally data.
  const full = useAsync(
    () =>
      agentOnline && h.device
        ? h
            .call<{ entries: FullEntry[]; intact: boolean | null }>({
              call: "history.list",
              limit: 200,
              ...(who ? { userId: who } : {}),
            })
            .then((r) => {
              setPages([r.entries]);
              return r;
            })
        : Promise.resolve(null),
    [companyId, agentOnline, h.device?.deviceId, who],
  );
  const light = useAsync(
    () =>
      agentOnline && !h.loading && !h.device
        ? api<{ entries: HistoryEntry[] }>(`/companies/${companyId}/activity?limit=200`)
        : Promise.resolve({ entries: [] }),
    [companyId, agentOnline, h.loading, h.device?.deviceId],
  );
  const audit = useAsync(() => api<{ events: AuditEvent[] }>(`/companies/${companyId}/audit`), [companyId]);
  const match = (s: string) => s.toLowerCase().includes(q.toLowerCase());
  const all = pages.flat();
  const entries = all.filter((e) => {
    const day = e.at.slice(0, 10);
    if (status && e.status !== status) return false;
    if (from && day < from) return false;
    if (to && day > to) return false;
    return (
      !q || match(`${e.summary ?? ""} ${opName(e.op)} ${name(e.userId)} ${e.source ?? ""} ${e.error ?? ""}`)
    );
  });
  const more = async () => {
    const last = all[all.length - 1];
    if (!last) return;
    const r = await h.call<{ entries: FullEntry[] }>({
      call: "history.list",
      limit: 200,
      beforeSeq: last.seq,
      ...(who ? { userId: who } : {}),
    });
    setPages((p) => [...p, r.entries]);
  };

  return (
    <>
      <PageHead
        title="Activity"
        subtitle={
          canSeeAll(role)
            ? "Everything done through TallyBridge, by everyone."
            : "Everything you have done through TallyBridge."
        }
      >
        <div className="segmented" role="group" aria-label="Which history">
          <button type="button" aria-pressed={tab === "tally"} onClick={() => setTab("tally")}>
            Tally requests
          </button>
          <button type="button" aria-pressed={tab === "cloud"} onClick={() => setTab("cloud")}>
            Account events
          </button>
        </div>
      </PageHead>

      {tab === "tally" && (
        <>
          {!agentOnline && (
            <Banner kind="info">
              This history is kept by the agent on your Tally computer, so it shows when the agent is
              connected.
            </Banner>
          )}
          {agentOnline && !h.loading && !h.device && (
            <Banner kind="info">
              Showing who did what and when. Pair this device (Devices) to see the full history: what was
              asked, the entries, Tally's answers and the checks.
            </Banner>
          )}
          {full.data?.intact === false && (
            <Banner kind="bad">
              The agent's history chain doesn't check out: an entry was changed or removed outside
              TallyBridge. Tell TallyBridge support.
            </Banner>
          )}
          {full.data?.intact === true && (
            <p className="muted" style={{ fontSize: 13 }}>
              History chain checked: no entry has been changed or removed.
            </p>
          )}
          {full.error && <Banner kind="bad">{full.error}</Banner>}
          {light.error && <Banner kind="bad">{light.error}</Banner>}

          {h.device && agentOnline && (
            <div className="form-row" style={{ marginBottom: 12 }}>
              <div className="field">
                <label htmlFor="q" className="muted">
                  Search
                </label>
                <input
                  id="q"
                  className="input"
                  placeholder="Person, request, error…"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
              </div>
              {canSeeAll(role) && (
                <div className="field">
                  <label htmlFor="who" className="muted">
                    Person
                  </label>
                  <input
                    id="who"
                    className="input"
                    placeholder="User ID (blank: everyone)"
                    value={who}
                    onChange={(e) => setWho(e.target.value.trim())}
                  />
                </div>
              )}
              <div className="field">
                <label htmlFor="st" className="muted">
                  Status
                </label>
                <select id="st" className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="">All</option>
                  <option value="ok">Done</option>
                  <option value="refused">Refused</option>
                  <option value="error">Failed</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="from" className="muted">
                  From
                </label>
                <input
                  id="from"
                  type="date"
                  className="input"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="to" className="muted">
                  To
                </label>
                <input
                  id="to"
                  type="date"
                  className="input"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="btn secondary"
                disabled={entries.length === 0}
                onClick={() => downloadCsv(entries, name)}
              >
                Export CSV
              </button>
            </div>
          )}

          <div className="list scroll-x">
            {agentOnline && h.device && (
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Who</th>
                    <th scope="col">Request</th>
                    <th scope="col">From</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="num">
                      Time
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {entries.length === 0 && (
                    <tr>
                      <td colSpan={6} className="muted">
                        {full.loading ? "Loading…" : "Nothing matches."}
                      </td>
                    </tr>
                  )}
                  {entries.map((e) => (
                    <FullRow
                      key={e.seq}
                      e={e}
                      who={name(e.userId)}
                      open={open === e.seq}
                      toggle={() => setOpen((o) => (o === e.seq ? null : e.seq))}
                    />
                  ))}
                </tbody>
              </table>
            )}
            {agentOnline && !h.device && <LightTable entries={light.data?.entries ?? []} />}
          </div>
          {h.device && pages.length > 0 && pages[pages.length - 1]!.length === 200 && (
            <button
              type="button"
              className="btn secondary small"
              style={{ marginTop: 12 }}
              onClick={() => void more()}
            >
              Load older
            </button>
          )}
        </>
      )}

      {tab === "cloud" && (
        <div className="list">
          {audit.data?.events.length === 0 && (
            <div className="row">
              <span className="muted">No events yet.</span>
            </div>
          )}
          {audit.data?.events.map((e) => (
            <div className="row" key={e.id}>
              <div className="grow">
                <span className="title">
                  {kindNames[e.kind] ?? e.kind}
                  {e.kind === "tool.call" && typeof e.detail.tool === "string" ? `: ${e.detail.tool}` : ""}
                </span>
                <span className="sub">
                  {e.userName ?? "System"} · {new Date(e.at).toLocaleString("en-IN")}
                </span>
              </div>
              {e.kind === "tool.call" && <StatusPill status={e.detail.ok ? "ok" : "error"} />}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

const when = (at: string) =>
  new Date(at).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const fromName = (via: string) => (via === "claude" ? "Claude" : via === "app" ? "App" : "System");

function FullRow({ e, who, open, toggle }: { e: FullEntry; who: string; open: boolean; toggle: () => void }) {
  const hasDetail = Object.keys(e.detail).length > 0;
  return (
    <>
      <tr>
        <td className="num" style={{ whiteSpace: "nowrap" }}>
          {when(e.at)}
        </td>
        <td>{who}</td>
        <td>
          <div style={{ fontWeight: 500 }}>{opName(e.op)}</div>
          {e.summary && <div className="muted">“{e.summary}”</div>}
          {typeof e.detail.outcome === "string" && <div className="muted">{e.detail.outcome}</div>}
          {e.error && <div style={{ color: "var(--danger)" }}>{e.error}</div>}
          {hasDetail && (
            <button type="button" className="btn secondary small" aria-expanded={open} onClick={toggle}>
              {open ? "Hide details" : "Details"}
            </button>
          )}
        </td>
        <td>{fromName(e.via)}</td>
        <td>
          <StatusPill status={e.status} />
        </td>
        <td className="num muted">{e.durationMs} ms</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6}>
            <Details value={e.detail} />
          </td>
        </tr>
      )}
    </>
  );
}

function LightTable({ entries }: { entries: HistoryEntry[] }) {
  return (
    <table className="table">
      <thead>
        <tr>
          <th scope="col">When</th>
          <th scope="col">Who</th>
          <th scope="col">Request</th>
          <th scope="col">From</th>
          <th scope="col">Status</th>
        </tr>
      </thead>
      <tbody>
        {entries.length === 0 && (
          <tr>
            <td colSpan={5} className="muted">
              No requests yet.
            </td>
          </tr>
        )}
        {entries.map((e) => (
          <tr key={e.seq}>
            <td className="num" style={{ whiteSpace: "nowrap" }}>
              {when(e.at)}
            </td>
            <td>{e.userName ?? "System"}</td>
            <td style={{ fontWeight: 500 }}>{opName(e.op)}</td>
            <td>{fromName(e.via)}</td>
            <td>
              <StatusPill status={e.status} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
