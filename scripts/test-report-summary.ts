/**
 * Report model: verdict text, issue cards, "What this means for you", one fix prompt, manual steps.
 */
import assert from 'assert';
import {
  buildIssues,
  buildReportModel,
  buildImpact,
  buildFixPlan,
  impactText,
  readableName,
  buildReportMarkdown,
  maskSecrets,
  getScanKind,
  makeGithubFileLink,
  MAX_PROMPT_LINES,
  MAX_PROMPT_LINES_URGENT,
  getReportLanguages,
  getScopeLabel,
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

test('issues are numbered by urgency, with plain titles, type tags, and exclude quality notes', () => {
  const issues = buildIssues([xss, quality, secret, idor]);
  assert.strictEqual(issues.length, 3);
  assert.deepStrictEqual(issues.map(i => i.tier), ['now', 'now', 'soon']);
  assert.deepStrictEqual(issues.map(i => i.n), [1, 2, 3]);
  assert.strictEqual(issues[2].title, 'User content can run code in browsers');
  assert.strictEqual(issues[2].tag, 'Cross-site scripting (XSS) · CWE-79');
  assert.strictEqual(issues.find(i => i.key === 'secret')!.why, 'A live Stripe secret key is in browser code. It ships to every visitor.', 'the scanner\'s own 1-2 sentences');
});

test('the tag shows the precise CWE, not a broad parent', () => {
  const vaultLike = f({ cwes: ['CWE-330', 'CWE-323'], severity: 'critical', description: 'd', primaryLocation: { file: 'v.py', line: 1 } });
  assert.strictEqual(buildIssues([vaultLike])[0].tag, 'Nonce reuse · CWE-323');
});

test('repeats are listed on one card', () => {
  const repeated = f({ ...idor, occurrences: [{ file: 'app/api/orders/[id]/route.ts', line: 12 }, { file: 'app/api/invoices/[id]/route.ts', line: 8 }, { line: 30 }] });
  const issue = buildIssues([repeated])[0];
  assert.deepStrictEqual(issue.alsoAt, ['app/api/invoices/[id]/route.ts:8', 'app/api/orders/[id]/route.ts:30']);
});

test('live keys never reach the screen or the fix prompt', () => {
  const issues = buildIssues([secret]);
  assert(!issues[0].snippet!.includes(LIVE_KEY), 'snippet must be masked');
  assert(issues[0].snippet!.startsWith('const stripe'), 'shared indentation is trimmed');
  const prompt = buildFixPlan(issues, 'pr')!.prompt;
  assert(!prompt.includes(LIVE_KEY), 'prompt must be masked');
  assert(maskSecrets('AKIAABCDEFGHIJKLMNOP').includes('••••'), 'AWS key masked');
  assert.strictEqual(maskSecrets('const x = 1;'), 'const x = 1;', 'ordinary code unchanged');
});

test('"What this means for you" is the AI\'s summary, with its citations as issue numbers', () => {
  const s = { ...secret, findingId: 's1' };
  const o = { ...idor, findingId: 'o1' };
  const report = { impactSummary: {
    paragraphs: [{ lead: 'Your Stripe account is open', text: 'The leaked key [f2] lets anyone charge cards. [f7]' }, { text: 'Orders can be read [f1].' }],
    bottomLine: 'Money and orders are at risk.', refs: { f1: 'o1', f2: 's1' },
  } };
  const issues = buildIssues([s, o]);
  const impact = buildImpact(report, issues)!;
  assert.strictEqual(impact.source, 'ai');
  const secretN = issues.find(i => i.key === 'secret')!.n;
  const idorN = issues.find(i => i.key === 'accessControl')!.n;
  assert.strictEqual(impactText(impact.paragraphs[0]), `Your Stripe account is open. The leaked key [${secretN}] lets anyone charge cards.`, 'an unknown citation is dropped');
  assert.strictEqual(impactText(impact.paragraphs[1]), `Orders can be read [${idorN}].`);
  assert.strictEqual(impact.bottomLine, 'Money and orders are at risk.');
});

test('without the AI\'s summary: each issue\'s own impact, never stock text', () => {
  const withImpact = { ...idor, impact: 'Any signed-in user can read any order. More detail.' };
  const impact = buildImpact({}, buildIssues([withImpact, xss]))!;
  assert.strictEqual(impact.source, 'issues');
  assert.strictEqual(impact.paragraphs.length, 1, 'the issue with no impact of its own is left out');
  assert.strictEqual(impactText(impact.paragraphs[0]), "Users can reach other users' data. Any signed-in user can read any order. More detail. [1]");
  assert.strictEqual(impact.more, 1);
  assert.strictEqual(buildImpact({}, buildIssues([xss, dos])), null, 'no text from the scan: no section');
  assert.strictEqual(buildImpact({ impactSummary: { paragraphs: [], refs: {} } }, buildIssues([xss])), null);
});

test('fix prompt: one prompt with scope, a "Now" quote, the change and a check per fix', () => {
  const plan = buildFixPlan(buildIssues([secret, idor, xss]), 'pr')!;
  const p = plan.prompt;
  assert(p.startsWith('Make these 3 security fixes in this project, and ONLY these changes.'));
  assert(p.includes('Line numbers are from before your edits'));
  assert(p.includes('These issues are in the changes on my current branch.'));
  assert(p.includes('app/api/orders/[id]/route.ts (line 12)'));
  assert(p.includes('   Now: const order = await db.order.findUnique({ where: { id: params.id } });'));
  assert.strictEqual((p.match(/Done when:/g) || []).length, 3);
  assert.strictEqual((p.match(/   Do: /g) || []).length, 3);
  assert(p.includes('read it from process.env.STRIPE_SECRET_KEY'), 'the scanner\'s own fix text');
  assert(p.includes("If a fix needs a decision I haven't given you, stop and ask me."));
  assert(plan.lineCount <= MAX_PROMPT_LINES);
  assert.strictEqual(plan.covered, 3);
  assert.strictEqual(plan.humanTasks.length, 1, 'a leaked key needs a human task');
  const task = plan.humanTasks[0];
  assert(/src\/lib\/payments\.ts/.test(task.title));
  assert(task.steps.length >= 3, 'each duty is its own bullet');
  assert(task.steps.every(s => s.length <= 80 && !/\. [A-Z]/.test(s)), 'each bullet is one short step');
});

test('the same problem in many places becomes one fix', () => {
  const many = Array.from({ length: 5 }, (_, i) => f({ ...idor, primaryLocation: { file: `app/api/r${i}.ts`, line: 5 + i } }));
  const p = buildFixPlan(buildIssues(many), 'project')!.prompt;
  assert(p.startsWith('Make this security fix in this project'), 'counted in steps: 5 places, 1 fix');
  assert.strictEqual((p.match(/^\d+\) /gm) || []).length, 1);
  assert(p.includes('app/api/r0.ts (line 5), app/api/r1.ts (line 6), app/api/r2.ts (line 7) and 2 more'));
  assert(p.includes('Apply the same fix in each place listed.'));
});

