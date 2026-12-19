/**
 * /api/functions/:name: one Vercel function that dispatches every provider
 * operation (kept as a single function to stay under the Hobby-plan limit).
 *
 * The local Express server (server.ts) mounts this same handler, so production
 * and development share one implementation.
 */
import type { SupabaseClient, User } from "@supabase/supabase-js";
import {
  applyCors,
  describeError,
  getHeader,
  handlePreflight,
  parseBody,
  readParam,
  sendJson,
  type ApiRequest,
  type ApiResponse,
} from "../_lib/http.js";
import { authenticateRequest, getSupabaseAdmin } from "../_lib/supabaseAdmin.js";
import { resolveTrustedOrigin } from "../_lib/origins.js";
import { createOAuthState } from "../_lib/oauth.js";
import { runOcr } from "../_lib/ocr.js";
import {
  fetchProviderIdentity,
  extractProviderUsername,
  getClientCredentials,
  getClientId,
  getConnection,
  getValidAccessToken,
  isProviderId,
  PROVIDER_LABELS,
  providerFetch,
  saveConnection,
  basicAuthHeader,
  timedFetch,
  type ProviderId,
} from "../_lib/providers.js";
import {
  listFrom,
  mapAzurePull,
  mapAzureRepo,
  mapBitbucketPull,
  mapBitbucketRepo,
  mapGithubPull,
  mapGithubRepo,
  mapGitlabMergeRequest,
  mapGitlabProject,
} from "../_lib/mappers.js";

interface Context {
  req: ApiRequest;
  res: ApiResponse;
  admin: SupabaseClient;
  user: User;
  body: Record<string, unknown>;
}

type Operation = (ctx: Context) => Promise<void>;

/** Bitbucket workspaces are fetched with bounded parallelism. */
const BITBUCKET_WORKSPACE_CONCURRENCY = 5;

/** Path segments that go into provider URLs: names, slugs, GUIDs. Rejects `/`, `..`, `?`, `#` and friends. */
const SAFE_SEGMENT = /^[\w.\- ~]+$/;

function safeSegment(value: string | undefined): string | null {
  if (!value || value === "." || value === ".." || !SAFE_SEGMENT.test(value)) return null;
  return encodeURIComponent(value);
}

// -----------------------------------------------------------------------------
// Shared response helpers
// -----------------------------------------------------------------------------

function notConnected(res: ApiResponse, provider: ProviderId): void {
  sendJson(res, 404, { error: `${PROVIDER_LABELS[provider]} connection not found. Please connect your account.` });
}

/**
 * Maps a failed provider response to our response. 401 means the stored grant
 * is dead (reconnect); 403/404/429 are meaningful to the user; anything else is
 * an upstream failure (502).
 */
function upstreamError(res: ApiResponse, provider: ProviderId, status: number, what: string, notFound?: string): void {
  const label = PROVIDER_LABELS[provider];
  if (status === 401) return sendJson(res, 401, { error: `${label} connection expired. Please reconnect.` });
  if (status === 404 && notFound) return sendJson(res, 404, { error: notFound });
  if (status === 403 || status === 404 || status === 429) {
    return sendJson(res, status, { error: `Failed to fetch ${what} from ${label}.` });
  }
  return sendJson(res, 502, { error: `Failed to fetch ${what} from ${label}.` });
}

async function requireToken(ctx: Context, provider: ProviderId) {
  const result = await getValidAccessToken(ctx.admin, ctx.user.id, provider);
  if (!result) notConnected(ctx.res, provider);
  return result;
}

// -----------------------------------------------------------------------------
// GitHub
// -----------------------------------------------------------------------------

const fetchGithubRepositories: Operation = async (ctx) => {
  const token = await requireToken(ctx, "github");
  if (!token) return;

  const ghRes = await providerFetch("github", "https://api.github.com/user/repos?sort=updated&per_page=100", token.accessToken);
  if (!ghRes.ok) return upstreamError(ctx.res, "github", ghRes.status, "repositories");
  return sendJson(ctx.res, 200, listFrom(await ghRes.json()).map(mapGithubRepo));
};

