/**
 * Report summary: verdict text, plain issues, one combined story, one fix prompt.
 */
import assert from 'assert';
import {
  buildIssues,
  buildReportModel,
  buildRiskStory,
  buildFixPlan,
  buildReportMarkdown,
  maskSecrets,
  getScanKind,
  makeGithubFileLink,
  MAX_FIXES_PER_PART,
} from '../src/lib/reportSummary';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    console.error(`  [FAIL] ${name}\n         ${err.message}`);
    process.exit(1);
  }
}

const f = (o: any) => ({ category: 'security', ...o });
// Built from parts so push protection doesn't treat the test as a leaked key.
const LIVE_KEY = ['sk', 'live', '51HxQ2bL9pZk3mT8vW4yR6nJ'].join('_');

const secret = f({
  title: 'Hardcoded Stripe key', description: 'A live Stripe secret key is in browser code. It ships to every visitor.',
  cwes: ['CWE-798'], severity: 'critical', primaryLocation: { file: 'src/lib/payments.ts', line: 4 },
  evidence: [{ snippet: `    const stripe = new Stripe("${LIVE_KEY}");` }],
  suggestion: 'Move Stripe calls that need the secret key into a server route and read it from process.env.STRIPE_SECRET_KEY.',
});
const idor = f({
  title: 'Missing ownership check', description: 'The order is fetched by id with no check that it belongs to the caller.',
  cwes: ['CWE-639'], severity: 'critical', primaryLocation: { file: 'app/api/orders/[id]/route.ts', line: 12 },
  evidence: [{ snippet: 'const order = await db.order.findUnique({ where: { id: params.id } });' }],
});
const xss = f({
  title: 'Unsafe HTML', description: 'Bios are rendered as raw HTML.', cwes: ['CWE-79'], severity: 'warning',
  primaryLocation: { file: 'components/ProfileCard.tsx', line: 28 },
  evidence: [{ snippet: '<div dangerouslySetInnerHTML={{ __html: user.bio }} />' }],
});
const dos = f({ title: 'ReDoS', description: 'Catastrophic regex.', cwes: ['CWE-1333'], severity: 'warning', primaryLocation: { file: 'src/validate.ts', line: 3 } });
const quality = { category: 'quality', rule: 'QUA-008', title: 'Deep nesting', description: 'Too deep.', file: 'src/a.ts', line: 9 };

console.log('\n=== REPORT SUMMARY ===\n');

test('issues are numbered by urgency, with plain titles, and exclude quality notes', () => {
  const issues = buildIssues([xss, quality, secret, idor]);
  assert.strictEqual(issues.length, 3);
  assert.deepStrictEqual(issues.map(i => i.tier), ['now', 'now', 'soon']);
  assert.deepStrictEqual(issues.map(i => i.n), [1, 2, 3]);
  assert.strictEqual(issues[2].title, 'User content can run code in browsers');
  assert.strictEqual(issues.find(i => i.key === 'secret')!.why, 'A live Stripe secret key is in browser code.');
});

test('live keys never reach the screen or the fix prompt', () => {
  const issues = buildIssues([secret]);
  assert(!issues[0].snippet!.includes(LIVE_KEY), 'snippet must be masked');
  assert(issues[0].snippet!.startsWith('const stripe'), 'shared indentation is trimmed');
  const prompt = buildFixPlan(issues, 'pr')!.parts[0];
  assert(!prompt.includes(LIVE_KEY), 'prompt must be masked');
  assert(maskSecrets('AKIAABCDEFGHIJKLMNOP').includes('••••'), 'AWS key masked');
  assert.strictEqual(maskSecrets('const x = 1;'), 'const x = 1;', 'ordinary code unchanged');
});

