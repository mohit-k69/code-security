import type { SupabaseClient } from "@supabase/supabase-js";
import { describeError } from "./http.js";

export type ProviderId = "github" | "gitlab" | "bitbucket" | "azure";

export const VALID_PROVIDERS: readonly ProviderId[] = ["github", "gitlab", "bitbucket", "azure"];

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
  azure: "Azure DevOps",
};

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === "string" && (VALID_PROVIDERS as readonly string[]).includes(value);
}

export const USER_AGENT = "Cody-Code-Security";

/** Upper bound for one call to a provider API, so a slow provider cannot hang a function until the platform kills it. */
const PROVIDER_TIMEOUT_MS = 10_000;

/** Refresh tokens this long before they expire. */
const REFRESH_SKEW_MS = 5 * 60 * 1000;

const ACCEPT_HEADER: Record<ProviderId, string> = {
  github: "application/vnd.github.v3+json",
  gitlab: "application/json",
  bitbucket: "application/json",
  azure: "application/json",
};

/** Authenticated GET (by default) against a provider API, bounded by a timeout. */
export function providerFetch(
  provider: ProviderId,
  url: string,
  accessToken: string,
  init: { method?: string; timeoutMs?: number } = {},
): Promise<Response> {
  return fetch(url, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: ACCEPT_HEADER[provider],
      "User-Agent": USER_AGENT,
    },
    signal: AbortSignal.timeout(init.timeoutMs ?? PROVIDER_TIMEOUT_MS),
  });
}

/** POST used for token endpoints, bounded by the same timeout. */
export function timedFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
}

// -----------------------------------------------------------------------------
// OAuth client credentials
// -----------------------------------------------------------------------------

export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

/**
 * Reads a provider's OAuth client credentials from the environment.
 *
 * The VITE_-prefixed fallbacks are kept only for backward compatibility with
 * existing deployments. Secrets should live in the unprefixed variables:
 * anything named VITE_* is one `import.meta.env` reference away from being
 * shipped to every browser.
 */
export function getClientCredentials(provider: ProviderId): ClientCredentials | null {
  const env = process.env;
  const pairs: Record<ProviderId, [string | undefined, string | undefined]> = {
    github: [env.GITHUB_INTEGRATION_CLIENT_ID, env.GITHUB_INTEGRATION_CLIENT_SECRET],
    gitlab: [
      env.GITLAB_CLIENT_ID || env.VITE_GITLAB_CLIENT_ID,
      env.GITLAB_CLIENT_SECRET || env.VITE_GITLAB_CLIENT_SECRET,
    ],
    bitbucket: [
      env.BITBUCKET_CLIENT_ID || env.VITE_BITBUCKET_CLIENT_ID,
      env.BITBUCKET_CLIENT_SECRET || env.VITE_BITBUCKET_CLIENT_SECRET,
    ],
    azure: [undefined, undefined],
  };
  const [clientId, clientSecret] = pairs[provider];
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function getClientId(provider: ProviderId): string | undefined {
  const env = process.env;
  if (provider === "github") return env.GITHUB_INTEGRATION_CLIENT_ID;
  if (provider === "gitlab") return env.GITLAB_CLIENT_ID || env.VITE_GITLAB_CLIENT_ID;
  if (provider === "bitbucket") return env.BITBUCKET_CLIENT_ID || env.VITE_BITBUCKET_CLIENT_ID;
  return undefined;
}

export function basicAuthHeader({ clientId, clientSecret }: ClientCredentials): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
}

// -----------------------------------------------------------------------------
// Stored connections
// -----------------------------------------------------------------------------

export interface OAuthConnection {
  access_token: string;
  refresh_token: string | null;
  expires_at: string | null;
  provider_user_id: string | null;
}

export async function getConnection(
  admin: SupabaseClient,
  userId: string,
  provider: ProviderId,
): Promise<OAuthConnection | null> {
  const { data, error } = await admin
    .from("oauth_connections")
    .select("access_token, refresh_token, expires_at, provider_user_id")
    .eq("user_id", userId)
    .eq("provider", provider)
    .maybeSingle();

  if (error) {
    console.error(`[oauth_connections] lookup failed for provider=${provider}: ${error.message}`);
    return null;
  }
  return data?.access_token ? (data as OAuthConnection) : null;
}

export interface TokenGrant {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

export function expiresAtFromGrant(grant: TokenGrant): string | null {
  return typeof grant.expires_in === "number" && grant.expires_in > 0
    ? new Date(Date.now() + grant.expires_in * 1000).toISOString()
    : null;
}

/** Inserts or replaces the user's connection for one provider. Never logs token values. */
export async function saveConnection(
  admin: SupabaseClient,
  row: {
    userId: string;
    provider: ProviderId;
    providerUserId: string;
    accessToken: string;
    refreshToken?: string | null;
    expiresAt?: string | null;
  },
): Promise<{ ok: boolean }> {
  const { error } = await admin.from("oauth_connections").upsert(
    {
      user_id: row.userId,
      provider: row.provider,
      provider_user_id: row.providerUserId,
      access_token: row.accessToken,
      refresh_token: row.refreshToken ?? null,
      expires_at: row.expiresAt ?? null,
    },
    { onConflict: "user_id,provider" },
  );
  if (error) {
    console.error(`[oauth_connections] upsert failed for provider=${row.provider}: ${error.message}`);
    return { ok: false };
  }
  return { ok: true };
}

// -----------------------------------------------------------------------------
// Token refresh
// -----------------------------------------------------------------------------

type Refresher = (refreshToken: string, creds: ClientCredentials) => Promise<Response>;

const REFRESHERS: Partial<Record<ProviderId, Refresher>> = {
  gitlab: (refreshToken, creds) =>
    timedFetch("https://gitlab.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    }),
  // Bitbucket authenticates the client with HTTP Basic, the same as the code exchange in the callback.
  bitbucket: (refreshToken, creds) =>
    timedFetch("https://bitbucket.org/site/oauth2/access_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        Authorization: basicAuthHeader(creds),
      },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }).toString(),
    }),
};

