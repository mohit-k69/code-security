import type { SupabaseClient } from "@supabase/supabase-js";
import {
  applyCors,
  describeError,
  getHeader,
  handlePreflight,
  redirect,
  sendJson,
  type ApiRequest,
  type ApiResponse,
} from "./http.js";
import { buildSyncUrl, resolveTrustedOrigin } from "./origins.js";
import {
  expiresAtFromGrant,
  fetchProviderIdentity,
  getClientCredentials,
  getClientId,
  PROVIDER_LABELS,
  saveConnection,
  type ClientCredentials,
  type ProviderId,
  type TokenGrant,
} from "./providers.js";
import { authenticateRequest, getSupabaseAdmin } from "./supabaseAdmin.js";
import { allowNetwork, checkLimit, LIMITS, networkKey } from "./rateLimit.js";

/** OAuth states are single-use and live for five minutes. */
const STATE_TTL_MS = 5 * 60 * 1000;
/** A state locked by a callback that crashed becomes claimable again after a minute. */
const STATE_LOCK_TIMEOUT_MS = 60 * 1000;

/**
 * Bitbucket matches redirect_uri exactly against the OAuth consumer's callback
 * URL, so it is fixed rather than derived from the caller's origin. Override
 * with BITBUCKET_REDIRECT_URI if the consumer is re-pointed at another domain.
 */
export const BITBUCKET_REDIRECT_URI =
  process.env.BITBUCKET_REDIRECT_URI || "https://code-security-review.vercel.app/api/auth/bitbucket/callback";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Creates an OAuth state row (the id is the `state` parameter) and returns its id. */
export async function createOAuthState(
  admin: SupabaseClient,
  userId: string,
  provider: ProviderId,
  origin: string,
): Promise<string | null> {
  const { data, error } = await admin
    .from("oauth_states")
    .insert({
      user_id: userId,
      provider,
      expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString(),
      origin: resolveTrustedOrigin(origin),
    })
    .select("id")
    .single();

  if (error || !data) {
    console.error(`[${provider}-init] Failed to create state: ${error?.message ?? "no row returned"}`);
    return null;
  }
  return data.id as string;
}

interface ClaimedState {
  userId: string;
  origin: string;
}

/**
 * Atomically locks an unexpired state for this callback, so a replayed or
 * concurrent callback with the same state cannot exchange a second code.
 */
async function claimOAuthState(
  admin: SupabaseClient,
  state: string,
  provider: ProviderId,
): Promise<ClaimedState | null> {
  const now = new Date();
  const lockCutoff = new Date(now.getTime() - STATE_LOCK_TIMEOUT_MS).toISOString();
  const { data, error } = await admin
    .from("oauth_states")
    .update({ locked_at: now.toISOString() })
    .eq("id", state)
    .eq("provider", provider)
    .gt("expires_at", now.toISOString())
    .or(`locked_at.is.null,locked_at.lt.${lockCutoff}`)
    .select("user_id, origin");

  if (error || !data || data.length === 0) return null;
  return { userId: data[0].user_id, origin: resolveTrustedOrigin(data[0].origin) };
}

async function releaseOAuthState(admin: SupabaseClient, state: string): Promise<void> {
  await admin.from("oauth_states").update({ locked_at: null }).eq("id", state);
}

async function burnOAuthState(admin: SupabaseClient, state: string): Promise<void> {
  await admin.from("oauth_states").delete().eq("id", state);
}

export interface OAuthCallbackConfig {
  provider: ProviderId;
  /** Exchanges the authorization code for tokens at the provider's token endpoint. */
  exchangeCode: (args: { code: string; origin: string; credentials: ClientCredentials }) => Promise<Response>;
}

function firstQueryValue(req: ApiRequest, name: string): string | undefined {
  const value = req.query?.[name];
  if (Array.isArray(value)) return typeof value[0] === "string" ? value[0] : undefined;
  return typeof value === "string" ? value : undefined;
}

/**
 * Builds the GET handler for `/api/auth/<provider>/callback`.
 *
 * Flow: claim state -> exchange code -> validate token by fetching the provider
 * user -> store the connection against the user who started the flow -> burn
 * state -> redirect to the origin recorded at init. Network failures before the
 * code is spent release the state so the user can retry; anything after burns it.
 */
