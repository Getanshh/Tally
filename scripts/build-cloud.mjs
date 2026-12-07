// Production build of the cloud: bundles apps/cloud and the workspace packages it uses into
// dist/cloud/server.mjs. Third-party packages stay external and come from `pnpm deploy` (Dockerfile).
//
//   node scripts/build-cloud.mjs
import { build } from "esbuild";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist", "cloud");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(root, "apps/cloud/src/main.ts")],
  outfile: join(out, "server.mjs"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: "linked",
  legalComments: "eof",
  logLevel: "warning",
  plugins: [
    {
      name: "third-party-external",
      setup(b) {
        // Bundle our own packages (TypeScript sources); leave npm packages to node_modules.
        b.onResolve({ filter: /^[^./]/ }, (args) =>
          args.path.startsWith("@tally-bridge/") ? undefined : { path: args.path, external: true },
        );
      },
    },
  ],
});
console.log("✓ dist/cloud/server.mjs");
