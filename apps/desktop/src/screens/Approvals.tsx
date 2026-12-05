/**
 * Approval Centre (Phase 3). Everything here goes over this device's sealed channel to the agent:
 * the list of requests, approving with an authenticator code, rejecting and withdrawing. The cloud
 * relays it but can't read it (D26), and codes never pass through Claude (rule 12).
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, canSeeAll, timeAgo, type Member, type Overview } from "../api";
import { SecureError, loadDevice, secureCall } from "../secure";
import { Banner, PageHead, useAsync } from "../ui";
import { CodeField, useDevice, type DeviceHandle } from "./Devices";

export interface ApprovalRequest {
  previewId: string;
  requestHash: string;
  requestedBy: string;
  requestedAt: string;
  reason: string;
  canDecide: boolean;
  entryStatus: string;
  result: Record<string, unknown> | null;
  preview: Record<string, unknown>;
  sentence: string;
  level: "confirm" | "approval";
  state: "pending" | "approved" | "rejected" | "expired";
  needed: number;
  approved: number;
  superAdminOnly: boolean;
  expiresAt: string;
  decisions: { userId: string; at: string; decision: "approve" | "reject"; reason?: string }[];
}

type Filter = "toDecide" | "mine" | "recent";

const listRequests = (h: DeviceHandle, filter: Filter) =>
  h
    .call<{ requests: ApprovalRequest[]; role: string }>({ call: "approvals.list", filter, limit: 50 })
    .then((r) => r.requests);

/** Names for user IDs (Admins see all members; others just themselves). */
export function useNames(companyId: string, overview: Overview, meId: string, meName: string) {
  const members = useAsync(
    () =>
      canSeeAll(overview.role)
        ? api<{ members: Member[] }>(`/companies/${companyId}/members`).then((r) => r.members)
        : Promise.resolve([] as Member[]),
    [companyId],
  );
  return (id: string | null): string => {
    if (!id) return "System";
    if (id === meId) return `${meName} (you)`;
    return members.data?.find((m) => m.userId === id)?.name ?? id;
  };
}

export function Approvals({
  companyId,
  userId,
  userName,
  overview,
  onCount,
}: {
  companyId: string;
  userId: string;
  userName: string;
  overview: Overview;
  onCount: (n: number) => void;
}) {
  const h = useDevice(companyId, userId, overview);
  const [filter, setFilter] = useState<Filter>("toDecide");
  const [tick, setTick] = useState(0);
  const list = useAsync(
    () => (h.device ? listRequests(h, filter) : Promise.resolve([] as ApprovalRequest[])),
    [h.device?.deviceId, filter, tick],
  );
  const name = useNames(companyId, overview, userId, userName);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 20_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (filter === "toDecide" && list.data) onCount(list.data.length);
  }, [list.data, filter]);
  const [done, setDone] = useState<string | null>(null);

  return (
    <>
      <PageHead
        title="Approvals"
        subtitle="Entries and changes waiting for a sign-off. Nothing is in Tally until they are approved here with an authenticator code; the agent on your Tally computer checks every code."
      >
        <div className="segmented" role="group" aria-label="Which requests">
          {(
            [
              ["toDecide", "To decide"],
              ["mine", "My requests"],
              ["recent", "Recent"],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {label}
            </button>
          ))}
        </div>
      </PageHead>
      {done && <Banner kind="info">{done}</Banner>}
      {h.loading ? (
        <p className="muted">Loading…</p>
      ) : !h.device ? (
        <Banner kind="info">
          Requests are read from the agent over this device's sealed connection. Pair this device first, in
          Devices.
        </Banner>
      ) : !overview.agent.online ? (
        <Banner kind="warn">
          The agent on the Tally computer isn't connected, so requests can't be shown.
        </Banner>
      ) : list.error ? (
        <Banner kind="bad">{list.error}</Banner>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {list.data?.length === 0 && (
            <div className="card muted">
              {filter === "toDecide"
                ? "Nothing is waiting for you."
                : filter === "mine"
                  ? "You haven't asked for anything that needs a sign-off."
                  : "No requests yet."}
            </div>
          )}
          {list.data?.map((r) => (
            <RequestCard
              key={`${r.previewId}-${r.state}-${r.approved}`}
              r={r}
              me={userId}
              name={name}
              h={h}
              after={(msg) => {
                setDone(msg);
                setTick((x) => x + 1);
              }}
            />
          ))}
        </div>
      )}
    </>
  );
}

