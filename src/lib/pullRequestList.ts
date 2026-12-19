import { supabase } from './supabase';
import { readFunctionError } from './scanQuota';

/**
 * Open pull requests of one repository, with where each stands for the signed-in
 * user (worked out on the server from the user's own scans only).
 */
export type PrScanStatus = 'new' | 'updated' | 'scanned' | 'no_code';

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
  lastReviewId: string | null;
  lastScannedAt: string | null;
  lastVerdict: string | null;
}

/** The live code on the default branch, for the "Whole project" card. */
export interface ProjectStatus {
  branch: string;
  headSha: string;
  url: string | null;
  /** new: never scanned · updated: new commits since the last scan · scanned: up to date. */
  status: 'new' | 'updated' | 'scanned';
  lastReviewId: string | null;
  lastScannedAt: string | null;
  lastVerdict: string | null;
}

export interface PullRequestList {
  pullRequests: PullRequestListItem[];
  recommended: number | null;
  project?: ProjectStatus | null;
}

export type PrTab = 'needs_review' | 'scanned' | 'all';

export const PR_TABS: { id: PrTab; label: string }[] = [
  { id: 'needs_review', label: 'Needs review' },
  { id: 'scanned', label: 'Scanned' },
  { id: 'all', label: 'All' },
];

/** "Needs review": never scanned, or changed since the last scan. */
export function needsReview(item: PullRequestListItem): boolean {
  return item.status === 'new' || item.status === 'updated';
}

/**
 * Every PR is in exactly one of "Needs review" or "Scanned"; "All" holds both.
 * The recommended PR comes first in "Needs review" and "All".
 */
export function groupPullRequests(list: PullRequestList | null): Record<PrTab, PullRequestListItem[]> {
  const items = list?.pullRequests ?? [];
  const recommendedFirst = (a: PullRequestListItem, b: PullRequestListItem) =>
    Number(b.number === list?.recommended) - Number(a.number === list?.recommended);
  return {
    needs_review: items.filter(needsReview).sort(recommendedFirst),
    scanned: items.filter((item) => !needsReview(item)),
    all: [...items].sort(recommendedFirst),
  };
}

export function parsePullRequestList(raw: any): PullRequestList | null {
  if (!raw || raw.status !== 'pr_list' || !Array.isArray(raw.pullRequests)) return null;
  const pullRequests = raw.pullRequests.filter(
    (item: any) => item && typeof item.number === 'number' && typeof item.headSha === 'string',
  ) as PullRequestListItem[];
  const recommended = typeof raw.recommended === 'number' ? raw.recommended : null;
  const p = raw.project;
  const project: ProjectStatus | null =
    p && typeof p.branch === 'string' && typeof p.headSha === 'string' && ['new', 'updated', 'scanned'].includes(p.status)
      ? {
          branch: p.branch,
          headSha: p.headSha,
          url: typeof p.url === 'string' && /^https:\/\//i.test(p.url) ? p.url : null,
          status: p.status,
          lastReviewId: typeof p.lastReviewId === 'string' ? p.lastReviewId : null,
          lastScannedAt: typeof p.lastScannedAt === 'string' ? p.lastScannedAt : null,
          lastVerdict: typeof p.lastVerdict === 'string' ? p.lastVerdict : null,
        }
      : null;
  return { pullRequests, recommended, project };
}

/** Body fields that identify the repository, as each provider's scan request sends them. */
export type RepoRequest = Record<string, unknown> & { repo: string };

export async function fetchPullRequestList(repoRequest: RepoRequest): Promise<PullRequestList> {
  const { data: { session } } = await supabase.auth.getSession();
  const headers = session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : undefined;
  const { data, error } = await supabase.functions.invoke('analyze-repository', {
    headers,
    body: { ...repoRequest, action: 'list_prs' },
  });
  if (error) throw new Error((await readFunctionError(error)).message);
  if (data?.error) throw new Error(data.error);
  const list = parsePullRequestList(data);
  if (!list) throw new Error('Could not load pull requests. Please try again.');
  return list;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago", or a date. */
export function formatUpdatedAgo(value: string | null, now: Date = new Date()): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return days === 1 ? '1 day ago' : `${days} days ago`;
  return date.toLocaleDateString();
}
