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
// One quoted command string: Windows needs a shell to run pnpm.cmd, and passing an args array
// together with shell: true is deprecated in recent Node versions (DEP0190).
const quote = (a) => (/^[\w@./:=-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);
const command = ["pnpm", "--filter", "@tally-bridge/agent", "start", ...rest].map(quote).join(" ");
const child = spawn(command, { shell: true, env, stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 0));
