// One command for local development: pretend Tally (port 9900), cloud (8787), desktop app (5173).
// Then, in a second terminal: `pnpm agent:mock --enrol <CODE>` (or `pnpm agent --enrol <CODE>` for real Tally).
import { spawn } from "node:child_process";

const colours = { "mock-tally": 35, cloud: 36, desktop: 32 };
const run = (name, args) => {
  const child = spawn(["pnpm", ...args].join(" "), {
    shell: true,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const prefix = `\x1b[${colours[name]}m${name.padEnd(10)}\x1b[0m│ `;
  const out = (buf) => process.stdout.write(buf.toString().replace(/^(?=.)/gm, prefix));
  child.stdout.on("data", out);
  child.stderr.on("data", out);
  child.on("exit", (code) => out(Buffer.from(`exited (${code})\n`)));
  return child;
};

const children = [
  run("mock-tally", ["--filter", "@tally-bridge/mock-tally", "start", "--port", "9900"]),
  run("cloud", ["--filter", "@tally-bridge/cloud", "start"]),
  run("desktop", ["--filter", "@tally-bridge/desktop", "dev"]),
];
console.log(
  "\nTallyBridge dev: open http://localhost:5173  (cloud http://localhost:8787, pretend Tally :9900)\nPress Ctrl+C to stop.\n",
);
const stop = () => {
  for (const c of children) c.kill();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
