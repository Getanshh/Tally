/**
 * TallyBridge's own operator portal: licences of every company (plan, seats, expiry, suspension)
 * and agent health. Off unless OPERATOR_TOKEN_SHA256 is set. Operators see account facts only;
 * the cloud holds no Tally data (D26). Every change is written to that company's audit log.
 */
import { timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { RateLimiter, sha256 } from "./security";
import { PLANS, StoreError, type Store } from "./store";

const LicenceChangeSchema = z
  .strictObject({
    plan: z.enum(PLANS).optional(),
    seats: z.number().int().min(1).max(500).optional(),
    expiresAt: z.iso.date().optional(),
    status: z.enum(["active", "suspended"]).optional(),
  })
  .refine((c) => Object.keys(c).length > 0, "Nothing to change.");

const sameHash = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function createOperatorApi(store: Store, tokenSha256: string | null) {
  const r = express.Router();
  const limiter = new RateLimiter(20, 60_000);
  r.use(express.json({ limit: "16kb" }));
  r.use((req: Request, res: Response, next: NextFunction) => {
    if (!tokenSha256) {
      res.status(404).json({ error: "Not found." });
      return;
    }
    if (!limiter.allow(`op|${req.ip}`)) {
      res.status(429).json({ error: "Too many requests." });
      return;
    }
    const token = /^Bearer (.{32,200})$/.exec(req.headers.authorization ?? "")?.[1];
    if (!token || !sameHash(sha256(token), tokenSha256.toLowerCase())) {
      res.status(401).json({ error: "Operator token required." });
      return;
    }
    next();
  });
  const operatorName = (req: Request) => {
    const n = String(req.headers["x-operator-name"] ?? "").trim();
    return /^[A-Za-z0-9 ._-]{1,40}$/.test(n) ? n : "operator";
  };

  r.get("/companies", (_req, res, next) => {
    store
      .operatorCompanies()
      .then((companies) => res.json({ companies }))
      .catch(next);
  });

  r.patch("/companies/:companyId/licence", (req, res, next) => {
    const parsed = LicenceChangeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join("; ") });
      return;
    }
    const c = parsed.data;
    store
      .setLicence(String(req.params.companyId), operatorName(req), {
        ...(c.plan ? { plan: c.plan } : {}),
        ...(c.seats !== undefined ? { seats: c.seats } : {}),
        ...(c.expiresAt ? { expiresAt: `${c.expiresAt}T23:59:59.000Z` } : {}),
        ...(c.status ? { status: c.status } : {}),
      })
      .then(() => res.json({ ok: true }))
      .catch((err: unknown) => {
        if (err instanceof StoreError) res.status(err.status).json({ error: err.message });
        else next(err);
      });
  });
  return r;
}