const fetchGithubPullRequests: Operation = async (ctx) => {
  const owner = safeSegment(readParam(ctx.req, ctx.body, "owner"));
  const repo = safeSegment(readParam(ctx.req, ctx.body, "repo"));
  if (!owner || !repo) return sendJson(ctx.res, 400, { error: "Missing owner or repo parameter" });

  const token = await requireToken(ctx, "github");
  if (!token) return;

  const ghRes = await providerFetch(
    "github",
    `https://api.github.com/repos/${owner}/${repo}/pulls?state=open&sort=updated&per_page=100`,
    token.accessToken,
  );
  if (!ghRes.ok) {
    return upstreamError(ctx.res, "github", ghRes.status, "pull requests", "Repository not found or inaccessible.");
  }
  return sendJson(ctx.res, 200, listFrom(await ghRes.json()).map(mapGithubPull));
};

/** Starts the GitHub integration OAuth flow (the callback is /api/auth/github/callback). */
const githubInit: Operation = async (ctx) => {
  const clientId = getClientId("github");
  if (!clientId) return sendJson(ctx.res, 500, { error: "GITHUB_INTEGRATION_CLIENT_ID not configured" });

  const origin = resolveTrustedOrigin(getHeader(ctx.req, "origin"), getHeader(ctx.req, "referer"));
  const state = await createOAuthState(ctx.admin, ctx.user.id, "github", origin);
  if (!state) return sendJson(ctx.res, 500, { error: "Failed to initialize OAuth flow" });

  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("scope", "repo");
  url.searchParams.set("state", state);
  return sendJson(ctx.res, 200, { url: url.toString() });
};

// -----------------------------------------------------------------------------
// GitLab
// -----------------------------------------------------------------------------

const fetchGitlabProjects: Operation = async (ctx) => {
  const token = await requireToken(ctx, "gitlab");
  if (!token) return;

  const glRes = await providerFetch(
    "gitlab",
    "https://gitlab.com/api/v4/projects?membership=true&order_by=updated_at&sort=desc&per_page=100",
    token.accessToken,
  );
  if (!glRes.ok) return upstreamError(ctx.res, "gitlab", glRes.status, "projects");
  return sendJson(ctx.res, 200, listFrom(await glRes.json()).map(mapGitlabProject));
};

const fetchGitlabMergeRequests: Operation = async (ctx) => {
  // A numeric id or a "group/project" path: GitLab expects the whole value URL-encoded.
  const projectId = readParam(ctx.req, ctx.body, "projectId");
  if (!projectId) return sendJson(ctx.res, 400, { error: "Missing projectId parameter" });

  const token = await requireToken(ctx, "gitlab");
  if (!token) return;

  const glRes = await providerFetch(
    "gitlab",
    `https://gitlab.com/api/v4/projects/${encodeURIComponent(projectId)}/merge_requests?state=all&order_by=updated_at&sort=desc&per_page=30`,
    token.accessToken,
  );
  if (!glRes.ok) {
    return upstreamError(ctx.res, "gitlab", glRes.status, "merge requests", "GitLab project not found or inaccessible.");
  }
  return sendJson(ctx.res, 200, listFrom(await glRes.json()).map(mapGitlabMergeRequest));
};

// -----------------------------------------------------------------------------
// Bitbucket
// -----------------------------------------------------------------------------

const fetchBitbucketRepos: Operation = async (ctx) => {
  const token = await requireToken(ctx, "bitbucket");
  if (!token) return;

  const wsRes = await providerFetch("bitbucket", "https://api.bitbucket.org/2.0/user/workspaces", token.accessToken);
  if (!wsRes.ok) return upstreamError(ctx.res, "bitbucket", wsRes.status, "workspaces");

  const slugs: string[] = listFrom(await wsRes.json(), "values")
    .map((w) => w.slug || w.workspace?.slug)
    .filter((slug): slug is string => typeof slug === "string" && slug.length > 0);

  const repos: ReturnType<typeof mapBitbucketRepo>[] = [];
  let failures = 0;
  const queue = [...slugs];

  const worker = async () => {
    for (let slug = queue.shift(); slug; slug = queue.shift()) {
      try {
        const repoRes = await providerFetch(
          "bitbucket",
          `https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(slug)}?sort=-updated_on&pagelen=100`,
          token.accessToken,
        );
        if (!repoRes.ok) {
          console.error(`[fetch-bitbucket-repos] Workspace ${slug} failed with HTTP ${repoRes.status}`);
          failures++;
          continue;
        }
        repos.push(...listFrom(await repoRes.json(), "values").map(mapBitbucketRepo));
      } catch (err) {
        console.error(`[fetch-bitbucket-repos] Workspace ${slug} error: ${describeError(err)}`);
        failures++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(BITBUCKET_WORKSPACE_CONCURRENCY, slugs.length) }, worker));

  if (repos.length === 0 && failures > 0) {
    return sendJson(ctx.res, 502, { error: "Failed to fetch repositories from any Bitbucket workspace." });
  }
  repos.sort((a, b) => new Date(b.updated_on).getTime() - new Date(a.updated_on).getTime());
  return sendJson(ctx.res, 200, repos);
};

