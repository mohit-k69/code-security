/**
 * Line numbers for findings.
 *
 * The model reads each file with its line numbers shown ("12| code"), so it can report
 * lines exactly. As a second check, a reported line is moved to where the quoted code
 * really is when the line it names does not hold any of that code.
 */

export interface NumberedFile {
  path: string;
  content?: string;
}

/** "a\nb" -> "1| a\n2| b". */
export function numberLines(content: string): string {
  return content.split("\n").map((line, i) => `${i + 1}| ${line}`).join("\n");
}

const NUMBER_PREFIX = /^[ \t]*\d+\|[ ]?/;

/**
 * Remove "12| " prefixes the model copied from the numbered prompt into a snippet.
 * Only when every non-empty line has one, so code that happens to start with "1|" is left alone.
 */
export function stripLineNumbers(snippet: string): string {
  const lines = snippet.split("\n");
  const nonEmpty = lines.filter(l => l.trim().length > 0);
  if (nonEmpty.length === 0 || !nonEmpty.every(l => NUMBER_PREFIX.test(l))) return snippet;
  return lines.map(l => l.replace(NUMBER_PREFIX, "")).join("\n");
}

const normalizePath = (p: string) => (p || "").replace(/^(\.\/|\/)/, "").trim();

export function findFile(files: NumberedFile[], path: string): NumberedFile | undefined {
  const want = normalizePath(path);
  if (!want) return undefined;
  return files.find(f => normalizePath(f.path) === want)
    ?? files.find(f => {
      const have = normalizePath(f.path);
      return have.endsWith("/" + want) || want.endsWith("/" + have);
    });
}

/** Snippet lines worth looking for: long enough not to match unrelated code like "}" or "});". */
function distinctiveLines(snippet: string): string[] {
  return snippet
    .split("\n")
    .map(l => l.trim())
    .filter(l => l.replace(/[^A-Za-z0-9]/g, "").length >= 4 && !l.startsWith("..."));
}

/**
 * The line (1-based) where the snippet's code is, nearest to the reported line.
 * Returns the reported line when it already holds part of the snippet, or when the
 * snippet's code is not found in the file.
 */
export function snapLine(content: string | undefined, reportedLine: number, snippet: string): number {
  if (!content || !snippet) return reportedLine;
  const wanted = distinctiveLines(snippet);
  if (wanted.length === 0) return reportedLine;

  const fileLines = content.split("\n").map(l => l.trim());
  const holdsSnippet = (lineText: string) =>
    lineText.length > 0 && wanted.some(w => lineText.includes(w) || (lineText.length >= 8 && w.includes(lineText)));

  const current = fileLines[reportedLine - 1];
  if (current !== undefined && holdsSnippet(current)) return reportedLine;

  let best = reportedLine;
  let bestDistance = Infinity;
  fileLines.forEach((text, i) => {
    if (!holdsSnippet(text)) return;
    const distance = Math.abs(i + 1 - reportedLine);
    if (distance < bestDistance) {
      best = i + 1;
      bestDistance = distance;
    }
  });
  return best;
}
