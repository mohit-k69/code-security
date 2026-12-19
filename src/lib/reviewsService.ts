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
 * Fetches persisted reviews for the authenticated user from the Supabase public.reviews table.
 */
export async function fetchUserReviews(userId: string): Promise<ReviewedItem[]> {
  try {
    if (!userId) return [];

    // Deduplicate concurrent requests
    if (inFlightUserReviews.has(userId)) {
      return inFlightUserReviews.get(userId)!;
    }

    const fetchPromise = (async () => {
      const { data, error } = await supabase
        .from('reviews')
        .select('*')
        .eq('user_id', userId)
        // Running scans are reservations, not results: they appear once finished.
        .neq('verdict', 'IN_PROGRESS')
        .order('created_at', { ascending: false });

      if (error) {
        console.error('Supabase query error on public.reviews:', error);
        return userReviewsCache.get(userId) || [];
      }

      if (!data || !Array.isArray(data)) {
        return [];
      }

      const items: ReviewedItem[] = data.map((row: any) => ({
        id: row.id,
        name: row.name || 'Code Review',
        verdict: row.verdict || 'NOT_VERIFIED',
        pr: row.pr_number || null,
        date: new Date(row.created_at || Date.now()),
        result: row.report || {},
        reviewType: row.review_type,
        repoOwner: row.repository_owner,
        repoName: row.repository_name,
        commitSha: row.commit_sha,
        prTitle: row.pr_title ?? row.report?.pullRequest?.title ?? null,
        prBranch: row.pr_branch ?? row.report?.pullRequest?.branch ?? null,
        prUrl: safePrUrl(row.pr_url ?? row.report?.pullRequest?.url)
      }));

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

