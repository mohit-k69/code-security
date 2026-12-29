/**
 * The Reviews list (src/components/analysis/HistoryView.tsx): which saved reviews show, in what
 * order, and the verdict each row shows. Kept here, without React, so the menu choices and the
 * row badges always agree and can be tested.
 */
import type { ReviewedItem } from './reviewsService';

/** The choices in the Reviews menu. The value is also the menu button's label. */
export const REVIEW_LIST_OPTIONS = {
  alphabetical: 'Alphabetically',
  byDate: 'By date',
  /** Only reviews that passed, newest first. */
  pass: 'Verdict: Pass',
  /** Only reviews that failed, newest first. */
  fail: 'Verdict: Fail',
} as const;

/** Reviews older than this are not listed. */
export const REVIEWS_SHOWN_FOR_MS = 30 * 24 * 60 * 60 * 1000;

export type ReviewVerdictCode = 'PASS' | 'FAIL' | 'NOT_VERIFIED' | 'NOTHING';

export interface ReviewVerdict {
  code: ReviewVerdictCode | string;
  /** What the row's badge says. */
  label: string;
}

/**
 * The verdict saved with the scan (one rule for every kind of scan). A scan with no code in it is
 * saved as PASS but is neither safe nor unsafe: it shows as "Nothing to check".
 */
export function reviewVerdict(item: ReviewedItem): ReviewVerdict {
  const nothingToCheck = item.verdict === 'PASS' && Boolean(item.result?.limits?.nothingToCheck);
  if (nothingToCheck) return { code: 'NOTHING', label: 'NOTHING TO CHECK' };
  const code = item.verdict || item.result?.verdict || 'PASS';
  return { code, label: code === 'NOT_VERIFIED' ? 'NOT VERIFIED' : code };
}

function timeOf(item: ReviewedItem, fallback: number): number {
  const date = item.date instanceof Date ? item.date : new Date(item.date || fallback);
  return date.getTime();
}

/**
 * The reviews to list for a menu choice and a search: the last 30 days only; a verdict choice
 * keeps only reviews whose badge shows that verdict, newest first.
 */
export function listReviews(items: ReviewedItem[], option: string, search: string, now: number): ReviewedItem[] {
  const query = search.toLowerCase().trim();
  const onlyVerdict =
    option === REVIEW_LIST_OPTIONS.pass ? 'PASS' : option === REVIEW_LIST_OPTIONS.fail ? 'FAIL' : null;
  return items
    .filter((item) => now - timeOf(item, now) <= REVIEWS_SHOWN_FOR_MS)
    .filter((item) => !onlyVerdict || reviewVerdict(item).code === onlyVerdict)
    .filter((item) => {
      if (!query) return true;
      return [item.name, item.prTitle, item.prBranch, item.pr ? `#${item.pr}` : null]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(query));
    })
    .sort((a, b) => {
      if (option === REVIEW_LIST_OPTIONS.alphabetical) return String(a.name ?? '').localeCompare(String(b.name ?? ''));
      return timeOf(b, 0) - timeOf(a, 0);
    });
}
