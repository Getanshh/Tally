// Builds the TallyBridge agent as ONE executable for the platform it runs on (Node "single
// executable application"): bundle with esbuild, make the SEA blob, inject it into a copy of node.
// On Windows (CI) this makes dist/agent/tallybridge-agent.exe, which the installer
// (packaging/agent) wraps as a Windows service. Signing happens afterwards, in CI.
//
//   node scripts/build-agent.mjs
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist", "agent");
const win = process.platform === "win32";
const mac = process.platform === "darwin";
const exe = join(out, win ? "tallybridge-agent.exe" : "tallybridge-agent");
const [major] = process.versions.node.split(".").map(Number);
if (major < 22)
  throw new Error(`Node 22 or later is needed to build the agent (node:sqlite); this is ${process.version}.`);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const version = JSON.parse(readFileSync(join(root, "apps/agent/package.json"), "utf8")).version;
await build({
  entryPoints: [join(root, "apps/agent/src/main.ts")],
  outfile: join(out, "agent.cjs"),
  bundle: true,
  platform: "node",
  target: `node${major}`,
  format: "cjs",
  // ws loads these native speed-ups only if present; the agent works without them.
  external: ["bufferutil", "utf-8-validate"],
  legalComments: "eof",
  logLevel: "warning",
});
console.log(`bundled agent ${version} → dist/agent/agent.cjs`);

const seaConfig = join(out, "sea-config.json");
writeFileSync(
  seaConfig,
  JSON.stringify({
    main: join(out, "agent.cjs"),
    output: join(out, "sea-prep.blob"),
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
  }),
);
execFileSync(process.execPath, ["--experimental-sea-config", seaConfig], { stdio: "inherit" });

copyFileSync(process.execPath, exe);
if (mac) execFileSync("codesign", ["--remove-signature", exe]);
const postject = createRequire(import.meta.url).resolve("postject/dist/cli.js");
execFileSync(
  process.execPath,
  [
    postject,
    exe,
    "NODE_SEA_BLOB",
    join(out, "sea-prep.blob"),
    "--sentinel-fuse",
    "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
    ...(mac ? ["--macho-segment-name", "NODE_SEA"] : []),
  ],
  { stdio: "inherit" },
);
if (mac) execFileSync("codesign", ["--sign", "-", exe]);
copyFileSync(join(root, "packaging/agent/THIRD-PARTY-NOTICES.txt"), join(out, "THIRD-PARTY-NOTICES.txt"));
rmSync(join(out, "sea-prep.blob"));
rmSync(seaConfig);
console.log(`✓ ${exe}`);