test('a big scan: every "Fix now" problem is in the prompt, the rest wait for the next scan', () => {
  const kinds = ['CWE-79', 'CWE-798', 'CWE-639', 'CWE-89', 'CWE-918', 'CWE-78', 'CWE-22', 'CWE-1333', 'CWE-209'];
  const many = kinds.map((c, i) => f({
    cwes: [c], severity: i === 0 ? 'info' : 'critical', description: 'd', primaryLocation: { file: `src/f${i}.ts`, line: 1 },
    suggestion: 'Line one of the fix.\nLine two of the fix.',
  }));
  const issues = buildIssues(many);
  const plan = buildFixPlan(issues, 'project')!;
  assert(plan.lineCount <= MAX_PROMPT_LINES_URGENT, `${plan.lineCount} lines`);
  const steps = (plan.prompt.match(/^\d+\) /gm) || []).length;
  assert.strictEqual(steps, issues.filter(i => i.tier === 'now').length, 'all urgent fixes are in');
  assert(plan.prompt.startsWith(`Make these ${steps} security fixes`), 'the count at the top matches the numbered steps');
  assert(plan.prompt.includes('Not in this prompt: 1 more fix.'), 'left-out work is counted in fixes too');
  assert(!plan.prompt.includes('src/f0.ts'), 'the "Worth a look" issue is the one left out');

  // Less urgent fixes still keep the prompt within 40 lines
  const soon = kinds.map((c, i) => f({
    cwes: [c], severity: 'info', description: 'd', primaryLocation: { file: `src/g${i}.ts`, line: 1 },
    suggestion: 'Line one of the fix.\nLine two of the fix.',
  }));
  const soonPlan = buildFixPlan(buildIssues(soon), 'project')!;
  assert(soonPlan.lineCount <= MAX_PROMPT_LINES, `${soonPlan.lineCount} lines`);
  assert(soonPlan.covered < soonPlan.total);

  // A very long urgent list still stops at the hard limit
  const huge = Array.from({ length: 16 }, (_, i) => f({
    cwes: [kinds[1 + (i % 8)]], severity: 'critical', description: 'd', primaryLocation: { file: `src/h${i}.ts`, line: 1 },
    suggestion: 'Line one of the fix.\nLine two of the fix.',
  }));
  const hugePlan = buildFixPlan(buildIssues(huge), 'project')!;
  assert(hugePlan.lineCount <= MAX_PROMPT_LINES_URGENT, `${hugePlan.lineCount} lines`);
});