/** The operator page: a token field (kept only in this tab) and the companies table. */
export const OPERATOR_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>TallyBridge operator</title>
<meta name="robots" content="noindex">
<style>
:root{--bg:#F5F5F7;--card:#fff;--text:#1D1D1F;--muted:#6E6E73;--line:#D2D2D7;--accent:#0071E3;--bad:#C00013;--warn:#9A5200;--ok:#1B7A34}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 -apple-system,BlinkMacSystemFont,Inter,"Segoe UI",system-ui,sans-serif;padding:24px 16px}
main{max-width:1200px;margin:0 auto}h1{font-size:24px;margin:0 0 4px}p{color:var(--muted);margin:0 0 16px}
.card{background:var(--card);border-radius:14px;padding:16px;margin:0 0 16px;overflow-x:auto}
input,select,button{font:inherit;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--text)}
button{background:var(--accent);color:#fff;border:0;font-weight:600;cursor:pointer}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:8px;border-bottom:1px solid #EDEDF0;vertical-align:top;white-space:nowrap}
th{color:var(--muted);font-weight:500}.active{color:var(--ok)}.grace{color:var(--warn)}.expired,.suspended{color:var(--bad)}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}#msg{min-height:20px}
</style></head><body><main>
<h1>TallyBridge operator</h1><p>Licences and agent health. No Tally data is held in the cloud.</p>
<div class="card row"><label for="tok">Operator token</label><input id="tok" type="password" autocomplete="off" size="40">
<label for="who">Your name</label><input id="who" size="16"><button id="load" type="button">Load</button><span id="msg" role="status"></span></div>
<div class="card"><table><thead><tr><th>Company</th><th>Super Admin</th><th>Plan</th><th>Licence</th><th>Seats</th><th>Expires</th><th>Agent</th><th>Change</th></tr></thead><tbody id="rows"></tbody></table></div>
</main><script>
const $=(id)=>document.getElementById(id);
const esc=(s)=>String(s??"").replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
try{$("tok").value=sessionStorage.getItem("tbop")||"";$("who").value=sessionStorage.getItem("tbopn")||""}catch(e){}
const call=async(path,opts={})=>{const r=await fetch("/operator/api"+path,{...opts,headers:{"content-type":"application/json",authorization:"Bearer "+$("tok").value,"x-operator-name":$("who").value}});const b=await r.json().catch(()=>({}));if(!r.ok)throw new Error(b.error||r.statusText);return b};
async function load(){try{sessionStorage.setItem("tbop",$("tok").value);sessionStorage.setItem("tbopn",$("who").value)}catch(e){}
$("msg").textContent="Loading…";try{const {companies}=await call("/companies");$("rows").innerHTML=companies.map((c)=>{const l=c.licence||{};return "<tr><td>"+esc(c.name)+"<br><small>"+esc(c.companyId)+"</small></td><td>"+esc(c.ownerEmail)+"</td><td>"+esc(l.plan)+"</td><td class='"+esc(l.state)+"'>"+esc(l.state)+(l.state==="active"?" ("+esc(l.daysLeft)+" d left)":l.state==="grace"?" (expired "+esc(-l.daysLeft)+" d ago)":"")+"</td><td>"+esc(c.members)+" / "+esc(l.seats)+"</td><td>"+esc((l.expires_at||"").slice(0,10))+"</td><td>"+(c.agents?esc(c.agentVersion||"?")+"<br><small>"+esc((c.agentLastSeen||"never").slice(0,16).replace("T"," "))+"</small>":"none")+"</td><td class='row'>"+
"<select aria-label='Plan' data-k='plan' data-c='"+esc(c.companyId)+"'><option value=''>plan</option><option>trial</option><option>standard</option><option>pro</option></select>"+
"<input aria-label='Seats' data-k='seats' data-c='"+esc(c.companyId)+"' type='number' min='1' max='500' placeholder='seats' style='width:80px'>"+
"<input aria-label='Expires' data-k='expiresAt' data-c='"+esc(c.companyId)+"' type='date'>"+
"<select aria-label='Status' data-k='status' data-c='"+esc(c.companyId)+"'><option value=''>status</option><option>active</option><option>suspended</option></select>"+
"<button type='button' data-save='"+esc(c.companyId)+"'>Save</button></td></tr>"}).join("");$("msg").textContent=companies.length+" companies"}catch(e){$("msg").textContent=e.message}}
$("load").onclick=load;
$("rows").onclick=async(e)=>{const id=e.target.dataset&&e.target.dataset.save;if(!id)return;const body={};
document.querySelectorAll("[data-c='"+id+"']").forEach((el)=>{if(el.value)body[el.dataset.k]=el.dataset.k==="seats"?Number(el.value):el.value});
if(!Object.keys(body).length){$("msg").textContent="Nothing to change.";return}
if(!confirm("Change the licence of this company: "+JSON.stringify(body)+"?"))return;
try{await call("/companies/"+encodeURIComponent(id)+"/licence",{method:"PATCH",body:JSON.stringify(body)});$("msg").textContent="Saved.";load()}catch(err){$("msg").textContent=err.message}};
</script></body></html>`;
