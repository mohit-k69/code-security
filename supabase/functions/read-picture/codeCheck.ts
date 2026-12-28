/**
 * A second look at text read from a picture: is it code?
 *
 * The AI reader already sorts each picture into code, other text or no text. This check is a
 * backstop for when it calls ordinary writing "code" (notes, a letter, a recipe, in any
 * language): only code may be scanned. It judges the shape of the text, not its words, so it
 * works for every programming and human language:
 *
 * - Code lines carry structure prose doesn't: = ( ) { } ; operators, tags, keys, keywords
 *   at the start of a line, indentation.
 * - Prose lines are runs of plain words, often ending in . ! ? (or 。 । and the like).
 * - Comment lines count for neither: a picture of comments alone holds nothing to scan.
 *
 * It is built never to turn real code away: text passes as soon as a fair share of its lines
 * have code structure.
 */

export interface CodeCheck {
  isCode: boolean;
  codeLines: number;
  proseLines: number;
  /** Lines that are neither comments nor blank. */
  lines: number;
}

/** Keywords that start a line of code and rarely start a line of writing. */
const KEYWORD_START = new RegExp(
  "^(?:import|export|def|function|func|fn|const|var|val|elif|elsif|foreach|endif|endfor|fi|esac|" +
    "public|private|protected|internal|static|namespace|require|require_once|include|include_once|" +
    "interface|struct|enum|impl|trait|async|await|lambda|println|printf|echo|puts|typedef|void|" +
    "nonlocal|sudo|npm|npx|yarn|pnpm|pip|pip3|cargo|git|curl|wget|docker|kubectl|chmod|chown|mkdir|" +
    "unset|ssh|scp|psql|mysql)\\b"
);

/** Words that start code lines but also start sentences: code only with more structure. */
const SOFT_KEYWORD_START =
  /^(?:from|class|let|return|if|else|for|while|switch|case|try|catch|except|finally|throw|raise|package|use|using|module|type|new|delete|do|end|begin|then|with|assert|print|break|continue|pass|yield|set|local|declare|go|self|this|super|int|long|float|double|bool|boolean|char|string|auto|extern|unless|not|del|global|abstract|final)\b/;

const SQL_LINE =
  /^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH|GRANT|REVOKE|TRUNCATE)\b.*\b(?:FROM|INTO|SET|TABLE|WHERE|VALUES|ON|AS|INDEX|VIEW|TO)\b/i;
const SQL_DEFINITION =
  /^\s*(?:CREATE|ALTER|DROP)\s+(?:OR\s+REPLACE\s+)?(?:UNIQUE\s+)?(?:POLICY|TABLE|FUNCTION|INDEX|TRIGGER|VIEW|SCHEMA|EXTENSION|TYPE|ROLE|USER|DATABASE|SEQUENCE|PROCEDURE)\b/i;
