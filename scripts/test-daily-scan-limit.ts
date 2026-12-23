/**
 * Daily scan limit (client side).
 *
 * The server enforces the limit; these tests cover how the browser reads it:
 * parsing the quota, formatting "next scan in", reading the 429 body, and
 * making sure no code still counts history items as a lifetime limit.
 */
import fs from 'fs';
import path from 'path';
import {
  parseScanQuota,
  formatTimeUntil,
  dailyLimitMessage,
  readFunctionError,
  isDailyLimitError,
} from '../src/lib/scanQuota';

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
  console.log('   DAILY SCAN LIMIT TESTS');
  console.log('==================================================================');

  await runTest('1. parseScanQuota reads the server shape', () => {
    const q = parseScanQuota({ limit: 10, used: 3, remaining: 7, resets_at: '2026-01-01T12:00:00Z' });
    assert(q && q.limit === 10 && q.used === 3 && q.remaining === 7, 'numbers parsed');
    assert(q!.resetsAt instanceof Date, 'resetsAt parsed');
    assert(parseScanQuota({ limit: 10, used: 0, remaining: 10, resets_at: null })!.resetsAt === null, 'null reset');
    assert(parseScanQuota({ limit: 10, used: 1, remaining: 9, resetsAt: '2026-01-01T12:00:00Z' })!.resetsAt, 'camelCase reset from 429 body');
    assert(parseScanQuota(null) === null && parseScanQuota({ limit: 'x' }) === null, 'invalid input rejected');
  });

  await runTest('2. formatTimeUntil formats hours and minutes', () => {
    const now = new Date('2026-01-01T10:00:00Z');
    assert(formatTimeUntil(null, now) === null, 'null');
    assert(formatTimeUntil(new Date('2026-01-01T10:00:30Z'), now) === 'under a minute', 'under a minute');
    assert(formatTimeUntil(new Date('2026-01-01T10:45:00Z'), now) === '45m', '45m');
    assert(formatTimeUntil(new Date('2026-01-01T13:20:00Z'), now) === '3h 20m', '3h 20m');
    assert(formatTimeUntil(new Date('2026-01-01T12:00:00Z'), now) === '2h', '2h');
    // A device clock a couple of minutes behind the server never shows more than 24h.
    assert(formatTimeUntil(new Date('2026-01-02T10:02:00Z'), now) === '24h', 'capped at 24h');
  });

  await runTest('3. dailyLimitMessage names the limit and wait time', () => {
    const msg = dailyLimitMessage({ limit: 10, used: 10, remaining: 0, resetsAt: new Date(Date.now() + 90 * 60_000) });
    assert(msg.includes('all 10 scans') && msg.includes('1h'), msg);
  });

  await runTest('4. readFunctionError reads the 429 body from the function response', async () => {
    const response = new Response(
      JSON.stringify({ error: "You've used all 10 scans", code: 'DAILY_LIMIT_REACHED', quota: { limit: 10, used: 10, remaining: 0, resetsAt: null } }),
      { status: 429, headers: { 'Content-Type': 'application/json' } },
    );
    const details = await readFunctionError({ message: 'Edge Function returned a non-2xx status code', context: response });
    assert(details.status === 429, 'status');
    assert(details.message.startsWith("You've used all 10 scans"), 'server message used');
    assert(details.quota?.remaining === 0, 'quota parsed');
    assert(isDailyLimitError(details), 'recognised as limit error');
  });

  await runTest('5. readFunctionError keeps the generic message for non-JSON errors', async () => {
    const details = await readFunctionError(new Error('Failed to fetch'));
    assert(details.message === 'Failed to fetch' && !isDailyLimitError(details), 'generic error');
  });

  await runTest('6. Function invoker does not fall back to the API proxy on 409 or 429', () => {
    const src = read('src/lib/supabase.ts');
    assert(/status === 409 \|\| status === 429/.test(src), 'pass-through for deliberate errors');
  });

  await runTest('7. No client code enforces the old lifetime limit', () => {
    const files = [
      'src/hooks/useAnalysis.ts', 'src/lib/reviewsService.ts', 'src/components/layout/ScanLimit.tsx',
      'src/components/workflows/GithubWorkflow.tsx', 'src/components/workflows/GitlabWorkflow.tsx',
      'src/components/workflows/BitbucketWorkflow.tsx', 'src/components/workflows/AzureWorkflow.tsx',
    ];
    for (const f of files) {
      const src = read(f);
      assert(!/FREE_REVIEW_LIMIT|isFreeLimitReached|5 free reviews|reviewedItems\.length\s*>=\s*5/.test(src), `${f} still uses the lifetime limit`);
    }
  });

  await runTest('8. Paste/Upload scans are saved by the server, not twice from the browser', () => {
    const src = read('src/hooks/useAnalysis.ts');
    assert(src.includes("body: { files, reviewType, name: displayName }"), 'scan type and name sent to the server');
    assert(/if \(!savedByServer && user\?\.id\)/.test(src), 'browser only saves local-analyzer results');
  });

  await runTest('9. Server: every scan type reserves against the daily limit', () => {
    const repo = read('supabase/functions/analyze-repository/index.ts');
    const snippet = read('supabase/functions/analyze-snippet/index.ts');
    assert(repo.includes('reserveScan(') && repo.includes('finalizeScan(') && repo.includes('releaseScan('), 'PR scans');
    assert(snippet.includes('reserveScan(') && snippet.includes('finalizeScan(') && snippet.includes('releaseScan('), 'paste/upload scans');
    assert(!snippet.includes('x-test-bypass'), 'no header-based auth bypass');
    assert(!repo.includes('p_limit: 5'), 'no hard-coded lifetime limit');
  });

  await runTest('10. Migration defines a 10-scan rolling 24-hour limit and a private usage ledger', () => {
    const sql = read('supabase/migrations/20261219120000_daily_scan_limit.sql');
    assert(/daily_scan_limit\(\)[\s\S]*SELECT 10/.test(sql), 'limit is 10');
    assert(sql.includes("interval '24 hours'"), 'rolling window');
    assert(sql.includes('CREATE TABLE IF NOT EXISTS public.scan_usage'), 'usage ledger');
    assert(!/CREATE POLICY[^;]*scan_usage[^;]*FOR (INSERT|UPDATE|DELETE)/.test(sql), 'users cannot write usage');
    assert(/GRANT EXECUTE ON FUNCTION public\.get_scan_quota\(\) TO authenticated/.test(sql), 'users can read own quota');
  });

  console.log('');
  if (failures > 0) {
    console.error(`   ${failures} DAILY SCAN LIMIT TEST(S) FAILED`);
    process.exit(1);
  }
  console.log('   ALL DAILY SCAN LIMIT TESTS PASSED!');
}

main();
