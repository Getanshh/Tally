/**
 * Turns one cloud request into one response, and records it in the agent's history.
 * Reads; `prepare` and `post` for Direct entries, decided by the Writer; `pair` and `secure` for
 * the apps' end-to-end encrypted channel (devices, authenticators, permissions).
 * Approval operations (execute, decide) are refused until Phase 3.
 */
import { TallyError, TallyTimeoutError, TallyUnreachableError } from "@tally-bridge/tally-client";
import type { Request, Response } from "@tally-bridge/protocol";
import type { History } from "./history";
import type { ChannelOutcome, SecureChannel } from "./secure";
import { QueryError, type TallyService } from "./tally-service";
import type { Writer, WriteOutcome } from "./writer";

type ErrorCode = NonNullable<Response["error"]>["code"];

const NOT_YET = new Set(["execute", "decide"]);

export class RequestHandler {
  constructor(
    private readonly tally: TallyService,
    private readonly history: History,
    private readonly writer: Writer,
    private readonly channel: SecureChannel,
  ) {}

  async handle(req: Request): Promise<Response> {
    const started = Date.now();
    const op = req.operation;
    let writeDetail: Record<string, unknown> | null = null;
    let historyOp: string | null = null;
    const done = (ok: boolean, data?: unknown, error?: { code: ErrorCode; message: string }): Response => {
      const durationMs = Date.now() - started;
      if (op.op !== "history") {
        const refused = error?.code === "NOT_ALLOWED" || error?.code === "POLICY_DENIED";
        this.history.append({
          userId: req.actor?.userId ?? null,
          via: req.actor?.via ?? "system",
          source: req.actor?.source ?? null,
          summary: req.actor?.summary ?? null,
          op: historyOp ?? (op.op === "read" ? `read:${op.params.query}` : op.op),
          detail:
            op.op === "read"
              ? { ...op.params }
              : op.op === "prepare"
                ? { proposal: op.params.proposal, ...(writeDetail ?? {}) }
                : (writeDetail ?? {}),
          status: ok && writeDetail?.ok !== false ? "ok" : refused || ok ? "refused" : "error",
          durationMs,
          error: error?.message ?? null,
        });
      }
      return { type: "response", id: req.id, ok, durationMs, ...(ok ? { data } : { error }) };
    };
    const fromChannel = (c: ChannelOutcome): Response => {
      writeDetail = c.detail;
      historyOp = c.op ?? null;
      return c.ok ? done(true, c.data) : done(false, undefined, { code: c.code, message: c.message });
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
        case "pair":
          return fromChannel(await this.channel.pair(op.params, req.actor));
        case "secure":
          return fromChannel(await this.channel.secure(op.params, req.actor));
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