export function createOAuthCallbackHandler(config: OAuthCallbackConfig) {
  const { provider } = config;
  const label = PROVIDER_LABELS[provider];
  const logTag = `[${provider}-callback]`;

  return async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
    // Before the state is claimed, fall back to this deployment's own host (validated against the allowlist).
    const host = getHeader(req, "host") ?? "";
    let origin = resolveTrustedOrigin(getHeader(req, "origin"), `https://${host}`, `http://${host}`);

    const fail = (message: string) =>
      redirect(res, buildSyncUrl(origin, provider, { error: message }));

    if (req.method !== "GET") {
      res.statusCode = 405;
      res.end("Method not allowed");
      return;
    }

    // A page the browser lands on: too many attempts come back as a message on the Sync
    // screen, like every other failure here, not as raw JSON.
    const limit = await checkLimit(getSupabaseAdmin(), LIMITS.oauthPerNetwork, networkKey(req));
    if (!limit.allowed) return fail("Too many connection attempts. Please wait a minute and try again.");

    const code = firstQueryValue(req, "code");
    const state = firstQueryValue(req, "state");
    const providerError = firstQueryValue(req, "error");

    if (providerError) return fail(`${label} authorization was cancelled or denied`);
    if (!code || !state) return fail("Missing authorization code or state");
    if (!UUID_PATTERN.test(state)) return fail("Invalid authorization session");

    const admin = getSupabaseAdmin();
    if (!admin) return fail("Server configuration error");

    const credentials = getClientCredentials(provider);
    if (!credentials) return fail("OAuth application not configured on server");

    try {
      const claimed = await claimOAuthState(admin, state, provider);
      if (!claimed) return fail("Invalid, expired, or currently processing authorization session");
      origin = claimed.origin;

      let tokenRes: Response;
      try {
        tokenRes = await config.exchangeCode({ code, origin, credentials });
      } catch (err) {
        console.error(`${logTag} Token exchange request failed: ${describeError(err)}`);
        await releaseOAuthState(admin, state);
        return fail(`Failed to reach ${label} for token exchange`);
      }

      if (!tokenRes.ok) {
        console.error(`${logTag} Token exchange HTTP ${tokenRes.status}`);
        // 5xx is transient and the code may still be valid; 4xx means it is spent.
        if (tokenRes.status >= 500) await releaseOAuthState(admin, state);
        else await burnOAuthState(admin, state);
        return fail("Failed to exchange authorization code");
      }

      // An unreadable or empty body counts as "no access token": the state is burned below.
      const grant = ((await tokenRes.json().catch(() => null)) ?? {}) as TokenGrant;
      if (grant.error || !grant.access_token) {
        console.error(`${logTag} Token exchange returned error: ${grant.error ?? "no access_token"}`);
        await burnOAuthState(admin, state);
        return fail(grant.error ? "Invalid authorization code" : `No access token returned from ${label}`);
      }

      let identity;
      try {
        identity = await fetchProviderIdentity(provider, grant.access_token);
      } catch (err) {
        console.error(`${logTag} Identity request failed: ${describeError(err)}`);
        await burnOAuthState(admin, state);
        return fail(`Failed to reach ${label} for validation`);
      }
      if (!identity.ok) {
        console.error(`${logTag} Token validation failed with HTTP ${identity.status}`);
        await burnOAuthState(admin, state);
        return fail(`Failed to validate ${label} token`);
      }

      const saved = await saveConnection(admin, {
        userId: claimed.userId,
        provider,
        providerUserId: identity.providerUserId,
        accessToken: grant.access_token,
        refreshToken: grant.refresh_token,
        expiresAt: expiresAtFromGrant(grant),
      });
      await burnOAuthState(admin, state);
      if (!saved.ok) return fail(`Failed to store ${label} connection`);

      return redirect(res, buildSyncUrl(origin, provider, { [`${provider}_connected`]: "true" }));
    } catch (err) {
      console.error(`${logTag} Internal error: ${describeError(err)}`);
      return fail("An internal server error occurred");
    }
  };
}

export interface OAuthInitConfig {
  provider: ProviderId;
  /** Builds the provider's authorize URL for this state. `origin` is already validated. */
  buildAuthorizeUrl: (args: { clientId: string; state: string; origin: string }) => URL;
}

/**
 * Builds the POST handler that starts an OAuth flow: authenticates the Cody
 * user, records a single-use state bound to that user and to a trusted origin,
 * and returns the provider authorize URL for the browser to navigate to.
 */
export function createOAuthInitHandler(config: OAuthInitConfig) {
  const { provider } = config;

  return async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
    applyCors(res, "POST, OPTIONS");
    if (handlePreflight(req, res)) return;
    if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });

    if (!(await allowNetwork(req, res, getSupabaseAdmin(), LIMITS.oauthPerNetwork))) return;
    const auth = await authenticateRequest(req, res, getSupabaseAdmin());
    if (!auth) return;

    const clientId = getClientId(provider);
    if (!clientId) {
      console.error(`[${provider}-init] OAuth client id is not configured`);
      return sendJson(res, 500, { error: "OAuth application not configured on server" });
    }

    try {
      const origin = resolveTrustedOrigin(getHeader(req, "origin"), getHeader(req, "referer"));
      const state = await createOAuthState(auth.admin, auth.user.id, provider, origin);
      if (!state) return sendJson(res, 500, { error: "Failed to initialize OAuth flow" });

      const url = config.buildAuthorizeUrl({ clientId, state, origin });
      return sendJson(res, 200, { url: url.toString() });
    } catch (err) {
      console.error(`[${provider}-init] Internal error: ${describeError(err)}`);
      return sendJson(res, 500, { error: "Internal server error" });
    }
  };
}
