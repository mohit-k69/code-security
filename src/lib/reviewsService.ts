import { supabase } from './supabase';
import { type AnalysisResult } from '../analyzer';

export interface ReviewedItem {
  id?: string;
  name: string;
  verdict: 'PASS' | 'FAIL' | 'NOT_VERIFIED' | string;
  pr: number | null;
  date: Date;
  result: AnalysisResult | any;
  reviewType?: string;
  repoOwner?: string;
  repoName?: string;
  commitSha?: string;
  /** Pull request details for repository scans (null for Paste Code / Upload). */
  prTitle?: string | null;
  prBranch?: string | null;
  prUrl?: string | null;
  /**
   * false: `result` holds only what the Reviews list shows (the history list does not download
   * every full report); loadReviewReport() fetches the whole report when the review is opened.
   */
  reportLoaded?: boolean;
}

/** Only https links are shown, so a stored value can never become a javascript: link. */
export function safePrUrl(url: unknown): string | null {
  return typeof url === 'string' && /^https:\/\//i.test(url) ? url : null;
}

/** "#42 · Add login page · feature/login" (parts that are missing are left out). */
export function formatPrSummary(item: Pick<ReviewedItem, 'pr' | 'prTitle' | 'prBranch'>): string | null {
  const parts = [
    item.pr ? `#${item.pr}` : null,
    item.prTitle?.trim() || null,
    item.prBranch?.trim() || null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * History entry for a repository scan the server has saved. Returns null when the
 * server did not save it (no reviewId), e.g. a PR with nothing to check.
 */
export function reviewedItemFromServerScan(
  data: any,
  fallback: { name: string; reviewType: string; repoOwner?: string; repoName?: string; pr?: number | null },
): ReviewedItem | null {
  if (!data || typeof data.reviewId !== 'string' || !data.report) return null;
  const pr = data.pullRequest || data.report.pullRequest || {};
  const repository = data.report.repository || {};
  return {
    id: data.reviewId,
    name: fallback.name,
    verdict: data.report.verdict || 'NOT_VERIFIED',
    pr: pr.number ?? repository.prNumber ?? fallback.pr ?? null,
    date: new Date(),
    result: data.report,
    reviewType: fallback.reviewType,
    repoOwner: fallback.repoOwner,
    repoName: fallback.repoName,
    commitSha: pr.commitSha || repository.commitSha || undefined,
    prTitle: pr.title || null,
    prBranch: pr.branch || null,
    prUrl: safePrUrl(pr.url),
  };
}

export interface SaveReviewInput {
  userId: string;
  name: string;
  reviewType: 'github' | 'gitlab' | 'bitbucket' | 'paste' | 'upload';
  repositoryOwner?: string | null;
  repositoryName?: string | null;
  prNumber?: number | null;
  commitSha?: string | null;
  verdict: string;
  report: AnalysisResult | any;
}

const userReviewsCache = new Map<string, ReviewedItem[]>();
const inFlightUserReviews = new Map<string, Promise<ReviewedItem[]>>();

export function getCachedUserReviews(userId: string): ReviewedItem[] | null {
  if (!userId) return null;
  if (userReviewsCache.has(userId)) {
    return userReviewsCache.get(userId)!;
  }
  if (typeof window !== 'undefined') {
    try {
      const stored = window.sessionStorage.getItem(`cody_reviews_${userId}`);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          const items = parsed.map((item: any) => ({ ...item, date: new Date(item.date) }));
          userReviewsCache.set(userId, items);
          return items;
        }
      }
    } catch {}
  }
  return null;
}

function persistReviewsCache(userId: string, items: ReviewedItem[]) {
  userReviewsCache.set(userId, items);
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(`cody_reviews_${userId}`, JSON.stringify(items));
    } catch {}
  }
}

/**
 * What the Reviews list shows, read from each row without downloading the whole report (about
 * 20 KB each, so a long history would otherwise make every app start slower). Kept in step with
 * HistoryView and reviewsList.ts: scope, the PR details, "nothing to check", and project progress.
 */
