/**
 * TallyBridge mobile (Phase 3): sign in, pair this phone with the company's agent, the Approval
 * Centre, history and push notifications. Like the desktop app it never talks to Tally: everything
 * about entries goes to the agent over the sealed channel (rules 1, 12, 13).
 */
import { useEffect, useState } from "react";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { ActivityIndicator, View } from "react-native";
import { createApi, type Membership, type User } from "@tally-bridge/app-client";
import { CLOUD_URL } from "./config";
import { session } from "./storage";
import { SignIn } from "./screens/SignIn";
import { Home } from "./screens/Home";
import { colors, s } from "./ui";

export const api = createApi(`${CLOUD_URL}/api`, session.get);
export interface Me {
  user: User;
  companies: Membership[];
}

export function App() {
  const [booting, setBooting] = useState(true);
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    void session
      .load()
      .then((t) => (t ? api<Me>("/me").then(setMe) : undefined))
      .catch(() => session.set(null))
      .finally(() => setBooting(false));
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <SafeAreaView style={s.screen}>
        {booting ? (
          <View style={{ flex: 1, justifyContent: "center" }}>
            <ActivityIndicator color={colors.accent} />
          </View>
        ) : me ? (
          <Home
            me={me}
            signOut={() => {
              void api("/logout", { body: {} }).catch(() => undefined);
              void session.set(null);
              setMe(null);
            }}
          />
        ) : (
          <SignIn onDone={setMe} />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
