import { useState } from "react";
import { api, canSeeAll, opName, type AuditEvent, type HistoryEntry, type Role } from "../api";
import { PageHead, StatusPill, useAsync } from "../ui";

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
  role,
  agentOnline,
}: {
  companyId: string;
  role: Role;
  agentOnline: boolean;
}) {
  const [tab, setTab] = useState<"tally" | "cloud">("tally");
  const [q, setQ] = useState("");
  const history = useAsync(
    () =>
      agentOnline
        ? api<{ entries: HistoryEntry[] }>(`/companies/${companyId}/activity?limit=200`)
        : Promise.resolve({ entries: [] }),
    [companyId, agentOnline],
  );
  const audit = useAsync(() => api<{ events: AuditEvent[] }>(`/companies/${companyId}/audit`), [companyId]);
  const match = (s: string) => s.toLowerCase().includes(q.toLowerCase());
  const entries = (history.data?.entries ?? []).filter(
    (e) => !q || match(`${e.summary ?? ""} ${opName(e.op)} ${e.userName ?? ""} ${e.source ?? ""}`),
  );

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
          <div className="field" style={{ maxWidth: 360 }}>
            <label htmlFor="q" className="muted">
              Search
            </label>
            <input
              id="q"
              className="input"
              placeholder="Person, request, tool…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <div className="list scroll-x">
            {!agentOnline && (
              <div className="row">
                <span className="muted">
                  This history is kept by the agent on your Tally computer, so it shows when the agent is
                  connected.
                </span>
              </div>
            )}
            {history.error && (
              <div className="row">
                <span className="muted">{history.error}</span>
              </div>
            )}
            {agentOnline && (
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
                        No requests yet.
                      </td>
                    </tr>
                  )}
                  {entries.map((e) => (
                    <tr key={e.seq}>
                      <td className="num" style={{ whiteSpace: "nowrap" }}>
                        {new Date(e.at).toLocaleString("en-IN", {
                          day: "numeric",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>
                      <td>{e.userName ?? "System"}</td>
                      <td>
                        <div style={{ fontWeight: 500 }}>{opName(e.op)}</div>
                        {e.summary && <div className="muted">“{e.summary}”</div>}
                        {e.error && <div style={{ color: "var(--danger)" }}>{e.error}</div>}
                      </td>
                      <td>{e.via === "claude" ? "Claude" : e.via === "app" ? "App" : "System"}</td>
                      <td>
                        <StatusPill status={e.status} />
                      </td>
                      <td className="num muted">{e.durationMs} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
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
