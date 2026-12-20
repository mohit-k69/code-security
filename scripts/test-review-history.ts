/**
 * Review history: every scan is saved once, by the server.
 */
import fs from 'fs';
import path from 'path';
import { formatPrSummary, safePrUrl, reviewedItemFromServerScan } from '../src/lib/reviewsService';

let failures = 0;
async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failures++;
    console.error(`  [FAIL] ${name}: ${err?.message || err}`);
  }
}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

async function main() {
  console.log('==================================================================');
  console.log('   REVIEW HISTORY TESTS');
  console.log('==================================================================');

  await runTest('1. Repository workflows never save scans from the browser (the server does)', () => {
    for (const f of ['GithubWorkflow', 'GitlabWorkflow', 'BitbucketWorkflow', 'AzureWorkflow']) {
      const src = read(`src/components/workflows/${f}.tsx`);
      assert(!src.includes('saveUserReview'), `${f} still calls saveUserReview`);
    }
  });

  await runTest('2. GitHub history mirrors the server-saved review by its id', () => {
    const src = read('src/components/workflows/GithubWorkflow.tsx');
    assert(src.includes('reviewedItemFromServerScan(data'), 'built from the server response');
    assert(src.includes('if (savedItem)'), 'only server-saved scans are added');
  });

  await runTest('3. Existing duplicate GitHub reviews are cleaned up by scanId', () => {
    const sql = read('supabase/migrations/20261219130000_dedupe_github_reviews.sql');
    assert(sql.includes("dup.report->>'scanId' = keep.report->>'scanId'"), 'matches copies by scanId');
    assert(sql.includes("dup.review_type = 'github'"), 'limited to GitHub');
    assert(sql.includes('dup.user_id = keep.user_id'), 'per user');
  });

  await runTest('4. formatPrSummary joins number, title and branch, skipping missing parts', () => {
    assert(formatPrSummary({ pr: 42, prTitle: 'Add login page', prBranch: 'feature/login' }) === '#42 · Add login page · feature/login', 'full');
    assert(formatPrSummary({ pr: 42, prTitle: null, prBranch: null }) === '#42', 'number only');
    assert(formatPrSummary({ pr: null, prTitle: '  ', prBranch: undefined }) === null, 'nothing');
  });

  await runTest('5. safePrUrl only allows https links', () => {
    assert(safePrUrl('https://github.com/o/r/pull/1') === 'https://github.com/o/r/pull/1', 'https kept');
    assert(safePrUrl('javascript:alert(1)') === null, 'javascript blocked');
    assert(safePrUrl('http://example.com') === null, 'http blocked');
    assert(safePrUrl(undefined) === null && safePrUrl(42) === null, 'non-strings');
  });

  await runTest('6. reviewedItemFromServerScan builds a history entry with PR details', () => {
    const item = reviewedItemFromServerScan(
      {
        reviewId: 'r1',
        report: { verdict: 'FAIL', repository: { prNumber: 7, commitSha: 'abc' } },
        pullRequest: { number: 7, title: 'Fix payments', branch: 'fix/pay', url: 'https://gitlab.com/g/p/-/merge_requests/7', commitSha: 'abc' },
      },
      { name: 'g/p', reviewType: 'gitlab', repoOwner: 'g', repoName: 'p' },
    );
    assert(item && item.id === 'r1' && item.pr === 7 && item.verdict === 'FAIL', 'basic fields');
    assert(item!.prTitle === 'Fix payments' && item!.prBranch === 'fix/pay', 'title and branch');
    assert(item!.prUrl === 'https://gitlab.com/g/p/-/merge_requests/7' && item!.commitSha === 'abc', 'link and commit');
  });

  await runTest('7. reviewedItemFromServerScan skips scans the server did not save', () => {
    assert(reviewedItemFromServerScan({ report: { verdict: 'NOT_VERIFIED' } }, { name: 'x', reviewType: 'github' }) === null, 'no reviewId');
    assert(reviewedItemFromServerScan(null, { name: 'x', reviewType: 'github' }) === null, 'no data');
  });

  await runTest('8. Every repository workflow uses the shared history helper', () => {
    for (const f of ['src/components/workflows/GithubWorkflow.tsx', 'src/components/workflows/AzureWorkflow.tsx', 'src/hooks/useRepoScans.ts']) {
      assert(read(f).includes('reviewedItemFromServerScan(data'), f);
    }
    for (const f of ['GitlabWorkflow', 'BitbucketWorkflow']) {
      assert(read(`src/components/workflows/${f}.tsx`).includes('useRepoScans('), `${f} scans through useRepoScans`);
    }
  });

  await runTest('9. Server stores PR title, branch and link with each scan', () => {
    const sql = read('supabase/migrations/20261219140000_review_pr_details.sql');
    for (const col of ['pr_title', 'pr_branch', 'pr_url']) assert(sql.includes(`ADD COLUMN IF NOT EXISTS ${col}`), col);
    const fn = read('supabase/functions/analyze-repository/index.ts');
    assert(fn.includes('prTitle: prInfo.title') && fn.includes('report.pullRequest = prInfo'), 'details passed to reserve and report');
    const svc = read('src/lib/reviewsService.ts');
    assert(svc.includes('row.pr_title') && svc.includes('row.pr_branch') && svc.includes('row.pr_url'), 'history reads the columns');
  });

  console.log('');
  if (failures > 0) {
    console.error(`   ${failures} REVIEW HISTORY TEST(S) FAILED`);
    process.exit(1);
  }
  console.log('   ALL REVIEW HISTORY TESTS PASSED!');
}

main();
