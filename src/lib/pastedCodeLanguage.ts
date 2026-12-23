/**
 * Works out which language pasted code is written in, so the scan and the report
 * name it correctly ("snippet.py", a ```python block) instead of always calling it JavaScript.
 *
 * Only extensions the analyze-snippet function accepts are returned: an unknown extension
 * would make the function skip the code. When nothing matches clearly, the answer is
 * JavaScript, which is what pasted code was always called before.
 */

export interface PastedLanguage {
  /** File extension without the dot, e.g. "py". */
  ext: string;
  /** Language name for Markdown code fences, e.g. "python". */
  fence: string;
}

interface LanguageRule extends PastedLanguage {
  /** Each pattern that matches adds its weight to the language's score. */
  signals: Array<[RegExp, number]>;
}

const JAVASCRIPT: PastedLanguage = { ext: 'js', fence: 'javascript' };

/** Patterns found in both JavaScript and TypeScript. */
const JS_SIGNALS: Array<[RegExp, number]> = [
  [/\brequire\(['"][^'"]+['"]\)/, 3],
  [/\bmodule\.exports\b/, 3],
  [/^\s*import .+ from ['"][^'"]+['"];?\s*$/m, 2],
  [/\b(const|let|var) \w+\s*=/, 2],
  [/=>\s*[{(]?/, 1],
  [/\bconsole\.log\(/, 1],
  [/\bfunction\s*\w*\s*\(/, 1],
];

const RULES: LanguageRule[] = [
  {
    ext: 'py', fence: 'python',
    signals: [
      [/^\s*def \w+\(.*\)\s*(->\s*[^:]+)?:\s*$/m, 3],
      [/^\s*class \w+(\(.*\))?:\s*$/m, 3],
      [/^\s*from [\w.]+ import /m, 3],
      [/^\s*import [\w.]+(, [\w.]+)*\s*$/m, 1],
      [/^\s*(if|elif|for|while|with|try|except[^:]*|else)\b.*:\s*$/m, 2],
      [/\bself\./, 1],
      [/^\s*@\w+/m, 1],
      [/\b(None|True|False)\b/, 1],
    ],
  },
  {
    ext: 'js', fence: 'javascript',
    signals: JS_SIGNALS,
  },
  {
    ext: 'ts', fence: 'typescript',
    // Listed after JavaScript and scored with its patterns too, so TypeScript wins only
    // when a TypeScript-only pattern matches.
    signals: [
      ...JS_SIGNALS,
      [/^\s*(export\s+)?(interface|type) \w+(<[^>]*>)?\s*(=|\{)/m, 3],
      [/:\s*(string|number|boolean|void|unknown|any)(\[\])?\s*[,;)=]/, 3],
      [/\bas const\b|\bas \w+;/, 2],
      [/^\s*(export\s+)?enum \w+/m, 2],
      [/\b(private|public|readonly) \w+\s*:/, 2],
    ],
  },
  {
    ext: 'go', fence: 'go',
    signals: [
      [/^\s*package \w+\s*$/m, 4],
      [/^\s*func (\(\w+ \*?\w+\) )?\w+\(/m, 3],
      [/\w := /, 2], // same as /\w+ := / for a yes/no test, without slow backtracking
      [/\bfmt\.\w+\(/, 2],
      [/\berr != nil\b/, 2],
    ],
  },
  {
    ext: 'java', fence: 'java',
    signals: [
      [/^\s*import java(x)?\.[\w.]+;/m, 4],
      [/^\s*package [\w.]+;\s*$/m, 3],
      [/\bpublic (static )?(final )?(class|interface|void|String|int)\b/, 2],
      [/\bSystem\.out\.print/, 3],
      [/@Override\b/, 2],
      [/\bString\[\] \w+/, 2],
    ],
  },
  {
    ext: 'cs', fence: 'csharp',
    signals: [
      [/^\s*using System(\.[\w.]+)?;/m, 4],
      [/^\s*namespace [\w.]+/m, 2],
      [/\{\s*get;\s*(set;)?\s*\}/, 3],
      [/\bConsole\.Write(Line)?\(/, 3],
      [/\bpublic (async )?Task\b/, 2],
    ],
  },
  {
    ext: 'php', fence: 'php',
    signals: [
      [/<\?php/, 6],
      [/\$\w+\s*=/, 2],
      [/\$\w+->\w+/, 2],
      [/\becho\s/, 1],
      [/\bfunction \w+\(\$/, 3],
    ],
  },
  {
    ext: 'rb', fence: 'ruby',
    signals: [
      [/^\s*def \w+[?!]?(\(.*\))?\s*$/m, 3],
      [/^\s*end\s*$/m, 2],
      [/^\s*require ['"][^'"]+['"]\s*$/m, 2],
      [/\bdo \|\w+(, ?\w+)*\|/, 3],
      [/\bputs\s/, 2],
      [/^\s*(module|class) \w+( < [\w:]+)?\s*$/m, 2],
    ],
  },
  {
    ext: 'cpp', fence: 'cpp',
    signals: [
      [/^\s*#include <(iostream|string|vector|map|memory)>/m, 4],
      [/\bstd::\w+/, 3],
      [/\b(cout|cin)\s*(<<|>>)/, 3],
      [/^\s*using namespace \w+;/m, 3],
    ],
  },
  {
    ext: 'c', fence: 'c',
    signals: [
      [/^\s*#include <\w+\.h>/m, 3],
      [/\bint main\s*\(/, 2],
      [/\b(printf|scanf|malloc|free|strcpy|strcat|sprintf)\s*\(/, 2],
    ],
  },
];

/** Pick the language with the strongest signals; JavaScript when nothing stands out. */
export function detectPastedLanguage(code: string): PastedLanguage {
  if (!code || !code.trim()) return JAVASCRIPT;
  let best: LanguageRule | null = null;
  let bestScore = 0;
  for (const rule of RULES) {
    let score = 0;
    for (const [pattern, weight] of rule.signals) {
      if (pattern.test(code)) score += weight;
    }
    if (score > bestScore) {
      best = rule;
      bestScore = score;
    }
  }
  // A single weak hint is not enough to move away from the old default.
  if (!best || bestScore < 3) return JAVASCRIPT;
  return { ext: best.ext, fence: best.fence };
}

/** File name sent to the scanner for pasted code, e.g. "snippet.py". */
export function pastedSnippetFileName(code: string): string {
  return `snippet.${detectPastedLanguage(code).ext}`;
}

const FENCE_BY_EXT: Record<string, string> = {
  js: 'javascript', jsx: 'jsx', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'tsx',
  py: 'python', go: 'go', java: 'java', cs: 'csharp', php: 'php', rb: 'ruby',
  c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cc: 'cpp',
  kt: 'kotlin', swift: 'swift', rs: 'rust', sql: 'sql', sh: 'bash',
  yml: 'yaml', yaml: 'yaml', json: 'json', toml: 'toml', env: 'bash',
  html: 'html', vue: 'vue', svelte: 'svelte',
};

/** Code-fence language for a file path; empty (plain block) when the extension is unknown. */
export function fenceLanguageForFile(path: string | undefined | null): string {
  if (!path || typeof path !== 'string') return '';
  const base = path.split('/').pop() ?? '';
  if (base.startsWith('.env')) return 'bash';
  const dot = base.lastIndexOf('.');
  if (dot === -1) return '';
  return FENCE_BY_EXT[base.slice(dot + 1).toLowerCase()] ?? '';
}