const STATE_PILL: Record<ApprovalRequest["state"], [string, string]> = {
  pending: ["warn", "Waiting"],
  approved: ["ok", "Approved"],
  rejected: ["bad", "Rejected"],
  expired: ["", "Expired"],
};
const ENTRY_WORDS: Record<string, string> = {
  posted: "Posted to Tally and checked.",
  failed: "Approved, but not posted: Tally changed or refused it. Ask for it again.",
  failed_verify: "In Tally, but it didn't match when read back. A person must check it in Tally.",
  unknown:
    "Tally didn't answer; it may or may not be in Tally. The requester can ask Claude to post it again.",
};

function RequestCard({
  r,
  me,
  name,
  h,
  after,
}: {
  r: ApprovalRequest;
  me: string;
  name: (id: string | null) => string;
  h: DeviceHandle;
  after: (msg: string) => void;
}) {
  const [mode, setMode] = useState<"none" | "approve" | "reject">("none");
  const [code, setCode] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(r.canDecide);
  const mine = r.requestedBy === me;
  const [cls, label] = STATE_PILL[r.state];
  const codeRef = useRef<HTMLFormElement>(null);

  const approve = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const out = await h.call<{ status: string; summary?: string }>({
        call: "approvals.decide",
        previewId: r.previewId,
        requestHash: r.requestHash,
        code,
      });
      after(out.summary ?? "Approved.");
    } catch (err) {
      setError(
        err instanceof SecureError && err.code === "RECORD_CHANGED"
          ? `${err.message} The request is closed; the requester must ask again.`
          : err instanceof Error
            ? err.message
            : String(err),
      );
      setCode("");
    } finally {
      setBusy(false);
    }
  };
  const reject = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const out = await h.call<{ summary?: string }>({
        call: "approvals.reject",
        previewId: r.previewId,
        requestHash: r.requestHash,
        reason,
      });
      after(out.summary ?? "Done.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="card" aria-label={r.sentence}>
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 15, overflowWrap: "anywhere" }}>
            {String(r.preview.what ?? "Entry")}
          </div>
          <div style={{ marginTop: 2, overflowWrap: "anywhere" }}>{r.sentence}</div>
          <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
            Asked by {name(r.requestedBy)} · {timeAgo(r.requestedAt)} ·{" "}
            {r.level === "confirm"
              ? "needs the requester's own code"
              : r.superAdminOnly
                ? "needs the Super Admin"
                : `${r.approved} of ${r.needed} approval${r.needed > 1 ? "s" : ""}`}
            {r.state === "pending" ? ` · expires ${new Date(r.expiresAt).toLocaleString("en-IN")}` : ""}
          </div>
          {r.reason && (
            <div className="muted" style={{ fontSize: 13 }}>
              Why it needs sign-off: {r.reason}
            </div>
          )}
        </div>
        <span className={`pill ${cls}`}>{label}</span>
      </div>

      {r.decisions.length > 0 && (
        <ul className="muted" style={{ fontSize: 13, margin: "8px 0 0", paddingLeft: 18 }}>
          {r.decisions.map((d) => (
            <li key={`${d.userId}-${d.at}`}>
              {d.decision === "approve" ? "Approved" : d.userId === r.requestedBy ? "Withdrawn" : "Rejected"}{" "}
              by {name(d.userId)}, {new Date(d.at).toLocaleString("en-IN")}
              {d.reason ? `: “${d.reason}”` : ""}
            </li>
          ))}
        </ul>
      )}
      {r.state === "approved" && ENTRY_WORDS[r.entryStatus] && (
        <div style={{ marginTop: 8 }}>
          <Banner kind={r.entryStatus === "posted" ? "info" : "bad"}>{ENTRY_WORDS[r.entryStatus]}</Banner>
        </div>
      )}

      <button
        type="button"
        className="btn secondary small"
        style={{ marginTop: 10 }}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {open ? "Hide details" : "Show the exact entry"}
      </button>
      {open && (
        <div style={{ marginTop: 10 }} className="scroll-x">
          <Details value={r.preview} />
        </div>
      )}

      {error && (
        <div style={{ marginTop: 10 }}>
          <Banner kind="bad">{error}</Banner>
        </div>
      )}

      {r.state === "pending" && (r.canDecide || mine) && (
        <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
          {r.canDecide && mode !== "approve" && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setMode("approve");
                setTimeout(() => codeRef.current?.querySelector("input")?.focus(), 0);
              }}
            >
              {r.level === "confirm" ? "Confirm with my code" : "Approve"}
            </button>
          )}
          {mode !== "reject" && (r.level === "approval" || mine) && (
            <button type="button" className="btn secondary" onClick={() => setMode("reject")}>
              {mine ? "Withdraw" : "Reject"}
            </button>
          )}
        </div>
      )}
      {mode === "approve" && (
        <form ref={codeRef} onSubmit={approve} style={{ marginTop: 12 }}>
          <p className="muted" style={{ fontSize: 13 }}>
            Check the entry above. Your code approves exactly this
            {r.needed > 1 && r.level === "approval" ? "; a second person must also approve" : ""}. TallyBridge
            then checks it against Tally again, posts it and reads it back.
          </p>
          <div className="form-row">
            <CodeField id={`code-${r.previewId}`} value={code} onChange={setCode} />
            <button type="submit" className="btn" disabled={busy || code.length !== 6}>
              {busy ? "Posting…" : r.level === "confirm" ? "Confirm" : "Approve"}
            </button>
            <button type="button" className="btn secondary" onClick={() => setMode("none")}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {mode === "reject" && (
        <form onSubmit={reject} style={{ marginTop: 12 }}>
          <div className="form-row">
            <div className="field" style={{ flex: 1, minWidth: 220 }}>
              <label htmlFor={`why-${r.previewId}`}>{mine ? "Why withdraw it?" : "Why reject it?"}</label>
              <input
                id={`why-${r.previewId}`}
                className="input"
                required
                minLength={3}
                maxLength={300}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <button type="submit" className="btn danger" disabled={busy || reason.trim().length < 3}>
              {mine ? "Withdraw" : "Reject"}
            </button>
            <button type="button" className="btn secondary" onClick={() => setMode("none")}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </article>
  );
}

const label = (k: string) =>
  k
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase())
    .replace(/\bGst\b/g, "GST")
    .replace(/\bGstin\b/g, "GSTIN");

/** Show a preview exactly as the agent sent it: nested values as tables. Text only, never HTML. */
export function Details({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === "") return <span className="muted">—</span>;
  if (typeof value !== "object") return <span>{String(value)}</span>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="muted">—</span>;
    if (value.every((v) => v && typeof v === "object" && !Array.isArray(v))) {
      const cols = [...new Set(value.flatMap((v) => Object.keys(v as object)))];
      return (
        <table className="table">
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c} scope="col">
                  {label(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {value.map((row, i) => (
              <tr key={i}>
                {cols.map((c) => (
                  <td key={c}>
                    <Details value={(row as Record<string, unknown>)[c]} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    return <span>{value.map(String).join(", ")}</span>;
  }
  return (
    <table className="table">
      <tbody>
        {Object.entries(value as Record<string, unknown>).map(([k, v]) => (
          <tr key={k}>
            <th scope="row" style={{ width: "28%", verticalAlign: "top" }}>
              {label(k)}
            </th>
            <td>
              <Details value={v} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Watches for requests waiting for this person (every 30 s while paired): keeps the sidebar count
 * and shows a browser notification when a new one arrives. The notification has no Tally data.
 */
export function useApprovalWatch(
  companyId: string,
  userId: string,
  agentKey: string | undefined,
  online: boolean,
  onCount: (n: number) => void,
) {
  const seen = useRef<Set<string> | null>(null);
  const device = useAsync(() => loadDevice(companyId, userId), [companyId, userId]);
  useEffect(() => {
    seen.current = null;
    const d = device.data;
    if (!d || !online) return;
    let alive = true;
    const check = () =>
      secureCall<{ requests: ApprovalRequest[] }>(
        companyId,
        d,
        { call: "approvals.list", filter: "toDecide", limit: 50 },
        agentKey,
      )
        .then(({ requests: reqs }) => {
          if (!alive) return;
          onCount(reqs.length);
          const ids = new Set(reqs.map((r) => r.previewId));
          const fresh = seen.current ? [...ids].filter((id) => !seen.current!.has(id)) : [];
          seen.current = ids;
          if (fresh.length && "Notification" in window && Notification.permission === "granted") {
            const n = new Notification("TallyBridge", {
              body:
                fresh.length === 1
                  ? "A request is waiting for your approval."
                  : `${fresh.length} requests are waiting for your approval.`,
              tag: "tallybridge-approvals",
            });
            n.onclick = () => {
              window.focus();
              location.hash = "approvals";
            };
          }
        })
        .catch(() => undefined);
    void check();
    const t = setInterval(() => void check(), 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [device.data?.deviceId, online, companyId, agentKey]);
}

/** Ask once for notification permission, from a click (browsers require a user gesture). */
export function NotifyButton() {
  const supported = typeof window !== "undefined" && "Notification" in window;
  const [perm, setPerm] = useState(supported ? Notification.permission : "denied");
  if (!supported || perm !== "default") return null;
  return (
    <button
      type="button"
      className="btn secondary small"
      onClick={() => void Notification.requestPermission().then(setPerm)}
    >
      Notify me of new approvals
    </button>
  );
}
