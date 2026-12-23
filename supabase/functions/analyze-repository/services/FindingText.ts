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
/** A block longer than this is cut to the lines around the finding. */
const BLOCK_MAX_LINES = 60;
const BLOCK_WINDOW = 25;
/** How far up to look for the start of the block that holds the finding. */
const BLOCK_CLIMB_LIMIT = 120;

/** A line that starts a function, method, class or route handler, in the common languages. */
const DECLARATION = new RegExp([
  String.raw`^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:def|class|function\*?|fn|func|sub|interface|impl)\b`,
  String.raw`^\s*(?:public|private|protected|internal|static|override)\b`,
  String.raw`^\s*(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\(|[\w$]+\s*=>)`,
  String.raw`^\s*(?:async\s+)?(?!(?:if|for|while|switch|catch|return)\b)[\w$]+\s*\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$`,
  String.raw`^\s*(?:app|router|server|api)\.\w+\(`,
].join("|"));

function indentOf(line: string): number {
  return (line.match(/^[ \t]*/)?.[0] ?? "").replace(/\t/g, "    ").length;
}

/**
 * The first and last line (0-based) of the function or block that holds line idx, found from
 * indentation; null when the line is at the top level or no start is found nearby.
 */
function enclosingBlock(lines: string[], idx: number): [number, number] | null {
  let start = -1;
  if (DECLARATION.test(lines[idx])) {
    start = idx;
  } else {
    let level = indentOf(lines[idx]);
    if (level === 0) return null;
    for (let i = idx - 1; i >= 0 && idx - i <= BLOCK_CLIMB_LIMIT; i--) {
      if (!lines[i].trim()) continue;
      const ind = indentOf(lines[i]);
      if (ind >= level) continue;
      level = ind;
      if (DECLARATION.test(lines[i]) || ind === 0) { start = i; break; }
    }
    if (start < 0) return null;
  }
  const base = indentOf(lines[start]);
  const bodyStart = start;
  // "export function GET(\n  req,\n) {": the block starts at the signature, not at ") {".
  while (start > 0 && /^\s*\)/.test(lines[start])) {
    let k = start - 1;
    while (k > 0 && (!lines[k].trim() || indentOf(lines[k]) > base)) k--;
    if (indentOf(lines[k]) !== base) break;
    start = k;
  }
  let end = bodyStart;
  for (let j = bodyStart + 1; j < lines.length; j++) {
    if (!lines[j].trim()) continue;
    if (indentOf(lines[j]) <= base) {
      if (/^\s*(?:[}\])]|end\b)/.test(lines[j])) end = j;
      break;
    }
    end = j;
  }
  return end >= idx ? [start, end] : null;
}

/**
 * The real lines of the file for a finding, numbered ("12| code"): the whole function or block
 * that holds the finding's line, so the report shows the faulty code in full, or the lines just
 * around it when the line is at the top level. Taken from the redacted copy the model saw, so it
 * holds no secret values.
 */
export function codeExcerpt(content: string | undefined, line: number): string | undefined {
  // A whole line number only: a fractional one from the model would index past the lines.
  if (!content || !Number.isInteger(line) || line < 1) return undefined;
  const lines = content.split("\n");
  if (line > lines.length) return undefined;
  const block = enclosingBlock(lines, line - 1);
  let from = Math.max(1, line - EXCERPT_RADIUS);
  let to = Math.min(lines.length, line + EXCERPT_RADIUS);
  if (block) {
    [from, to] = [block[0] + 1, block[1] + 1];
    if (to - from + 1 > BLOCK_MAX_LINES) {
      from = Math.max(from, line - BLOCK_WINDOW);
      to = Math.min(to, line + BLOCK_WINDOW);
    }
  }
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
