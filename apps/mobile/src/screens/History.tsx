import { useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, RefreshControl, Text, View } from "react-native";
import { opName, type FullHistoryEntry } from "@tally-bridge/app-client";
import { Banner, Details, Pill, colors, s } from "../ui";
import type { Ctx } from "./Home";

const STATUS: Record<FullHistoryEntry["status"], [string, "ok" | "warn" | "bad"]> = {
  ok: ["Done", "ok"],
  refused: ["Refused", "warn"],
  error: ["Failed", "bad"],
};

/** The agent's own history over the sealed channel (Users see their own; Admins everyone's). */
export function History({ ctx }: { ctx: Ctx }) {
  const [entries, setEntries] = useState<FullHistoryEntry[]>([]);
  const [intact, setIntact] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const load = useCallback(async () => {
    if (!ctx.overview.agent.online) return;
    setLoading(true);
    try {
      const r = await ctx.call<{ entries: FullHistoryEntry[]; intact: boolean | null }>({
        call: "history.list",
        limit: 100,
      });
      setEntries(r.entries);
      setIntact(r.intact);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [ctx.device.deviceId, ctx.overview.agent.online]);
  useEffect(() => {
    void load();
  }, [load]);
  const more = async () => {
    const last = entries[entries.length - 1];
    if (!last) return;
    const r = await ctx.call<{ entries: FullHistoryEntry[] }>({
      call: "history.list",
      limit: 100,
      beforeSeq: last.seq,
    });
    setEntries((e) => [...e, ...r.entries]);
  };

  return (
    <FlatList
      contentContainerStyle={s.pad}
      data={entries}
      keyExtractor={(e) => String(e.seq)}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
      onEndReached={() => void more().catch(() => undefined)}
      ListHeaderComponent={
        <View style={{ gap: 8, marginBottom: 8 }}>
          {error && <Banner kind="bad">{error}</Banner>}
          {intact === false && (
            <Banner kind="bad">
              The agent's history chain doesn't check out: an entry was changed or removed outside
              TallyBridge.
            </Banner>
          )}
          {intact === true && <Text style={s.muted}>History chain checked: nothing changed or removed.</Text>}
        </View>
      }
      ListEmptyComponent={!loading ? <Text style={s.muted}>Nothing yet.</Text> : undefined}
      renderItem={({ item: e }) => {
        const [label, kind] = STATUS[e.status];
        return (
          <Pressable
            accessibilityRole="button"
            onPress={() => setOpen((o) => (o === e.seq ? null : e.seq))}
            style={[s.card, { marginBottom: 8 }]}
          >
            <View style={[s.row, { justifyContent: "space-between" }]}>
              <Text style={[s.title, { flex: 1 }]}>{opName(e.op)}</Text>
              <Pill text={label} kind={kind} />
            </View>
            {e.summary && <Text style={s.body}>“{e.summary}”</Text>}
            <Text style={s.muted}>
              {new Date(e.at).toLocaleString("en-IN")} ·{" "}
              {e.via === "claude" ? "Claude" : e.via === "app" ? "App" : "System"}
              {e.userId === ctx.me.user.id ? " · you" : ""}
            </Text>
            {e.error && <Text style={{ color: colors.danger }}>{e.error}</Text>}
            {open === e.seq && Object.keys(e.detail).length > 0 && <Details value={e.detail} />}
          </Pressable>
        );
      }}
    />
  );
}
