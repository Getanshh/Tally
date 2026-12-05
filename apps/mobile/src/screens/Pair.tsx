import { useState } from "react";
import { Platform, ScrollView, Text } from "react-native";
import { DeleteAccount } from "./DeleteAccount";
import * as Device from "expo-device";
import { pairWithAgent, type Overview } from "@tally-bridge/app-client";
import { api, type Me } from "../App";
import { saveDevice, type PhoneDevice } from "../storage";
import { Banner, Button, Field, s } from "../ui";

/**
 * Pair this phone with the company's agent using a one-time code: shown on the Tally computer for
 * the first device, or made for you by the Super Admin in Devices. The phone checks the agent's
 * proof, so the cloud can't put itself in the middle.
 */
export function Pair({
  companyId,
  me,
  overview,
  onPaired,
  signOut,
}: {
  companyId: string;
  me: Me;
  overview: Overview;
  onPaired: (d: PhoneDevice) => void;
  signOut: () => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agentKey = overview.agent.agents[0]?.publicKey;
  const deviceName = `${Device.deviceName ?? Device.modelName ?? "Phone"} (${Platform.OS === "ios" ? "iPhone" : "Android"})`;

  const pair = async () => {
    if (!agentKey) return;
    setBusy(true);
    setError(null);
    try {
      // The key must be stored by the app here (in the phone's secure store), so it is extractable.
      const r = await pairWithAgent(api, {
        companyId,
        code: code.trim().toUpperCase(),
        agentPublicKey: agentKey,
        deviceName,
        extractable: true,
      });
      const device: PhoneDevice = {
        deviceId: r.deviceId,
        deviceName,
        privateKey: r.keys.privateKey,
        publicKey: r.publicKey,
        agentPublicKey: agentKey,
        pairedAt: new Date().toISOString(),
      };
      await saveDevice(companyId, me.user.id, device);
      onPaired(device);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
      <Text style={s.h1}>Pair this phone</Text>
      <Text style={s.sub}>
        Approvals and the full history come straight from the agent on your Tally computer, encrypted so that
        only this phone can read them.
      </Text>
      {!overview.agent.online || !agentKey ? (
        <Banner kind="warn">
          The agent on the Tally computer isn't connected. Start it, then come back.
        </Banner>
      ) : (
        <>
          <Banner kind="info">
            {overview.agent.agents[0]?.pairingOpen
              ? "Type the pairing code shown on the Tally computer."
              : "Ask your Super Admin for a pairing code (TallyBridge desktop app → Devices → Make a code)."}
          </Banner>
          {error && <Banner kind="bad">{error}</Banner>}
          <Field
            label="Pairing code"
            value={code}
            onChangeText={setCode}
            autoCapitalize="characters"
            autoCorrect={false}
            placeholder="TBP-XXXX-XXXX-XXXX"
          />
          <Button title="Pair" onPress={() => void pair()} busy={busy} disabled={code.trim().length < 8} />
        </>
      )}
      <Button title="Sign out" kind="secondary" onPress={signOut} />
      <DeleteAccount onDeleted={signOut} />
    </ScrollView>
  );
}