test('issues that put the same thing at risk are told as one chain', () => {
  const story = buildRiskStory(buildIssues([secret, idor, xss]))!;
  assert.strictEqual(story.mode, 'linked');
  assert.strictEqual(story.lines.length, 3);
  assert(story.lines.every(l => /\[\d\]\.$/.test(l)), 'every sentence cites its issue');
  assert(story.lines.slice(1).some(l => l.startsWith('The same person')), 'later steps continue the chain');
  assert(/money taken/.test(story.bottomLine!) && /accounts taken over/.test(story.bottomLine!));
});

test('unrelated issues are listed as separate risks, not forced into one story', () => {
  const story = buildRiskStory(buildIssues([secret, dos]))!;
  assert.strictEqual(story.mode, 'separate');
  assert(/separate problems/.test(story.intro!));
});

test('the story covers at most 3 kinds of problem and counts the rest', () => {
  const extra = [
    f({ cwes: ['CWE-89'], severity: 'critical', description: 'd', primaryLocation: { file: 'a.ts', line: 1 } }),
    f({ cwes: ['CWE-918'], severity: 'critical', description: 'd', primaryLocation: { file: 'b.ts', line: 1 } }),
  ];
  const story = buildRiskStory(buildIssues([secret, idor, xss, ...extra]))!;
  assert.strictEqual(story.lines.length, 3);
  assert.strictEqual(story.more, 2);
});

test('one issue gives a one-line story', () => {
  const story = buildRiskStory(buildIssues([idor]))!;
  assert.strictEqual(story.mode, 'single');
  assert.strictEqual(story.lines.length, 1);
});

test('fix prompt: one part for a small scan, with scope, anchors and checks', () => {
  const plan = buildFixPlan(buildIssues([secret, idor, xss]), 'pr')!;
  assert.strictEqual(plan.parts.length, 1);
  const p = plan.parts[0];
  assert(p.startsWith('Fix 3 security issues in this project. Make ONLY the changes below.'));
  assert(p.includes('Line numbers are from before your edits'));
  assert(p.includes('These issues are in the changes on my current branch.'));
  assert(p.includes('File: app/api/orders/[id]/route.ts (line 12)'));
  assert((p.match(/Done when:/g) || []).length === 3);
  assert(p.includes("If a fix needs a decision I haven't given you, stop and ask me."));
  assert.strictEqual(plan.humanTasks.length, 1, 'a leaked key needs a human task');
  const task = plan.humanTasks[0];
  assert(/src\/lib\/payments\.ts/.test(task.title));
  assert(task.steps.length >= 3, 'each duty is its own bullet');
  assert(task.steps.every(s => s.length <= 80 && !/\. [A-Z]/.test(s)), 'each bullet is one short step');
});

test('the same problem in many places becomes one fix', () => {
  const many = Array.from({ length: 4 }, (_, i) => f({ ...idor, primaryLocation: { file: `app/api/r${i}.ts`, line: 5 + i } }));
  const p = buildFixPlan(buildIssues(many), 'project')!.parts;
  assert.strictEqual(p.length, 1);
  assert(p[0].startsWith('Fix 1 security issue'));
  assert(p[0].includes('Same problem in these places:'));
  assert(p[0].includes('Apply the same fix at each place listed.'));
});

test('large scans split the fix prompt into parts', () => {
  const kinds = ['CWE-798', 'CWE-639', 'CWE-79', 'CWE-89', 'CWE-918', 'CWE-78', 'CWE-22'];
  const many = kinds.map((c, i) => f({ cwes: [c], severity: 'critical', description: 'd', primaryLocation: { file: `src/f${i}.ts`, line: 1 } }));
  const parts = buildFixPlan(buildIssues(many), 'project')!.parts;
  assert(parts.length >= 3, `7 fixes in 7 files need 3 parts, got ${parts.length}`);
  assert(parts[0].includes('This is part 1 of 3'));
  parts.forEach(p => assert((p.match(/^\d+\) /gm) || []).length <= MAX_FIXES_PER_PART));
});

