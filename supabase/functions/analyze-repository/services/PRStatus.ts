import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.111.0";
import type { DefaultBranchHead, PullRequest } from "./ProviderService.ts";

/**
 * Where an open pull request stands for ONE user, from that user's own scans:
 * - new:      never scanned                                  -> "Needs review"
 * - updated:  scanned before, but new commits since          -> "Needs review"
 * - scanned:  scanned at its current commit                  -> "Scanned"
 * - no_code:  checked at its current commit, nothing to scan -> "Scanned"
 */
export type PrScanStatus = "new" | "updated" | "scanned" | "no_code";

/** A finished scan from the user's own history (reviews table). */
export interface OwnReviewRow {
  id: string;
  pr_number: number | null;
  commit_sha: string | null;
  verdict: string | null;
  created_at: string;
  /** Whole-project scans done in parts: counts from report.projectScan, when present. */
  total_files?: unknown;
  checked_files?: unknown;
  pending_files?: unknown;
  batch?: unknown;
}

/** A commit the user scanned that had no code to check (pr_reviews.no_code). */
export interface NoCodeRow {
  pr_number: number;
  commit_sha: string;
}

export interface PullRequestListItem {
  number: number;
  title: string;
  branch: string | null;
  url: string | null;
  author: string | null;
  authorAvatarUrl: string | null;
  draft: boolean;
  updatedAt: string | null;
  headSha: string;
  status: PrScanStatus;
  /** The user's latest report for this PR (any commit), if they have one. */
  lastReviewId: string | null;
  lastScannedAt: string | null;
  lastVerdict: string | null;
}

export interface PullRequestList {
  pullRequests: PullRequestListItem[];
  /** The PR to scan next: the most recently updated non-draft PR that needs review. */
  recommended: number | null;
  /** The live code on the default branch ("Whole project"), when it could be read. */
  project?: ProjectStatus | null;
}

/**
 * The whole project on the default branch, from the user's own whole-project scans:
 * new (never scanned), updated (new commits since the last one) or scanned (up to date).
 */
export interface ProjectStatus {
  branch: string;
  headSha: string;
  url: string | null;
  status: "new" | "updated" | "scanned";
  lastReviewId: string | null;
  lastScannedAt: string | null;
  lastVerdict: string | null;
  /**
   * How far the latest scan got, when it was done in parts: files checked out of the
   * project's code files, and files a "Scan Pending" can still check.
   */
  progress: ProjectScanProgress | null;
}

export interface ProjectScanProgress {
  batch: number;
  totalFiles: number;
  checkedFiles: number;
  pendingFiles: number;
}

function readRowProgress(row: OwnReviewRow | null): ProjectScanProgress | null {
  if (!row) return null;
  const whole = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
  const { batch, total_files, checked_files, pending_files } = row;
  if (!whole(batch) || !whole(total_files) || !whole(checked_files) || !whole(pending_files)) return null;
  return { batch, totalFiles: total_files, checkedFiles: checked_files, pendingFiles: pending_files };
}

export function classifyProject(head: DefaultBranchHead, reviews: OwnReviewRow[]): ProjectStatus {
  let latest: OwnReviewRow | null = null;
  for (const review of reviews) {
    if (!latest || time(review.created_at) > time(latest.created_at)) latest = review;
  }
  return {
    branch: head.branch,
    headSha: head.sha,
    url: httpsOnly(head.url),
    status: !latest ? "new" : latest.commit_sha === head.sha ? "scanned" : "updated",
    lastReviewId: latest?.id ?? null,
    lastScannedAt: latest?.created_at ?? null,
    lastVerdict: latest?.verdict ?? null,
    progress: readRowProgress(latest),
  };
}

function httpsOnly(url: string | null | undefined): string | null {
  return typeof url === "string" && /^https:\/\//i.test(url) ? url : null;
}

function time(value: string | null | undefined): number {
  const t = value ? new Date(value).getTime() : NaN;
  return Number.isNaN(t) ? 0 : t;
}

