// Small fuzzy-ish matcher: every query token must match (substring or subsequence) in the haystack.

export function tokenize(q: string): string[] {
  return q
    .toLowerCase()
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** Subsequence match constrained to a compact window (tolerates typos/missing letters, not scattered hits). */
function subsequence(hay: string, needle: string): boolean {
  const maxSpan = Math.ceil(needle.length * 1.6) + 1;
  let start = hay.indexOf(needle[0]);
  while (start >= 0) {
    let i = 1;
    let j = start + 1;
    for (; j < hay.length && i < needle.length && j - start < maxSpan; j++) if (hay[j] === needle[i]) i++;
    if (i === needle.length) return true;
    start = hay.indexOf(needle[0], start + 1);
  }
  return false;
}

export interface Haystack {
  primary: string; // title, lowercase
  secondary: string; // id/tags/theme/source etc., lowercase
  tertiary?: string; // description
}

/** Returns score > 0 on match, 0 if no match. */
export function scoreMatch(h: Haystack, tokens: string[]): number {
  if (!tokens.length) return 1;
  let score = 0;
  for (const t of tokens) {
    let s = 0;
    const pi = h.primary.indexOf(t);
    if (pi === 0) s = 100;
    else if (pi > 0) s = h.primary[pi - 1] === ' ' ? 70 : 45;
    else if (h.secondary.includes(t)) s = 30;
    else if (h.tertiary && h.tertiary.includes(t)) s = 12;
    else if (t.length >= 3 && subsequence(h.primary, t)) s = 6;
    if (!s) return 0;
    score += s;
  }
  // prefer shorter titles for equal matches
  return score + Math.max(0, 20 - h.primary.length / 5);
}
