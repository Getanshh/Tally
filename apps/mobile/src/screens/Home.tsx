import { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { roleName, sealedCall, type Overview } from "@tally-bridge/app-client";
import type { SecureCall } from "@tally-bridge/protocol";
import { api, type Me } from "../App";
import { onNotificationTap, registerForPush, unregisterPush } from "../push";
import { forgetDevice, loadDevice, type PhoneDevice } from "../storage";
import { Banner, Button, colors, s } from "../ui";
import { Approvals } from "./Approvals";
import { History } from "./History";
import { Pair } from "./Pair";
import { DeleteAccount } from "./DeleteAccount";

type Tab = "approvals" | "history" | "phone";

/** Everything the screens need to talk to the agent of one company. */
export interface Ctx {
  companyId: string;
  me: Me;
  overview: Overview;
  device: PhoneDevice;
  call: <T>(body: SecureCall) => Promise<T>;
}

export function Home({ me, signOut }: { me: Me; signOut: () => void }) {
  const [companyId, setCompanyId] = useState(me.companies[0]?.companyId ?? null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [device, setDevice] = useState<PhoneDevice | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>("approvals");
  const [filter, setFilter] = useState<"toDecide" | "mine" | "recent">("toDecide");
  const [error, setError] = useState<string | null>(null);
  const [pushToken, setPushToken] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!companyId) return;
    try {
      setOverview(await api<Overview>(`/companies/${companyId}`));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [companyId]);

  useEffect(() => {
    if (!companyId) return;
    setDevice(undefined);
    void loadDevice(companyId, me.user.id)
      .then(setDevice)
      .catch(() => setDevice(null));
    void refresh();
    const t = setInterval(() => void refresh(), 20_000);
    return () => clearInterval(t);
  }, [companyId]);

  // Push: register once paired; a tapped notification opens the Approval Centre.
  useEffect(() => {
    if (!companyId || !device) return;
    void registerForPush(api, companyId)
      .then(setPushToken)
      .catch(() => undefined);
  }, [companyId, device?.deviceId]);
  useEffect(
    () =>
      onNotificationTap((screen) => {
        setTab("approvals");
        setFilter(screen === "mine" ? "mine" : "toDecide");
      }),
    [],
  );

  if (!companyId) return <Banner kind="info">You aren't part of a company yet.</Banner>;
  const membership = me.companies.find((c) => c.companyId === companyId);
  const agentKey = overview?.agent.agents[0]?.publicKey;

  if (device === undefined || !overview)
    return (
      <View style={s.pad}>
        {error ? <Banner kind="bad">{error}</Banner> : <Text style={s.muted}>Loading…</Text>}
      </View>
    );
  if (!device)
    return <Pair companyId={companyId} me={me} overview={overview} onPaired={setDevice} signOut={signOut} />;

  const ctx: Ctx = {
    companyId,
    me,
    overview,
    device,
    call: <T,>(body: SecureCall) => sealedCall<T>(api, companyId, device, body, agentKey),
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={[s.pad, { paddingBottom: 0 }]}>
        <Text style={s.h1}>
          {tab === "approvals" ? "Approvals" : tab === "history" ? "History" : "This phone"}
        </Text>
        <Text style={s.muted}>
          {membership?.companyName} · {overview.agent.online ? "agent connected" : "agent not connected"}
        </Text>
        {!overview.agent.online && (
          <Banner kind="warn">
            The agent on the Tally computer isn't connected, so requests can't be shown.
          </Banner>
        )}
        {(overview.licence?.state === "expired" || overview.licence?.state === "suspended") && (
          <Banner kind="bad">
            The TallyBridge licence is {overview.licence.state}. Claude and this app can't reach Tally until
            it is {overview.licence.state === "expired" ? "renewed" : "reactivated"}.
          </Banner>
        )}
        {overview.licence?.state === "grace" && (
          <Banner kind="warn">
            The TallyBridge licence has expired. Everything keeps working for{" "}
            {Math.max(0, overview.licence.graceDays + overview.licence.daysLeft)} more days.
          </Banner>
        )}
      </View>
      <View style={{ flex: 1 }}>
        {tab === "approvals" && <Approvals ctx={ctx} filter={filter} setFilter={setFilter} />}
        {tab === "history" && <History ctx={ctx} />}
        {tab === "phone" && (
          <ScrollView contentContainerStyle={s.pad}>
            <View style={s.card}>
              <Text style={s.title}>{me.user.name}</Text>
              <Text style={s.muted}>
                {me.user.email} · {membership ? roleName[membership.role] : ""}
              </Text>
            </View>
            {me.companies.length > 1 && (
              <View style={s.card}>
                <Text style={s.title}>Company</Text>
                {me.companies.map((c) => (
                  <Pressable
                    key={c.companyId}
                    accessibilityRole="button"
                    onPress={() => setCompanyId(c.companyId)}
                    style={{ paddingVertical: 8 }}
                  >
                    <Text
                      style={[
                        s.body,
                        c.companyId === companyId && { color: colors.accent, fontWeight: "600" },
                      ]}
                    >
                      {c.companyName}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}
            <View style={s.card}>
              <Text style={s.title}>Paired as “{device.deviceName}”</Text>
              <Text style={s.muted}>Since {new Date(device.pairedAt).toLocaleString("en-IN")}</Text>
              <Text style={s.muted}>
                Notifications: {pushToken ? "on" : "off (allow notifications for TallyBridge in Settings)"}
              </Text>
            </View>
            <Button
              title="Unpair this phone"
              kind="secondary"
              onPress={() =>
                void (async () => {
                  if (pushToken) await unregisterPush(api, companyId, pushToken);
                  await forgetDevice(companyId, me.user.id);
                  setDevice(null);
                })()
              }
            />
            <Button title="Sign out" kind="secondary" onPress={signOut} />
            <DeleteAccount onDeleted={signOut} />
          </ScrollView>
        )}
      </View>
      <View
        accessibilityRole="tablist"
        style={{
          flexDirection: "row",
          borderTopWidth: 1,
          borderTopColor: colors.hairline,
          backgroundColor: colors.card,
        }}
      >
        {(
          [
            ["approvals", "Approvals"],
            ["history", "History"],
            ["phone", "This phone"],
          ] as const
        ).map(([id, label]) => (
          <Pressable
            key={id}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === id }}
            onPress={() => setTab(id)}
            style={{ flex: 1, alignItems: "center", paddingVertical: 14 }}
          >
            <Text style={{ color: tab === id ? colors.accent : colors.text2, fontWeight: "600" }}>
              {label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
