/**
 * PR picker: "Needs review" / "Scanned" / "All" tabs with a recommended PR.
 */
import fs from 'fs';
import path from 'path';
import { groupPullRequests, parsePullRequestList, formatUpdatedAgo, PR_TABS, type PullRequestListItem } from '../src/lib/pullRequestList';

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

function item(number: number, status: PullRequestListItem['status'], extra: Partial<PullRequestListItem> = {}): PullRequestListItem {
  return {
    number, title: `PR ${number}`, branch: `b${number}`, url: null, author: null, authorAvatarUrl: null,
    draft: false, updatedAt: null, headSha: `sha${number}`, status,
    lastReviewId: null, lastScannedAt: null, lastVerdict: null, ...extra,
  };
}

async function main() {
  console.log('==================================================================');
  console.log('   PR PICKER TESTS');
  console.log('==================================================================');

  await runTest('1. Tabs are Needs review (first, the default), Scanned and All', () => {
    assert(PR_TABS.map(t => t.label).join('|') === 'Needs review|Scanned|All', 'tab labels and order');
    assert(read('src/components/workflows/shared/PullRequestPicker.tsx').includes("useState<PrTab>('needs_review')"), 'default tab');
  });

  await runTest('2. Every PR is in exactly one of Needs review or Scanned; All holds every PR', () => {
    const list = { pullRequests: [item(1, 'new'), item(2, 'scanned'), item(3, 'updated'), item(4, 'no_code')], recommended: 3 };
    const g = groupPullRequests(list);
    assert(g.needs_review.map(p => p.number).join() === '3,1', 'needs review: recommended first, then the rest');
    assert(g.scanned.map(p => p.number).join() === '2,4', 'scanned includes no-code PRs');
    assert(g.all.length === 4 && g.all[0].number === 3, 'all, recommended first');
  });

  await runTest('3. Server responses are checked before use', () => {
    assert(parsePullRequestList({ status: 'no_prs' }) === null, 'other statuses rejected');
    const parsed = parsePullRequestList({ status: 'pr_list', pullRequests: [item(1, 'new'), { bad: true }], recommended: 'x' });
    assert(parsed && parsed.pullRequests.length === 1 && parsed.recommended === null, 'bad rows and recommended dropped');
    assert(groupPullRequests(null).all.length === 0, 'no list');
  });

  await runTest('4. "Updated" times read naturally', () => {
    const now = new Date('2026-12-19T12:00:00Z');
    assert(formatUpdatedAgo('2026-12-19T11:59:40Z', now) === 'just now', 'seconds');
    assert(formatUpdatedAgo('2026-12-19T11:45:00Z', now) === '15 min ago', 'minutes');
    assert(formatUpdatedAgo('2026-12-19T09:00:00Z', now) === '3h ago', 'hours');
    assert(formatUpdatedAgo('2026-12-18T09:00:00Z', now) === '1 day ago', 'one day');
    assert(formatUpdatedAgo(null, now) === null && formatUpdatedAgo('nope', now) === null, 'missing or bad');
  });

  await runTest('5. GitHub opens the PR list instead of auto-scanning a PR', () => {
    const wf = read('src/components/workflows/GithubWorkflow.tsx');
    assert(wf.includes('<PullRequestPicker'), 'picker shown');
    assert(wf.includes('handleAnalyze={openRepo}'), 'Analyze opens the repository list');
    assert(wf.includes("handleAnalyze = async (repo: GithubRepo, target: number | 'project', pendingCommit?: string | null)"), 'scans always name a PR or the whole project');
    const modals = read('src/components/workflows/github/GithubAnalysisModals.tsx');
    assert(!modals.includes('No Pull Requests'), 'dead-end "No Pull Requests" popup removed');
  });

  await runTest('6. Server lists PRs from the user\'s own scans and remembers PRs with no code', () => {
    const fn = read('supabase/functions/analyze-repository/index.ts');
    assert(fn.includes("reqBody.action === 'list_prs'"), 'list action');
    assert(fn.indexOf("reqBody.action === 'list_prs'") < fn.indexOf("OPENROUTER_API_KEY"), 'listing needs no AI setup and uses no scan');
    assert(fn.includes('recordNoCodeScan('), 'no-code scans recorded');
    const status = read('supabase/functions/analyze-repository/services/PRStatus.ts');
    assert(status.includes('.eq("user_id", scope.userId)'), 'own scans only');
    const selector = read('supabase/functions/analyze-repository/services/PRSelector.ts');
    assert(selector.includes(".eq('user_id', this.userId)"), 'auto-picker ignores other users\' scans');
    const sql = read('supabase/migrations/20261219150000_pr_list_status.sql');
    assert(sql.includes('ADD COLUMN IF NOT EXISTS no_code'), 'no_code column');
  });

  await runTest('7. The whole project card shows when the server sends the live branch', () => {
    const parsed = parsePullRequestList({
      status: 'pr_list', pullRequests: [], recommended: null,
      project: { branch: 'main', headSha: 'abc', url: 'https://github.com/o/r', status: 'updated', lastReviewId: 'r1', lastScannedAt: '2026-12-18T10:00:00Z', lastVerdict: 'FAIL' },
    });
    assert(parsed?.project?.branch === 'main' && parsed.project.status === 'updated' && parsed.project.lastReviewId === 'r1', 'project parsed');
    const bad = parsePullRequestList({ status: 'pr_list', pullRequests: [], project: { branch: 'main', headSha: 'abc', status: 'weird', url: 'javascript:x' } });
    assert(bad?.project === null, 'unknown status dropped');
    const noUrl = parsePullRequestList({ status: 'pr_list', pullRequests: [], project: { branch: 'main', headSha: 'abc', status: 'new', url: 'javascript:x' } });
    assert(noUrl?.project?.url === null, 'unsafe link dropped');
    const picker = read('src/components/workflows/shared/PullRequestPicker.tsx');
    assert(picker.includes('Whole project') && picker.includes("'Scan project'"), 'card and button');
  });

  await runTest('8. A whole-project scan asks the server for scope "project" and is labelled in history', () => {
    const wf = read('src/components/workflows/GithubWorkflow.tsx');
    assert(wf.includes("scope: 'project'"), 'request scope');
    const fn = read('supabase/functions/analyze-repository/index.ts');
    assert(fn.includes("reqBody.scope === 'project'") && fn.includes('getDefaultBranchHead'), 'server reads the default branch');
    assert(fn.includes("title: 'Whole project'"), 'history title');
    assert(read('src/components/analysis/HistoryView.tsx').includes("'Whole project'"), 'history label');
    assert(read('src/components/analysis/HistoricalReportView.tsx').includes('isProjectScan'), 'report label');
  });

  await runTest('8b. Scan Pending: the card shows progress and continues the scan at the commit it read', () => {
    const parsed = parsePullRequestList({
      status: 'pr_list', pullRequests: [],
      project: { branch: 'main', headSha: 'abc', status: 'scanned', lastReviewId: 'r1', lastVerdict: 'NOT_VERIFIED', progress: { batch: 1, totalFiles: 150, checkedFiles: 100, pendingFiles: 50 } },
    });
    assert(parsed?.project?.progress?.pendingFiles === 50 && parsed.project.progress.totalFiles === 150, 'progress parsed');
    const bad = parsePullRequestList({ status: 'pr_list', pullRequests: [], project: { branch: 'main', headSha: 'abc', status: 'scanned', progress: { batch: 0, totalFiles: 'x' } } });
    assert(bad?.project?.progress === null, 'malformed progress dropped');
    const picker = read('src/components/workflows/shared/PullRequestPicker.tsx');
    assert(picker.includes("'Scan Pending'") && picker.includes('onScanPending!(project.headSha)'), 'card button continues at the live commit');
    for (const file of ['src/components/workflows/GithubWorkflow.tsx', 'src/hooks/useRepoScans.ts']) {
      assert(read(file).includes('...(pendingCommit ? { pendingCommit } : {})'), `${file} sends the commit`);
    }
    for (const file of ['GithubWorkflow', 'GitlabWorkflow', 'BitbucketWorkflow']) {
      assert(read(`src/components/workflows/${file}.tsx`).includes('onScanPendingReady?.(scanPending)'), `${file} hands Scan Pending to the results panel`);
    }
    const fn = read('supabase/functions/analyze-repository/index.ts');
    assert(fn.includes('loadPendingProjectScan') && fn.includes('reqBody.pendingCommit'), 'server continues the latest project report');
  });

  await runTest('9. One header: the open repository replaces "GitHub Repository" instead of a second row', () => {
    const wf = read('src/components/workflows/GithubWorkflow.tsx');
    assert(wf.includes('openRepo={selectedRepo ?'), 'header told about the open repository');
    assert(wf.includes('showHeader={false}'), 'picker header hidden on GitHub');
    const header = read('src/components/workflows/github/GithubHeader.tsx');
    assert(header.includes("openRepo ? openRepo.onBack() : setActiveWorkflow('none')"), 'back returns to the repository list');
    assert(header.includes('openRepo ? openRepo.onRefresh : onRefresh'), 'refresh reloads the pull requests');
  });

  console.log('');
  if (failures > 0) {
    console.error(`   ${failures} PR PICKER TEST(S) FAILED`);
    process.exit(1);
  }
  console.log('   ALL PR PICKER TESTS PASSED!');
}

main();