const fetchBitbucketPrs: Operation = async (ctx) => {
  // "workspace/repo_slug": each part is a separate path segment in the Bitbucket API.
  const parts = (readParam(ctx.req, ctx.body, "repoFullName") || "").split("/");
  const workspace = parts.length === 2 ? safeSegment(parts[0]) : null;
  const repoSlug = parts.length === 2 ? safeSegment(parts[1]) : null;
  if (!workspace || !repoSlug) return sendJson(ctx.res, 400, { error: "Missing repoFullName parameter" });

  const token = await requireToken(ctx, "bitbucket");
  if (!token) return;

  const prsRes = await providerFetch(
    "bitbucket",
    `https://api.bitbucket.org/2.0/repositories/${workspace}/${repoSlug}/pullrequests?state=OPEN&pagelen=30`,
    token.accessToken,
  );
  if (!prsRes.ok) return upstreamError(ctx.res, "bitbucket", prsRes.status, "pull requests");
  return sendJson(ctx.res, 200, listFrom(await prsRes.json(), "values").map(mapBitbucketPull));
};

// -----------------------------------------------------------------------------
// Azure DevOps
// -----------------------------------------------------------------------------

const fetchAzureRepos: Operation = async (ctx) => {
  const token = await requireToken(ctx, "azure");
  if (!token) return;

  let orgNames: string[] = [];
  const memberId = token.connection.provider_user_id;
  if (memberId) {
    try {
      const orgsRes = await providerFetch(
        "azure",
        `https://app.vssps.visualstudio.com/_apis/accounts?memberId=${encodeURIComponent(memberId)}&api-version=6.0`,
        token.accessToken,
      );
      if (orgsRes.ok) {
        orgNames = listFrom(await orgsRes.json(), "value").map((o) => o.accountName);
      }
    } catch (err) {
      console.warn(`[fetch-azure-repos] Organization lookup failed: ${describeError(err)}`);
    }
  }
  if (orgNames.length === 0 && process.env.AZURE_DEVOPS_ORG) orgNames = [process.env.AZURE_DEVOPS_ORG];

  const validOrgs = orgNames.filter((org) => typeof org === "string" && safeSegment(org));
  const perOrg = await Promise.all(
    validOrgs.map(async (org) => {
      try {
        const reposRes = await providerFetch(
          "azure",
          `https://dev.azure.com/${encodeURIComponent(org)}/_apis/git/repositories?api-version=6.0`,
          token.accessToken,
        );
        return reposRes.ok ? listFrom(await reposRes.json(), "value").map(mapAzureRepo(org)) : [];
      } catch (err) {
        console.warn(`[fetch-azure-repos] Repository lookup failed for an organization: ${describeError(err)}`);
        return [];
      }
    }),
  );
  return sendJson(ctx.res, 200, perOrg.flat());
};

const fetchAzurePrs: Operation = async (ctx) => {
  const organization = safeSegment(readParam(ctx.req, ctx.body, "organization"));
  const repositoryId = safeSegment(readParam(ctx.req, ctx.body, "repositoryId"));
  const rawProject = readParam(ctx.req, ctx.body, "project");
  const project = rawProject ? safeSegment(rawProject) : "";
  if (!organization || !repositoryId || project === null) {
    return sendJson(ctx.res, 400, { error: "Missing organization or repositoryId parameter" });
  }

  const token = await requireToken(ctx, "azure");
  if (!token) return;

  const prsRes = await providerFetch(
    "azure",
    `https://dev.azure.com/${organization}/${project ? `${project}/` : ""}_apis/git/repositories/${repositoryId}/pullrequests?searchCriteria.status=active&api-version=6.0`,
    token.accessToken,
  );
  if (!prsRes.ok) return upstreamError(ctx.res, "azure", prsRes.status, "pull requests");
  return sendJson(ctx.res, 200, listFrom(await prsRes.json(), "value").map(mapAzurePull));
};

// -----------------------------------------------------------------------------
// Connection status, storage and disconnect
// -----------------------------------------------------------------------------

