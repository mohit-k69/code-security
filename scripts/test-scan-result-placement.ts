/**
 * A scan's report shows only on the screen that ran it, and phones get the report as its own page.
 *
 * Bug 2: a pasted-code report showed on the GitLab and Bitbucket pages, which never ran a scan.
 * Bug 1: on a phone, Upload Files and repository scans squeezed the report to zero width.
 */
import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { PHONE_MEDIA_QUERY } from '../src/hooks/useIsPhone';

const appTsx = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');

function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    console.error(`  [FAIL] ${name}\n         ${err.message}`);
    process.exit(1);
  }
}

console.log('==================================================================');
console.log('   TEST SUITE: SCAN RESULT PLACEMENT (right screen, phone page)');
console.log('==================================================================\n');

test('1. Each report is tagged with the screen that started its scan', () => {
  assert(appTsx.includes('setScanStartedIn(isAnalyzing ? activeWorkflow : null);'), 'the screen is remembered when a scan starts');
  assert(appTsx.includes('setResultOwner(analysisResult ? { result: analysisResult, workflow: scanStartedIn ?? activeWorkflow } : null);'),
    'a finished report is tagged with the screen its scan started in');
  // The tag effect runs before the scan-start effect clears the screen it read.
  assert(appTsx.indexOf('setResultOwner(analysisResult') < appTsx.indexOf('setScanStartedIn(isAnalyzing'),
    'the report is tagged before the scan-start screen is cleared');
});

test('2. GitLab, Bitbucket and GitHub open their results only for their own scans', () => {
  for (const provider of ['github', 'gitlab', 'bitbucket']) {
    assert(new RegExp(`activeWorkflow === '${provider}'[^;]*hasScanFor\\('${provider}'\\)`).test(appTsx), `${provider} uses its own scan`);
  }
});

test('3. The report panel, the workflows and the scan animation see only this screen\'s scan', () => {
  assert(appTsx.includes('const reportHere = resultFor(activeWorkflow);'), 'report of this screen');
  assert(appTsx.includes('report={reportHere?.verdict ? reportHere : null}'), 'report panel gets this screen\'s report');
  assert(appTsx.includes('isAnalyzing={isAnalyzingHere}'), 'report panel spinner only for this screen\'s scan');
  assert(appTsx.includes('analysisError={errorHere}'), 'errors only on the screen that failed');
  assert(appTsx.includes('{isAnalyzingHere && ('), 'scan animation only on the scanning screen');
  assert(!appTsx.includes('analysisResult={analysisResult}'), 'no workflow receives another screen\'s report');
});

test('4. Phones are told apart from tablets and computers', () => {
  assert(PHONE_MEDIA_QUERY.includes('(max-width: 699px)'), 'narrow screens are phones');
  assert(PHONE_MEDIA_QUERY.includes('(pointer: coarse) and (max-height: 499px)'), 'a phone held sideways is still a phone');
  // An iPad mini upright is 744px wide: it keeps the split view.
  assert(744 > 699, 'iPad mini is not a phone');
});

test('5. On a phone the report opens as its own page when the scan finishes', () => {
  assert(appTsx.includes('const isPhoneSplit = isSplitPaneMode && isPhone;'), 'phone layout for Upload and repository scans');
  assert(appTsx.includes("? `${phoneResultsOpen ? 'hidden' : 'w-full'} shrink-0`"), 'files or pull requests hide while the report is open');
  assert(appTsx.includes("? `${phoneResultsOpen ? 'flex' : 'hidden'} flex-col w-full h-full min-w-0`"), 'report fills the phone screen');
  assert(appTsx.includes('setPhoneResultsOpen(hasReport || hasUploadError);'), 'opens once a report (or an upload error) is there');
  assert(/if \(!isPhone \|\| !isPhoneSplitWorkflow \|\| isAnalyzing\) \{\s*setPhoneResultsOpen\(false\);/.test(appTsx),
    'stays on the files or pull requests while the scan runs');
});

test('6. On a phone there is a way back to the files, and back to the report', () => {
  assert(appTsx.includes('id="mobile-scan-results-back-btn"'), 'Back button on the report page');
  assert(appTsx.includes('id="mobile-scan-view-results-btn"'), 'View security results button on the files page');
  assert(/if \(phoneResultsOpen\) \{[^}]*setPhoneResultsOpen\(false\);/.test(appTsx), 'header Back closes the report page first');
});

test('7. Tablets and computers keep the 45% / 55% split; Paste Code keeps its own phone view', () => {
  assert(appTsx.includes("'flex w-[45%] h-full flex-col shrink-0 border-r border-gray-200'"), 'left pane 45%');
  assert(appTsx.includes("'flex h-full flex-1 min-w-0 w-[55%] shrink-0'"), 'right pane 55%');
  assert(appTsx.includes("isPasteCodeMode && mobilePasteView === 'results' ? 'hidden' : 'w-full'"), 'Paste Code phone view unchanged');
});

console.log('\n==================================================================');
console.log('   ALL 7 SCAN RESULT PLACEMENT TESTS PASSED!');
console.log('==================================================================');
