import { useEffect, useState, type FormEvent } from "react";
import {
  levelAllowed,
  type AuthLevel,
  type OperationKey,
  type OperationRule,
  type PolicyDraft,
} from "@tally-bridge/protocol";
import { api, canSeeAll, type Member, type Overview } from "../api";
import { agentRoleName, type PolicyView, type WhoAmI } from "../secure";
import { Banner, PageHead, useAsync } from "../ui";
import { CodeField, useDevice } from "./Devices";

const OP_LABELS: Record<OperationKey, string> = {
  "create:receipt": "Receipts",
  "create:payment": "Payments",
  "create:contra": "Contra (cash and bank transfers)",
  "create:journal": "Journals",
  "create:sales": "Sales invoices",
  "create:creditNote": "Credit notes",
  "create:salesOrder": "Sales orders",
  "create:purchaseOrder": "Purchase orders",
  "create:purchase": "Purchase invoices (against a PO)",
  "create:debitNote": "Debit notes",
  "create:party": "New parties",
  "alter:voucher": "Change a voucher (always approval)",
  "cancel:voucher": "Cancel a voucher (always approval)",
  "delete:voucher": "Delete a voucher (Super Admin approval only)",
  "alter:ledger": "Change a ledger (always approval)",
};

/** Levels offered for an operation: the fixed floors (rule 4) and no Confirm for new parties. */
const levelsFor = (k: OperationKey) =>
  LEVELS.filter((l) => levelAllowed(k, l.id) && !(k === "create:party" && l.id === "confirm"));

const LEVELS: { id: AuthLevel; label: string }[] = [
  { id: "direct", label: "Direct (after a preview)" },
  { id: "confirm", label: "Confirm with own code" },
  { id: "approval", label: "Admin approval" },
  { id: "off", label: "Off" },
];

const RANK: Record<AuthLevel, number> = { direct: 0, confirm: 1, approval: 2, off: 3 };
/** Same rule as the agent's: a personal rule must be at least as strict as the company rule. */
function atLeastAsStrict(rule: OperationRule, base: OperationRule): boolean {
  if (RANK[rule.level] !== RANK[base.level]) return RANK[rule.level] > RANK[base.level];
  if (rule.level !== "direct" || base.directCapPaise === null) return true;
  return rule.directCapPaise !== null && rule.directCapPaise <= base.directCapPaise;
}

/** "25,000" or "1,00,000.50" → paise, with no floating point; "" → null (no cap). */
function rupeesToPaise(s: string): number | null | "bad" {
  const t = s.replace(/[₹,\s]/g, "");
  if (!t) return null;
  const m = /^(\d{1,11})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return "bad";
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}
const paiseToRupees = (p: number | null): string =>
  p === null
    ? ""
    : (p / 100).toLocaleString("en-IN", { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });

export function Permissions({
  companyId,
  userId,
  overview,
}: {
  companyId: string;
  userId: string;
  overview: Overview;
}) {
  const h = useDevice(companyId, userId, overview);
  const [tick, setTick] = useState(0);
  const view = useAsync(
    () =>
      h.device
        ? Promise.all([h.call<PolicyView>({ call: "policy.get" }), h.call<WhoAmI>({ call: "whoami" })])
        : Promise.resolve(null),
    [h.device?.deviceId, tick],
  );
  const members = useAsync(
    () =>
      canSeeAll(overview.role)
        ? api<{ members: Member[] }>(`/companies/${companyId}/members`).then((r) => r.members)
        : Promise.resolve([] as Member[]),
    [companyId],
  );
  const voucherTypes = useVoucherTypes(companyId, overview.agent.online);
  const [saved, setSaved] = useState<number | null>(null);

  return (
    <>
      <PageHead
        title="Permissions"
        subtitle="What may be entered in Tally through Claude, and by whom. Kept and enforced by the agent on your Tally computer; only the Super Admin can change it, with their authenticator code."
      />
      {h.loading || view.loading ? (
        <p className="muted">Loading…</p>
      ) : !h.device ? (
        <Banner kind="info">
          Permissions are read from the agent over this device's sealed connection. Pair this device first, in
          Devices.
        </Banner>
      ) : view.error ? (
        <Banner kind="bad">{view.error}</Banner>
      ) : view.data ? (
        <>
          {saved === view.data[0].policy.version && (
            <Banner kind="info">Saved. The agent enforces version {saved} from now on.</Banner>
          )}
          <Editor
            key={view.data[0].policy.version}
            view={view.data[0]}
            me={view.data[1]}
            members={members.data ?? []}
            save={async (draft, baseVersion, code) => {
              await h.call({ call: "policy.apply", baseVersion, policy: draft, code });
              setSaved(baseVersion + 1);
              setTick((t) => t + 1);
            }}
            voucherTypeSuggestions={voucherTypes}
          />
        </>
      ) : null}
    </>
  );
}

