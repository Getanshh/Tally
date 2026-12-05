/**
 * SAFETY RULE 1, enforced without relying on lint: only apps/agent (and packages/poster itself)
 * may reference the posting package or the raw, write-capable Tally transport.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWED = ["apps/agent/", "packages/poster/", "packages/tally-client/", "test/architecture.test.ts"];
const FORBIDDEN = [
  /@tally-bridge\/poster\b/,
  /@tally-bridge\/tally-client\/transport\b/,
  /tally-client\/src\/transport/,
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(name)) out.push(p);
  }
  return out;
}

describe("architecture: who may write to Tally", () => {
  it("no code outside apps/agent and packages/poster references the poster or raw transport", () => {
    const offenders: string[] = [];
    for (const dir of ["apps", "packages", "scripts", "test"]) {
      let files: string[] = [];
      try {
        files = walk(join(root, dir));
      } catch {
        continue;
      }
      for (const f of files) {
        const rel = relative(root, f).replace(/\\/g, "/");
        if (ALLOWED.some((a) => rel.startsWith(a))) continue;
        const text = readFileSync(f, "utf8");
        for (const re of FORBIDDEN) if (re.test(text)) offenders.push(`${rel} matches ${re}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
