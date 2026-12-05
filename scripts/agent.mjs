// Runs the TallyBridge agent. `--mock` points it at the pretend Tally started by `pnpm dev`.
// Everything else (e.g. --enrol CODE) is passed to the agent.
import { spawn } from "node:child_process";

const args = process.argv.slice(2).filter((a) => a !== "--");
const mock = args.includes("--mock");
const rest = args.filter((a) => a !== "--mock");
const env = { ...process.env };
if (mock) {
  env.TALLY_PORT ??= "9900";
  env.TALLY_COMPANY ??= "Charliee TEST (Synthetic)";
  env.TALLYBRIDGE_DATA_DIR ??= "agent-data/mock";
}
const child = spawn("pnpm", ["--filter", "@tally-bridge/agent", "start", ...rest], {
  shell: true,
  env,
  stdio: "inherit",
});
child.on("exit", (code) => process.exit(code ?? 0));
