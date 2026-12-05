/**
 * TallyBridge cloud. Local development:
 *   pnpm cloud            (embedded PostgreSQL in ./data/cloud-db, http://localhost:8787)
 * Production: set DATABASE_URL, PUBLIC_URL (https), ALLOWED_ORIGINS.
 */
import { resolve } from "node:path";
import { configFromEnv } from "./config";
import { startCloud } from "./server";

const cfg = configFromEnv();
if (!cfg.databaseUrl && cfg.pgliteDir !== "memory")
  cfg.pgliteDir = resolve(process.env.INIT_CWD ?? process.cwd(), cfg.pgliteDir);
const cloud = await startCloud(cfg);
console.log(
  `TallyBridge cloud on ${cfg.publicUrl}  (database: ${cfg.databaseUrl ? "PostgreSQL" : `embedded, ${cfg.pgliteDir}`})`,
);
console.log(`Claude connector URL: ${cfg.publicUrl}/mcp`);
const stop = () => void cloud.close().then(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
