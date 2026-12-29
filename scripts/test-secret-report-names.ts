/**
 * Secrets the scanner's secret detector found (src/lib/reportSummary.ts):
 *  1. Each card's title names the secret: "OpenAI API key found in your code", "... found in .env".
 *  2. The alert near the verdict names the leaked secrets.
 *  3. "Do this yourself" has one step per secret, naming it, whose it is, its last 4 characters
 *     (or its file), and how to make it useless; then where the new values go.
 *  4. Older reports without the detector's names keep the general wording.
 *  5. The fix prompt's one secret item fits every place: code and committed settings files.
 *  6. The second guard masks the new key shapes and a password inside a connection string.
 */
import { buildFixPlan, buildIssues, buildReportModel, maskSecrets, readFoundSecret } from '../src/lib/reportSummary';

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
function equal(actual: unknown, expected: unknown, message: string) {
  if (actual !== expected) throw new Error(`${message}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

const found = (id: string, file: string, line: number, secret: Record<string, unknown>) => ({
  findingId: id,
  category: 'security',
  severity: 'critical',
  vulnerabilityClass: 'SECRET_EXPOSURE',
  cwes: ['CWE-798'],
  primaryLocation: { file, line },
  description: `${String(secret.name)} is written in ${file} on line ${line}. Anyone who has it can use it.`,
  suggestion: 'Move it out of the code.',
  secret,
  evidence: [{ file, line, snippet: 'x', explanation: 'e' }],
});

const openai = found('a', '.env', 1, { name: 'OpenAI API key', owner: 'OpenAI', variable: 'OPENAI_API_KEY', ending: 'x7Qa', rotate: 'service' });
const db = found('b', 'src/db.ts', 4, { name: 'PostgreSQL database password', owner: 'Neon', detail: 'host ep-cool-1.neon.tech', rotate: 'database' });
const jwt = found('c', 'src/auth.ts', 2, { name: 'JWT signing secret', variable: 'JWT_SECRET', rotate: 'own' });
const role = found('d', '.env', 3, { name: 'Supabase service_role key', owner: 'Supabase', detail: 'project qwhkzpbrtlmvxnyd', ending: 'm-LK', rotate: 'service' });
const report = { verdict: 'FAIL', findings: { critical: [openai, db, jwt, role], warning: [], info: [] } };

test('card titles name the secret and where it sits', () => {
  const issues = buildIssues([openai, db, jwt]);
  const titles = issues.map(i => i.title).sort();
  equal(titles.join(' | '), 'JWT signing secret found in your code | OpenAI API key found in .env | PostgreSQL database password found in your code', 'titles');
  equal(issues.find(i => i.file === '.env')!.secret?.owner, 'OpenAI', 'whose it is travels with the card');
});

test('the alert names one, two, or counts many', () => {
  const one = buildReportModel(report, [openai], 'FAIL', { kind: 'pr' });
  equal(one.urgent, "Replace your leaked OpenAI API key. Fixing the code doesn't stop someone who already copied it.", 'one');
  const two = buildReportModel(report, [openai, jwt], 'FAIL', { kind: 'pr' });
  assert(two.urgent!.startsWith('Replace your leaked OpenAI API key and JWT signing secret.') || two.urgent!.startsWith('Replace your leaked JWT signing secret and OpenAI API key.'), String(two.urgent));
  const many = buildReportModel(report, [openai, db, jwt], 'FAIL', { kind: 'pr' });
  assert(/^Replace your 3 leaked secrets \(/.test(many.urgent!), String(many.urgent));
});

test('"Do this yourself" names each secret, whose it is and how to replace it', () => {
  const model = buildReportModel(report, [openai, db, jwt, role], 'FAIL', { kind: 'pr' });
  const task = model.fix!.humanTasks[0];
  equal(task.title, 'Replace the 4 leaked secrets (.env, src/auth.ts, src/db.ts)', 'title');
  const steps = task.steps.join('\n');
  assert(steps.includes('OpenAI API key (ends in …x7Qa): make a new one in your OpenAI account, then delete the old one so it stops working'), steps);
  assert(steps.includes('PostgreSQL database password (host ep-cool-1.neon.tech, src/db.ts): change the password in Neon, then update your connection string'), steps);
  assert(steps.includes('JWT signing secret (src/auth.ts): replace it with a new long random value (everyone will need to sign in again)'), steps);
  assert(steps.includes("Supabase service_role key (project qwhkzpbrtlmvxnyd, ends in …m-LK): in your Supabase project's API settings, create a new secret key and turn off the old service_role key"), steps);
  equal(task.steps[task.steps.length - 1], "Put the new values in your hosting provider's settings (not in the code), then redeploy", 'last step');
  const hook = found('h', 'src/alerts.ts', 6, { name: 'Slack webhook URL', owner: 'Slack', ending: 'I9lT', rotate: 'service' });
  const hookSteps = buildReportModel(report, [hook], 'FAIL', { kind: 'pr' }).fix!.humanTasks[0].steps;
  equal(hookSteps[0], 'Slack webhook URL (ends in …I9lT): in Slack, make a new webhook, then delete the old one so it stops working', 'webhook step');
  const tg = found('t', 'bot.py', 2, { name: 'Telegram bot token', owner: 'Telegram', detail: 'bot 1361733153', rotate: 'service' });
  equal(buildReportModel(report, [tg], 'FAIL', { kind: 'pr' }).fix!.humanTasks[0].steps[0], 'Telegram bot token (bot 1361733153, bot.py): send /revoke to @BotFather in Telegram to get a new token; the old one stops working', 'Telegram step');
  const single = buildReportModel(report, [openai], 'FAIL', { kind: 'pr' }).fix!.humanTasks[0];
  equal(single.title, 'Replace the leaked OpenAI API key (.env)', 'one secret is named in the title');
});

test('the fix prompt gives one change that fits code and .env files alike', () => {
  const mixed = buildFixPlan(buildIssues([openai, db, role]), 'pr')!.prompt;
  assert(mixed.includes('Do: Read the key from an environment variable on the server instead. Browser code must never hold a secret key. Delete .env from the repository and add it to .gitignore.'), mixed);
  const envOnly = buildFixPlan(buildIssues([openai, role]), 'pr')!.prompt;
  assert(envOnly.includes('Do: Delete .env from the repository and add it to .gitignore.') && !envOnly.includes('Browser code'), envOnly);
  const codeOnly = buildFixPlan(buildIssues([db, jwt]), 'pr')!.prompt;
  assert(codeOnly.includes('Do: Read the key from an environment variable') && !codeOnly.includes('.gitignore'), codeOnly);
});

test('older reports without names keep the general wording', () => {
  const { secret: _drop, ...old } = openai;
  const model = buildReportModel(report, [old], 'FAIL', { kind: 'pr' });
  equal(model.issues[0].title, 'A secret key is in your code', 'title');
  equal(model.urgent, "Replace your leaked secret key. Fixing the code doesn't stop someone who already copied it.", 'alert');
  assert(model.fix!.humanTasks[0].title.startsWith('Replace the leaked secret key'), model.fix!.humanTasks[0].title);
});

test('what the scanner sent is checked before it is shown', () => {
  equal(readFoundSecret({ secret: { name: '  ' } }), null, 'no name, no secret');
  const odd = readFoundSecret({ secret: { name: 'OpenAI API key', ending: 'abcdefgh', rotate: 'nope' } })!;
  equal(odd.ending, null, 'an ending longer than 4 characters is dropped');
  equal(odd.rotate, 'unknown', 'an unknown kind falls back');
});

test('the second guard masks new key shapes and connection-string passwords', () => {
  const groq = 'gs' + 'k_' + 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv3Wx4Yz5';
  const hf = 'h' + 'f_' + 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv';
  const whsec = 'wh' + 'sec_' + 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2';
  for (const key of [groq, hf, whsec]) assert(!maskSecrets(`k = "${key}"`).includes(key), key.slice(0, 6));
  equal(maskSecrets('postgres://app:Vt8kQ2xPz7mR@db.example.com/app'), 'postgres://app:••••••••@db.example.com/app', 'password masked');
  const slack = 'xox' + 'b-' + '384021957312-4810295736481-Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0';
  assert(!maskSecrets(`token: "${slack}"`).includes(slack.slice(12)), 'Slack token masked');
  equal(maskSecrets('https://discord.com/api/webhooks/' + '1184023917364019283/Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv3Wx4Yz5Ab6Cd7Ef8Gh9Ij0Kl1Mn2Op3Q'), 'https://discord.com/api/webhooks/••••••••', 'Discord webhook masked, host kept');
  for (const key of ['S' + 'G.Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op.Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv3Wx4Yz5Ab6', 'r' + 'e_Ab3Cd4Ef_Gh5Ij6Kl7Mn8Op9Qr0St1Uv2', 'ke' + 'y-3f9a0c8e1b7d4a6f2e5c9b0d8a7f6e1c']) {
    assert(!maskSecrets(`k("${key}")`).includes(key), key.slice(0, 4));
  }
  for (const key of ['np' + 'm_Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv3Wx4', 'do' + 'p_v1_' + '3f9a0c8e1b7d4a6f'.repeat(4), 'sh' + 'pat_' + '3f9a0c8e1b7d4a6f'.repeat(2), 'gl' + 'rt-Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0']) {
    assert(!maskSecrets(`t("${key}")`).includes(key), key.slice(0, 4));
  }
  {
    const key = 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv3Wx4Yz5Ab6Cd7Ef8Gh9Ij0Kl1Mn2Op3Qr4St5Uv6Wx7Yz8Ab9Cd0Ef1G+h2/==';
    const masked = maskSecrets(`AccountName=shop;AccountKey=${key};EndpointSuffix=core.windows.net`);
    assert(!masked.includes(key) && masked.includes('AccountName=shop'), 'Azure AccountKey');
    const sig = 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv3Wx%2B4Yz%3D';
    assert(!maskSecrets(`https://shop.blob.core.windows.net/x?sv=2022-11-02&sig=${sig}`).includes(sig), 'Azure SAS');
    const clientSecret = 'Ab3' + '8Q~' + 'Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv3Wx4Yz';
    assert(!maskSecrets(`secret: "${clientSecret}"`).includes(clientSecret), 'Azure client secret');
  }
  const tgToken = '6012839471:A' + 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv3W';
  assert(!maskSecrets(`Bot("${tgToken}")`).includes(tgToken), 'Telegram token masked');
  equal(maskSecrets('https://hooks.slack.com/services/' + 'T0A1B2C3D/B0A1B2C3D4E/Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0'), 'https://hooks.slack.com/services/••••••••', 'Slack webhook masked, host kept');
  equal(maskSecrets('url = "<REDACTED_DATABASE_PASSWORD>"'), 'url = "<REDACTED_DATABASE_PASSWORD>"', 'a placeholder stays');
});

console.log(`\nSecret report names: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
