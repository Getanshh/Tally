/**
 * Name matching. Safety rule 3: masters are matched EXACTLY; these helpers only find candidates
 * to show the user, and spot near-duplicates before a new party is created.
 */

export const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Rank names for a search: exact > starts with > all words contained. */
export function rankByName<T extends { name: string }>(
  items: readonly T[],
  text: string,
  limit: number,
): { matches: T[]; total: number } {
  const q = norm(text);
  const words = q.split(" ");
  const scored: [number, T][] = [];
  for (const it of items) {
    const n = norm(it.name);
    const score = n === q ? 0 : n.startsWith(q) ? 1 : words.every((w) => n.includes(w)) ? 2 : -1;
    if (score >= 0) scored.push([score, it]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name));
  return { matches: scored.slice(0, limit).map(([, it]) => it), total: scored.length };
}

/** Up to `limit` names that look like `text`, for "did you mean" answers. */
export function candidates(names: readonly string[], text: string, limit = 5): string[] {
  const ranked = rankByName(
    names.map((name) => ({ name })),
    text,
    limit,
  ).matches.map((m) => m.name);
  if (ranked.length >= limit) return ranked;
  const q = norm(text);
  // Names the text contains ("Domestic Sales" → "Domestic").
  const inside = names.filter((n) => !ranked.includes(n) && norm(n).length >= 3 && q.includes(norm(n)));
  const key = partyKey(text);
  const close = names
    .filter((n) => !ranked.includes(n) && !inside.includes(n))
    .map((n) => [similarity(partyKey(n), key), n] as const)
    .filter(([s]) => s >= 0.75)
    .sort((a, b) => b[0] - a[0])
    .map(([, n]) => n);
  const found = [...ranked, ...inside, ...close];
  // A short list to choose from (godowns, sales ledgers…) is shown whole when nothing looks close.
  if (found.length === 0 && names.length <= limit) return [...names];
  return found.slice(0, limit);
}

const NOISE_WORDS = new Set([
  "m/s",
  "ms",
  "the",
  "pvt",
  "private",
  "ltd",
  "limited",
  "llp",
  "co",
  "company",
  "corp",
  "corporation",
  "inc",
]);

/** A name reduced to what makes it distinct: "M/s. Shah & Co. Pvt Ltd" → "shahand". */
export function partyKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9/ ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !NOISE_WORDS.has(w))
    .join("")
    .replace(/\//g, "");
}

/** Levenshtein distance (small strings only). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length]!;
}

/** 1 = identical, 0 = nothing in common. */
export function similarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  return max === 0 ? 1 : 1 - editDistance(a, b) / max;
}

/**
 * Two party names that a person would take for the same party: equal once punctuation, "&"/"and"
 * and words like "Pvt Ltd" are ignored, or one or two typing slips apart.
 */
export function looksLikeSameParty(a: string, b: string): boolean {
  const ka = partyKey(a);
  const kb = partyKey(b);
  if (!ka || !kb) return norm(a) === norm(b);
  if (ka === kb) return true;
  return Math.min(ka.length, kb.length) >= 6 && similarity(ka, kb) >= 0.85;
}
