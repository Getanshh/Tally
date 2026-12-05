/** Result of checking a proposal against Tally's masters. */

export interface Issue {
  /** Which part of the proposal, e.g. "entries[1].ledger". */
  field: string;
  message: string;
  /** Exact Tally names to choose from, when a name didn't match (safety rule 3). */
  candidates?: string[];
}

export type Checked<T> =
  { ok: true; value: T; warnings: string[] } | { ok: false; issues: Issue[]; warnings: string[] };

export function issuesText(issues: readonly Issue[]): string {
  return issues
    .map((i) => `${i.message}${i.candidates?.length ? ` Did you mean: ${i.candidates.join("; ")}?` : ""}`)
    .join(" ");
}