export function classifyPullRequests(
  prs: PullRequest[],
  reviews: OwnReviewRow[],
  noCode: NoCodeRow[],
): PullRequestList {
  // Latest own report per PR.
  const latestReview = new Map<number, OwnReviewRow>();
  for (const review of reviews) {
    if (typeof review.pr_number !== "number") continue;
    const current = latestReview.get(review.pr_number);
    if (!current || time(review.created_at) > time(current.created_at)) {
      latestReview.set(review.pr_number, review);
    }
  }
  const noCodeKeys = new Set(noCode.map((row) => `${row.pr_number}:${row.commit_sha}`));

  const items: PullRequestListItem[] = prs
    .filter((pr) => pr.state === "open" || !pr.state)
    .map((pr) => {
      const review = latestReview.get(pr.number) || null;
      let status: PrScanStatus;
      if (review && review.commit_sha && review.commit_sha === pr.head.sha) {
        status = "scanned";
      } else if (noCodeKeys.has(`${pr.number}:${pr.head.sha}`)) {
        status = "no_code";
      } else if (review) {
        status = "updated";
      } else {
        status = "new";
      }
      return {
        number: pr.number,
        title: pr.title || `Pull request #${pr.number}`,
        branch: pr.head?.ref || null,
        url: httpsOnly(pr.html_url),
        author: pr.user?.login || null,
        authorAvatarUrl: httpsOnly(pr.user?.avatar_url),
        draft: Boolean(pr.draft),
        updatedAt: pr.updated_at || null,
        headSha: pr.head.sha,
        status,
        lastReviewId: review?.id ?? null,
        lastScannedAt: review?.created_at ?? null,
        lastVerdict: review?.verdict ?? null,
      };
    })
    .sort((a, b) => time(b.updatedAt) - time(a.updatedAt));

  const recommended = items.find((item) => !item.draft && (item.status === "new" || item.status === "updated"));
  return { pullRequests: items, recommended: recommended ? recommended.number : null };
}

interface RepoScope {
  userId: string;
  provider: string;
  owner: string;
  repo: string;
}

/** Open PRs with this user's scan status for each. */
export async function listPullRequests(
  admin: SupabaseClient,
  prs: PullRequest[],
  scope: RepoScope,
  head: DefaultBranchHead | null = null,
): Promise<PullRequestList> {
  // The three lookups are independent: run them together so the PR list opens sooner.
  const projectLookup = head ? loadProjectStatus(admin, scope, head) : Promise.resolve(null);
  const numbers = prs.map((pr) => pr.number);
  if (numbers.length === 0) return { pullRequests: [], recommended: null, project: await projectLookup };

  const reviewsLookup = admin
    .from("reviews")
    .select("id, pr_number, commit_sha, verdict, created_at")
    .eq("user_id", scope.userId)
    .eq("review_type", scope.provider)
    .eq("repository_owner", scope.owner)
    .eq("repository_name", scope.repo)
    .in("pr_number", numbers)
    .neq("verdict", "IN_PROGRESS");

  // Before the no_code migration this query fails; then no PR is marked "no code".
  const noCodeLookup = admin
    .from("pr_reviews")
    .select("pr_number, commit_sha")
    .eq("user_id", scope.userId)
    .eq("provider", scope.provider)
    .eq("repository_owner", scope.owner)
    .eq("repository_name", scope.repo)
    .eq("no_code", true)
    .in("pr_number", numbers);

  const [project, { data: reviews, error: reviewsError }, { data: noCode, error: noCodeError }] =
    await Promise.all([projectLookup, reviewsLookup, noCodeLookup]);
  if (reviewsError) throw new Error(`Could not load your scans: ${reviewsError.message}`);
  if (noCodeError) console.warn("[PRStatus] no_code lookup failed:", noCodeError.message);

  return {
    ...classifyPullRequests(prs, (reviews || []) as OwnReviewRow[], noCodeError ? [] : (noCode || []) as NoCodeRow[]),
    project,
  };
}

/** Whole-project scans are the user's repository scans with no PR number. */
async function loadProjectStatus(admin: SupabaseClient, scope: RepoScope, head: DefaultBranchHead): Promise<ProjectStatus> {
  const { data, error } = await admin
    .from("reviews")
    // Only the counts from the report, not its list of checked files.
    .select("id, pr_number, commit_sha, verdict, created_at, batch:report->projectScan->batch, total_files:report->projectScan->totalFiles, checked_files:report->projectScan->checkedFiles, pending_files:report->projectScan->pendingFiles")
    .eq("user_id", scope.userId)
    .eq("review_type", scope.provider)
    .eq("repository_owner", scope.owner)
    .eq("repository_name", scope.repo)
    .is("pr_number", null)
    .neq("verdict", "IN_PROGRESS")
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) console.warn("[PRStatus] project lookup failed:", error.message);
  return classifyProject(head, error ? [] : (data || []) as OwnReviewRow[]);
}

/**
 * Remember that this commit had no code to check, so the PR is listed under
 * "Scanned" and is not picked again until it gets new commits. Never throws.
 */
export async function recordNoCodeScan(
  admin: SupabaseClient,
  scope: RepoScope & { prNumber: number | null; commitSha: string | null },
): Promise<void> {
  if (typeof scope.prNumber !== "number" || !scope.commitSha) return;
  const { error } = await admin.from("pr_reviews").insert({
    user_id: scope.userId,
    provider: scope.provider,
    repository_owner: scope.owner,
    repository_name: scope.repo,
    pr_number: scope.prNumber,
    commit_sha: scope.commitSha,
    no_code: true,
  });
  if (error) console.warn("[PRStatus] could not record no-code scan:", error.message);
}