function needsRefresh(connection: OAuthConnection): boolean {
  if (!connection.refresh_token) return false;
  // Rows stored without an expiry (e.g. via store-provider-token) are refreshed
  // when a refresh token exists, matching the previous behaviour.
  if (!connection.expires_at) return true;
  return new Date(connection.expires_at).getTime() <= Date.now() + REFRESH_SKEW_MS;
}

/**
 * Concurrent requests for the same user would otherwise each spend the same
 * refresh token. GitLab and Bitbucket rotate refresh tokens, so every request
 * but the first would fail. Share one in-flight refresh per user and provider.
 */
const inflightRefreshes = new Map<string, Promise<string>>();

async function refreshAccessToken(
  admin: SupabaseClient,
  userId: string,
  provider: ProviderId,
  connection: OAuthConnection,
): Promise<string> {
  const refresher = REFRESHERS[provider];
  const creds = getClientCredentials(provider);
  if (!refresher || !connection.refresh_token) return connection.access_token;
  if (!creds) {
    console.warn(`[token-refresh] Missing ${PROVIDER_LABELS[provider]} client credentials; using stored token`);
    return connection.access_token;
  }

  try {
    const tokenRes = await refresher(connection.refresh_token, creds);
    if (!tokenRes.ok) {
      console.warn(`[token-refresh] ${provider} refresh failed with HTTP ${tokenRes.status}`);
      return connection.access_token;
    }
    const grant = (await tokenRes.json()) as TokenGrant;
    if (grant.error || !grant.access_token) return connection.access_token;

    const { error } = await admin
      .from("oauth_connections")
      .update({
        access_token: grant.access_token,
        refresh_token: grant.refresh_token || connection.refresh_token,
        expires_at: expiresAtFromGrant(grant),
      })
      .eq("user_id", userId)
      .eq("provider", provider);
    if (error) console.error(`[token-refresh] Failed to save refreshed ${provider} token: ${error.message}`);

    return grant.access_token;
  } catch (err) {
    console.error(`[token-refresh] ${provider} refresh error: ${describeError(err)}`);
    // Downstream calls answer 401 if the stored token really is expired.
    return connection.access_token;
  }
}

/**
 * Returns a usable access token for the user's connection, refreshing it first
 * when it is about to expire. Returns null when the user has not connected the provider.
 */
export async function getValidAccessToken(
  admin: SupabaseClient,
  userId: string,
  provider: ProviderId,
): Promise<{ accessToken: string; connection: OAuthConnection } | null> {
  const connection = await getConnection(admin, userId, provider);
  if (!connection) return null;
  if (!needsRefresh(connection) || !REFRESHERS[provider]) {
    return { accessToken: connection.access_token, connection };
  }

  const key = `${provider}:${userId}`;
  let pending = inflightRefreshes.get(key);
  if (!pending) {
    pending = refreshAccessToken(admin, userId, provider, connection).finally(() => inflightRefreshes.delete(key));
    inflightRefreshes.set(key, pending);
  }
  return { accessToken: await pending, connection };
}

// -----------------------------------------------------------------------------
// Provider identity
// -----------------------------------------------------------------------------

export const PROVIDER_USER_ENDPOINTS: Record<ProviderId, string> = {
  github: "https://api.github.com/user",
  gitlab: "https://gitlab.com/api/v4/user",
  bitbucket: "https://api.bitbucket.org/2.0/user",
  azure: "https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=6.0",
};

/** Picks the stable account identifier out of a provider's "current user" payload. */
export function extractProviderUserId(provider: ProviderId, profile: Record<string, any>): string {
  switch (provider) {
    case "bitbucket":
      return String(profile.account_id || profile.uuid || profile.username || "bitbucket_user");
    case "azure":
      return String(profile.id || profile.publicAlias || "azure_user");
    default:
      return profile.id === undefined || profile.id === null ? "" : String(profile.id);
  }
}

/** Display name shown in "connected as ..." UI. */
export function extractProviderUsername(provider: ProviderId, profile: Record<string, any>): string | undefined {
  switch (provider) {
    case "github":
      return profile.login;
    case "gitlab":
      return profile.username;
    case "bitbucket":
      return profile.display_name || profile.nickname || profile.username || "Bitbucket User";
    default:
      return profile.displayName;
  }
}

export type IdentityResult =
  | { ok: true; status: number; providerUserId: string; profile: Record<string, any> }
  | { ok: false; status: number };

/** Validates an access token by fetching the provider's current user. */
export async function fetchProviderIdentity(provider: ProviderId, accessToken: string): Promise<IdentityResult> {
  const response = await providerFetch(provider, PROVIDER_USER_ENDPOINTS[provider], accessToken);
  if (!response.ok) return { ok: false, status: response.status };
  const body: unknown = await response.json();
  const profile = (body && typeof body === "object" ? body : {}) as Record<string, any>;
  const providerUserId = extractProviderUserId(provider, profile);
  return providerUserId ? { ok: true, status: response.status, providerUserId, profile } : { ok: false, status: response.status };
}