const REVIEW_LIST_COLUMNS = [
  'id', 'name', 'verdict', 'pr_number', 'created_at', 'review_type', 'repository_owner', 'repository_name',
  'commit_sha', 'pr_title', 'pr_branch', 'pr_url',
  'report_scope:report->scope',
  'report_pull_request:report->pullRequest',
  'report_nothing_to_check:report->limits->nothingToCheck',
  'report_batch:report->projectScan->batch',
  'report_total_files:report->projectScan->totalFiles',
  'report_checked_files:report->projectScan->checkedFiles',
  'report_pending_files:report->projectScan->pendingFiles',
].join(',');

/** The report fields the list needs, from a list row (or the whole report, from an older query). */
function listSummary(row: any): { result: any; reportLoaded: boolean } {
  if (row.report && typeof row.report === 'object') return { result: row.report, reportLoaded: true };
  const summary: Record<string, unknown> = {};
  if (row.report_scope != null) summary.scope = row.report_scope;
  if (row.report_pull_request && typeof row.report_pull_request === 'object') summary.pullRequest = row.report_pull_request;
  if (row.report_nothing_to_check === true) summary.limits = { nothingToCheck: true };
  if (row.report_batch != null) {
    summary.projectScan = {
      batch: row.report_batch,
      totalFiles: row.report_total_files,
      checkedFiles: row.report_checked_files,
      pendingFiles: row.report_pending_files,
    };
  }
  return { result: summary, reportLoaded: false };
}

/**
 * Fetches persisted reviews for the authenticated user from the Supabase public.reviews table.
 * Only the list's own fields come down; full reports load when a review is opened.
 */
export async function fetchUserReviews(userId: string): Promise<ReviewedItem[]> {
  try {
    if (!userId) return [];

    // Deduplicate concurrent requests
    if (inFlightUserReviews.has(userId)) {
      return inFlightUserReviews.get(userId)!;
    }

    const fetchPromise = (async () => {
      const query = (columns: string) => supabase
        .from('reviews')
        .select(columns)
        .eq('user_id', userId)
        // Running scans are reservations, not results: they appear once finished.
        .neq('verdict', 'IN_PROGRESS')
        .order('created_at', { ascending: false });
      let { data, error } = await query(REVIEW_LIST_COLUMNS);
      if (error) {
        // The short list could not be read: fall back to whole rows rather than an empty history.
        console.warn('Short review list failed, loading full rows:', error.message);
        ({ data, error } = await query('*'));
      }

      if (error) {
        console.error('Supabase query error on public.reviews:', error);
        return userReviewsCache.get(userId) || [];
      }

      if (!data || !Array.isArray(data)) {
        return [];
      }

      const items: ReviewedItem[] = data.map((row: any) => {
        // From the whole report (older query) or from the list's own column.
        const pullRequest = row.report?.pullRequest ?? row.report_pull_request ?? null;
        return {
          id: row.id,
          name: row.name || 'Code Review',
          verdict: row.verdict || 'NOT_VERIFIED',
          pr: row.pr_number || null,
          date: new Date(row.created_at || Date.now()),
          ...listSummary(row),
          reviewType: row.review_type,
          repoOwner: row.repository_owner,
          repoName: row.repository_name,
          commitSha: row.commit_sha,
          prTitle: row.pr_title ?? pullRequest?.title ?? null,
          prBranch: row.pr_branch ?? pullRequest?.branch ?? null,
          prUrl: safePrUrl(row.pr_url ?? pullRequest?.url)
        };
      });

      persistReviewsCache(userId, items);
      return items;
    })();

    inFlightUserReviews.set(userId, fetchPromise);
    const result = await fetchPromise;
    inFlightUserReviews.delete(userId);
    return result;
  } catch (err: any) {
    inFlightUserReviews.delete(userId);
    console.error('Unexpected error loading review history from public.reviews:', err);
    return userReviewsCache.get(userId) || [];
  }
}

// Full reports fetched this session, by review id (ids are unique, and RLS only returns the
// signed-in person's own rows). forgetReviewReports() clears them at sign-out.
const fullReports = new Map<string, Promise<any | null>>();
const readyReports = new Map<string, any>();