test('verdict text: PR fail, clean pass, partial check, paste caveat', () => {
  const report = { checkpoints: [
    { checkpointName: 'Secrets', status: 'completed' },
    { checkpointName: 'Authentication', status: 'completed' },
  ] };
  const fail = buildReportModel(report, [secret, idor, xss], 'FAIL', { kind: 'pr' });
  assert.strictEqual(fail.badge, "Don't merge yet");
  assert.strictEqual(fail.headline, '3 problems found. 2 need fixing before you merge.');
  assert(fail.urgent && /leaked secret key/.test(fail.urgent), 'a leaked key is flagged next to the verdict');
  assert.strictEqual(buildReportModel(report, [idor], 'FAIL', { kind: 'upload' }).headline, '1 problem found. It needs fixing before you ship.');
  assert.strictEqual(buildReportModel(report, [xss], 'FAIL', { kind: 'paste' }).headline, '1 problem found. Fix it before you use this code.');
  assert.strictEqual(buildReportModel(report, [idor], 'FAIL', { kind: 'pr' }).urgent, null);

  const pass = buildReportModel(report, [quality], 'PASS', { kind: 'project' });
  assert.strictEqual(pass.badge, 'Safe to ship');
  assert.strictEqual(pass.impact, null);
  assert.strictEqual(pass.fix, null);
  assert.strictEqual(pass.otherNotes.length, 1);

  const partial = buildReportModel({ checkpoints: [...report.checkpoints, { checkpointName: 'Sessions', status: 'error' }] }, [], 'NOT_VERIFIED', { kind: 'upload' });
  assert.strictEqual(partial.badge, "Couldn't fully check");
  assert.strictEqual(partial.headline, "Part of the scan couldn't finish. Scan again to complete it.");

  const paste = buildReportModel({}, [idor], 'FAIL', { kind: 'paste' });
  assert(paste.caveat && /only saw this code/.test(paste.caveat));
  assert(paste.fix!.prompt.includes('find these lines in my project'));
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

test('markdown export follows the screen, plus the tidiness notes', () => {
  const report = { impactSummary: { paragraphs: [{ lead: 'Leaked key', text: 'It can be copied [f1].' }], refs: { f1: 'k' } } };
  const model = buildReportModel(report, [{ ...secret, findingId: 'k' }, idor, xss, quality], 'FAIL', { kind: 'pr', scopeLabel: 'PR #42 "Add checkout"' });
  const md = buildReportMarkdown(model, 'acme/shop', '2026-12-21T10:00:00Z');
  const order = ['# Cody security report', '**Do this first, yourself:**', '## Issues found (3)', '## What this means for you', '## Fix prompt', '## Things only you can do', '## Code tidiness notes (1)'];
  let at = -1;
  for (const h of order) {
    const i = md.indexOf(h);
    assert(i > at, `${h} missing or out of order`);
    at = i;
  }
  const keyN = model.issues.find(i => i.key === 'secret')!.n;
  assert(md.includes(`**Leaked key.** It can be copied [${keyN}].`), 'citations become issue numbers');
  assert(!md.includes(LIVE_KEY));
});

test('cards and prompt use only the scan\'s own text and code', () => {
  const unknown = { category: 'security', severity: 'critical', title: 'ODD_THING', description: 'Odd thing in the code.', primaryLocation: { file: 'a.ts', line: 3 } };
  assert.strictEqual(buildImpact({}, buildIssues([unknown])), null, 'no text for it: no guessed impact');
  assert.strictEqual(buildIssues([{ ...unknown, description: '' }])[0].why, '', 'no description: no made-up explanation');

  const excerpt = ['10| a()', '11| b()', '12| c()', '13| bad()', '14| d()', '15| e()', '16| f()'].join('\n');
  const real = { ...secret, codeExcerpt: excerpt, primaryLocation: { file: 'x.ts', line: 13 }, quoteNotFound: true };
  const issue = buildIssues([real])[0];
  assert.strictEqual(issue.snippet, excerpt, 'the card shows the real numbered lines');
  assert(issue.quoteNotFound);
  const prompt = buildFixPlan([issue], 'pr')!.prompt;
  assert(prompt.includes('   Now: bad()'), 'the prompt quotes the flagged line itself');
  assert(!prompt.includes('c()'), prompt);
  assert(prompt.includes('could not be found in the file'));
});

test('the vault nonce example: the scanner\'s own fix, no extra steps', () => {
  const vault = {
    category: 'security', severity: 'high', rule: 'CRYPTO-C4', title: 'CRYPTOGRAPHIC_FAILURE: vault.py:138', cwes: ['CWE-330', 'CWE-323'],
    description: 'The AES-GCM nonce is derived from sha256(tenant_id:purpose), so every secret for the same tenant and purpose shares one nonce.',
    impact: 'Anyone with a copy of the stored secrets can compare them and fake new ones. More detail here.',
    suggestion: 'Use os.urandom(12) for a fresh nonce on every encryption. The code already stores nonce_b64.',
    primaryLocation: { file: 'vault.py', line: 138 },
  };
  const issues = buildIssues([vault]);
  assert.strictEqual(issues[0].title, 'Encrypted data reuses the same nonce');
  const impact = buildImpact({}, issues)!;
  assert(impactText(impact.paragraphs[0]).includes('Anyone with a copy of the stored secrets can compare them and fake new ones.'));
  const prompt = buildFixPlan(issues, 'paste')!.prompt;
  const doneWhen = prompt.split('\n').find(l => l.includes('Done when:'))!;
  assert(!/stor|save/i.test(doneWhen), `"Done when" adds a step: ${doneWhen}`);
  assert(prompt.includes('The code already stores nonce_b64'), 'the fix text is the scanner\'s own');

  // With no scanner text, the stock change asks to save the nonce only if it is missing.
  const bare = buildFixPlan(buildIssues([{ ...vault, impact: undefined, suggestion: undefined }]), 'paste')!.prompt;
  assert(bare.includes('if it is not already saved'), bare);
});

test('explanations keep code names like jwt.decode() and req.principal whole', () => {
  const d = 'requireAuth calls jwt.decode(), which reads the token without checking its signature. It copies the role into req.principal, and the admin check trusts it. A third sentence.';
  const issue = buildIssues([f({ description: d, cwes: ['CWE-347'], severity: 'critical', primaryLocation: { file: 'a.js', line: 1 } })])[0];
  assert.strictEqual(issue.why, 'requireAuth calls jwt.decode(), which reads the token without checking its signature. It copies the role into req.principal, and the admin check trusts it.');
  const eg = buildIssues([f({ description: 'Uses a weak hash, e.g. md5 for passwords. Second one.', cwes: ['CWE-916'], primaryLocation: { file: 'a.js', line: 1 } })])[0];
  assert.strictEqual(eg.why, 'Uses a weak hash, e.g. md5 for passwords. Second one.');
});

test('several issues cited in one bracket become issue numbers', () => {
  const a = { ...idor, findingId: 'a' }, b = { ...xss, findingId: 'b' };
  const issues = buildIssues([a, b]);
  for (const text of ['Both [f1, f2] matter.', 'Both [f1 and f2] matter.', 'Both [f1][f2] matter.', 'Both [f1, f1, f2] matter.']) {
    const impact = buildImpact({ impactSummary: { paragraphs: [{ text }], refs: { f1: 'a', f2: 'b' } } }, issues)!;
    assert.strictEqual(impactText(impact.paragraphs[0]), 'Both [1] [2] matter.', text);
  }
});

test('permission problems get a plain name, and unknown scanner labels are made readable', () => {
  const priv = buildIssues([f({ title: 'BUSINESS_LOGIC_FLAW: snippet.js:134', cwes: ['CWE-269'], severity: 'critical', description: 'd', primaryLocation: { file: 'snippet.js', line: 134 } })])[0];
  assert.strictEqual(priv.title, 'Users can give themselves more rights');
  assert.strictEqual(priv.tag, 'Privilege escalation · CWE-269');
  const odd = buildIssues([f({ title: 'BUSINESS_LOGIC_FLAW: a.js:3', severity: 'warning', description: 'd', primaryLocation: { file: 'a.js', line: 3 } })]);
  assert.strictEqual(odd[0].title, "Your app's rules can be bent", 'a category code gets its plain name');
  assert.strictEqual(odd[0].tag, 'Logic flaw');
  assert(buildFixPlan(odd, 'pr')!.prompt.includes("1) Fix: Your app's rules can be bent: a.js (line 3)"));
  const named = buildIssues([f({ title: 'Coupon can be applied twice', severity: 'warning', description: 'd', primaryLocation: { file: 'a.js', line: 3 } })]);
  assert.strictEqual(named[0].title, 'Coupon can be applied twice', "the scanner's own readable name is kept");
  assert.strictEqual(readableName('XSS_IN_TEMPLATE'), 'XSS in template');
  assert.strictEqual(readableName('Missing ownership check'), 'Missing ownership check', 'readable names are left alone');
});

test('leaked-key steps fit a service key and a key the app made itself', () => {
  const steps = buildFixPlan(buildIssues([secret]), 'paste')!.humanTasks[0].steps.join(' | ');
  assert(/dashboard/.test(steps) && /made up itself/.test(steps) && /redeploy/.test(steps), steps);
});

test('the download names pasted code once', () => {
  const model = buildReportModel({}, [idor], 'FAIL', { kind: 'paste', scopeLabel: 'Pasted code' });
  const md = buildReportMarkdown(model, 'Pasted code', '2026-12-22T18:28:00Z');
  assert(md.includes('**Scanned:** `Pasted code` · ') && !md.includes('Pasted code · Pasted code'), md.split('\n')[2]);
});

test('"can\'t tell" says why, with one next step, and never names a check', () => {
  const nv = (limits: any, kind: any = 'paste', extra: any = {}) =>
    buildReportModel({ limits, ...extra }, [], 'NOT_VERIFIED', { kind });

  const unseen = nv({ unseen: ['requireAdmin() imported from ./middleware/auth'] });
  assert.strictEqual(unseen.headline, "Whether this is safe depends on code that wasn't included.");
  assert.deepStrictEqual(unseen.limits!.items, ["This depends on code that wasn't included: requireAdmin() imported from ./middleware/auth."]);
  assert.strictEqual(unseen.limits!.next, 'Paste that code together with this code, then scan again.');
  assert.strictEqual(unseen.caveat, null, 'the bullets already say what was missing');
  assert.strictEqual(nv({ unseen: ['x()'] }, 'upload').limits!.next, 'Add those files to your upload, then scan again.');
  assert(/whole project/.test(nv({ unseen: ['x()'] }, 'pr').limits!.next!));

  const unconfirmed = nv({ unconfirmed: true });
  assert.strictEqual(unconfirmed.headline, "We spotted a possible problem but couldn't confirm it from this code.");
  assert.deepStrictEqual(unconfirmed.limits!.items, ["A possible problem was flagged, but we couldn't confirm it from this code."]);
  assert.strictEqual(unconfirmed.limits!.next, 'Scan again. If this stays, ask someone to look over the code.');
  // With unseen code too, its next step (include that code) comes first
  assert(/Paste that code/.test(nv({ unconfirmed: true, unseen: ['x()'] }).limits!.next!));

  const unread = nv({ unreadFiles: { count: 2, types: ['.kt', '.swift'], examples: ['app/Main.kt', 'ios/App.swift'] } }, 'project');
  assert.strictEqual(unread.headline, "Some of your code is in a language we can't read yet, so we can't call it safe.");
  assert.deepStrictEqual(unread.limits!.items, ["2 files in a language we can't read yet (.kt, .swift), like app/Main.kt."]);

  const capped = nv({ notCheckedFiles: { count: 40, checked: 100 } }, 'project');
  assert(/bigger than one scan can read/.test(capped.headline), capped.headline);
  assert.deepStrictEqual(capped.limits!.items, ["40 files weren't checked: one scan reads 100 files, riskiest first."]);
  assert(/PR is bigger/.test(nv({ notCheckedFiles: { count: 3, checked: 9 } }, 'pr').limits!.items[0]));

  // Several reasons: one bullet each, the first reason's next step
  const both = nv({ unseen: ['x()'], unreadFiles: { count: 1, types: ['.rs'], examples: ['main.rs'] } });
  assert.strictEqual(both.limits!.items.length, 2);
  assert(/Paste that code/.test(both.limits!.next!));

  // A failed part of the scan keeps its own headline and note
  const partial = nv({ unseen: ['x()'] }, 'project', { checkpoints: [{ checkpointName: 'Sessions', status: 'error' }] });
  assert.strictEqual(partial.headline, "Part of the scan couldn't finish. Scan again to complete it.");

  // Old reports without limits keep the general line
  assert.strictEqual(nv(undefined).headline, "We couldn't confirm this code is safe from what we could see.");
  assert.strictEqual(nv(undefined).limits, null);

  // A finding with skipped code: FAIL, and the bullets still say what wasn't read
  const fail = buildReportModel({ limits: { unreadFiles: { count: 1, types: ['.kt'], examples: ['a.kt'] } } }, [idor], 'FAIL', { kind: 'project' });
  assert.strictEqual(fail.status, 'fail');
  assert.strictEqual(fail.limits!.items.length, 1);

  const leaks = /Secrets|Authentication|Sessions|SEC-|\b[0-9]+ (of [0-9]+ )?checks?\b|What we checked/;
  for (const model of [unseen, unconfirmed, unread, capped, both, partial]) {
    const shown = JSON.stringify({ ...model, failedChecks: undefined, issues: undefined }) + buildReportMarkdown(model, 'acme/shop');
    assert(!leaks.test(shown), `check names or counts leaked: ${shown.match(leaks)?.[0]}`);
  }
  const md = buildReportMarkdown(unread, 'acme/shop');
  assert(md.includes("**What we couldn't check**") && md.includes("- 2 files in a language we can't read yet"), md);
  assert(md.includes('**Next:** Have those files checked separately'), md);
});

test('"nothing to check" is its own outcome, neither safe nor unsafe', () => {
  const nothing = (kind: any, why: any = 'no_code') => buildReportModel({ limits: { nothingToCheck: why } }, [], 'PASS', { kind });
  const pr = nothing('pr');
  assert.strictEqual(pr.status, 'nothing');
  assert.strictEqual(pr.badge, 'Nothing to check');
  assert.strictEqual(pr.headline, 'This PR changes no code (only docs, images or other files), so there was nothing to check.');
  assert.strictEqual(pr.limits, null);
  assert.strictEqual(nothing('pr', 'env_no_secrets').headline, 'Only settings files (.env) changed, and we found no secret keys in them.');
  assert.strictEqual(nothing('paste').headline, 'The pasted text has no code in it, only comments or blank lines.');
  assert.strictEqual(nothing('paste').caveat, null);
  const md = buildReportMarkdown(pr, 'acme/shop');
  assert(md.includes('**Verdict:** Nothing to check') && !md.includes('PASS'), md);
  assert(!md.includes('100% safe'), 'no safety disclaimer for a scan with nothing in it');
  // A finding always wins: never "nothing to check" with a problem in it
  assert.strictEqual(buildReportModel({ limits: { nothingToCheck: 'env_no_secrets' } }, [secret], 'FAIL', { kind: 'pr' }).status, 'fail');
});

test("the browser's quick check never calls code safe", () => {
  const quick = buildReportModel({ quickCheckOnly: true }, [], 'NOT_VERIFIED', { kind: 'paste' });
  assert.strictEqual(quick.badge, "Couldn't fully check");
  assert.strictEqual(quick.headline, "Only a quick check ran, so we can't call this safe yet. Scan again for the full check.");
  assert(/full scan couldn't be reached/.test(quick.limits!.items[0]));
  const found = buildReportModel({ quickCheckOnly: true }, [xss], 'FAIL', { kind: 'paste' });
  assert.strictEqual(found.status, 'fail');
  assert(found.limits && /quick check/.test(found.limits.items[0]), 'a problem found by the quick check still says only a quick check ran');
});

test('explanations end at a full sentence, never mid-sentence', () => {
  const long = 'The admin endpoint returns every user row from the database, including each password value, to any caller. '
    + 'An attacker who calls it can collect every password and try them on other sites where people reused them. '
    + 'This also shows how many users the app has.';
  const [issue] = buildIssues([f({ ...idor, description: long })]);
  assert(!issue.why.endsWith('…'), issue.why);
  assert(/[.!?]$/.test(issue.why), issue.why);
  assert(issue.why.startsWith('The admin endpoint returns every user row'), issue.why);
});

test('problem titles: a token sent back is not "a secret key in your code"; no internal codes', () => {
  const tokenBack = f({
    title: 'JWT returned in response body', vulnerabilityClass: 'SECRET_EXPOSURE', cwes: ['CWE-201'], severity: 'warning',
    description: 'The token is sent in the JSON body.', primaryLocation: { file: 'snippet.js', line: 18 },
  });
  const [a] = buildIssues([tokenBack]);
  assert.notStrictEqual(a.key, 'secret', 'CWE-201 is not a hard-coded secret');
  assert.strictEqual(a.title, 'Private data is sent to the wrong people');
  // A precise CWE we have no plain text for: the category's plain name, never "A secret key is in your code"
  const unmapped = f({
    title: 'SECRET_EXPOSURE', vulnerabilityClass: 'SECRET_EXPOSURE', cwes: ['CWE-525'], severity: 'warning',
    description: 'Cached.', primaryLocation: { file: 'a.js', line: 3 },
  });
  const [b] = buildIssues([unmapped]);
  assert.notStrictEqual(b.title, 'A secret key is in your code');
  assert(!/[A-Z]{3,}_[A-Z]{3,}/.test(b.title + b.tag), `internal code shown: ${b.title} / ${b.tag}`);
  // The download's small line under each issue is the plain tag only
  const md = buildReportMarkdown(buildReportModel({}, [tokenBack, unmapped, f({ title: 'SQL_INJECTION', vulnerabilityClass: 'SQL_INJECTION', cwes: ['CWE-89'], severity: 'critical', description: 'Query built from input.', primaryLocation: { file: 'a.js', line: 9 } })], 'FAIL', { kind: 'paste' }), 'Pasted code');
  assert(!/SECRET_EXPOSURE|SQL_INJECTION|INPUT_VALIDATION/.test(md), md);
});

test('a possible problem that couldn\'t be confirmed is named with its line, never its check', () => {
  const model = buildReportModel({ limits: { unconfirmed: true, unconfirmedItems: [
    { vulnerabilityClass: 'SECRET_EXPOSURE', cwes: ['CWE-522'], file: 'snippet.js', line: 24 },
  ] } }, [], 'NOT_VERIFIED', { kind: 'paste' });
  assert.deepStrictEqual(model.limits!.items, ["Possible plain-text passwords in snippet.js, line 24: we couldn't confirm it from this code."]);
  assert.strictEqual(model.limits!.next, 'Look at that line yourself, or ask someone who knows the code to check.');
  const shown = JSON.stringify(model) + buildReportMarkdown(model, 'Pasted code');
  assert(!/Secrets|Authentication|Sessions|Cryptography|SEC-|\b[0-9]+ (of [0-9]+ )?checks?\b|What we checked/.test(shown), shown);
});

test('the coding language shows next to what was scanned', () => {
  const model = buildReportModel({ languages: ['JavaScript'] }, [idor], 'FAIL', { kind: 'paste', scopeLabel: 'Pasted code' });
  assert.deepStrictEqual(model.languages, ['JavaScript']);
  const md = buildReportMarkdown(model, 'Pasted code', '2026-12-22T18:28:00Z');
  assert(md.includes('**Scanned:** `Pasted code` · JavaScript · '), md.split('\n')[2]);
  assert.deepStrictEqual(buildReportModel({ languages: ['TypeScript', 'Python'] }, [], 'PASS', { kind: 'project' }).languages, ['TypeScript', 'Python']);
  // Older pasted-code reports: from the name the paste was given
  assert.deepStrictEqual(getReportLanguages({}, [{ primaryLocation: { file: 'snippet.py' } }], 'paste'), ['Python']);
  // Unknown: nothing shown
  assert.deepStrictEqual(getReportLanguages({}, [], 'project'), []);
  assert(!buildReportMarkdown(buildReportModel({}, [], 'PASS', { kind: 'project' }), 'acme/shop').includes(' ·  · '));
});

test('a whole project scanned in parts: progress, pending files and what Scan Pending does', () => {
  const projectScan = { batch: 1, totalFiles: 150, checkedFiles: 100, pendingFiles: 50, checkedPaths: [] };
  const report = { verdict: 'NOT_VERIFIED', projectScan, limits: { notCheckedFiles: { count: 50, checked: 100 } } };
  const model = buildReportModel(report, [], 'NOT_VERIFIED', { kind: 'project', scopeLabel: 'Whole project · main' });
  assert.deepStrictEqual(model.projectProgress, { batch: 1, totalFiles: 150, checkedFiles: 100, pendingFiles: 50 });
  assert.strictEqual(model.headline, '100 of 150 files checked so far. Scan the pending files to finish.');
  assert.deepStrictEqual(model.limits!.items, ['50 files are pending: each scan checks up to 100 files, most important first.']);
  assert(/^Scan Pending checks the next files/.test(model.limits!.next!), model.limits!.next!);
  // Never a count or a name of the checks
  assert(!/check(s)? (ran|run)|\b\d+ checks?\b/i.test(JSON.stringify(model.limits)), JSON.stringify(model.limits));

  // Problems found: the problem headline stays, the progress box is still there
  const failing = buildReportModel({ ...report, verdict: 'FAIL' }, [idor], 'FAIL', { kind: 'project' });
  assert(/problem/.test(failing.headline), failing.headline);
  assert.strictEqual(failing.projectProgress!.pendingFiles, 50);

  // A file too big for one scan: not pending, and the next step says what to do
  const big = buildReportModel(
    { verdict: 'NOT_VERIFIED', projectScan: { ...projectScan, batch: 2, checkedFiles: 149, pendingFiles: 0 }, limits: { notCheckedFiles: { count: 1, checked: 149 } } },
    [], 'NOT_VERIFIED', { kind: 'project' });
  assert.deepStrictEqual(big.limits!.items, ['1 file is too big to check in one scan.']);
  assert(/^Split that file/.test(big.limits!.next!), big.limits!.next!);

  // Every file checked over 2 parts: no box, and the scanned line says so
  const done = { verdict: 'PASS', pullRequest: { branch: 'main' }, projectScan: { ...projectScan, batch: 2, checkedFiles: 150, pendingFiles: 0 } };
  const doneModel = buildReportModel(done, [], 'PASS', { kind: 'project' });
  assert.strictEqual(doneModel.limits, null);
  assert.strictEqual(getScopeLabel(done, 'project'), 'Whole project · main · 150 files, in 2 parts');
  // One part that covered everything, PR scans and older reports: no progress
  assert.strictEqual(getScopeLabel({ pullRequest: { branch: 'main' }, projectScan: { ...projectScan, pendingFiles: 0 } }, 'project'), 'Whole project · main');
  assert.strictEqual(buildReportModel(report, [], 'NOT_VERIFIED', { kind: 'pr' }).projectProgress, null);
  assert.strictEqual(buildReportModel({ projectScan: { batch: 'x' } }, [], 'PASS', { kind: 'project' }).projectProgress, null);
});

console.log(`\n  ${passed} report summary tests passed\n`);