test('verdict text: PR fail, clean pass, partial check, paste caveat', () => {
  const report = { checkpoints: [
    { checkpointName: 'Secrets', status: 'completed' },
    { checkpointName: 'Authentication', status: 'completed' },
  ] };
  const fail = buildReportModel(report, [secret, idor, xss], 'FAIL', { kind: 'pr' });
  assert.strictEqual(fail.badge, "Don't merge yet");
  assert.strictEqual(fail.headline, "Signed-in users can reach other users' data.", 'headline comes from issue 1');

  const pass = buildReportModel(report, [quality], 'PASS', { kind: 'project' });
  assert.strictEqual(pass.badge, 'Safe to ship');
  assert.strictEqual(pass.story, null);
  assert.strictEqual(pass.fix, null);
  assert.strictEqual(pass.otherNotes.length, 1);

  const partial = buildReportModel({ checkpoints: [...report.checkpoints, { checkpointName: 'Sessions', status: 'error' }] }, [], 'NOT_VERIFIED', { kind: 'upload' });
  assert.strictEqual(partial.badge, "Couldn't fully check");
  assert.strictEqual(partial.headline, "Part of the scan couldn't finish. Scan again to complete it.");

  const paste = buildReportModel({}, [idor], 'FAIL', { kind: 'paste' });
  assert(paste.caveat && /only saw this code/.test(paste.caveat));
  assert(paste.fix!.parts[0].includes('find these lines in my project'));
});

test("reports never name the checks or say how many there are", () => {
  const checkpoints = ['Secrets', 'Authentication', 'Sessions'].map((n, i) => ({ checkpointId: `SEC-${n.toUpperCase()}-00${i}`, checkpointName: n, status: i === 2 ? 'error' : 'completed' }));
  const leaks = /Secrets|Authentication|Sessions|SEC-|\b[0-9]+ (of [0-9]+ )?checks?\b|What we checked/;
  for (const [findings, verdict] of [[[], 'NOT_VERIFIED'], [[idor], 'FAIL'], [[], 'PASS']] as const) {
    const model = buildReportModel({ checkpoints }, [...findings], verdict, { kind: 'project' });
    assert(!('checkedAreas' in model), 'the model carries no list of checks');
    const shown = JSON.stringify({ ...model, failedChecks: undefined, issues: undefined }) + buildReportMarkdown(model, 'acme/shop');
    assert(!leaks.test(shown), `${verdict}: check names or counts leaked: ${shown.match(leaks)?.[0]}`);
  }
});

test('scan kind and GitHub links', () => {
  assert.strictEqual(getScanKind({ scope: 'project' }, 'github'), 'project');
  assert.strictEqual(getScanKind({}, 'gitlab'), 'pr');
  assert.strictEqual(getScanKind({ repository: { name: 'paste_snippet' } }), 'paste');
  assert.strictEqual(getScanKind({}, 'upload'), 'upload');
  const link = makeGithubFileLink('acme', 'shop', 'abc1234')!;
  assert.strictEqual(link('app/api/orders/[id]/route.ts', 12), 'https://github.com/acme/shop/blob/abc1234/app/api/orders/%5Bid%5D/route.ts#L12');
  assert.strictEqual(makeGithubFileLink('acme', 'shop', 'not-a-sha'), undefined);
});

test('markdown export follows the same four blocks', () => {
  const model = buildReportModel({}, [secret, idor, xss, quality], 'FAIL', { kind: 'pr', scopeLabel: 'PR #42 "Add checkout"' });
  const md = buildReportMarkdown(model, 'acme/shop', '2026-12-21T10:00:00Z');
  const order = ['# Cody security report', '## Issues', '## What could happen', '## Fix prompt', '## Do this yourself', '## Other notes (1)'];
  let at = -1;
  for (const h of order) {
    const i = md.indexOf(h);
    assert(i > at, `${h} missing or out of order`);
    at = i;
  }
  assert(!md.includes(LIVE_KEY));
});

