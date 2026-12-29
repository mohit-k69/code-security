/**
 * Reviews list menu (src/lib/reviewsList.ts, src/components/analysis/HistoryView.tsx):
 *  1. Each row's verdict badge: PASS, FAIL, NOT VERIFIED, or NOTHING TO CHECK (a PASS with no code).
 *  2. "Verdict > Pass" lists only reviews whose badge says PASS, "Verdict > Fail" only FAIL,
 *     newest first; Not verified and Nothing to check show in neither.
 *  3. Alphabetically and By date work as before; the last 30 days only; search still applies.
 *  4. The screen's menu offers Verdict with an arrow that opens Pass and Fail.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REVIEW_LIST_OPTIONS, listReviews, reviewVerdict } from '../src/lib/reviewsList';
import type { ReviewedItem } from '../src/lib/reviewsService';

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${(err as Error).message}`);
  }
}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const now = Date.UTC(2026, 11, 29, 12);
const hoursAgo = (h: number) => new Date(now - h * 3600_000);
const review = (name: string, verdict: string, ageHours: number, extra: Partial<ReviewedItem> = {}): ReviewedItem =>
  ({ id: name, name, verdict, date: hoursAgo(ageHours), result: { verdict }, ...extra }) as unknown as ReviewedItem;

const items = [
  review('beta-api', 'FAIL', 5),
  review('alpha-web', 'PASS', 2),
  review('docs-only', 'PASS', 1, { result: { verdict: 'PASS', limits: { nothingToCheck: true } } } as Partial<ReviewedItem>),
  review('gamma-app', 'NOT_VERIFIED', 3),
  review('delta-svc', 'PASS', 30),
  review('epsilon', 'FAIL', 0.5, { prTitle: 'Add login page' } as Partial<ReviewedItem>),
  review('old-pass', 'PASS', 24 * 40),
  review('old-fail', 'FAIL', 24 * 40),
];
const names = (list: ReviewedItem[]) => list.map((item) => item.name).join(',');

test('1. each row\'s verdict badge', () => {
  assert(reviewVerdict(items[0]).code === 'FAIL' && reviewVerdict(items[0]).label === 'FAIL', 'fail');
  assert(reviewVerdict(items[1]).code === 'PASS' && reviewVerdict(items[1]).label === 'PASS', 'pass');
  assert(reviewVerdict(items[2]).code === 'NOTHING' && reviewVerdict(items[2]).label === 'NOTHING TO CHECK', 'nothing to check');
  assert(reviewVerdict(items[3]).label === 'NOT VERIFIED', 'not verified');
  const fromReport = { id: 'x', name: 'x', date: hoursAgo(1), result: { verdict: 'FAIL' } } as unknown as ReviewedItem;
  assert(reviewVerdict(fromReport).code === 'FAIL', 'falls back to the report\'s verdict');
});

test('2. Verdict > Pass lists only passed reviews, newest first', () => {
  assert(names(listReviews(items, REVIEW_LIST_OPTIONS.pass, '', now)) === 'alpha-web,delta-svc', names(listReviews(items, REVIEW_LIST_OPTIONS.pass, '', now)));
});

test('3. Verdict > Fail lists only failed reviews, newest first', () => {
  assert(names(listReviews(items, REVIEW_LIST_OPTIONS.fail, '', now)) === 'epsilon,beta-api', names(listReviews(items, REVIEW_LIST_OPTIONS.fail, '', now)));
});

test('4. Alphabetically and By date still list every recent review', () => {
  assert(names(listReviews(items, REVIEW_LIST_OPTIONS.alphabetical, '', now)) === 'alpha-web,beta-api,delta-svc,docs-only,epsilon,gamma-app', 'alphabetical');
  assert(names(listReviews(items, REVIEW_LIST_OPTIONS.byDate, '', now)) === 'epsilon,docs-only,alpha-web,gamma-app,beta-api,delta-svc', 'by date');
});

test('5. search works inside a verdict choice', () => {
  assert(names(listReviews(items, REVIEW_LIST_OPTIONS.fail, 'login', now)) === 'epsilon', 'search by PR title');
  assert(listReviews(items, REVIEW_LIST_OPTIONS.pass, 'login', now).length === 0, 'no passed review matches');
});

test('6. the screen offers Verdict > Pass / Fail and uses the shared rules', () => {
  const view = fs.readFileSync(path.resolve('src/components/analysis/HistoryView.tsx'), 'utf-8');
  assert(view.includes('listReviews(reviewedItems, filterOption, searchQuery, Date.now())'), 'the list comes from listReviews');
  assert(view.includes('reviewVerdict(item)'), 'badges come from reviewVerdict');
  assert(view.includes('<span>Verdict</span>') && view.includes("isVerdictOpen ? 'rotate-90' : ''"), 'Verdict with an arrow that turns as it opens');
  assert(view.includes("verdictItem(REVIEW_LIST_OPTIONS.pass, 'Pass'") && view.includes("verdictItem(REVIEW_LIST_OPTIONS.fail, 'Fail'"), 'Pass and Fail');
  const workflow = fs.readFileSync(path.resolve('src/hooks/useWorkflow.ts'), 'utf-8');
  assert(workflow.includes('useState<string>(REVIEW_LIST_OPTIONS.alphabetical)'), 'default stays Alphabetically');
});

console.log(`\nReviews verdict filter: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
