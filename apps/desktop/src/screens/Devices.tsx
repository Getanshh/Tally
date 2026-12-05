import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import qrcode from "qrcode-generator";
import { fingerprint } from "@tally-bridge/crypto";
import { ApiError, api, canSeeAll, timeAgo, type Member, type Overview } from "../api";
import {
  SecureError,
  agentRoleName,
  defaultDeviceName,
  forgetDevice,
  loadDevice,
  pairDevice,
  secureCall,
  type DeviceRow,
  type PairedDevice,
  type WhoAmI,
} from "../secure";
import { Banner, Copy, PageHead, useAsync } from "../ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** This installation's pairing for the company, and a sealed-call helper bound to it. */
export function useDevice(companyId: string, userId: string, overview: Overview) {
  const [tick, setTick] = useState(0);
  const dev = useAsync(() => loadDevice(companyId, userId), [companyId, userId, tick]);
  const agentKey = overview.agent.agents[0]?.publicKey;
  return {
    loading: dev.loading,
    device: dev.data,
    agentKey,
    reload: () => setTick((t) => t + 1),
    call: <T,>(body: Parameters<typeof secureCall>[2]) => {
      if (!dev.data) return Promise.reject(new Error("Pair this device first (Devices)."));
      return secureCall<T>(companyId, dev.data, body, agentKey);
    },
  };
}
export type DeviceHandle = ReturnType<typeof useDevice>;

/** Six-digit authenticator code field. */
export function CodeField({
  id,
  label = "Your authenticator code",
  value,
  onChange,
}: {
  id: string;
  label?: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="field" style={{ maxWidth: 200 }}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="input num"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={6}
        required
        placeholder="123 456"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
      />
    </div>
  );
}

/** QR code drawn as SVG squares (no HTML injection). */
function Qr({ text, label }: { text: string; label: string }) {
  const q = qrcode(0, "M");
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  let d = "";
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 4},${r + 4}h1v1h-1z`;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${n + 8} ${n + 8}`}
      width={200}
      height={200}
      shapeRendering="crispEdges"
      style={{ borderRadius: 8 }}
    >
      <rect width={n + 8} height={n + 8} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

