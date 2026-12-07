import { useState, type FormEvent } from "react";
import { api, session, type Membership, type User } from "../api";
import { Icon } from "../icons";
import { Banner } from "../ui";

interface AuthResult {
  token: string;
  user: User;
  companies: Membership[];
}

export function Auth({ onDone }: { onDone: (r: AuthResult) => void }) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [form, setForm] = useState({ companyName: "", name: "", email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r =
        mode === "signin"
          ? await api<AuthResult>("/login", { body: { email: form.email, password: form.password } })
          : await api<AuthResult>("/signup", { body: form });
      session.set(r.token);
      onDone(r);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <form className="auth-card" onSubmit={submit}>
        <div className="brand-mark" style={{ width: 36, height: 36, borderRadius: 9 }}>
          <Icon.logo />
        </div>
        <div>
          <h1>{mode === "signin" ? "Sign in to TallyBridge" : "Create your company"}</h1>
          <p className="muted" style={{ marginTop: 6 }}>
            {mode === "signin"
              ? "Use the email your Super Admin added."
              : "You'll be its Super Admin. A 30-day trial starts today."}
          </p>
        </div>
        <div className="segmented" role="group" aria-label="Sign in or create a company">
          <button type="button" aria-pressed={mode === "signin"} onClick={() => setMode("signin")}>
            Sign in
          </button>
          <button type="button" aria-pressed={mode === "signup"} onClick={() => setMode("signup")}>
            Create company
          </button>
        </div>
        {error && <Banner kind="bad">{error}</Banner>}
        {mode === "signup" && (
          <>
            <div className="field">
              <label htmlFor="companyName">Company name</label>
              <input
                id="companyName"
                className="input"
                required
                value={form.companyName}
                onChange={set("companyName")}
              />
            </div>
            <div className="field">
              <label htmlFor="name">Your name</label>
              <input
                id="name"
                className="input"
                required
                autoComplete="name"
                value={form.name}
                onChange={set("name")}
              />
            </div>
          </>
        )}
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            className="input"
            type="email"
            required
            autoComplete="username"
            value={form.email}
            onChange={set("email")}
          />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            className="input"
            type="password"
            required
            minLength={mode === "signup" ? 10 : 1}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            value={form.password}
            onChange={set("password")}
          />
          {mode === "signup" && (
            <span className="muted" style={{ fontSize: 12 }}>
              At least 10 characters.
            </span>
          )}
        </div>
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "Please wait…" : mode === "signin" ? "Sign in" : "Create company"}
        </button>
      </form>
    </div>
  );
}
