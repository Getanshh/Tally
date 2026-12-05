/** Minimal Apple-style sign-in pages for the Claude connector (docs/DESIGN.md). */
const esc = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const shell = (title: string, body: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · TallyBridge</title>
<style>
:root{--bg:#F5F5F7;--card:#FFFFFF;--text:#1D1D1F;--muted:#6E6E73;--line:#D2D2D7;--accent:#0071E3;--danger:#C00013}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;
background:var(--bg);color:var(--text);font:15px/1.45 -apple-system,BlinkMacSystemFont,Inter,"Segoe UI",system-ui,sans-serif}
main{width:100%;max-width:380px;background:var(--card);border-radius:16px;padding:32px 28px;box-shadow:0 1px 3px rgba(0,0,0,.06)}
.logo{width:36px;height:36px;border-radius:9px;background:var(--text);display:flex;align-items:center;justify-content:center;margin-bottom:18px}
h1{margin:0 0 6px;font-size:22px;letter-spacing:-.3px}p{margin:0 0 20px;color:var(--muted);font-size:14px}
label{display:block;font-size:13px;font-weight:500;margin:0 0 6px}
input,select{width:100%;font:inherit;font-size:16px;padding:11px 12px;border:1px solid var(--line);border-radius:10px;margin:0 0 14px;background:#fff;color:var(--text)}
input:focus,select:focus{outline:2px solid var(--accent);outline-offset:1px;border-color:transparent}
button{width:100%;font:inherit;font-weight:600;font-size:16px;padding:12px;border:0;border-radius:10px;background:var(--accent);color:#fff;cursor:pointer;min-height:44px}
.err{background:#FDECEE;color:var(--danger);border-radius:10px;padding:10px 12px;font-size:14px;margin:0 0 16px}
.fine{margin:18px 0 0;font-size:12px;color:var(--muted)}
</style></head><body><main>
<div class="logo" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><path d="M4 12h16M4 12l5-5M20 12l-5 5"/></svg></div>
${body}</main></body></html>`;

const hiddenInputs = (h: Record<string, string>): string =>
  Object.entries(h)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("");

export function loginPage(o: {
  clientName: string;
  hidden: Record<string, string>;
  error?: string;
  email?: string;
}): string {
  return shell(
    "Sign in",
    `<h1>Sign in to TallyBridge</h1>
<p>${esc(o.clientName)} wants to use TallyBridge on your behalf. It will only be able to do what your role allows.</p>
${o.error ? `<div class="err" role="alert">${esc(o.error)}</div>` : ""}
<form method="post" action="/oauth/login">${hiddenInputs(o.hidden)}
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required value="${esc(o.email ?? "")}">
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Sign in</button></form>
<p class="fine">Never type an authenticator code into Claude. Approvals happen in the TallyBridge app.</p>`,
  );
}

export function companyPage(o: {
  ticket: string;
  userName: string;
  companies: { companyId: string; companyName: string; role: string }[];
}): string {
  const roleName: Record<string, string> = {
    super_admin: "Super Admin",
    admin: "Admin",
    user: "User",
    viewer: "Viewer",
  };
  return shell(
    "Choose company",
    `<h1>Choose a company</h1><p>Hi ${esc(o.userName)}. Which company should Claude work with?</p>
<form method="post" action="/oauth/company"><input type="hidden" name="ticket" value="${esc(o.ticket)}">
<label for="company">Company</label><select id="company" name="company_id">
${o.companies.map((c) => `<option value="${esc(c.companyId)}">${esc(c.companyName)} (${esc(roleName[c.role] ?? c.role)})</option>`).join("")}
</select><button type="submit">Continue</button></form>`,
  );
}

export function errorPage(message: string): string {
  return shell("Problem", `<h1>Something went wrong</h1><div class="err" role="alert">${esc(message)}</div>`);
}

/** Account deletion without the app (Google Play asks for a web page). */
export function deleteAccountPage(o: { error?: string; done?: string; email?: string } = {}): string {
  if (o.done)
    return shell(
      "Account deleted",
      `<h1>Your account is deleted</h1><p>${esc(o.done)}</p><p class="fine">Your company's books in Tally are not touched.</p>`,
    );
  return shell(
    "Delete account",
    `<h1>Delete your TallyBridge account</h1>
<p>Your name, email and sign-ins are erased and you leave every company. Companies where you are the only person are deleted too. If anyone else is in a company you run, delete that company in the app first. You can also do this in the app: <b>Account</b> (desktop) or <b>This phone</b> (phone).</p>
${o.error ? `<div class="err" role="alert">${esc(o.error)}</div>` : ""}
<form method="post" action="/account/delete">
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required value="${esc(o.email ?? "")}">
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<label for="confirm">Type DELETE to confirm</label><input id="confirm" name="confirm" autocomplete="off" required>
<button type="submit">Delete my account</button></form>
<p class="fine">This can't be undone.</p>`,
  );
}
