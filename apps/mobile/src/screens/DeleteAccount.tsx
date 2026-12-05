/**
 * Delete my account, inside the app (App Store guideline 5.1.1(v), Google Play account deletion).
 * Needs the password; the cloud refuses if the person still runs a company with other people.
 */
import { useState } from "react";
import { Alert, Text, View } from "react-native";
import { api } from "../App";
import { Banner, Button, Field, s } from "../ui";

export function DeleteAccount({ onDeleted }: { onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return <Button title="Delete my account…" kind="secondary" onPress={() => setOpen(true)} />;

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/me", { method: "DELETE", body: { password } });
      onDeleted();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <View style={[s.card, { gap: 12 }]}>
      <Text style={s.title}>Delete my account</Text>
      <Text style={s.muted}>
        Your name, email and sign-ins are erased and you leave every company. Companies where you are the only
        person are deleted too. Your Tally books are not touched.
      </Text>
      {error && <Banner kind="bad">{error}</Banner>}
      <Field
        label="Your password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="current-password"
      />
      <Button
        title="Delete my account"
        kind="danger"
        busy={busy}
        disabled={!password}
        onPress={() =>
          Alert.alert("Delete your account?", "This can't be undone.", [
            { text: "Cancel", style: "cancel" },
            { text: "Delete", style: "destructive", onPress: () => void run() },
          ])
        }
      />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
    </View>
  );
}
