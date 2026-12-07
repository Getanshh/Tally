/**
 * Your account: who you are signed in as, deleting the company (Super Admin) and deleting your own
 * account (required by the app stores). Both need your password and typing the name to confirm.
 * Tally itself is never touched: the books stay in Tally, and the agent's history stays on the
 * Tally computer until it is uninstalled.
 */
import { useState, type FormEvent } from "react";
import { api, roleName, type Membership } from "../api";
import { Banner, PageHead } from "../ui";

function DangerForm({
  title,
  explain,
  confirmWord,
  button,
  onSubmit,
}: {
  title: string;
  explain: string;
  confirmWord: string;
  button: string;
  onSubmit: (password: string) => Promise<void>;
}) {
  const [password, setPassword] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = title.replace(/\W+/g, "-").toLowerCase();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit(password);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit} aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`}>{title}</h3>
      <p className="muted" style={{ fontSize: 13 }}>
        {explain}
      </p>
      {error && <Banner kind="bad">{error}</Banner>}
      <div className="form-row">
        <div className="field">
          <label htmlFor={`${id}-confirm`} className="muted">
            Type <b>{confirmWord}</b> to confirm
          </label>
          <input
            id={`${id}-confirm`}
            className="input"
            value={typed}
            autoComplete="off"
            onChange={(e) => setTyped(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-pw`} className="muted">
            Your password
          </label>
          <input
            id={`${id}-pw`}
            type="password"
            className="input"
            value={password}
            autoComplete="current-password"
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
      </div>
      <div style={{ marginTop: 12 }}>
        <button
          type="submit"
          className="btn danger"
          disabled={busy || !password || typed.trim() !== confirmWord}
        >
          {busy ? "Deleting…" : button}
        </button>
      </div>
    </form>
  );
}

export function Account({
  membership,
  userName,
  userEmail,
  onCompanies,
  onAccountDeleted,
}: {
  membership: Membership;
  userName: string;
  userEmail: string;
  onCompanies: (c: Membership[]) => void;
  onAccountDeleted: () => void;
}) {
  const superAdmin = membership.role === "super_admin";
  return (
    <>
      <PageHead title="Account" subtitle={`${userName} · ${userEmail}`} />
      <section className="card">
        <h3>{membership.companyName}</h3>
        <p className="muted" style={{ fontSize: 13 }}>
          You are {roleName[membership.role]} here.
        </p>
      </section>
      {superAdmin && (
        <DangerForm
          title="Delete this company from TallyBridge"
          explain="Everyone loses access, Claude's connection and the agent stop working, paired phones are forgotten and this company's sign-in records are erased. Your Tally books are not touched. The agent's history stays on the Tally computer until you uninstall it."
          confirmWord={membership.companyName}
          button="Delete company"
          onSubmit={async (password) => {
            const r = await api<{ companies: Membership[] }>(`/companies/${membership.companyId}`, {
              method: "DELETE",
              body: { password },
            });
            onCompanies(r.companies);
          }}
        />
      )}
      <DangerForm
        title="Delete my account"
        explain={
          superAdmin
            ? "Your name, email and sign-ins are erased. Companies where you are the only person are deleted too. If anyone else is in a company you run, delete that company first."
            : "Your name, email and sign-ins are erased and you leave every company. Entries you made stay in Tally and in the agent's history."
        }
        confirmWord="DELETE"
        button="Delete my account"
        onSubmit={async (password) => {
          await api("/me", { method: "DELETE", body: { password } });
          onAccountDeleted();
        }}
      />
    </>
  );
}
