/**
 * Normalises provider API payloads into the shapes the React client expects.
 * Only the fields the UI uses are forwarded, so raw provider payloads (which
 * can include internal URLs and permission data) never reach the browser.
 */

type Json = Record<string, any>;

const stripHeadsRef = (ref: unknown): string =>
  typeof ref === "string" ? ref.replace(/^refs\/heads\//, "") : "";

export const mapGithubRepo = (repo: Json) => ({
  id: repo.id,
  name: repo.name,
  full_name: repo.full_name,
  private: repo.private,
  description: repo.description,
  default_branch: repo.default_branch,
  language: repo.language,
  updated_at: repo.updated_at,
  owner: {
    login: repo.owner?.login,
    avatar_url: repo.owner?.avatar_url,
  },
});

export const mapGithubPull = (pr: Json) => ({
  id: pr.id,
  number: pr.number,
  title: pr.title,
  state: pr.state,
  draft: Boolean(pr.draft),
  created_at: pr.created_at,
  updated_at: pr.updated_at,
  html_url: pr.html_url,
  user: {
    login: pr.user?.login,
    avatar_url: pr.user?.avatar_url,
  },
  head: {
    ref: pr.head?.ref,
    sha: pr.head?.sha,
  },
  base: {
    ref: pr.base?.ref,
  },
});

export const mapGitlabProject = (p: Json) => ({
  id: p.id,
  name: p.name,
  name_with_namespace: p.name_with_namespace || p.name,
  path: p.path,
  path_with_namespace: p.path_with_namespace || `${p.namespace?.path || ""}/${p.path || ""}`,
  description: p.description || "",
  default_branch: p.default_branch || "main",
  visibility: p.visibility || "private",
  web_url: p.web_url,
  last_activity_at: p.last_activity_at || p.updated_at || new Date().toISOString(),
  avatar_url: p.avatar_url || "",
  star_count: p.star_count || 0,
  namespace: {
    id: p.namespace?.id,
    name: p.namespace?.name,
    path: p.namespace?.path,
    kind: p.namespace?.kind,
    full_path: p.namespace?.full_path,
    avatar_url: p.namespace?.avatar_url || null,
  },
});

export const mapGitlabMergeRequest = (mr: Json) => ({
  id: mr.id,
  iid: mr.iid,
  project_id: mr.project_id,
  title: mr.title,
  description: mr.description || "",
  state: mr.state,
  draft: Boolean(mr.draft || mr.work_in_progress),
  created_at: mr.created_at,
  updated_at: mr.updated_at,
  web_url: mr.web_url,
  author: {
    id: mr.author?.id,
    name: mr.author?.name || "Unknown",
    username: mr.author?.username || "unknown",
    avatar_url: mr.author?.avatar_url || "",
  },
  source_branch: mr.source_branch,
  target_branch: mr.target_branch,
  sha: mr.sha || mr.diff_head_sha || "",
});

export const mapBitbucketRepo = (repo: Json) => ({
  id: repo.uuid || repo.full_name,
  uuid: repo.uuid,
  name: repo.name,
  full_name: repo.full_name,
  owner: repo.owner?.nickname || repo.owner?.display_name || repo.workspace?.slug || "",
  workspace: repo.workspace?.slug || repo.workspace?.name || "",
  description: repo.description || "",
  is_private: Boolean(repo.is_private),
  default_branch: repo.mainbranch?.name || "main",
  updated_on: repo.updated_on,
  avatar_url: repo.links?.avatar?.href || "",
  html_url: repo.links?.html?.href || `https://bitbucket.org/${repo.full_name}`,
});

export const mapBitbucketPull = (pr: Json) => ({
  id: pr.id,
  number: pr.id,
  title: pr.title,
  description: pr.description || "",
  state: typeof pr.state === "string" ? pr.state.toLowerCase() : "open",
  created_at: pr.created_on,
  updated_at: pr.updated_on,
  html_url: pr.links?.html?.href || "",
  author: {
    name: pr.author?.display_name || pr.author?.nickname || "Unknown",
    username: pr.author?.username || pr.author?.nickname || "unknown",
    avatar_url: pr.author?.links?.avatar?.href || "",
  },
  source_branch: pr.source?.branch?.name || "",
  target_branch: pr.destination?.branch?.name || "",
  sha: pr.source?.commit?.hash || "",
});

export const mapAzureRepo = (org: string) => (r: Json) => ({
  id: r.id,
  name: r.name,
  full_name: `${org}/${r.project?.name}/${r.name}`,
  organization: org,
  project_name: r.project?.name || "",
  project_id: r.project?.id || "",
  description: r.project?.description || "",
  default_branch: stripHeadsRef(r.defaultBranch) || "main",
  web_url: r.webUrl || r.remoteUrl,
  size: r.size || 0,
  is_disabled: Boolean(r.isDisabled),
});

export const mapAzurePull = (pr: Json) => {
  const sourceBranch = stripHeadsRef(pr.sourceRefName);
  const targetBranch = stripHeadsRef(pr.targetRefName);
  const authorName = pr.createdBy?.displayName || "Unknown";
  const authorUsername = pr.createdBy?.uniqueName || "unknown";
  const authorAvatar = pr.createdBy?._links?.avatar?.href || pr.createdBy?.imageUrl || "";
  return {
    id: pr.pullRequestId,
    number: pr.pullRequestId,
    pullRequestId: pr.pullRequestId,
    title: pr.title,
    description: pr.description || "",
    state: pr.status || "active",
    status: typeof pr.status === "string" ? pr.status.toLowerCase() : "active",
    created_at: pr.creationDate,
    web_url: pr.url || "",
    author: {
      name: authorName,
      username: authorUsername,
      avatar_url: authorAvatar,
      displayName: authorName,
      uniqueName: authorUsername,
      imageUrl: authorAvatar,
    },
    source_branch: sourceBranch,
    target_branch: targetBranch,
    sourceRefName: sourceBranch,
    targetRefName: targetBranch,
    mergeStatus: pr.mergeStatus,
    sha: pr.lastMergeSourceCommit?.commitId || pr.lastMergeCommit?.commitId || "",
    lastMergeCommit: pr.lastMergeCommit?.commitId || "",
  };
};

/** Coerces a provider list payload (bare array or `{ values }` / `{ value }` envelope) to an array. */
export function listFrom(payload: unknown, key?: "values" | "value"): Json[] {
  // Only objects are kept: a stray null or string in a provider list would crash its mapper.
  const objectsOnly = (list: unknown[]): Json[] =>
    list.filter((item): item is Json => item !== null && typeof item === "object" && !Array.isArray(item));
  if (Array.isArray(payload)) return objectsOnly(payload);
  if (key && payload && typeof payload === "object") {
    const inner = (payload as Json)[key];
    if (Array.isArray(inner)) return objectsOnly(inner);
  }
  return [];
}
