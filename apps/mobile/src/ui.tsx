/** Small UI kit in the TallyBridge style (docs/DESIGN.md: Apple-like, minimal, light). */
import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from "react-native";

export const colors = {
  bg: "#f5f5f7",
  card: "#ffffff",
  text: "#1d1d1f",
  text2: "#6e6e73",
  hairline: "#e5e5ea",
  accent: "#0071e3",
  danger: "#d70015",
  ok: "#248a3d",
  warn: "#b25000",
  infoBg: "#eaf3fe",
  badBg: "#fdecee",
  warnBg: "#fff4e5",
};

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  pad: { padding: 16, gap: 12 },
  h1: { fontSize: 28, fontWeight: "700", color: colors.text },
  sub: { fontSize: 15, color: colors.text2 },
  card: { backgroundColor: colors.card, borderRadius: 12, padding: 16, gap: 6 },
  title: { fontSize: 16, fontWeight: "600", color: colors.text },
  body: { fontSize: 15, color: colors.text },
  muted: { fontSize: 13, color: colors.text2 },
  label: { fontSize: 13, color: colors.text2, marginBottom: 4 },
  input: {
    backgroundColor: colors.card,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.hairline,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: colors.text,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
});

export function Button({
  title,
  onPress,
  kind = "primary",
  disabled,
  busy,
}: {
  title: string;
  onPress: () => void;
  kind?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  busy?: boolean;
}) {
  const bg = kind === "primary" ? colors.accent : kind === "danger" ? colors.danger : "#e8e8ed";
  const fg = kind === "secondary" ? colors.text : "#fff";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled || !!busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => ({
        backgroundColor: bg,
        opacity: disabled ? 0.4 : pressed ? 0.8 : 1,
        borderRadius: 10,
        paddingVertical: 12,
        paddingHorizontal: 16,
        alignItems: "center",
        minHeight: 44,
      })}
    >
      {busy ? (
        <ActivityIndicator color={fg} />
      ) : (
        <Text style={{ color: fg, fontWeight: "600", fontSize: 16 }}>{title}</Text>
      )}
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return (
    <View>
      <Text style={s.label}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor={colors.text2} style={s.input} {...props} />
    </View>
  );
}

export function Banner({ kind, children }: { kind: "info" | "bad" | "warn"; children: ReactNode }) {
  const bg = kind === "info" ? colors.infoBg : kind === "bad" ? colors.badBg : colors.warnBg;
  const fg = kind === "info" ? "#0b4a8f" : kind === "bad" ? colors.danger : colors.warn;
  return (
    <View
      accessibilityRole={kind === "bad" ? "alert" : "text"}
      style={{ backgroundColor: bg, borderRadius: 10, padding: 12 }}
    >
      <Text style={{ color: fg, fontSize: 14 }}>{children}</Text>
    </View>
  );
}

export function Pill({ text, kind }: { text: string; kind: "ok" | "warn" | "bad" | "plain" }) {
  const fg =
    kind === "ok" ? colors.ok : kind === "warn" ? colors.warn : kind === "bad" ? colors.danger : colors.text2;
  return (
    <View style={{ borderRadius: 8, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: colors.bg }}>
      <Text style={{ color: fg, fontSize: 12, fontWeight: "600" }}>{text}</Text>
    </View>
  );
}

/** A six-digit authenticator code field. */
export function CodeInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Field
      label="Your authenticator code"
      value={value}
      onChangeText={(t) => onChange(t.replace(/\D/g, "").slice(0, 6))}
      keyboardType="number-pad"
      textContentType="oneTimeCode"
      autoComplete="one-time-code"
      maxLength={6}
      placeholder="123456"
    />
  );
}

const label = (k: string) =>
  k
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase())
    .replace(/\bGstin\b/g, "GSTIN");

/** Show a preview exactly as the agent sent it (text only). */
export function Details({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value === null || value === undefined || value === "") return <Text style={s.muted}>—</Text>;
  if (typeof value !== "object") return <Text style={s.body}>{String(value)}</Text>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <Text style={s.muted}>—</Text>;
    return (
      <View style={{ gap: 6 }}>
        {value.map((v, i) => (
          <View key={i} style={{ borderLeftWidth: 2, borderLeftColor: colors.hairline, paddingLeft: 8 }}>
            <Details value={v} depth={depth + 1} />
          </View>
        ))}
      </View>
    );
  }
  return (
    <View style={{ gap: 4 }}>
      {Object.entries(value as Record<string, unknown>).map(([k, v]) => (
        <View
          key={k}
          style={typeof v === "object" && v !== null ? { gap: 2 } : { flexDirection: "row", gap: 8 }}
        >
          <Text style={[s.muted, { minWidth: 110 }]}>{label(k)}</Text>
          <View style={{ flex: 1 }}>
            <Details value={v} depth={depth + 1} />
          </View>
        </View>
      ))}
    </View>
  );
}
