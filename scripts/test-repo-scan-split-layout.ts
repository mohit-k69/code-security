/**
 * REGRESSION TEST: REPOSITORY SCAN 2-PANE LAYOUT
 *
 * While a GitHub, GitLab or Bitbucket scan (PR or whole project) is running or its
 * result is showing, the app uses the Upload Files 2-pane layout:
 *   [Left: Repo & PR view 45%] | [Right: Scan output 55%], with the sidebar hidden.
 * The sidebar comes back once the scan state clears (repo closed, Back, failed scan).
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';

const appTsx = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');

function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.message}`);
    process.exit(1);
  }
}

console.log('==================================================================');
console.log('   TEST SUITE: REPOSITORY SCAN 2-PANE LAYOUT');
console.log('==================================================================\n');

test('1. One flag covers active scans for GitHub, GitLab and Bitbucket', () => {
  assert(
    appTsx.includes("const isRepoScanActive = activeTab === 'new' && (isGithubAnalysisActive || isGitlabAnalysisActive || isBitbucketAnalysisActive);"),
    'isRepoScanActive must combine the three provider scan flags',
  );
  // Each flag means "this provider's own scan is running or its own result is showing":
  // a report started on another screen (e.g. Paste Code) never opens the split here.
  for (const provider of ['github', 'gitlab', 'bitbucket']) {
    const re = new RegExp(`activeWorkflow === '${provider}'[^;]*hasScanFor\\('${provider}'\\)`);
    assert(re.test(appTsx), `${provider} scan flag must depend on a scan or result of its own`);
  }
  assert(appTsx.includes('const hasScanFor = (workflow: string) => scanningIn === workflow || Boolean(resultFor(workflow)?.verdict);'),
    'hasScanFor checks the scan and the result belong to that screen');
});

test('2. The sidebar hides during an active repository scan, as in Upload Files', () => {
  assert(
    appTsx.includes("(activeTab === 'new' && (activeWorkflow === 'paste' || activeWorkflow === 'upload')) || isRepoScanActive ? 'hidden' : 'hidden md:flex'"),
    'desktop sidebar container must hide for Paste, Upload and active repository scans',
  );
});

test('3. Repository scans use the Upload Files 45% / 55% pane split on tablets and computers', () => {
  assert(appTsx.includes('const isPhoneSplit = isSplitPaneMode && isPhone;'), 'phones get one page at a time');
  assert(appTsx.includes('const isTabletSplit = isSplitPaneMode && !isPhone;'), 'tablets and computers get the split');
  assert(appTsx.includes("'flex w-[45%] h-full flex-col shrink-0 border-r border-gray-200'"), '45% left pane class intact');
  assert(appTsx.includes("'flex h-full flex-1 min-w-0 w-[55%] shrink-0'"), '55% right pane class intact');
});

test('4. Repository scans share the Upload Files scroll container, spacing and width', () => {
  assert(appTsx.includes('const isSplitPaneMode = isUploadMode || isRepoScanActive;'), 'split-pane mode includes repository scans');
  assert(appTsx.includes("isSplitPaneMode ? 'h-full flex flex-col overflow-y-auto overflow-x-hidden custom-scrollbar'"), 'own scroll container');
  assert(appTsx.includes("isSplitPaneMode ? 'min-h-full flex flex-col items-center py-6 px-4 sm:px-6 md:px-8'"), 'Upload padding');
  assert(appTsx.includes("isRepoScanActive ? 'max-w-full'"), 'full width inside the left pane');
});

test('5. The results pane and the workflows are still mounted as before', () => {
  assert(appTsx.includes('<SecurityReportPanel'), 'SecurityReportPanel mounted');
  assert(appTsx.includes('shouldShowResultsPanel = isStandardAnalysisActive || isGithubAnalysisActive || isGitlabAnalysisActive || isBitbucketAnalysisActive'), 'results pane condition unchanged');
  for (const c of ['<GithubWorkflow', '<GitlabWorkflow', '<BitbucketWorkflow', '<UploadWorkflow']) {
    assert(appTsx.includes(c), `${c} still rendered`);
  }
});

console.log('\n==================================================================');
console.log('   ALL 5 REPOSITORY SCAN 2-PANE LAYOUT TESTS PASSED!');
console.log('==================================================================');