/**
 * The whole saved report of a review, fetched once and kept: a second open, or an open after
 * preloadReviewReport(), is instant. null when it could not be loaded (not kept, so it is retried).
 */
export function loadReviewReport(reviewId: string): Promise<any | null> {
  const ready = readyReports.get(reviewId);
  if (ready) return Promise.resolve(ready);
  const running = fullReports.get(reviewId);
  if (running) return running;
  const request = fetchReviewReport(reviewId).then(
    (report) => {
      if (fullReports.get(reviewId) !== request) return report;
      if (report) readyReports.set(reviewId, report);
      else fullReports.delete(reviewId);
      return report;
    },
    () => {
      if (fullReports.get(reviewId) === request) fullReports.delete(reviewId);
      return null;
    },
  );
  fullReports.set(reviewId, request);
  return request;
}

/** The whole report if it has already been loaded, else null (no request). */
export function peekReviewReport(reviewId: string): any | null {
  return readyReports.get(reviewId) ?? null;
}

/**
 * Starts loading a review's report before it is opened (the pointer rests on its row). Returns
 * whether a request was started (false when the report is already here or on its way).
 */
export function preloadReviewReport(item: Pick<ReviewedItem, 'id' | 'reportLoaded'>): boolean {
  if (!item.id || item.reportLoaded !== false) return false;
  if (readyReports.has(item.id) || fullReports.has(item.id)) return false;
  loadReviewReport(item.id).catch(() => {});
  return true;
}

/** The review with its whole report: at once when it has one, else fetched (null if that fails). */
export async function withFullReport(item: ReviewedItem): Promise<ReviewedItem | null> {
  if (item.reportLoaded !== false) return item;
  if (!item.id) return null;
  const report = await loadReviewReport(item.id);
  return report ? { ...item, result: report, reportLoaded: true } : null;
}

export function forgetReviewReports(): void {
  fullReports.clear();
  readyReports.clear();
}

/** The saved report of one of the user's own scans (RLS limits it to their rows). */
export async function fetchReviewReport(reviewId: string): Promise<any | null> {
  const { data, error } = await supabase
    .from('reviews')
    .select('report')
    .eq('id', reviewId)
    .maybeSingle();
  if (error) {
    console.error('Could not load report:', error.message);
    return null;
  }
  return data?.report ?? null;
}

/**
 * Saves a completed analysis review to the Supabase public.reviews table.
 */
export async function saveUserReview(input: SaveReviewInput): Promise<ReviewedItem | null> {
  try {
    if (!input.userId) {
      console.warn('Cannot persist review: missing user_id');
      return null;
    }

    let totalFindings = 0;
    if (Array.isArray(input.report?.findings)) {
      totalFindings = input.report.findings.length;
    } else if (input.report?.findings) {
      const f = input.report.findings;
      totalFindings = (f.critical?.length || 0) + (f.warning?.length || 0) + (f.info?.length || 0);
    }

    const payload = {
      user_id: input.userId,
      name: input.name,
      review_type: input.reviewType,
      repository_owner: input.repositoryOwner || null,
      repository_name: input.repositoryName || null,
      pr_number: input.prNumber || null,
      commit_sha: input.commitSha || null,
      verdict: input.verdict || 'NOT_VERIFIED',
      total_findings: totalFindings,
      report: input.report,
      created_at: new Date().toISOString()
    };

    const { data, error } = await supabase
      .from('reviews')
      .insert(payload)
      .select()
      .single();

    if (error) {
      console.error('Failed to insert into public.reviews:', error);
      return null;
    }

    return {
      id: data.id,
      name: data.name,
      verdict: data.verdict,
      pr: data.pr_number,
      date: new Date(data.created_at),
      result: data.report,
      reviewType: data.review_type,
      repoOwner: data.repository_owner,
      repoName: data.repository_name,
      commitSha: data.commit_sha
    };
  } catch (err: any) {
    console.error('Unexpected error in saveUserReview:', err);
    return null;
  }
}

