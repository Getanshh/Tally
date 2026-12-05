/**
 * Turns one cloud request into one response, and records it in the agent's history.
 * Phase 1: read-only. Every write operation is refused here, whatever the cloud sends.
 */
import { TallyError, TallyTimeoutError, TallyUnreachableError } from "@tally-bridge/tally-client";
import type { Request, Response } from "@tally-bridge/protocol";
import type { History } from "./history";
import { QueryError, type TallyService } from "./tally-service";

type ErrorCode = NonNullable<Response["error"]>["code"];

const WRITE_OPS = new Set(["prepare", "execute", "decide", "applyPolicy"]);

export class RequestHandler {
  constructor(
    private readonly tally: TallyService,
    private readonly history: History,
  ) {}

  async handle(req: Request): Promise<Response> {
    const started = Date.now();
    const op = req.operation;
    const done = (ok: boolean, data?: unknown, error?: { code: ErrorCode; message: string }): Response => {
      const durationMs = Date.now() - started;
      if (op.op !== "history") {
        this.history.append({
          userId: req.actor?.userId ?? null,
          via: req.actor?.via ?? "system",
          source: req.actor?.source ?? null,
          summary: req.actor?.summary ?? null,
          op: op.op === "read" ? `read:${op.params.query}` : op.op,
          detail: op.op === "read" ? { ...op.params } : {},
          status: ok ? "ok" : error?.code === "NOT_ALLOWED" ? "refused" : "error",
          durationMs,
          error: error?.message ?? null,
        });
      }
      return { type: "response", id: req.id, ok, durationMs, ...(ok ? { data } : { error }) };
    };

    try {
      if (WRITE_OPS.has(op.op)) {
        return done(false, undefined, {
          code: "NOT_ALLOWED",
          message: "This agent is read-only for now: writing to Tally arrives in the next phase.",
        });
      }
      switch (op.op) {
        case "health":
          return done(true, await this.tally.health());
        case "read":
          return done(true, await this.tally.read(op.params));
        case "history":
          return done(
            true,
            this.history.list({
              limit: op.params.limit,
              ...(op.params.beforeSeq !== undefined ? { beforeSeq: op.params.beforeSeq } : {}),
              ...(op.params.userId !== undefined ? { userId: op.params.userId } : {}),
            }),
          );
        default:
          return done(false, undefined, {
            code: "NOT_ALLOWED",
            message: `Operation "${op.op}" isn't available.`,
          });
      }
    } catch (err) {
      if (err instanceof QueryError) return done(false, undefined, { code: err.code, message: err.message });
      if (err instanceof TallyUnreachableError)
        return done(false, undefined, { code: "TALLY_UNREACHABLE", message: err.message });
      if (err instanceof TallyTimeoutError)
        return done(false, undefined, { code: "TALLY_TIMEOUT", message: err.message });
      if (err instanceof TallyError)
        return done(false, undefined, { code: "TALLY_ERROR", message: err.message });
      return done(false, undefined, {
        code: "INTERNAL",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
