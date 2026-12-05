import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Text } from "react-native";
import type { Me } from "../App";
import { api } from "../App";
import { session } from "../storage";
import { Banner, Button, Field, s } from "../ui";

/** Sign in with the TallyBridge account (accounts are made in the desktop app or by an Admin). */
export function SignIn({ onDone }: { onDone: (me: Me) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<Me & { token: string }>("/login", { body: { email: email.trim(), password } });
      await session.set(r.token);
      onDone({ user: r.user, companies: r.companies });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={[s.pad, { paddingTop: 48 }]} keyboardShouldPersistTaps="handled">
        <Text style={s.h1}>TallyBridge</Text>
        <Text style={s.sub}>Approve entries and see what was done in Tally through Claude.</Text>
        {error && <Banner kind="bad">{error}</Banner>}
        <Field
          label="Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          keyboardType="email-address"
          autoComplete="email"
          textContentType="username"
        />
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="password"
          textContentType="password"
        />
        <Button title="Sign in" onPress={() => void submit()} busy={busy} disabled={!email || !password} />
        <Text style={s.muted}>New company? Set it up in the TallyBridge desktop app first.</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
