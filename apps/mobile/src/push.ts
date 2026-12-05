/**
 * Push notifications: the phone asks permission, gets its Expo push token and registers it with
 * the cloud for this company. Messages say only that something is waiting (no Tally data).
 * VERIFY-ON-DEVICE (M2): needs an EAS project ID and, for iOS, an APNs key in the Expo account.
 */
import { Platform } from "react-native";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import type { Api } from "@tally-bridge/app-client";
import { EAS_PROJECT_ID } from "./config";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export async function registerForPush(api: Api, companyId: string): Promise<string | null> {
  if (!Device.isDevice || !EAS_PROJECT_ID || EAS_PROJECT_ID.startsWith("SET-")) return null;
  if (Platform.OS === "android")
    await Notifications.setNotificationChannelAsync("approvals", {
      name: "Approvals",
      importance: Notifications.AndroidImportance.HIGH,
    });
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== "granted") status = (await Notifications.requestPermissionsAsync()).status;
  if (status !== "granted") return null;
  const token = (await Notifications.getExpoPushTokenAsync({ projectId: EAS_PROJECT_ID })).data;
  await api(`/companies/${companyId}/push-tokens`, {
    body: { token, platform: Platform.OS === "ios" ? "ios" : "android" },
  });
  return token;
}

export async function unregisterPush(api: Api, companyId: string, token: string): Promise<void> {
  await api(`/companies/${companyId}/push-tokens`, { method: "DELETE", body: { token } }).catch(
    () => undefined,
  );
}

/** Open the right screen when a notification is tapped. */
export function onNotificationTap(go: (screen: "approvals" | "mine") => void): () => void {
  const sub = Notifications.addNotificationResponseReceivedListener((r) => {
    const screen = (r.notification.request.content.data as { screen?: string } | undefined)?.screen;
    go(screen === "mine" ? "mine" : "approvals");
  });
  return () => sub.remove();
}