function Card({ title, children, id }: { title: string; children: ReactNode; id: string }) {
  return (
    <section
      className="card"
      aria-labelledby={id}
      style={{ display: "flex", flexDirection: "column", gap: 14 }}
    >
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

export function Devices({
  companyId,
  userId,
  overview,
}: {
  companyId: string;
  userId: string;
  overview: Overview;
}) {
  const h = useDevice(companyId, userId, overview);
  const online = overview.agent.online;
  const [agentFp, setAgentFp] = useState<string | null>(null);
  useEffect(() => {
    if (h.agentKey) void fingerprint(h.agentKey).then(setAgentFp);
  }, [h.agentKey]);

  return (
    <>
      <PageHead
        title="Devices"
        subtitle="Each phone or computer is paired with the agent on your Tally computer once. Codes and permission changes travel sealed between them; TallyBridge's servers only pass them on."
      />
      {!online && (
        <Banner kind="warn">
          The agent on your Tally computer isn't connected. Pairing and authenticator codes need it.
        </Banner>
      )}
      {h.loading ? (
        <p className="muted">Loading…</p>
      ) : !h.device ? (
        <PairCard
          companyId={companyId}
          userId={userId}
          agentKey={h.agentKey}
          agentFp={agentFp}
          pairingOpen={overview.agent.agents[0]?.pairingOpen ?? false}
          onPaired={h.reload}
        />
      ) : (
        <Paired companyId={companyId} h={h} device={h.device} agentFp={agentFp} role={overview.role} />
      )}
    </>
  );
}

/* ----------------------------------------------------------------- pairing */

function PairCard({
  companyId,
  userId,
  agentKey,
  agentFp,
  pairingOpen,
  onPaired,
}: {
  companyId: string;
  userId: string;
  agentKey: string | undefined;
  agentFp: string | null;
  pairingOpen: boolean;
  onPaired: () => void;
}) {
  const [code, setCode] = useState("");
  const [name, setName] = useState(defaultDeviceName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!agentKey) return;
    setBusy(true);
    setError(null);
    try {
      await pairDevice({ companyId, userId, code, agentPublicKey: agentKey, deviceName: name.trim() });
      onPaired();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Pair this device" id="pair-h">
      <p className="muted">
        {pairingOpen ? (
          <>
            Nobody has paired yet. The pairing code is shown in the agent's window on the Tally computer. The
            first person to pair becomes the Super Admin.
          </>
        ) : (
          <>
            Ask the Super Admin for a pairing code (Devices → Add a device for someone), or run{" "}
            <span className="num">pnpm agent --pairing-code</span> on the Tally computer.
          </>
        )}
      </p>
      {error && <Banner kind="bad">{error}</Banner>}
      <form onSubmit={submit} className="form-row">
        <div className="field">
          <label htmlFor="pc">Pairing code</label>
          <input
            id="pc"
            className="input num"
            required
            autoComplete="off"
            placeholder="TBP-XXXX-XXXX-XXXX"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="dn">Name of this device</label>
          <input
            id="dn"
            className="input"
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <button className="btn" type="submit" disabled={busy || !agentKey}>
          {busy ? "Pairing…" : "Pair"}
        </button>
      </form>
      {agentFp && (
        <p className="muted" style={{ fontSize: 12 }}>
          Agent key fingerprint <span className="num">{agentFp}</span>. The agent's window on the Tally
          computer shows the same.
        </p>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------ paired views */

function Paired({
  companyId,
  h,
  device,
  agentFp,
  role,
}: {
  companyId: string;
  h: DeviceHandle;
  device: PairedDevice;
  agentFp: string | null;
  role: Overview["role"];
}) {
  const [tick, setTick] = useState(0);
  const who = useAsync(() => h.call<WhoAmI>({ call: "whoami" }), [device.deviceId, tick]);
  const members = useAsync(
    () =>
      canSeeAll(role)
        ? api<{ members: Member[] }>(`/companies/${companyId}/members`).then((r) => r.members)
        : Promise.resolve([] as Member[]),
    [companyId, role],
  );
  const nameOf = (id: string) => members.data?.find((m) => m.userId === id)?.name ?? id;
  const refresh = () => setTick((t) => t + 1);

  async function forget() {
    if (!confirm("Forget the pairing on this device? You'll need a new pairing code to use it again."))
      return;
    await forgetDevice(companyId, device.key.split("|")[1]!);
    h.reload();
  }

  if (who.error) {
    const notPaired = who.error.includes("isn't paired") || who.error.includes("different key");
    return (
      <Card title="This device" id="this-h">
        <Banner kind="bad">{who.error}</Banner>
        {notPaired && (
          <div>
            <button className="btn secondary" type="button" onClick={() => void forget()}>
              Forget and pair again
            </button>
          </div>
        )}
      </Card>
    );
  }
  if (!who.data) return <p className="muted">Talking to the agent…</p>;
  const me = who.data;

  return (
    <>
      <Card title="This device" id="this-h">
        <div className="row" style={{ padding: 0 }}>
          <div className="grow">
            <span className="title">{device.deviceName}</span>
            <span className="sub">
              Paired {timeAgo(device.pairedAt)} · you are <strong>{agentRoleName[me.role]}</strong> on this
              agent · agent key <span className="num">{agentFp ?? me.agentFingerprint}</span>
            </span>
          </div>
          <button className="btn secondary small" type="button" onClick={() => void forget()}>
            Forget
          </button>
        </div>
      </Card>
      <Authenticator h={h} me={me} onChange={refresh} />
      <DeviceList h={h} me={me} nameOf={nameOf} />
      {me.role === "superAdmin" && (
        <SuperAdminTools h={h} me={me} members={members.data ?? []} nameOf={nameOf} />
      )}
    </>
  );
}

function Authenticator({ h, me, onChange }: { h: DeviceHandle; me: WhoAmI; onChange: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState("");
  const [backup, setBackup] = useState<string[] | null>(null);
  const [recover, setRecover] = useState("");
  const [msg, setMsg] = useState<{ kind: "bad" | "info"; text: string } | null>(null);

  const run = async (f: () => Promise<void>) => {
    setMsg(null);
    try {
      await f();
    } catch (err) {
      setMsg({ kind: "bad", text: errText(err) });
    }
  };

  if (backup) {
    return (
      <Card title="Save your backup codes" id="auth-h">
        <Banner kind="warn">
          These are shown once. Each works one time if you lose your phone. Keep them somewhere safe, away
          from the phone.
        </Banner>
        <div className="code" style={{ columns: 2, maxWidth: 360 }}>
          {backup.join("\n")}
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Copy text={backup.join("\n")} />
          <button className="btn" type="button" onClick={() => (setBackup(null), onChange())}>
            I've saved them
          </button>
        </div>
      </Card>
    );
  }

  return (
    <Card title="Authenticator" id="auth-h">
      {msg && <Banner kind={msg.kind}>{msg.text}</Banner>}
      {me.authenticator.enrolled ? (
        <>
          <p>
            <span className="pill ok">Set up</span>{" "}
            <span className="muted">
              {me.authenticator.backupCodesLeft} backup code
              {me.authenticator.backupCodesLeft === 1 ? "" : "s"} left. Approvals and permission changes ask
              for a code from your authenticator app.
            </span>
          </p>
          <details>
            <summary className="muted">Lost your phone?</summary>
            <form
              className="form-row"
              style={{ marginTop: 10 }}
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  await h.call({ call: "authenticator.recover", backupCode: recover });
                  setRecover("");
                  setMsg({
                    kind: "info",
                    text: "Your authenticator was cleared. Set it up again on your new phone.",
                  });
                  onChange();
                });
              }}
            >
              <div className="field" style={{ maxWidth: 220 }}>
                <label htmlFor="bc">One of your backup codes</label>
                <input
                  id="bc"
                  className="input num"
                  required
                  autoComplete="off"
                  value={recover}
                  onChange={(e) => setRecover(e.target.value)}
                />
              </div>
              <button className="btn secondary" type="submit">
                Clear my authenticator
              </button>
            </form>
            <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
              No backup codes? The Super Admin can reset it for you. A Super Admin without backup codes runs{" "}
              <span className="num">pnpm agent --reset-authenticator {me.userId}</span> on the Tally computer.
            </p>
          </details>
        </>
      ) : !setup ? (
        <>
          <p className="muted">
            Use Google Authenticator, Microsoft Authenticator or a similar app. The secret is kept only by the
            agent on your Tally computer.
          </p>
          <div>
            <button
              className="btn"
              type="button"
              onClick={() =>
                void run(async () =>
                  setSetup(
                    await h.call<{ secret: string; otpauthUri: string }>({ call: "authenticator.begin" }),
                  ),
                )
              }
            >
              Set up authenticator
            </button>
          </div>
        </>
      ) : (
        <div style={{ display: "flex", gap: 24, flexWrap: "wrap", alignItems: "flex-start" }}>
          <Qr text={setup.otpauthUri} label="QR code for your authenticator app" />
          <form
            style={{ display: "flex", flexDirection: "column", gap: 12, flex: 1, minWidth: 240 }}
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                const r = await h.call<{ backupCodes: string[] }>({ call: "authenticator.confirm", code });
                setSetup(null);
                setCode("");
                setBackup(r.backupCodes);
              });
            }}
          >
            <p>1. Scan the QR code with your authenticator app.</p>
            <p className="muted" style={{ fontSize: 12 }}>
              Can't scan? Enter this key:{" "}
              <span className="num">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</span>
            </p>
            <p>2. Type the 6-digit code it shows.</p>
            <CodeField id="enrol-code" label="Code from the app" value={code} onChange={setCode} />
            <div>
              <button className="btn" type="submit" disabled={code.length !== 6}>
                Confirm
              </button>
            </div>
          </form>
        </div>
      )}
    </Card>
  );
}

