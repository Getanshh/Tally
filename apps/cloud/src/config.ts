export interface CloudConfig {
  port: number;
  /** Public base URL (https in production). Used for OAuth metadata and the MCP endpoint. */
  publicUrl: string;
  /** PostgreSQL connection string. When absent, an embedded PostgreSQL (PGlite) is used. */
  databaseUrl: string | null;
  /** PGlite data directory, or "memory" for tests. */
  pgliteDir: string;
  /** Origins allowed to call the API from a browser (desktop app in dev, Electron later). */
  allowedOrigins: string[];
  trialDays: number;
  /** Send push notifications through Expo (PUSH_ENABLED=true); EXPO_ACCESS_TOKEN if the project requires it. */
  push?: { enabled: boolean; expoAccessToken: string | null };
  /** SHA-256 (hex) of the operator portal token; the portal is off when unset. */
  operatorTokenSha256?: string | null;
  /** SHA-256 (hex) of the token for /metrics; off when unset. */
  metricsTokenSha256?: string | null;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): CloudConfig {
  const port = Number(env.PORT ?? 8787);
  return {
    port,
    publicUrl: (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, ""),
    databaseUrl: env.DATABASE_URL?.trim() || null,
    pgliteDir: env.PGLITE_DIR ?? "./data/cloud-db",
    allowedOrigins: (env.ALLOWED_ORIGINS ?? "http://localhost:5173")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    trialDays: Number(env.TRIAL_DAYS ?? 30),
    push: { enabled: env.PUSH_ENABLED === "true", expoAccessToken: env.EXPO_ACCESS_TOKEN?.trim() || null },
    operatorTokenSha256: /^[0-9a-fA-F]{64}$/.test(env.OPERATOR_TOKEN_SHA256 ?? "")
      ? env.OPERATOR_TOKEN_SHA256!.toLowerCase()
      : null,
    metricsTokenSha256: /^[0-9a-fA-F]{64}$/.test(env.METRICS_TOKEN_SHA256 ?? "")
      ? env.METRICS_TOKEN_SHA256!.toLowerCase()
      : null,
  };
}
