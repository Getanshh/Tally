import { useEffect, useState } from "react";
import {
  api,
  ApiError,
  canSeeAll,
  roleName,
  session,
  type Membership,
  type Overview,
  type User,
} from "./api";
import { Icon } from "./icons";
import { LicenceBanner, useAsync } from "./ui";
import { Auth } from "./screens/Auth";
import { Dashboard } from "./screens/Dashboard";
import { Connect } from "./screens/Connect";
import { Activity } from "./screens/Activity";
import { Users } from "./screens/Users";
import { CheckTally } from "./screens/CheckTally";
import { Devices } from "./screens/Devices";
import { Permissions } from "./screens/Permissions";
import { Approvals, NotifyButton, useApprovalWatch } from "./screens/Approvals";
import { Import } from "./screens/Import";
import { Reports } from "./screens/Reports";
import { Account } from "./screens/Account";

type Page =
  | "dashboard"
  | "connect"
  | "check"
  | "reports"
  | "approvals"
  | "import"
  | "activity"
  | "users"
  | "permissions"
  | "devices"
  | "account";
const pages: { id: Page; label: string; icon: () => JSX.Element; adminOnly?: boolean }[] = [
  { id: "dashboard", label: "Dashboard", icon: Icon.dashboard },
  { id: "connect", label: "Connect", icon: Icon.connect },
  { id: "check", label: "Check Tally", icon: Icon.search },
  { id: "reports", label: "Reports", icon: Icon.chart },
  { id: "approvals", label: "Approvals", icon: Icon.approvals },
  { id: "import", label: "Import", icon: Icon.upload },
  { id: "activity", label: "Activity", icon: Icon.activity },
  { id: "users", label: "Users", icon: Icon.users, adminOnly: true },
  { id: "permissions", label: "Permissions", icon: Icon.lock },
  { id: "devices", label: "Devices", icon: Icon.devices },
  { id: "account", label: "Account", icon: Icon.person },
];

const pageFromHash = (): Page => {
  const h = location.hash.replace("#", "") as Page;
  return pages.some((p) => p.id === h) ? h : "dashboard";
};

