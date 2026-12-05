/**
 * Turns one cloud request into one response, and records it in the agent's history.
 * Phase 2 step 1: reads, plus `prepare` and `post` for Direct entries, decided by the Writer.
 * Approval operations (execute, decide, applyPolicy) are refused until Phase 3.
 */
import { TallyError, TallyTimeoutError, TallyUnreachableError } from "@tally-bridge/tally-client";
import type { Request, Response } from "@tally-bridge/protocol";
import type { History } from "./history";
import { QueryError, type TallyService } from "./tally-service";
import type { Writer, WriteOutcome } from "./writer";

type ErrorCode = NonNullable<Response["error"]>["code"];

const NOT_YET = new Set(["execute", "decide", "applyPolicy"]);

export class RequestHandler {
  constructor(
    private readonly tally: TallyService,
    private readonly history: History,
    private readonly writer: Writer,
  ) {}

  async handle(req: Request): Promise<Response> {
    const started = Date.now();
    const op = req.operation;
    let writeDetail: Record<string, unknown> | null = null;
    const done = (ok: boolean, data?: unknown, error?: { code: ErrorCode; message: string }): Response => {
      const durationMs = Date.now() - started;
      if (op.op !== "history") {
        const refused = error?.code === "NOT_ALLOWED" || error?.code === "POLICY_DENIED";
        this.history.append({
          userId: req.actor?.userId ?? null,
          via: req.actor?.via ?? "system",
          source: req.actor?.source ?? null,
          summary: req.actor?.summary ?? null,
          op: op.op === "read" ? `read:${op.params.query}` : op.op,
          detail:
            op.op === "read"
              ? { ...op.params }
              : op.op === "prepare"
                ? { proposal: op.params.proposal, ...(writeDetail ?? {}) }
                : (writeDetail ?? {}),
          status: ok ? "ok" : refused ? "refused" : "error",
          durationMs,
          error: error?.message ?? null,
        });
      }
      return { type: "response", id: req.id, ok, durationMs, ...(ok ? { data } : { error }) };
    };
    const fromWrite = (w: WriteOutcome): Response => {
      writeDetail = w.detail;
      return w.ok ? done(true, w.data) : done(false, undefined, { code: w.code, message: w.message });
    };

    try {
      if (NOT_YET.has(op.op)) {
        return done(false, undefined, {
          code: "NOT_ALLOWED",
          message: "Approvals and policy changes arrive in a later version of TallyBridge.",
        });
      }
      switch (op.op) {
        case "health":
          return done(true, { ...(await this.tally.health()), writes: this.writer.policySummary });
        case "read":
          if (op.params.query === "entryStatus") {
            if (!req.actor) return done(false, undefined, { code: "BAD_REQUEST", message: "Who is asking?" });
            return fromWrite(this.writer.status(op.params.previewId, req.actor.userId));
          }
          return done(true, await this.tally.read(op.params));
        case "prepare":
          if (req.actor && req.actor.userId !== op.params.requestedBy)
            return done(false, undefined, {
              code: "NOT_ALLOWED",
              message: "requestedBy doesn't match the caller.",
            });
          return fromWrite(await this.writer.prepare(op.params));
        case "post":
          if (req.actor && req.actor.userId !== op.params.requestedBy)
            return done(false, undefined, {
              code: "NOT_ALLOWED",
              message: "requestedBy doesn't match the caller.",
            });
          return fromWrite(await this.writer.post(op.params));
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