/** Reports whether the stored connection still works: connected | expired | disconnected | error. */
const checkConnection = (provider: ProviderId): Operation => async (ctx) => {
  const token = await getValidAccessToken(ctx.admin, ctx.user.id, provider);
  if (!token) return sendJson(ctx.res, 200, { status: "disconnected" });

  const identity = await fetchProviderIdentity(provider, token.accessToken);
  if (!identity.ok) return sendJson(ctx.res, 200, { status: identity.status === 401 ? "expired" : "error" });
  return sendJson(ctx.res, 200, { status: "connected", username: extractProviderUsername(provider, identity.profile) });
};

/**
 * Stores a provider token obtained client-side (Supabase identity linking).
 * The token is validated against the provider before it is persisted, and the
 * provider must be named explicitly: there is no silent default.
 */
const storeProviderToken: Operation = async (ctx) => {
  const { providerToken, providerRefreshToken, provider } = ctx.body;
  if (typeof providerToken !== "string" || !providerToken) {
    return sendJson(ctx.res, 400, { error: "Missing provider token" });
  }
  if (!isProviderId(provider)) return sendJson(ctx.res, 400, { error: "Missing or invalid provider" });

  const identity = await fetchProviderIdentity(provider, providerToken);
  let providerUserId: string;
  if (identity.ok) {
    providerUserId = identity.providerUserId;
  } else if (provider === "azure") {
    // Azure profile lookups fail for some account types; keep the previous behaviour of binding to the Cody user.
    providerUserId = ctx.user.id;
  } else {
    return sendJson(ctx.res, 400, { error: `Failed to validate ${PROVIDER_LABELS[provider]} token with provider` });
  }

  const saved = await saveConnection(ctx.admin, {
    userId: ctx.user.id,
    provider,
    providerUserId,
    accessToken: providerToken,
    refreshToken: typeof providerRefreshToken === "string" ? providerRefreshToken : null,
    expiresAt: null,
  });
  if (!saved.ok) return sendJson(ctx.res, 500, { error: "Failed to persist connection" });

  console.log(`[store-provider-token] Stored connection for provider=${provider}`);
  return sendJson(ctx.res, 200, { success: true, message: "Provider connection secured" });
};

/**
 * Revokes the grant at the provider (where the provider supports it) and then
 * deletes the stored connection. If revocation fails the row is kept, so the
 * user can retry instead of leaving a live grant behind.
 */
const REVOKERS: Partial<Record<ProviderId, (accessToken: string) => Promise<{ ok: boolean; status: number }>>> = {
  github: async (accessToken) => {
    const creds = getClientCredentials("github");
    if (!creds) return { ok: true, status: 0 };
    const response = await timedFetch(`https://api.github.com/applications/${encodeURIComponent(creds.clientId)}/grant`, {
      method: "DELETE",
      headers: {
        Authorization: basicAuthHeader(creds),
        Accept: "application/vnd.github.v3+json",
        "Content-Type": "application/json",
        "User-Agent": "Cody-Code-Security",
      },
      body: JSON.stringify({ access_token: accessToken }),
    });
    // Only 204 means the grant is gone; 404 means it already was.
    return { ok: response.status === 204 || response.status === 404, status: response.status };
  },
  gitlab: async (accessToken) => {
    const creds = getClientCredentials("gitlab");
    if (!creds) return { ok: true, status: 0 };
    const response = await timedFetch("https://gitlab.com/oauth/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ client_id: creds.clientId, client_secret: creds.clientSecret, token: accessToken }).toString(),
    });
    return { ok: response.ok, status: response.status };
  },
  // Bitbucket has no documented revocation endpoint: deleting the stored credentials is the supported minimum.
};

const disconnect = (provider: ProviderId): Operation => async (ctx) => {
  const label = PROVIDER_LABELS[provider];
  const connection = await getConnection(ctx.admin, ctx.user.id, provider);
  if (!connection) return sendJson(ctx.res, 200, { success: true });

  const revoke = REVOKERS[provider];
  if (revoke) {
    if (!getClientCredentials(provider)) console.warn(`[disconnect-${provider}] Missing client credentials; skipping revocation`);
    try {
      const result = await revoke(connection.access_token);
      if (!result.ok) {
        console.error(`[disconnect-${provider}] Revocation failed with HTTP ${result.status}`);
        return sendJson(ctx.res, 502, { error: `Failed to revoke ${label} authorization. Please try again.` });
      }
    } catch (err) {
      console.error(`[disconnect-${provider}] Revocation request error: ${describeError(err)}`);
      return sendJson(ctx.res, 502, { error: `Failed to reach ${label} for revocation. Please try again.` });
    }
  }

  const { error } = await ctx.admin.from("oauth_connections").delete().eq("user_id", ctx.user.id).eq("provider", provider);
  if (error) {
    console.error(`[disconnect-${provider}] Delete failed: ${error.message}`);
    return sendJson(ctx.res, 500, { error: `Failed to disconnect ${label}` });
  }

  return sendJson(ctx.res, 200, { success: true });
};

