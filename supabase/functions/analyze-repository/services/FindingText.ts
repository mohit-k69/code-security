/**
 * Small rules that keep a finding's text tied to the code it was given.
 */

/**
 * Parent CWEs that cover many different problems. When a finding also has a more precise
 * CWE, the broad one adds nothing and can pull in the wrong explanation (CWE-330 "insufficient
 * randomness" next to CWE-323 "nonce reuse" made the report talk about guessable reset links).
 * Also never a reason on its own to merge two findings (FindingAggregator).
 */
export const BROAD_CWES = new Set([
  "CWE-16", "CWE-20", "CWE-200", "CWE-284", "CWE-330", "CWE-664", "CWE-693", "CWE-707", "CWE-710",
]);

/** "cwe-323" / "CWE 323" / "323" -> "CWE-323"; anything else is dropped. */
function normalizeCwe(raw: unknown): string | null {
  const id = String(raw ?? "").toUpperCase().match(/(\d+)/)?.[1];
  return id ? `CWE-${id}` : null;
}

/** Unique, normalised CWEs, with broad parents dropped when a precise CWE is present. */
export function preciseCwes(cwes: unknown[] | undefined): string[] {
  const unique = Array.from(new Set((cwes ?? []).map(normalizeCwe).filter((c): c is string => !!c)));
  const precise = unique.filter(c => !BROAD_CWES.has(c));
  return precise.length > 0 ? precise : unique;
}

/** Lines of a quote worth looking for: not "}" or "...", and not redacted secrets. */
function quoteLines(snippet: string): string[] {
  return snippet
    .split("\n")
    .map(l => l.trim())
    .filter(l => l.replace(/[^A-Za-z0-9]/g, "").length >= 4 && !l.startsWith("...") && !/REDACTED/i.test(l));
}

/**
 * Is the quoted code really in the file? `undefined` when there is nothing to check
 * (no file content, or a quote with no distinctive line).
 */
export function quoteInFile(content: string | undefined, snippet: string): boolean | undefined {
  if (!content) return undefined;
  const wanted = quoteLines(snippet);
  if (wanted.length === 0) return undefined;
  const fileLines = content.split("\n").map(l => l.trim()).filter(Boolean);
  return wanted.some(w => fileLines.some(l => l.includes(w) || (l.length >= 8 && w.includes(l))));
}

const EXCERPT_RADIUS = 2;
const EXCERPT_MAX_LINE = 240;

/**
 * The real lines of the file around a finding's line, numbered ("12| code"), so the report
 * shows the code itself rather than only what the model chose to quote. Taken from the
 * redacted copy the model saw, so it holds no secret values.
 */
export function codeExcerpt(content: string | undefined, line: number): string | undefined {
  if (!content || !Number.isFinite(line) || line < 1) return undefined;
  const lines = content.split("\n");
  if (line > lines.length) return undefined;
  const from = Math.max(1, line - EXCERPT_RADIUS);
  const to = Math.min(lines.length, line + EXCERPT_RADIUS);
  const out: string[] = [];
  for (let n = from; n <= to; n++) {
    const text = lines[n - 1];
    out.push(`${n}| ${text.length > EXCERPT_MAX_LINE ? text.slice(0, EXCERPT_MAX_LINE) + " …" : text}`);
  }
  // Trim blank lines at either end.
  while (out.length > 1 && /^\d+\| \s*$/.test(out[0])) out.shift();
  while (out.length > 1 && /^\d+\| \s*$/.test(out[out.length - 1])) out.pop();
  return out.join("\n");
}
