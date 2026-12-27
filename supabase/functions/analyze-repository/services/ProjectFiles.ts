/**
 * File selection for whole-project scans.
 *
 * A pull request scan reviews the files the PR changed. A whole-project scan
 * reviews the code that is live on the default branch, which can be far bigger,
 * so the AI checks get a capped set, most security-relevant files first. The
 * deterministic secret detector still sees every code file (fullRepositoryFiles).
 */

import { isConfigFile, isEnvFile, isSupabaseSql } from './ReviewFiles.ts';

/** Folders that hold generated, vendored or third-party code, never the app's own. */
const IGNORED_SEGMENTS = new Set([
  'node_modules', 'vendor', 'bower_components', 'dist', 'build', 'out', '.next', '.nuxt',
  '.svelte-kit', '.output', '.vercel', '.netlify', 'coverage', '.git', '.cache', 'target',
  '__pycache__', '.venv', 'venv', 'env', 'site-packages', 'public', 'static', 'assets',
]);

const MINIFIED = /\.min\.(js|css)$|[.-]bundle\.js$|\.chunk\.js$/i;

/** True for paths a whole-project scan never reads (build output, dependencies, minified files). */
export function isIgnoredProjectPath(path: string): boolean {
  const segments = path.split('/');
  if (segments.slice(0, -1).some((segment) => IGNORED_SEGMENTS.has(segment.toLowerCase()))) return true;
  return MINIFIED.test(path);
}

const TEST_FILE = /(^|\/)(__tests__|__mocks__|tests?|spec|e2e|fixtures?|mocks?|stories)\/|\.(test|spec|stories)\.[a-z]+$/i;

/** Where attackers look first: request handlers, auth, data access, payments, secrets. */
const HIGH_RISK = /(^|\/)(api|apis|server|routes?|controllers?|handlers?|middlewares?|functions|edge-functions|actions|webhooks?|auth|admin|db|database|models?|migrations?|prisma|supabase|firebase|payments?|billing|checkout|stripe)(\/|\.|$)|(auth|login|logout|signup|session|token|password|secret|admin|payment|billing|checkout|webhook|upload|middleware|server|api|route|db|query|crypto)[^/]*\.[a-z]+$/i;

/** App code next: pages, services, shared libraries. */
const APP_CODE = /(^|\/)(src|app|pages|lib|libs|services|utils|hooks|store|backend)(\/|$)/i;

/** Lower is reviewed first. */
export function projectFilePriority(path: string): number {
  if (TEST_FILE.test(path)) return 3;
  if (isSupabaseSql(path)) return 1;
  if (isConfigFile(path)) return 0;
  if (HIGH_RISK.test(path)) return 0;
  if (APP_CODE.test(path)) return 1;
  return 2;
}

export interface ProjectFileLimits {
  maxFiles: number;
  maxChars: number;
}

export const DEFAULT_PROJECT_LIMITS: ProjectFileLimits = { maxFiles: 100, maxChars: 200000 };

export interface ProjectSelection<T extends { path: string; content: string }> {
  selected: T[];
  /** Files left out because a limit was reached. */
  skipped: number;
  truncated: boolean;
}

/**
 * Most security-relevant files first, then by path for a stable order, until
 * either limit is reached. A file too big for the space left is skipped, and
 * smaller ones after it can still fit.
 *
 * `alreadyChecked`: files an earlier part of the same project scan checked. They are
 * left out, so "Scan Pending" picks the next most security-relevant files, in the
 * same order the first part used.
 */
export function selectProjectFiles<T extends { path: string; content: string }>(
  files: T[],
  limits: ProjectFileLimits = DEFAULT_PROJECT_LIMITS,
  alreadyChecked: ReadonlySet<string> = new Set(),
): ProjectSelection<T> {
  const candidates = files
    .filter((file) => !alreadyChecked.has(file.path) && !isIgnoredProjectPath(file.path) && file.content.trim().length > 0)
    .sort((a, b) => projectFilePriority(a.path) - projectFilePriority(b.path) || a.path.localeCompare(b.path));

  const selected: T[] = [];
  let chars = 0;
  for (const file of candidates) {
    if (selected.length >= limits.maxFiles) break;
    if (chars + file.content.length > limits.maxChars) continue;
    selected.push(file);
    chars += file.content.length;
  }
  const skipped = candidates.length - selected.length;
  return { selected, skipped, truncated: skipped > 0 };
}

/**
 * At most `max` of these paths, to read file by file from a provider with a tight
 * API rate limit. .env files come first (for the secret detector), then the most
 * security-relevant files, then by path for a stable order.
 */
export function capFilesToRead(paths: string[], max: number): string[] {
  if (paths.length <= max) return paths;
  const rank = (path: string) => (isEnvFile(path) ? -1 : projectFilePriority(path));
  return [...paths].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, max);
}