// -----------------------------------------------------------------------------
// OCR
// -----------------------------------------------------------------------------

const uploadOcr: Operation = async (ctx) => {
  if (ctx.req.method !== "POST") return sendJson(ctx.res, 405, { error: "Method not allowed" });

  // Reading a screenshot spends paid model quota, so it sits under the daily limit.
  const { data: slot, error: slotError } = await ctx.admin.rpc("use_ocr_slot", { p_user_id: ctx.user.id });
  if (slotError) {
    console.error(`[upload-ocr] Limit check failed: ${slotError.message}`);
    return sendJson(ctx.res, 503, { error: "Couldn't check your daily limit. Please try again." });
  }
  if (!slot?.allowed) {
    const error = slot?.reason === "ocr_limit"
      ? "You've read the most screenshots allowed today. Try again later, or paste the code instead."
      : "You've used all your scans for today. Try again when one frees up.";
    return sendJson(ctx.res, 429, { error, reason: slot?.reason ?? "scan_limit", resetsAt: slot?.resets_at ?? null });
  }

  const result = await runOcr(ctx.body);
  return sendJson(ctx.res, result.status, result.body);
};

// -----------------------------------------------------------------------------
// Dispatcher
// -----------------------------------------------------------------------------

const OPERATIONS: Record<string, Operation> = {
  "upload-ocr": uploadOcr,
  "github-init": githubInit,
  "store-provider-token": storeProviderToken,
  "fetch-github-repositories": fetchGithubRepositories,
  "fetch-github-pull-requests": fetchGithubPullRequests,
  "fetch-gitlab-projects": fetchGitlabProjects,
  "fetch-gitlab-merge-requests": fetchGitlabMergeRequests,
  "fetch-bitbucket-repos": fetchBitbucketRepos,
  "fetch-bitbucket-prs": fetchBitbucketPrs,
  "fetch-azure-repos": fetchAzureRepos,
  "fetch-azure-prs": fetchAzurePrs,
  "check-github-connection": checkConnection("github"),
  "check-gitlab-connection": checkConnection("gitlab"),
  "check-bitbucket-connection": checkConnection("bitbucket"),
  "disconnect-github": disconnect("github"),
  "disconnect-gitlab": disconnect("gitlab"),
  "disconnect-bitbucket": disconnect("bitbucket"),
};

/** Resolves the operation from `?name=` (Vercel rewrite / Express param) or the last path segment. */
export function resolveOperationName(req: ApiRequest): string {
  const fromQuery = req.query?.name;
  if (typeof fromQuery === "string" && fromQuery && fromQuery !== "[name]") return fromQuery;
  const segments = (req.url || "").split("?")[0].split("/").filter(Boolean);
  const last = segments[segments.length - 1];
  return last && last !== "[name]" && last !== "functions" ? last : "";
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  applyCors(res, "POST, GET, OPTIONS");
  if (handlePreflight(req, res)) return;

  const name = resolveOperationName(req);
  const operation = Object.prototype.hasOwnProperty.call(OPERATIONS, name) ? OPERATIONS[name] : undefined;
  if (!operation) {
    console.warn(`[api/functions] Unknown operation requested: "${name.slice(0, 64)}"`);
    return sendJson(res, 404, { error: "Function not found" });
  }

  const admin = getSupabaseAdmin();
  if (name === "store-provider-token" && req.method === "GET") {
    return sendJson(res, 200, { status: "ready", service: "store-provider-token", hasAdmin: Boolean(admin) });
  }
  if (name === "store-provider-token" && req.method !== "POST") {
    return sendJson(res, 405, { error: "Method not allowed" });
  }

  // Every operation, OCR included, requires a signed-in Cody user.
  const auth = await authenticateRequest(req, res, admin);
  if (!auth) return;

  try {
    await operation({ req, res, admin: auth.admin, user: auth.user, body: parseBody(req) });
  } catch (err) {
    console.error(`[api/functions/${name}] Internal error: ${describeError(err)}`);
    if (!res.headersSent) sendJson(res, 500, { error: "Internal server error" });
  }
}
