/**
 * The only code that sends imports (writes) to Tally. Only apps/agent may import this package
 * (safety rule 1: lint rule + test/architecture.test.ts).
 */
import { parseImportResult, type ImportResult } from "@tally-bridge/tally-client";
import type { TallyTransport } from "@tally-bridge/tally-client/transport";

export * from "./xml";
export * from "./compare";

export interface PostOutcome {
  result: ImportResult;
  /** Tally's raw response, kept in the history (safety rule 9). */
  raw: string;
  durationMs: number;
}

export class Poster {
  constructor(private readonly transport: TallyTransport) {}

  /**
   * Send one import. NEVER retried (safety rule 6): a timeout or dropped connection throws, and
   * the caller must treat the entry as "unknown" and look for its reference before any retry.
   */
  async send(xml: string): Promise<PostOutcome> {
    const res = await this.transport.post(xml, { retries: 0 });
    return { result: parseImportResult(res.text), raw: res.text, durationMs: res.durationMs };
  }
}