/** SQL clauses written in capitals, followed by a name or value ("ON public.reviews", "FOR INSERT"). */
const SQL_CLAUSE =
  /^(?:(?:ON|TO|USING|WITH CHECK|WHERE|AND|OR|SET|VALUES|RETURNS|LANGUAGE|ORDER BY|GROUP BY|LIMIT|OFFSET|FROM|(?:LEFT |RIGHT |INNER |OUTER |CROSS )?JOIN)\s+[a-z_("'\d.$]|FOR\s+(?:SELECT|INSERT|UPDATE|DELETE|ALL|EACH)\b|(?:BEGIN|END|DECLARE|COMMIT|ROLLBACK)\s*;?\s*$)/;
/** A column or parameter with its SQL type ("p_user_id UUID,", "id uuid primary key"). */
const SQL_COLUMN =
  /^\s*"?[a-z_]\w*"?\s+(?:uuid|text|int|integer|bigint|smallint|serial|bigserial|boolean|bool|varchar|char|timestamptz|timestamp|date|jsonb|json|numeric|decimal|real|float|double precision|bytea|inet)(?:\(\d+(?:,\s*\d+)?\))?(?:\[\])?\s*(?:,|$|not\b|default\b|primary\b|references\b|unique\b|check\b|generated\b)/i;
const DOCKERFILE_LINE = /^(?:FROM|RUN|CMD|ENV|EXPOSE|COPY|ADD|WORKDIR|ENTRYPOINT|USER|ARG|LABEL|VOLUME|HEALTHCHECK)\s+\S/;
const ENV_LINE = /^(?:export\s+)?[A-Z][A-Z0-9_]*=\S*/;
const JSON_KEY_LINE = /^\s*"[^"]+"\s*:/;
const HTML_TAG = /<\/?[a-zA-Z][\w-]*(?:\s[^<>]*)?\/?>/;
const OPERATOR = /[\w\])'"`]\s*(?:=|:=|\+=|-=|\*=|\/=|%=|\|=|&=|\?\?=|==|===|!=|!==|<=|>=|=>|->|::|&&|\|\||<<|>>)\s*[^\s]/;
const CALL = /[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\([^()]*\)?/;
const MEMBER_CALL = /[\w\])]\.[A-Za-z_$][\w$]*\(/;
const SYMBOL_END = /[;{}(\[,\\]\s*$/;
const CLOSING_ONLY = /^[\s)}\];,>]+$/;
/** key: value in an object, map or YAML file (indented, or ending like a code line). */
const KEY_VALUE = /^\s*["']?[A-Za-z_$][\w$-]*["']?\??\s*:\s*\S/;
/** A YAML parent key ("jobs:") or list item ("- run: npm ci"). */
const YAML_KEY = /^(?:[a-z_][\w.-]*:\s*$|-\s+[a-z_][\w-]*:(?:\s|$))/;
/** One name, string or value per line, as in lists, arguments and unions. */
const LIST_ITEM = /^(?:[A-Za-z_$][\w$.]*|(["'`]).*\1|\d[\d_.]*|true|false|null|None|nil)\s*[,;)\]}]*\s*$/;
const UNION_MEMBER = /^\|\s*\S.*[^|]\s*$/;
const DECORATOR_OR_PROMPT = /^(?:@[A-Za-z_][\w.]*|\$\s+\S|>>>\s|#!\/)/;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*\/|\*(?:\s|$)|#(?!include|define|if|endif|pragma|!)|--\s|<!--|-->|"""|''')/;
/** Characters writing rarely uses: any one marks a line as more than plain words. */
const CODE_SYMBOL = /[{}()[\]=<>;$@|&*\\/^~`#]/;
/** A word of any language, with the punctuation sentences put around words. */
const WORD = /^["'“‘(«]*[\p{L}\p{M}][\p{L}\p{M}'’-]*[.,!?;:"'”’)»。、，．！？।]*$/u;
const SENTENCE_END = /[.!?。！？।؟]["'”’»)]*$/u;

function isCodeLine(line: string, indented: boolean): boolean {
  const trimmed = line.trim();
  if (CLOSING_ONLY.test(trimmed) || /^[)}\]]/.test(trimmed)) return true;
  if (SQL_DEFINITION.test(trimmed) || SQL_CLAUSE.test(trimmed) || SQL_COLUMN.test(trimmed)) return true;
  if (KEYWORD_START.test(trimmed) || DECORATOR_OR_PROMPT.test(trimmed)) return true;
  if (UNION_MEMBER.test(trimmed) || YAML_KEY.test(trimmed)) return true;
  if (KEY_VALUE.test(trimmed) && (indented || /[,;{[(]\s*$/.test(trimmed))) return true;
  if (indented && LIST_ITEM.test(trimmed) && (/[,;)\]}]\s*$/.test(trimmed) || /[_$A-Z0-9"'`]/.test(trimmed.slice(1)))) return true;
  if (SQL_LINE.test(trimmed) || DOCKERFILE_LINE.test(trimmed) || ENV_LINE.test(trimmed) || JSON_KEY_LINE.test(trimmed)) return true;
  if (HTML_TAG.test(trimmed) || OPERATOR.test(trimmed) || MEMBER_CALL.test(trimmed)) return true;
  if (SYMBOL_END.test(trimmed) && CODE_SYMBOL.test(trimmed)) return true;
  // A call such as print(x) or foo(bar), not words in brackets such as "word (see below)".
  if (CALL.test(trimmed) && !/\s\(/.test(trimmed.replace(/\b(?:if|for|while|switch|catch|return|and|or|not|in)\s\(/g, ""))) return true;
  if (SOFT_KEYWORD_START.test(trimmed)) {
    // "if x > 3:", "return result", "else:" are code; "if you need help, call us." is not.
    if (CODE_SYMBOL.test(trimmed) || /[:{]\s*$/.test(trimmed) || /^\w+$/.test(trimmed)) return true;
    if (indented && !SENTENCE_END.test(trimmed) && trimmed.split(/\s+/).length <= 6) return true;
  }
  return false;
}

function isProseLine(line: string): boolean {
  const trimmed = line.trim();
  if (CODE_SYMBOL.test(trimmed)) return false;
  const tokens = trimmed.split(/\s+/);
  const words = tokens.filter((token) => WORD.test(token)).length;
  // Writing in scripts without spaces between words (Chinese, Japanese, Thai) is one long token.
  const letters = (trimmed.match(/[\p{L}\p{M}]/gu) ?? []).length;
  if (tokens.length <= 2 && letters >= 8 && !/[A-Za-z0-9_]/.test(trimmed)) return true;
  if (words / tokens.length < 0.8) return false;
  return tokens.length >= 5 || (tokens.length >= 3 && SENTENCE_END.test(trimmed));
}

/** The triple quote a line opens and leaves open (an odd number of them), if any. */
function unclosedFence(line: string): string | null {
  for (const fence of ['"""', "'''"]) {
    if (line.split(fence).length % 2 === 0) return fence;
  }
  return null;
}

export function checkCodeText(text: string): CodeCheck {
  const raw = text.replace(/\r\n?/g, "\n").split("\n");
  let codeLines = 0;
  let proseLines = 0;
  let lines = 0;
  let inBlockComment = false;
  /** Inside a Python docstring or other triple-quoted text: its lines are neither code nor writing. */
  let openFence: string | null = null;
  for (const line of raw) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (inBlockComment) {
      if (trimmed.includes("*/")) inBlockComment = false;
      continue;
    }
    if (openFence) {
      if (trimmed.includes(openFence)) openFence = null;
      continue;
    }
    const fence = unclosedFence(trimmed);
    if (fence) {
      openFence = fence;
      // A line that only opens the text ("""Docs...) is neutral; `query = """` is still code.
      if (trimmed.startsWith(fence)) continue;
    }
    if (COMMENT_LINE.test(trimmed)) {
      if (trimmed.startsWith("/*") && !trimmed.includes("*/")) inBlockComment = true;
      continue;
    }
    lines++;
    const indented = /^(?: {2,}|\t)/.test(line);
    if (isCodeLine(line, indented)) codeLines++;
    else if (isProseLine(line)) proseLines++;
  }
  // Code when a fair share of its lines have code structure and they outnumber the sentences.
  const isCode = codeLines > 0 && codeLines >= Math.max(1, lines * 0.35) && codeLines >= proseLines;
  return { isCode, codeLines, proseLines, lines };
}
