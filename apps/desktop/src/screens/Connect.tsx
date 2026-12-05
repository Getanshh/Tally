import { useState } from "react";
import { api, canManage, CLOUD_URL, timeAgo, type AgentRow, type Overview } from "../api";
import { Banner, Copy, PageHead, useAsync } from "../ui";

export function Connect({
  companyId,
  overview,
  refresh,
}: {
  companyId: string;
  overview: Overview;
  refresh: () => void;
}) {
  const manage = canManage(overview.role);
  const agents = useAsync(
    () => api<{ agents: AgentRow[] }>(`/companies/${companyId}/agents`),
    [companyId, overview.agent.online],
  );
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connector = `${CLOUD_URL}/mcp`;
  const online = overview.agent.online;

  async function newCode() {
    setError(null);
    try {
      setCode(
        await api<{ code: string; expiresAt: string }>(`/companies/${companyId}/agents/enrolment-code`, {
          body: {},
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  async function revoke(id: string) {
    await api(`/companies/${companyId}/agents/${id}`, { method: "DELETE" });
    agents.reload();
    refresh();
  }

  return (
    <>
      <PageHead
        title="Connect"
        subtitle="Two connections make TallyBridge work: your Tally computer, and Claude."
      />

      <section className="card steps" aria-labelledby="tally-h">
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <span className={`step-num ${online ? "done" : ""}`}>{online ? "✓" : "1"}</span>
          <div style={{ flex: 1 }}>
            <h2 id="tally-h">Connect your Tally computer</h2>
            <p className="muted">
              The agent runs next to TallyPrime, talks to it on that computer only, and connects out to
              TallyBridge. No port is opened.
            </p>
          </div>
          <span className={`pill ${online ? "ok" : ""}`}>{online ? "Connected" : "Not connected"}</span>
        </div>
        {error && <Banner kind="bad">{error}</Banner>}
        {manage && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="form-row">
              <button className="btn" type="button" onClick={newCode}>
                {code ? "Create a new code" : "Create enrolment code"}
              </button>
              {code && (
                <span className="muted">
                  Valid until{" "}
                  {new Date(code.expiresAt).toLocaleTimeString("en-IN", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                  , once only.
                </span>
              )}
            </div>
            {code && (
              <>
                <div className="big-code" aria-label="Enrolment code">
                  {code.code}
                </div>
                <p className="muted">On the Tally computer, in the TallyBridge folder, run:</p>
                <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <div className="code" style={{ flex: 1 }}>{`pnpm agent --enrol ${code.code}`}</div>
                  <Copy text={`pnpm agent --enrol ${code.code}`} />
                </div>
                <p className="muted" style={{ fontSize: 12 }}>
                  Set TALLY_COMPANY to the exact Tally company name first (for example the TEST company), and
                  TALLY_EDUCATIONAL=true if Tally runs in Educational mode. During development with the
                  pretend Tally, use <code>pnpm agent:mock --enrol {code.code}</code>.
                </p>
              </>
            )}
          </div>
        )}
        {!manage && <p className="muted">Only the Super Admin can connect a Tally computer.</p>}
        <div className="list" style={{ border: "1px solid var(--hairline)" }}>
          {agents.data?.agents.length === 0 && (
            <div className="row">
              <span className="muted">No agent enrolled yet.</span>
            </div>
          )}
          {agents.data?.agents.map((a) => (
            <div className="row" key={a.id}>
              <span className={`dot ${a.online ? "ok" : a.revoked ? "" : "bad"}`} aria-hidden="true" />
              <div className="grow">
                <span className="title">{a.name}</span>
                <span className="sub">
                  {a.revoked
                    ? "Revoked"
                    : a.online
                      ? `Online · v${a.online.version}`
                      : `Offline · last seen ${timeAgo(a.lastSeenAt)}`}
                </span>
              </div>
              {manage && !a.revoked && (
                <button className="btn danger small" type="button" onClick={() => void revoke(a.id)}>
                  Revoke
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="card steps" aria-labelledby="claude-h">
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <span className={`step-num ${overview.today.requests > 0 ? "done" : ""}`}>
            {overview.today.requests > 0 ? "✓" : "2"}
          </span>
          <div style={{ flex: 1 }}>
            <h2 id="claude-h">Connect Claude</h2>
            <p className="muted">
              Each person adds the TallyBridge connector in Claude once, and signs in with their TallyBridge
              email.
            </p>
          </div>
        </div>
        <div className="field">
          <label htmlFor="mcp">Connector URL</label>
          <div style={{ display: "flex", gap: 8 }}>
            <input id="mcp" className="input" readOnly value={connector} style={{ flex: 1 }} />
            <Copy text={connector} />
          </div>
        </div>
        <ol style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 6 }}>
          <li>
            In Claude, open <b>Settings → Connectors</b> and choose <b>Add custom connector</b>.
          </li>
          <li>
            Name it <b>TallyBridge</b> and paste the connector URL.
          </li>
          <li>
            Click <b>Connect</b>, then sign in with your TallyBridge email and password and pick the company.
          </li>
          <li>
            Ask, for example: <i>“What is the outstanding balance of Shree Ram Traders?”</i>
          </li>
        </ol>
        {CLOUD_URL.startsWith("http://localhost") && (
          <Banner kind="warn">
            Claude on the web and phone can only reach a public HTTPS address, not localhost. To try Claude
            before we deploy, expose this cloud with a tunnel (for example{" "}
            <code>cloudflared tunnel --url http://localhost:8787</code>) and start the cloud with PUBLIC_URL
            set to that address. Until then, use <b>Check Tally</b> to test the agent.
          </Banner>
        )}
      </section>
    </>
  );
}
