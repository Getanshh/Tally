import { useState, type FormEvent } from "react";
import { api, canManage, roleName, type Member, type Role } from "../api";
import { Banner, PageHead, useAsync } from "../ui";

export function Users({ companyId, role, meId }: { companyId: string; role: Role; meId: string }) {
  const manage = canManage(role);
  const list = useAsync(() => api<{ members: Member[] }>(`/companies/${companyId}/members`), [companyId]);
  const [form, setForm] = useState({ name: "", email: "", role: "user" as Role, password: "" });
  const [msg, setMsg] = useState<{ kind: "bad" | "info"; text: string } | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    try {
      await api(`/companies/${companyId}/members`, {
        body: { ...form, password: form.password || undefined },
      });
      setMsg({ kind: "info", text: `${form.name} can now sign in with ${form.email}.` });
      setForm({ name: "", email: "", role: "user", password: "" });
      list.reload();
    } catch (err) {
      setMsg({ kind: "bad", text: err instanceof Error ? err.message : String(err) });
    }
  }
  async function change(userId: string, body: { role?: Role; status?: string }) {
    setMsg(null);
    try {
      await api(`/companies/${companyId}/members/${userId}`, { method: "PATCH", body });
      list.reload();
    } catch (err) {
      setMsg({ kind: "bad", text: err instanceof Error ? err.message : String(err) });
    }
  }

  return (
    <>
      <PageHead
        title="Users"
        subtitle="Everyone signs in with their own email, so every request can be traced to a person."
      />
      {msg && <Banner kind={msg.kind}>{msg.text}</Banner>}
      {manage && (
        <form className="card" onSubmit={add} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <h2>Add a person</h2>
          <div className="form-row">
            <div className="field">
              <label htmlFor="n">Name</label>
              <input
                id="n"
                className="input"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="e">Email</label>
              <input
                id="e"
                className="input"
                type="email"
                required
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </div>
          </div>
          <div className="form-row">
            <div className="field">
              <label htmlFor="r">Role</label>
              <select
                id="r"
                className="input"
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value as Role })}
              >
                <option value="admin">Admin: approves sensitive requests</option>
                <option value="user">User: works through Claude</option>
                <option value="viewer">Viewer: questions only</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="p">Temporary password</label>
              <input
                id="p"
                className="input"
                type="text"
                minLength={10}
                placeholder="Only for people new to TallyBridge"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
              />
            </div>
            <button className="btn" type="submit">
              Add
            </button>
          </div>
        </form>
      )}
      <div className="list">
        {list.error && (
          <div className="row">
            <span className="muted">{list.error}</span>
          </div>
        )}
        {list.data?.members.map((m) => (
          <div className="row" key={m.userId}>
            <div className="avatar" aria-hidden="true">
              {m.name.slice(0, 2).toUpperCase()}
            </div>
            <div className="grow">
              <span className="title">
                {m.name}
                {m.userId === meId ? " (you)" : ""}
              </span>
              <span className="sub">{m.email}</span>
            </div>
            {m.status !== "active" && <span className="pill bad">Disabled</span>}
            {manage && m.role !== "super_admin" && m.userId !== meId ? (
              <>
                <label
                  className="muted"
                  htmlFor={`role-${m.userId}`}
                  style={{ position: "absolute", left: -9999 }}
                >
                  Role for {m.name}
                </label>
                <select
                  id={`role-${m.userId}`}
                  className="input"
                  style={{ minHeight: 32, padding: "4px 8px" }}
                  value={m.role}
                  onChange={(e) => void change(m.userId, { role: e.target.value as Role })}
                >
                  <option value="admin">Admin</option>
                  <option value="user">User</option>
                  <option value="viewer">Viewer</option>
                </select>
                <button
                  className="btn secondary small"
                  type="button"
                  onClick={() =>
                    void change(m.userId, { status: m.status === "active" ? "disabled" : "active" })
                  }
                >
                  {m.status === "active" ? "Disable" : "Enable"}
                </button>
              </>
            ) : (
              <span className="pill">{roleName[m.role]}</span>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
