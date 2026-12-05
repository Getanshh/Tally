# TallyBridge

**Claude is the interface. TallyBridge is the control centre, permission manager and execution bridge. Tally Prime is the accounting engine.** A multi-business product; see [`docs/PRODUCT.md`](docs/PRODUCT.md).

Lets Claude read data from TallyPrime and prepare purchase orders and invoices **without ever
posting an unreviewed entry**. Claude only creates _proposals_; a person approves each one in a
desktop app before it is posted, and every posted voucher is read back and verified.

> **Status: Phase 1 in progress (read-only).** Cloud, Claude connector, agent and desktop app run locally; nothing writes to Tally yet. Try it: [`docs/LOCAL-TESTING.md`](docs/LOCAL-TESTING.md).

- Rules every contributor (human or Claude) must follow: [`CLAUDE.md`](CLAUDE.md)
- Product specification: [`docs/PRODUCT.md`](docs/PRODUCT.md)
- Architecture (current): [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Original brief: [`docs/SPEC.md`](docs/SPEC.md)
- Business decisions: [`docs/DECISIONS.md`](docs/DECISIONS.md)
- Windows/Tally setup and fixture capture: [`docs/SETUP-WINDOWS.md`](docs/SETUP-WINDOWS.md)
- Things still to confirm on real Tally: [`docs/VERIFY.md`](docs/VERIFY.md)
- MCP tools (planned): [`docs/TOOLS.md`](docs/TOOLS.md)

## Development

Requires Node 22.5+ (the agent uses `node:sqlite`) and pnpm 10 (`corepack enable`).

```bash
pnpm install
pnpm check       # lint, format check, typecheck, tests
pnpm dev         # pretend Tally + cloud + desktop app (http://localhost:5173)
pnpm agent:mock --enrol <CODE>   # in a second terminal
```