function DeviceList({ h, me, nameOf }: { h: DeviceHandle; me: WhoAmI; nameOf: (id: string) => string }) {
  const [tick, setTick] = useState(0);
  const list = useAsync(() => h.call<{ devices: DeviceRow[] }>({ call: "devices.list" }), [tick]);
  const [error, setError] = useState<string | null>(null);
  async function revoke(d: DeviceRow) {
    if (!confirm(`Remove "${d.name}"? It stops working at once.`)) return;
    setError(null);
    try {
      await h.call({ call: "devices.revoke", deviceId: d.deviceId });
      setTick((t) => t + 1);
    } catch (err) {
      setError(errText(err));
    }
  }
  const rows = (list.data?.devices ?? []).filter((d) => !d.revokedAt);
  return (
    <section className="section" aria-labelledby="dl-h">
      <div className="section-head">
        <h2 id="dl-h">{me.role === "superAdmin" ? "All paired devices" : "Your paired devices"}</h2>
      </div>
      {error && <Banner kind="bad">{error}</Banner>}
      <div className="list">
        {list.error && (
          <div className="row">
            <span className="muted">{list.error}</span>
          </div>
        )}
        {rows.map((d) => (
          <div className="row" key={d.deviceId}>
            <div className="grow">
              <span className="title">
                {d.name}
                {d.thisDevice ? " (this device)" : ""}
              </span>
              <span className="sub">
                {nameOf(d.userId)} · key <span className="num">{d.fingerprint}</span> · last used{" "}
                {timeAgo(d.lastSeenAt)}
              </span>
            </div>
            {!d.thisDevice && (
              <button className="btn secondary small" type="button" onClick={() => void revoke(d)}>
                Remove
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function SuperAdminTools({
  h,
  me,
  members,
  nameOf,
}: {
  h: DeviceHandle;
  me: WhoAmI;
  members: Member[];
  nameOf: (id: string) => string;
}) {
  const active = members.filter((m) => m.status === "active");
  const others = active.length ? active : [{ userId: me.userId, name: "You", status: "active" } as Member];
  const [inviteFor, setInviteFor] = useState(me.userId);
  const [inviteCode, setInviteCode] = useState("");
  const [invite, setInvite] = useState<{ pairingCode: string; userId: string; expiresAt: string } | null>(
    null,
  );
  const [resetFor, setResetFor] = useState("");
  const [resetCode, setResetCode] = useState("");
  const [msg, setMsg] = useState<{ kind: "bad" | "info"; text: string } | null>(null);
  const needsAuth = !me.authenticator.enrolled;

  const run = async (f: () => Promise<void>) => {
    setMsg(null);
    try {
      await f();
    } catch (err) {
      setMsg({
        kind: "bad",
        text: err instanceof SecureError || err instanceof ApiError ? err.message : errText(err),
      });
    }
  };

  return (
    <Card title="Super Admin" id="sa-h">
      {needsAuth && (
        <Banner kind="info">Set up your authenticator first: these actions ask for a code.</Banner>
      )}
      {msg && <Banner kind={msg.kind}>{msg.text}</Banner>}
      <h3>Add a device for someone</h3>
      {invite ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <p className="muted">
            Give this code to {nameOf(invite.userId)} (in person or by phone, not by email). They type it in
            Devices on their phone or computer. It works once, until{" "}
            {new Date(invite.expiresAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}.
          </p>
          <div className="big-code">{invite.pairingCode}</div>
          <div>
            <button className="btn secondary small" type="button" onClick={() => setInvite(null)}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form
          className="form-row"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              setInvite(await h.call({ call: "devices.invite", userId: inviteFor, code: inviteCode }));
              setInviteCode("");
            });
          }}
        >
          <div className="field">
            <label htmlFor="inv-u">Person</label>
            <select
              id="inv-u"
              className="input"
              value={inviteFor}
              onChange={(e) => setInviteFor(e.target.value)}
            >
              {others.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                  {m.userId === me.userId ? " (you, another device)" : ""}
                </option>
              ))}
            </select>
          </div>
          <CodeField id="inv-c" value={inviteCode} onChange={setInviteCode} />
          <button className="btn" type="submit" disabled={needsAuth || inviteCode.length !== 6}>
            Make pairing code
          </button>
        </form>
      )}
      <h3>Reset someone's authenticator</h3>
      <p className="muted" style={{ fontSize: 13 }}>
        For a lost or new phone. They set it up again from their paired device.
      </p>
      <form
        className="form-row"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const r = await h.call<{ cleared: boolean }>({
              call: "authenticator.reset",
              userId: resetFor,
              code: resetCode,
            });
            setResetCode("");
            setMsg({
              kind: "info",
              text: r.cleared
                ? `${nameOf(resetFor)}'s authenticator was cleared.`
                : `${nameOf(resetFor)} had no authenticator set up.`,
            });
          });
        }}
      >
        <div className="field">
          <label htmlFor="rs-u">Person</label>
          <select
            id="rs-u"
            className="input"
            required
            value={resetFor}
            onChange={(e) => setResetFor(e.target.value)}
          >
            <option value="">Choose…</option>
            {others
              .filter((m) => m.userId !== me.userId)
              .map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                </option>
              ))}
          </select>
        </div>
        <CodeField id="rs-c" value={resetCode} onChange={setResetCode} />
        <button
          className="btn secondary"
          type="submit"
          disabled={needsAuth || !resetFor || resetCode.length !== 6}
        >
          Reset
        </button>
      </form>
    </Card>
  );
}
