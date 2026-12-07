// Builds the shell: the desktop app (vite) with the cloud address baked in, and the Electron main
// process bundled to dist/main.cjs. TALLYBRIDGE_CLOUD_URL sets the cloud (default: local dev cloud).
import { build } from "esbuild";
import { execSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const cloud = process.env.TALLYBRIDGE_CLOUD_URL ?? "http://localhost:8787";
execSync("pnpm --filter @tally-bridge/desktop build", {
  stdio: "inherit",
  env: { ...process.env, TALLYBRIDGE_CLOUD_URL: cloud },
});
await build({
  entryPoints: [join(here, "src/main.ts")],
  outfile: join(here, "dist/main.cjs"),
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  external: ["electron", "electron-updater"],
  define: { __CLOUD_URL__: JSON.stringify(cloud) },
  logLevel: "warning",
});
console.log(`✓ desktop shell built for ${cloud}`);
