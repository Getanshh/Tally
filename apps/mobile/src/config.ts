import Constants from "expo-constants";

/** The TallyBridge cloud: EXPO_PUBLIC_CLOUD_URL at build time, else app.json `extra.cloudUrl`. */
const extra = (Constants.expoConfig?.extra ?? {}) as { cloudUrl?: string; eas?: { projectId?: string } };
export const CLOUD_URL = (process.env.EXPO_PUBLIC_CLOUD_URL ?? extra.cloudUrl ?? "").replace(/\/$/, "");
export const EAS_PROJECT_ID = extra.eas?.projectId ?? null;
