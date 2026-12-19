/**
 * Review history: every scan is saved once, by the server.
 */
import fs from 'fs';
import path from 'path';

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
    assert(src.includes("if (typeof data.reviewId === 'string')"), 'only server-saved scans are added');
    assert(src.includes('id: data.reviewId'), 'history entry uses the server id');
  });

  await runTest('3. Existing duplicate GitHub reviews are cleaned up by scanId', () => {
    const sql = read('supabase/migrations/20261219130000_dedupe_github_reviews.sql');
    assert(sql.includes("dup.report->>'scanId' = keep.report->>'scanId'"), 'matches copies by scanId');
    assert(sql.includes("dup.review_type = 'github'"), 'limited to GitHub');
    assert(sql.includes('dup.user_id = keep.user_id'), 'per user');
  });

  console.log('');
  if (failures > 0) {
    console.error(`   ${failures} REVIEW HISTORY TEST(S) FAILED`);
    process.exit(1);
  }
  console.log('   ALL REVIEW HISTORY TESTS PASSED!');
}

main();
