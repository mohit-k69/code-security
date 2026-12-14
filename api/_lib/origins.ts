/**
 * Single source of truth for which browser origins Cody trusts.
 *
 * An origin is stored with every OAuth state and is where the user is sent back
 * after the provider redirects to our callback. It must therefore never come
 * straight from a request header: an unvalidated value is an open redirect.
 *
 * Trusted origins are:
 *   - the production site and the legacy alias it replaced,
 *   - PUBLIC_SITE_URL and the comma-separated ALLOWED_ORIGINS env var,
 *   - this deployment's own Vercel URLs (VERCEL_URL, VERCEL_BRANCH_URL,
 *     VERCEL_PROJECT_PRODUCTION_URL), which covers preview deployments
 *     without trusting every `*.vercel.app` project someone else could create,
 *   - local development servers.
 */

export const PRODUCTION_SITE_URL = "https://codyreview.vercel.app";
const LEGACY_SITE_URL = "https://code-security-review.vercel.app";
const LOCAL_ORIGINS = ["http://localhost:3000", "http://localhost:5173", "http://localhost:4173"];

/** Normalises a URL-ish string to its origin, or null when it is not an http(s) URL. */
export function toOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

function configuredOrigins(): string[] {
  const env = process.env;
  const fromList = (env.ALLOWED_ORIGINS || "").split(",");
  return [
    PRODUCTION_SITE_URL,
    LEGACY_SITE_URL,
    ...LOCAL_ORIGINS,
    env.PUBLIC_SITE_URL,
    env.VERCEL_URL,
    env.VERCEL_BRANCH_URL,
    env.VERCEL_PROJECT_PRODUCTION_URL,
    ...fromList,
  ]
    .map((value) => toOrigin(value?.trim()))
    .filter((value): value is string => Boolean(value));
}

export function isTrustedOrigin(origin: string | null | undefined): boolean {
  const normalized = toOrigin(origin);
  return Boolean(normalized && configuredOrigins().includes(normalized));
}

/** The origin used when the caller's own origin cannot be trusted. */
export function defaultSiteOrigin(): string {
  return toOrigin(process.env.PUBLIC_SITE_URL) || PRODUCTION_SITE_URL;
}

/**
 * Returns the first trusted origin among the candidates, or the default site
 * origin. Candidates are typically the Origin header, then the Referer.
 */
export function resolveTrustedOrigin(...candidates: Array<string | null | undefined>): string {
  for (const candidate of candidates) {
    const origin = toOrigin(candidate);
    if (origin && isTrustedOrigin(origin)) return origin;
  }
  return defaultSiteOrigin();
}

/** Builds `${origin}/sync?workflow=...&...`, the page that finishes provider connections. */
export function buildSyncUrl(origin: string, workflow: string, params: Record<string, string>): string {
  const url = new URL(resolveTrustedOrigin(origin));
  url.pathname = "/sync";
  url.searchParams.set("workflow", workflow);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}
