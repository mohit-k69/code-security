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