test('story and proof use only the scan\'s own text and code', () => {
  const unknown = { category: 'security', severity: 'critical', title: 'ODD_THING', description: 'Odd thing in the code.', primaryLocation: { file: 'a.ts', line: 3 } };
  assert.strictEqual(buildRiskStory(buildIssues([unknown])), null, 'no text for it: no guessed story');
  const withImpact = { ...unknown, impact: 'Someone can read every order in the shop. More detail.' };
  const story = buildRiskStory(buildIssues([withImpact]))!;
  assert(story.lines[0].startsWith('Someone can read every order in the shop [1]'), story.lines[0]);

  const excerpt = ['10| a()', '11| b()', '12| c()', '13| bad()', '14| d()', '15| e()', '16| f()'].join('\n');
  const real = { ...secret, codeExcerpt: excerpt, primaryLocation: { file: 'x.ts', line: 13 }, quoteNotFound: true };
  const issue = buildIssues([real])[0];
  assert(issue.quoteNotFound);
  const prompt = buildFixPlan([issue], 'pr')!.parts[0];
  assert(prompt.includes('12| c()\n') && prompt.includes('13| bad()') && prompt.includes('14| d()'), 'prompt shows the lines around the flagged one');
  assert(!prompt.includes('10| a()'), prompt);
  assert(prompt.includes('could not be found in the file'));
  assert(prompt.includes('the number before "|" is the line number'));
});

test('the vault nonce example: own words in the story, no claims the code doesn\'t support', () => {
  const vault = {
    category: 'security', severity: 'high', rule: 'CRYPTO-C4', title: 'CRYPTOGRAPHIC_FAILURE: vault.py:138', cwes: ['CWE-330', 'CWE-323'],
    description: 'The AES-GCM nonce is derived from sha256(tenant_id:purpose), so every secret for the same tenant and purpose shares one nonce.',
    impact: 'Anyone with a copy of the stored secrets can compare them and fake new ones. More detail here.',
    suggestion: 'Use os.urandom(12) for a fresh nonce on every encryption. The code already stores nonce_b64.',
    primaryLocation: { file: 'vault.py', line: 138 },
  };
  const issues = buildIssues([vault]);
  assert.strictEqual(issues[0].title, 'Encrypted data reuses the same nonce');
  const story = buildRiskStory(issues)!;
  assert(story.lines[0].startsWith('Anyone with a copy of the stored secrets can compare them and fake new ones [1]'), story.lines[0]);
  assert(!/accounts taken over/.test(story.bottomLine || ''), `bottom line claims more than the code shows: ${story.bottomLine}`);
  assert(/private data exposed/.test(story.bottomLine || ''), String(story.bottomLine));
  const prompt = buildFixPlan(issues, 'paste')!.parts[0];
  const doneWhen = prompt.split('\n').find(l => l.includes('Done when:'))!;
  assert(!/stor|save/i.test(doneWhen), `"Done when" adds a step: ${doneWhen}`);
  assert(prompt.includes('The code already stores nonce_b64'), 'the fix text is the scanner\'s own');

  // With no scanner text, the stock change asks to save the nonce only if it is missing.
  const bare = buildFixPlan(buildIssues([{ ...vault, impact: undefined, suggestion: undefined }]), 'paste')!.parts[0];
  assert(bare.includes('if it is not already saved'), bare);
});

test('the story\'s bottom line names only harms its own sentences describe', () => {
  const sql = f({ title: 'SQL injection', description: 'Query built from input.', cwes: ['CWE-89'], severity: 'critical', primaryLocation: { file: 'db.ts', line: 3 } });
  const story = buildRiskStory(buildIssues([sql]))!;
  assert.strictEqual(story.bottomLine, 'Bottom line: private data exposed.');
});

console.log(`\n  ${passed} report summary tests passed\n`);