function useVoucherTypes(companyId: string, online: boolean): string[] {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    if (!online) return;
    api<{ voucherTypes?: { name: string; active?: boolean }[] } | { name: string }[]>(
      `/companies/${companyId}/tally/read`,
      { body: { query: "voucherTypes" } },
    )
      .then((r) => {
        const list = Array.isArray(r) ? r : (r.voucherTypes ?? []);
        setNames(list.map((v) => v.name));
      })
      .catch(() => setNames([]));
  }, [companyId, online]);
  return names;
}

function Editor({
  view,
  me,
  members,
  save,
  voucherTypeSuggestions,
}: {
  view: PolicyView;
  me: WhoAmI;
  members: Member[];
  save: (draft: PolicyDraft, baseVersion: number, code: string) => Promise<void>;
  voucherTypeSuggestions: string[];
}) {
  const p = view.policy;
  const editable = me.role === "superAdmin";
  const [ops, setOps] = useState(p.operations);
  const [caps, setCaps] = useState<Record<string, string>>(() =>
    Object.fromEntries(view.operationKeys.map((k) => [k, paiseToRupees(p.operations[k].directCapPaise)])),
  );
  const [types, setTypes] = useState<string[]>(p.allowedVoucherTypes);
  const [newType, setNewType] = useState("");
  const [admins, setAdmins] = useState<string[]>(p.admins);
  const [users, setUsers] = useState(p.users);
  const [threshold, setThreshold] = useState(paiseToRupees(p.secondApprovalThresholdPaise));
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState<{ kind: "bad" | "info"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const nameOf = (id: string | null) =>
    id ? (members.find((m) => m.userId === id)?.name ?? id) : "nobody yet";

  // Personal rules
  const [pu, setPu] = useState("");
  const [pk, setPk] = useState<OperationKey>("create:sales");
  const [pl, setPl] = useState<AuthLevel>("direct");
  const [pc, setPc] = useState("");

  function build(): PolicyDraft | string {
    const operations = { ...ops };
    for (const k of view.operationKeys) {
      const cap = rupeesToPaise(caps[k] ?? "");
      if (cap === "bad") return `${OP_LABELS[k]}: the limit "${caps[k]}" isn't an amount in rupees.`;
      operations[k] = {
        level: operations[k].level,
        directCapPaise: operations[k].level === "direct" ? cap : null,
      };
    }
    // Personal rules that are no longer stricter than the company rule have no effect: drop them.
    const cleaned: PolicyDraft["users"] = {};
    for (const [u, rules] of Object.entries(users)) {
      const kept = Object.fromEntries(
        Object.entries(rules).filter(([k, r]) => r && atLeastAsStrict(r, operations[k as OperationKey])),
      );
      if (Object.keys(kept).length) cleaned[u] = kept;
    }
    const second = rupeesToPaise(threshold);
    if (second === "bad") return `The second-approver amount "${threshold}" isn't an amount in rupees.`;
    return {
      superAdmin: p.superAdmin,
      admins,
      allowedVoucherTypes: types,
      operations,
      users: cleaned,
      secondApprovalThresholdPaise: second,
    };
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    const draft = build();
    if (typeof draft === "string") {
      setMsg({ kind: "bad", text: draft });
      return;
    }
    setBusy(true);
    try {
      await save(draft, p.version, code);
    } catch (err) {
      setMsg({ kind: "bad", text: err instanceof Error ? err.message : String(err) });
      setBusy(false);
    }
  }

  function addPersonal() {
    const cap = rupeesToPaise(pc);
    if (!pu || cap === "bad") return;
    const rule: OperationRule = { level: pl, directCapPaise: pl === "direct" ? cap : null };
    setUsers({ ...users, [pu]: { ...(users[pu] ?? {}), [pk]: rule } });
    setPc("");
  }
  function removePersonal(u: string, k: string) {
    const rest = Object.fromEntries(Object.entries(users[u] ?? {}).filter(([kk]) => kk !== k));
    const next = { ...users };
    if (Object.keys(rest).length) next[u] = rest;
    else delete next[u];
    setUsers(next);
  }
  const personal = Object.entries(users).flatMap(([u, rules]) =>
    Object.entries(rules)
      .filter(([, r]) => r)
      .map(([k, r]) => ({ u, k: k as OperationKey, r: r! })),
  );
  const describe = (r: OperationRule) =>
    r.level === "direct"
      ? r.directCapPaise === null
        ? "Direct, no limit"
        : `Direct up to ₹${paiseToRupees(r.directCapPaise)}`
      : (LEVELS.find((l) => l.id === r.level)?.label ?? r.level);

  return (
    <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <Banner kind={view.local.writeEnabled ? "info" : "warn"}>
        {view.local.writeEnabled ? (
          <>
            Settings on the Tally computer allow entries in{" "}
            <strong>{view.local.writeAllowedCompanies.join(", ") || "no company"}</strong>
            {view.local.testCompaniesOnly ? " (TEST companies only)" : ""}. These can only be changed there,
            and nothing here can go beyond them.
          </>
        ) : (
          <>
            Writing to Tally is switched off on the Tally computer (TALLY_WRITE_ENABLED). The rules below
            apply once it's switched on there.
          </>
        )}
      </Banner>
      {!editable && (
        <Banner kind="info">
          You're {agentRoleName[me.role]} on this agent: you can see the permissions; only the Super Admin (
          {nameOf(p.superAdmin)}) can change them.
        </Banner>
      )}
      {msg && <Banner kind={msg.kind}>{msg.text}</Banner>}

      <section className="list" aria-label="Entries">
        <div className="scroll-x">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Entry</th>
                <th scope="col">Level</th>
                <th scope="col">Limit without approval (₹)</th>
              </tr>
            </thead>
            <tbody>
              {view.operationKeys.map((k) => (
                <tr key={k}>
                  <td>{OP_LABELS[k]}</td>
                  <td>
                    <select
                      aria-label={`Level for ${OP_LABELS[k]}`}
                      className="input"
                      style={{ minHeight: 32, padding: "4px 8px" }}
                      disabled={!editable}
                      value={ops[k].level}
                      onChange={(e) =>
                        setOps({ ...ops, [k]: { ...ops[k], level: e.target.value as AuthLevel } })
                      }
                    >
                      {levelsFor(k).map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    {ops[k].level === "direct" && k !== "create:party" ? (
                      <input
                        aria-label={`Limit for ${OP_LABELS[k]}`}
                        className="input num"
                        style={{ minHeight: 32, padding: "4px 8px", maxWidth: 160 }}
                        inputMode="decimal"
                        placeholder="No limit"
                        disabled={!editable}
                        value={caps[k] ?? ""}
                        onChange={(e) => setCaps({ ...caps, [k]: e.target.value })}
                      />
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <p className="muted" style={{ fontSize: 12, marginTop: -8 }}>
        Confirm: the person who asked confirms in the Approval Centre with their own code. Approval: an Admin
        or the Super Admin approves with their code; nobody approves their own request. Changing, cancelling
        and deleting what is already in Tally can never be set below Approval.
      </p>
      <div className="field" style={{ maxWidth: 360 }}>
        <label htmlFor="second-approver">Two approvers above (₹)</label>
        <input
          id="second-approver"
          className="input num"
          inputMode="decimal"
          placeholder="Never"
          disabled={!editable}
          value={threshold}
          onChange={(e) => setThreshold(e.target.value)}
        />
      </div>

      <section
        className="card"
        aria-labelledby="vt-h"
        style={{ display: "flex", flexDirection: "column", gap: 12 }}
      >
        <h2 id="vt-h">Voucher types entries may be made in</h2>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {types.length === 0 && <span className="muted">None yet: no vouchers can be entered.</span>}
          {types.map((t) => (
            <span key={t} className="pill" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
              {t}
              {editable && (
                <button
                  type="button"
                  aria-label={`Remove ${t}`}
                  className="btn secondary small"
                  style={{ minHeight: 20, padding: "0 6px" }}
                  onClick={() => setTypes(types.filter((x) => x !== t))}
                >
                  ×
                </button>
              )}
            </span>
          ))}
        </div>
        {editable && (
          <div className="form-row">
            <div className="field">
              <label htmlFor="vt-new">Add a voucher type (exact name in Tally)</label>
              <input
                id="vt-new"
                className="input"
                list="vt-list"
                value={newType}
                onChange={(e) => setNewType(e.target.value)}
              />
              <datalist id="vt-list">
                {voucherTypeSuggestions
                  .filter((s) => !types.includes(s))
                  .map((s) => (
                    <option key={s} value={s} />
                  ))}
              </datalist>
            </div>
            <button
              type="button"
              className="btn secondary"
              disabled={!newType.trim()}
              onClick={() => {
                const t = newType.trim();
                if (t && !types.some((x) => x.toLowerCase() === t.toLowerCase())) setTypes([...types, t]);
                setNewType("");
              }}
            >
              Add
            </button>
          </div>
        )}
      </section>

      <section
        className="card"
        aria-labelledby="ad-h"
        style={{ display: "flex", flexDirection: "column", gap: 12 }}
      >
        <h2 id="ad-h">People</h2>
        <p className="muted">
          Super Admin: <strong>{nameOf(p.superAdmin)}</strong>. Admins approve requests in the Approval
          Centre.
        </p>
        {members
          .filter((m) => m.userId !== p.superAdmin && m.status === "active")
          .map((m) => (
            <label key={m.userId} style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                type="checkbox"
                disabled={!editable}
                checked={admins.includes(m.userId)}
                onChange={(e) =>
                  setAdmins(e.target.checked ? [...admins, m.userId] : admins.filter((a) => a !== m.userId))
                }
              />
              {m.name} <span className="muted">is an Admin</span>
            </label>
          ))}
        {members.length === 0 && (
          <p className="muted" style={{ fontSize: 13 }}>
            {admins.length ? `Admins: ${admins.join(", ")}` : "No Admins yet."}
          </p>
        )}
      </section>

      <section
        className="card"
        aria-labelledby="pr-h"
        style={{ display: "flex", flexDirection: "column", gap: 12 }}
      >
        <h2 id="pr-h">Personal limits</h2>
        <p className="muted">
          Stricter rules for one person. They can never be looser than the company rule above.
        </p>
        {personal.length === 0 && <span className="muted">None.</span>}
        {personal.map(({ u, k, r }) => (
          <div key={`${u}${k}`} className="row" style={{ padding: 0 }}>
            <div className="grow">
              <span className="title">
                {nameOf(u)} · {OP_LABELS[k]}
              </span>
              <span className="sub">
                {describe(r)}
                {!atLeastAsStrict(r, ops[k])
                  ? " — no longer stricter than the company rule; dropped when saved"
                  : ""}
              </span>
            </div>
            {editable && (
              <button type="button" className="btn secondary small" onClick={() => removePersonal(u, k)}>
                Remove
              </button>
            )}
          </div>
        ))}
        {editable && (
          <div className="form-row">
            <div className="field">
              <label htmlFor="pr-u">Person</label>
              <select id="pr-u" className="input" value={pu} onChange={(e) => setPu(e.target.value)}>
                <option value="">Choose…</option>
                {members
                  .filter((m) => m.status === "active")
                  .map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="pr-k">Entry</label>
              <select
                id="pr-k"
                className="input"
                value={pk}
                onChange={(e) => setPk(e.target.value as OperationKey)}
              >
                {view.operationKeys.map((k) => (
                  <option key={k} value={k}>
                    {OP_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="pr-l">Level</label>
              <select
                id="pr-l"
                className="input"
                value={pl}
                onChange={(e) => setPl(e.target.value as AuthLevel)}
              >
                {levelsFor(pk).map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>
            {pl === "direct" && (
              <div className="field">
                <label htmlFor="pr-c">Limit (₹)</label>
                <input
                  id="pr-c"
                  className="input num"
                  inputMode="decimal"
                  placeholder="No limit"
                  value={pc}
                  onChange={(e) => setPc(e.target.value)}
                />
              </div>
            )}
            <button type="button" className="btn secondary" disabled={!pu} onClick={addPersonal}>
              Add
            </button>
          </div>
        )}
      </section>

      {editable && (
        <section
          className="card"
          style={{ display: "flex", gap: 14, alignItems: "flex-end", flexWrap: "wrap" }}
        >
          {me.authenticator.enrolled ? (
            <>
              <CodeField id="pol-code" value={code} onChange={setCode} />
              <button className="btn" type="submit" disabled={busy || code.length !== 6}>
                {busy ? "Saving…" : "Save permissions"}
              </button>
              <span className="muted" style={{ fontSize: 12 }}>
                Version {p.version}, last changed by{" "}
                {p.updatedBy === "local" ? "the Tally computer" : nameOf(p.updatedBy)}.
              </span>
            </>
          ) : (
            <Banner kind="info">Set up your authenticator in Devices to save changes.</Banner>
          )}
        </section>
      )}
    </form>
  );
}
