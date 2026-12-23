/**
 * Which files a scan reads, and who may see them.
 *
 * - Code files (ContextManager.isSupportedFile) go to the AI checks.
 * - Config and dependency files go to the AI checks too: package.json and CI
 *   workflows for the supply-chain check, Dockerfile, vercel.json and the like
 *   for the configuration check, Supabase SQL for row-level security. Lock
 *   files stay out: they are huge and generated.
 * - .env files (and .npmrc, .pypirc, .netrc, which hold registry logins) go
 *   ONLY to the deterministic secret detector. Their contents are never sent
 *   to an AI model.
 */

const ENV_FILE = /(^|\/)(\.env(\.[^/]+)?|\.envrc|[^/]+\.env|\.npmrc|\.pypirc|\.netrc)$/i;

const CONFIG_FILE = new RegExp(
  "(^|/)(" + [
    // Dependency manifests
    "package\\.json", "deno\\.jsonc?", "import_map\\.json", "requirements[^/]*\\.txt", "pipfile",
    "pyproject\\.toml", "gemfile", "composer\\.json", "build\\.gradle(\\.kts)?", "pom\\.xml",
    "go\\.mod", "cargo\\.toml", "dependabot\\.ya?ml", "renovate\\.json",
    // Deployment and server configuration
    "dockerfile[^/]*", "docker-compose[^/]*\\.ya?ml", "compose\\.ya?ml", "nginx[^/]*\\.conf",
    "\\.htaccess", "vercel\\.json", "netlify\\.toml", "firebase\\.json", "firestore\\.rules",
    "storage\\.rules", "database\\.rules\\.json", "fly\\.toml", "render\\.yaml",
    "serverless\\.ya?ml", "app\\.yaml", "supabase/config\\.toml",
    // CI pipelines
    "\\.github/workflows/[^/]+\\.ya?ml", "\\.gitlab-ci\\.yml", "bitbucket-pipelines\\.yml",
  ].join("|") + ")$",
  "i",
);

const SUPABASE_SQL = /(^|\/)supabase\/.*\.sql$/i;

/** Config files bigger than this are generated, not written by hand: skip them. */
export const MAX_CONFIG_FILE_CHARS = 50_000;

/** A .env file: read by the secret detector only, never sent to the AI. */
export function isEnvFile(path: string): boolean {
  return ENV_FILE.test(path);
}

/** A config, dependency, CI or Supabase SQL file the AI checks should read. */
export function isConfigFile(path: string): boolean {
  return CONFIG_FILE.test(path) || SUPABASE_SQL.test(path);
}

/** Supabase SQL (migrations, policies): reviewed alongside app code, not ahead of it. */
export function isSupabaseSql(path: string): boolean {
  return SUPABASE_SQL.test(path);
}

/** False for config files too big to be hand-written. Code files always pass. */
export function withinConfigSizeLimit(path: string, content: string): boolean {
  return !isConfigFile(path) || content.length <= MAX_CONFIG_FILE_CHARS;
}

/**
 * Code files the AI checks read. Shared by repository scans and pasted or uploaded code.
 * .mjs/.cjs/.mts/.cts are JavaScript/TypeScript modules; .vue, .svelte, .astro and .html
 * hold scripts and templates (XSS, secrets, API calls) in the same languages.
 */
export const SUPPORTED_CODE_EXTS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts",
  ".vue", ".svelte", ".astro", ".html", ".htm",
  ".py", ".go", ".java", ".c", ".cpp", ".h", ".hpp", ".cs", ".rb", ".php",
]);

/** Extension of a path, lowercased with its dot, or "" when it has none. */
export function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

/** A code file the AI checks read. */
export function isSupportedCode(path: string): boolean {
  return SUPPORTED_CODE_EXTS.has(extensionOf(path));
}

/** Language names for the code files the checks read, as the report shows them. */
const LANGUAGE_BY_EXT: Record<string, string> = {
  ".ts": "TypeScript", ".tsx": "TypeScript", ".mts": "TypeScript", ".cts": "TypeScript",
  ".js": "JavaScript", ".jsx": "JavaScript", ".mjs": "JavaScript", ".cjs": "JavaScript",
  ".vue": "Vue", ".svelte": "Svelte", ".astro": "Astro", ".html": "HTML", ".htm": "HTML",
  ".py": "Python", ".go": "Go", ".java": "Java", ".c": "C", ".h": "C", ".cpp": "C++", ".hpp": "C++",
  ".cs": "C#", ".rb": "Ruby", ".php": "PHP",
};

/**
 * The languages of the code a scan read, most code first, at most `max`. Only from the
 * files' own names (pasted code is named by the language detected in the browser);
 * settings files (.json, .yml, .env...) are not languages and are left out.
 */
export function codeLanguages(files: { path: string; content?: string | null; deleted?: boolean }[], max = 3): string[] {
  const size = new Map<string, number>();
  for (const f of files) {
    if (f.deleted) continue;
    const lang = LANGUAGE_BY_EXT[extensionOf(f.path)];
    if (lang) size.set(lang, (size.get(lang) ?? 0) + Math.max(1, f.content?.length ?? 0));
  }
  return [...size.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([lang]) => lang);
}

/**
 * Code in a language the checks cannot review yet. It is never passed over in silence:
 * the report says how many such files were left out, and a scan that skipped code is
 * not called safe.
 */
const UNREAD_CODE_EXTS = new Set([
  ".kt", ".kts", ".swift", ".rs", ".dart", ".scala", ".lua", ".pl", ".pm", ".r",
  ".ex", ".exs", ".erl", ".clj", ".cljs", ".groovy", ".m", ".mm", ".vb", ".fs", ".fsx",
  ".hs", ".ml", ".jl", ".nim", ".zig", ".sol", ".elm", ".cr",
  ".sh", ".bash", ".zsh", ".ps1", ".sql", ".tf", ".hcl",
]);

/** Code the checks cannot read yet (config and .env files excepted: those are handled). */
export function isUnreadCode(path: string): boolean {
  return UNREAD_CODE_EXTS.has(extensionOf(path)) && !isConfigFile(path) && !isEnvFile(path);
}

/** Collects the code files a scan had to leave out because it can't read their language. */
export class UnreadCodeCounter {
  private paths: string[] = [];

  /** Records the path when it is unread code; returns whether it was. */
  note(path: string): boolean {
    if (!isUnreadCode(path)) return false;
    if (!this.paths.includes(path)) this.paths.push(path);
    return true;
  }

  /** For the report: how many, which file types, and up to three example paths. */
  summary(): { count: number; types: string[]; examples: string[] } | undefined {
    if (this.paths.length === 0) return undefined;
    const types = [...new Set(this.paths.map(extensionOf))].sort();
    return { count: this.paths.length, types, examples: this.paths.slice(0, 3) };
  }
}
