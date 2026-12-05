import { api, opName, timeAgo, type HistoryEntry, type Overview } from "../api";
import { Banner, PageHead, StatusPill, useAsync } from "../ui";

export function Dashboard({
  companyId,
  overview,
  go,
}: {
  companyId: string;
  overview: Overview;
  go: (p: string) => void;
}) {
  const live = overview.agent.agents[0];
  const activity = useAsync(
    () =>
      overview.agent.online
        ? api<{ entries: HistoryEntry[] }>(`/companies/${companyId}/activity?limit=8`)
        : Promise.resolve({ entries: [] }),
    [companyId, overview.agent.online],
  );
  const lic = overview.licence;
  const licenceNote = !lic
    ? ""
    : lic.state === "active"
      ? `${lic.daysLeft} days left`
      : lic.state === "grace"
        ? "Expired: grace period"
        : lic.state === "expired"
          ? "Expired"
          : "Suspended";

  return (
    <>
      <PageHead title="Dashboard" subtitle={overview.company?.name ?? ""} />

      {!overview.agent.online && (
        <Banner kind="info">
          <span>
            <b>Finish setting up:</b> connect the TallyBridge agent on your Tally computer, then connect
            Claude.{" "}
            <a
              href="#connect"
              onClick={(e) => {
                e.preventDefault();
                go("connect");
              }}
            >
              Open Connect
            </a>
          </span>
        </Banner>
      )}

      <section aria-label="Connection status" className="grid-2">
        <div className="card" style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className={`dot ${overview.agent.online ? "ok" : "bad"}`} aria-hidden="true" />
          <div style={{ flex: 1, minWidth: 0 }}>
            <h3>{overview.agent.online ? "Agent online" : "Agent not connected"}</h3>
            <p className="muted" style={{ fontSize: 13 }}>
              {live
                ? `Tally computer · last message ${timeAgo(live.lastSeenAt)} · v${live.version}`
                : "Install and enrol the agent on the Tally computer."}
            </p>
          </div>
          <span className={`pill ${overview.agent.online ? "ok" : "bad"}`}>
            {overview.agent.online ? "Connected" : "Offline"}
          </span>
        </div>
        <div className="card" style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className={`dot ${live?.tallyReachable ? "ok" : live ? "bad" : ""}`} aria-hidden="true" />
          <div style={{ flex: 1, minWidth: 0 }}>
            <h3>
              {live
                ? live.tallyReachable
                  ? "TallyPrime reachable"
                  : "TallyPrime not reachable"
                : "TallyPrime: unknown"}
            </h3>
            <p className="muted" style={{ fontSize: 13, overflowWrap: "anywhere" }}>
              {live
                ? live.companies.length
                  ? `Open: ${live.companies.join(", ")}`
                  : "No company open in Tally"
                : "Shown once the agent connects."}
            </p>
          </div>
          {live && (
            <span className={`pill ${live.tallyReachable ? "ok" : "bad"}`}>
              {live.tallyReachable ? "Healthy" : "Check Tally"}
            </span>
          )}
        </div>
      </section>

      <section aria-label="Today" className="grid-4">
        <div className="card stat">
          <span className="label">Requests from Claude today</span>
          <span className="value num">{overview.today.requests}</span>
          <span className="note">{overview.today.activeUsers} people</span>
        </div>
        <div className="card stat">
          <span className="label">Failed today</span>
          <span className="value num" style={{ color: overview.today.failed ? "var(--danger)" : undefined }}>
            {overview.today.failed}
          </span>
          <span className="note">Agent offline, Tally busy, name not found…</span>
        </div>
        <div className="card stat">
          <span className="label">Team</span>
          <span className="value num">{overview.members}</span>
          <span className="note">of {overview.licence?.seats ?? "–"} seats</span>
        </div>
        <div className="card stat">
          <span className="label">Licence</span>
          <span className="value" style={{ fontSize: 22, textTransform: "capitalize" }}>
            {overview.licence?.plan ?? "–"}
          </span>
          <span
            className="note"
            style={{ color: lic && lic.state !== "active" ? "var(--danger)" : undefined }}
          >
            {licenceNote}
          </span>
        </div>
      </section>

      <section className="section" aria-labelledby="recent-h">
        <div className="section-head">
          <h2 id="recent-h">Recent activity</h2>
          <a
            href="#activity"
            onClick={(e) => {
              e.preventDefault();
              go("activity");
            }}
          >
            See all
          </a>
        </div>
        <div className="list">
          {!overview.agent.online && (
            <div className="row">
              <span className="muted">
                Activity is kept by the agent on your Tally computer. It appears here once the agent is
                connected.
              </span>
            </div>
          )}
          {activity.error && (
            <div className="row">
              <span className="muted">{activity.error}</span>
            </div>
          )}
          {overview.agent.online && activity.data?.entries.length === 0 && (
            <div className="row">
              <span className="muted">
                Nothing yet. Ask Claude something about your Tally data, or try Check Tally.
              </span>
            </div>
          )}
          {activity.data?.entries.map((e) => (
            <div className="row" key={e.seq}>
              <div className="grow">
                <span className="title">{e.summary ?? opName(e.op)}</span>
                <span className="sub">
                  {e.userName ?? "System"} ·{" "}
                  {e.via === "claude" ? "via Claude" : e.via === "app" ? "in the app" : "system"} ·{" "}
                  {timeAgo(e.at)}
                </span>
              </div>
              <StatusPill status={e.status} />
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
