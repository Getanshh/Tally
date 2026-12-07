import { useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, RefreshControl, Text, View } from "react-native";
import { SecureError, type ApprovalRequest } from "@tally-bridge/app-client";
import { Banner, Button, CodeInput, Details, Field, Pill, colors, s } from "../ui";
import type { Ctx } from "./Home";

type Filter = "toDecide" | "mine" | "recent";
const STATE: Record<ApprovalRequest["state"], [string, "ok" | "warn" | "bad" | "plain"]> = {
  pending: ["Waiting", "warn"],
  approved: ["Approved", "ok"],
  rejected: ["Rejected", "bad"],
  expired: ["Expired", "plain"],
};

/** The Approval Centre on the phone: same calls as the desktop, over the sealed channel. */
export function Approvals({
  ctx,
  filter,
  setFilter,
}: {
  ctx: Ctx;
  filter: Filter;
  setFilter: (f: Filter) => void;
}) {
  const [list, setList] = useState<ApprovalRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    if (!ctx.overview.agent.online) return;
    setLoading(true);
    try {
      const r = await ctx.call<{ requests: ApprovalRequest[] }>({
        call: "approvals.list",
        filter,
        limit: 50,
      });
      setList(r.requests);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [filter, ctx.device.deviceId, ctx.overview.agent.online]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 20_000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <FlatList
      contentContainerStyle={s.pad}
      data={list ?? []}
      keyExtractor={(r) => `${r.previewId}-${r.state}-${r.approved}`}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
      ListHeaderComponent={
        <View style={{ gap: 12 }}>
          <View
            style={[s.row, { backgroundColor: "#e8e8ed", borderRadius: 10, padding: 2 }]}
            accessibilityRole="tablist"
          >
            {(
              [
                ["toDecide", "To decide"],
                ["mine", "Mine"],
                ["recent", "Recent"],
              ] as const
            ).map(([id, label]) => (
              <Pressable
                key={id}
                accessibilityRole="tab"
                accessibilityState={{ selected: filter === id }}
                onPress={() => setFilter(id)}
                style={{
                  flex: 1,
                  alignItems: "center",
                  paddingVertical: 8,
                  borderRadius: 8,
                  backgroundColor: filter === id ? colors.card : "transparent",
                }}
              >
                <Text style={{ fontWeight: "600", color: colors.text }}>{label}</Text>
              </Pressable>
            ))}
          </View>
          {done && <Banner kind="info">{done}</Banner>}
          {error && <Banner kind="bad">{error}</Banner>}
        </View>
      }
      ListEmptyComponent={
        list ? (
          <Text style={s.muted}>
            {filter === "toDecide" ? "Nothing is waiting for you." : "No requests yet."}
          </Text>
        ) : undefined
      }
      renderItem={({ item }) => (
        <RequestCard
          r={item}
          ctx={ctx}
          after={(msg) => {
            setDone(msg);
            void load();
          }}
        />
      )}
    />
  );
}

function RequestCard({ r, ctx, after }: { r: ApprovalRequest; ctx: Ctx; after: (msg: string) => void }) {
  const [mode, setMode] = useState<"none" | "approve" | "reject">("none");
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = r.requestedBy === ctx.me.user.id;
  const [label, kind] = STATE[r.state];

  const run = async (fn: () => Promise<{ summary?: string }>) => {
    setBusy(true);
    setError(null);
    try {
      after((await fn()).summary ?? "Done.");
    } catch (e) {
      setError(
        e instanceof SecureError && e.code === "RECORD_CHANGED"
          ? `${e.message} The request is closed; the requester must ask again.`
          : e instanceof Error
            ? e.message
            : String(e),
      );
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[s.card, { marginBottom: 12 }]}>
      <View style={[s.row, { justifyContent: "space-between" }]}>
        <Text style={[s.title, { flex: 1 }]}>{String(r.preview.what ?? "Entry")}</Text>
        <Pill text={label} kind={kind} />
      </View>
      <Text style={s.body}>{r.sentence}</Text>
      <Text style={s.muted}>
        {mine ? "Asked by you" : "Asked by a colleague"} · {new Date(r.requestedAt).toLocaleString("en-IN")} ·{" "}
        {r.level === "confirm"
          ? "needs the requester's own code"
          : r.superAdminOnly
            ? "needs the Super Admin"
            : `${r.approved} of ${r.needed} approvals`}
      </Text>
      {r.reason ? <Text style={s.muted}>Why: {r.reason}</Text> : null}
      {r.state === "approved" && r.entryStatus !== "posted" && (
        <Banner kind="bad">
          {r.entryStatus === "failed_verify"
            ? "In Tally, but it didn't match when read back. A person must check it in Tally."
            : "Approved, but not posted. Ask for it again."}
        </Banner>
      )}
      <Pressable accessibilityRole="button" onPress={() => setOpen((o) => !o)} style={{ paddingVertical: 6 }}>
        <Text style={{ color: colors.accent, fontWeight: "600" }}>
          {open ? "Hide details" : "Show the exact entry"}
        </Text>
      </Pressable>
      {open && <Details value={r.preview} />}
      {error && <Banner kind="bad">{error}</Banner>}

      {r.state === "pending" && mode === "none" && (r.canDecide || mine) && (
        <View style={{ gap: 8 }}>
          {r.canDecide && (
            <Button
              title={r.level === "confirm" ? "Confirm with my code" : "Approve"}
              onPress={() => {
                setOpen(true);
                setMode("approve");
              }}
            />
          )}
          {(r.level === "approval" || mine) && (
            <Button title={mine ? "Withdraw" : "Reject"} kind="secondary" onPress={() => setMode("reject")} />
          )}
        </View>
      )}
      {mode === "approve" && (
        <View style={{ gap: 8 }}>
          <Text style={s.muted}>
            Check the entry above. Your code approves exactly this; TallyBridge then checks it against Tally
            again, posts it and reads it back.
          </Text>
          <CodeInput value={code} onChange={setCode} />
          <Button
            title={r.level === "confirm" ? "Confirm" : "Approve"}
            busy={busy}
            disabled={code.length !== 6}
            onPress={() =>
              void run(() =>
                ctx.call({
                  call: "approvals.decide",
                  previewId: r.previewId,
                  requestHash: r.requestHash,
                  code,
                }),
              )
            }
          />
          <Button title="Cancel" kind="secondary" onPress={() => setMode("none")} />
        </View>
      )}
      {mode === "reject" && (
        <View style={{ gap: 8 }}>
          <Field
            label={mine ? "Why withdraw it?" : "Why reject it?"}
            value={reason}
            onChangeText={setReason}
            maxLength={300}
          />
          <Button
            title={mine ? "Withdraw" : "Reject"}
            kind="danger"
            busy={busy}
            disabled={reason.trim().length < 3}
            onPress={() =>
              void run(() =>
                ctx.call({
                  call: "approvals.reject",
                  previewId: r.previewId,
                  requestHash: r.requestHash,
                  reason,
                }),
              )
            }
          />
          <Button title="Cancel" kind="secondary" onPress={() => setMode("none")} />
        </View>
      )}
    </View>
  );
}
