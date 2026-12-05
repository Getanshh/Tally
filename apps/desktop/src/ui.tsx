import type { Overview } from "./api";
import { useEffect, useState, type ReactNode } from "react";

export function useAsync<T>(
  fn: () => Promise<T>,
  deps: unknown[],
): { data: T | null; error: string | null; loading: boolean; reload: () => void } {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({
    data: null,
    error: null,
    loading: true,
  });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    fn()
      .then((data) => alive && setState({ data, error: null, loading: false }))
      .catch(
        (e: unknown) =>
          alive &&
          setState({ data: null, error: e instanceof Error ? e.message : String(e), loading: false }),
      );
    return () => {
      alive = false;
    };
  }, [...deps, tick]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}

export function PageHead({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {children}
    </header>
  );
}

export const StatusPill = ({ status }: { status: string }) => {
  const map: Record<string, [string, string]> = {
    ok: ["ok", "Done"],
    error: ["bad", "Failed"],
    refused: ["warn", "Refused"],
  };
  const [cls, label] = map[status] ?? ["", status];
  return <span className={`pill ${cls}`}>{label}</span>;
};

export function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn secondary small"
      onClick={() => {
        navigator.clipboard
          .writeText(text)
          .then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          })
          .catch(() => undefined);
      }}
    >
      {done ? "Copied" : "Copy"}
    </button>
  );
}

export const Banner = ({ kind, children }: { kind: "warn" | "bad" | "info"; children: ReactNode }) => (
  <div className={`banner ${kind}`} role={kind === "bad" ? "alert" : "note"}>
    <span>{children}</span>
  </div>
);

/** Shown on every page when the licence needs attention. Requests stop once it has expired. */
export function LicenceBanner({ licence }: { licence: Overview["licence"] }) {
  if (!licence) return null;
  const until = new Date(licence.expires_at).toLocaleDateString("en-IN", { dateStyle: "medium" });
  if (licence.state === "suspended")
    return (
      <Banner kind="bad">
        <b>Licence suspended.</b> Claude and the app can't reach Tally until TallyBridge support reactivates
        it. Accounts and settings are kept.
      </Banner>
    );
  if (licence.state === "expired")
    return (
      <Banner kind="bad">
        <b>Licence expired on {until}.</b> Claude and the app can't reach Tally until it is renewed. Accounts
        and settings are kept.
      </Banner>
    );
  if (licence.state === "grace")
    return (
      <Banner kind="warn">
        <b>Licence expired on {until}.</b> Everything keeps working for{" "}
        {Math.max(0, licence.graceDays + licence.daysLeft)} more days. Renew to avoid an interruption.
      </Banner>
    );
  if (licence.daysLeft <= 14)
    return (
      <Banner kind="info">
        Your {licence.plan} licence ends on {until} ({licence.daysLeft} days).
      </Banner>
    );
  return null;
}