export function App() {
  const [me, setMe] = useState<{ user: User; companies: Membership[] } | null>(null);
  const [booting, setBooting] = useState(true);
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [page, setPage] = useState<Page>(pageFromHash);
  const [waiting, setWaiting] = useState(0);

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (!session.get()) {
      setBooting(false);
      return;
    }
    api<{ user: User; companies: Membership[] }>("/me")
      .then((r) => {
        setMe(r);
        setCompanyId(r.companies[0]?.companyId ?? null);
      })
      .catch(() => session.set(null))
      .finally(() => setBooting(false));
  }, []);

  if (booting) return null;
  if (!me) {
    return (
      <Auth
        onDone={(r) => {
          setMe({ user: r.user, companies: r.companies });
          setCompanyId(r.companies[0]?.companyId ?? null);
        }}
      />
    );
  }
  const membership = me.companies.find((c) => c.companyId === companyId);
  const go = (p: string) => {
    location.hash = p;
  };
  const signOut = () => {
    void api("/logout", { body: {} }).catch(() => undefined);
    session.set(null);
    setMe(null);
  };

  return (
    <div className="app">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">
          <span className="brand-mark">
            <Icon.logo />
          </span>
          TallyBridge
        </div>
        {pages
          .filter((p) => !p.adminOnly || (membership && canSeeAll(membership.role)))
          .map((p) => (
            <button
              key={p.id}
              type="button"
              className="nav"
              aria-current={page === p.id ? "page" : undefined}
              onClick={() => go(p.id)}
            >
              <p.icon />
              {p.label}
              {p.id === "approvals" && waiting > 0 && (
                <span className="badge" aria-label={`${waiting} waiting for you`}>
                  {waiting}
                </span>
              )}
            </button>
          ))}
        <div style={{ padding: "8px 4px" }}>
          <NotifyButton />
        </div>
        <div className="sidebar-foot">
          {me.companies.length > 1 && (
            <select
              className="input"
              aria-label="Company"
              value={companyId ?? ""}
              onChange={(e) => setCompanyId(e.target.value)}
            >
              {me.companies.map((c) => (
                <option key={c.companyId} value={c.companyId}>
                  {c.companyName}
                </option>
              ))}
            </select>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div className="avatar" aria-hidden="true">
              {me.user.name.slice(0, 2).toUpperCase()}
            </div>
            <div style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: 1 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>{me.user.name}</span>
              <span className="muted" style={{ fontSize: 12 }}>
                {membership ? roleName[membership.role] : ""}
              </span>
            </div>
          </div>
          <button type="button" className="btn secondary small" onClick={signOut}>
            Sign out
          </button>
        </div>
      </nav>
      <main className="main">
        {membership ? (
          <CompanyPage
            key={membership.companyId}
            membership={membership}
            page={page}
            userId={me.user.id}
            userName={me.user.name}
            userEmail={me.user.email}
            go={go}
            onWaiting={setWaiting}
            onCompanies={(companies) => setMe({ ...me, companies })}
            onAccountDeleted={() => {
              session.set(null);
              setMe(null);
            }}
          />
        ) : (
          <p className="muted">You aren't part of a company yet.</p>
        )}
      </main>
    </div>
  );
}

function CompanyPage({
  membership,
  page,
  userId,
  userName,
  userEmail,
  go,
  onWaiting,
  onCompanies,
  onAccountDeleted,
}: {
  membership: Membership;
  page: Page;
  userId: string;
  userName: string;
  userEmail: string;
  go: (p: string) => void;
  onWaiting: (n: number) => void;
  onCompanies: (c: Membership[]) => void;
  onAccountDeleted: () => void;
}) {
  const cid = membership.companyId;
  const overview = useAsync(() => api<Overview>(`/companies/${cid}`), [cid, page]);
  useApprovalWatch(
    cid,
    userId,
    overview.data?.agent.agents[0]?.publicKey,
    overview.data?.agent.online ?? false,
    onWaiting,
  );
  // Keep the agent status fresh.
  useEffect(() => {
    const t = setInterval(overview.reload, 10_000);
    return () => clearInterval(t);
  }, [cid]);
  if (overview.error) return <p className="muted">{overview.error}</p>;
  if (!overview.data) return <p className="muted">Loading…</p>;
  const o = overview.data;
  return (
    <>
      <LicenceBanner licence={o.licence} />
      {pageFor()}
    </>
  );
  function pageFor() {
    switch (page) {
      case "connect":
        return <Connect companyId={cid} overview={o} refresh={overview.reload} />;
      case "check":
        return <CheckTally companyId={cid} agentOnline={o.agent.online} />;
      case "reports":
        return <Reports companyId={cid} agentOnline={o.agent.online} />;
      case "approvals":
        return (
          <Approvals companyId={cid} userId={userId} userName={userName} overview={o} onCount={onWaiting} />
        );
      case "import":
        return <Import companyId={cid} userId={userId} overview={o} />;
      case "activity":
        return <Activity companyId={cid} userId={userId} userName={userName} overview={o} />;
      case "users":
        return <Users companyId={cid} role={o.role} meId={userId} />;
      case "permissions":
        return <Permissions companyId={cid} userId={userId} overview={o} />;
      case "devices":
        return <Devices companyId={cid} userId={userId} overview={o} />;
      case "account":
        return (
          <Account
            membership={membership}
            userName={userName}
            userEmail={userEmail}
            onCompanies={onCompanies}
            onAccountDeleted={onAccountDeleted}
          />
        );
      default:
        return <Dashboard companyId={cid} overview={o} go={go} />;
    }
  }
}

export { ApiError };
