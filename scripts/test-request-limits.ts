/**
 * Protection against request floods: request limits (token buckets), the scan waiting
 * line, and the bot check's off switch.
 *
 * Run: npx tsx scripts/test-request-limits.ts
 */
import fs from 'fs';
import {
  LIMITS,
  __resetRateLimitsForTests,
  clientAddress,
  networkOf,
  networkKey,
  takeMemoryToken,
  takeSharedToken,
} from '../api/_lib/rateLimit';
import functionsHandler from '../api/functions/[name]';
import { __setSupabaseAdminForTests } from '../api/_lib/supabaseAdmin';
import type { ApiRequest } from '../api/_lib/http';
import { getScanLinePlace, invokeWaitingInLine, subscribeScanLine } from '../src/lib/scanLine';
import { isDailyLimitError, isRateLimitedError } from '../src/lib/scanQuota';
import { getBotCheckToken, isBotCheckEnabled, isBotCheckError } from '../src/lib/botCheck';
import { lineRetryAfterSeconds, reserveScan } from '../supabase/functions/analyze-repository/services/ScanQuota';
import { handlePictureRequest } from '../supabase/functions/read-picture/handler';
import * as edge from '../supabase/functions/analyze-repository/services/RequestLimits';

let passed = 0;
let failed = 0;

function assert(condition: unknown, msg: string): asserts condition {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

async function test(name: string, fn: () => void | Promise<void>) {
  __resetRateLimitsForTests();
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err.message}`);
  }
}

function fakeReq(headers: Record<string, string>, extra: Partial<ApiRequest> = {}): ApiRequest {
  return { method: 'POST', headers, url: '/api/functions/check-github-connection', socket: {}, ...extra } as unknown as ApiRequest;
}

// A database query that answers "nothing found" to any chain of calls (.select().eq()...).
const emptyQuery: any = new Proxy(function () {}, {
  get: (_target, prop) => (prop === 'then' ? (resolve: (v: unknown) => void) => resolve({ data: null, error: null }) : () => emptyQuery),
  apply: () => emptyQuery,
});

function fakeRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: '',
    headersSent: false,
    setHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v; },
    end(b?: string) { this.body = b ?? ''; this.headersSent = true; },
  };
  return res;
}

console.log('\nRequest limits');

await test('A bucket lets a burst through, then one request per refill, with the wait to the next', () => {
  const rule = { name: 't', capacity: 3, perMinute: 60 }; // one a second once the burst is used
  const t0 = 1_000_000;
  const answers = [0, 1, 2, 3].map(() => takeMemoryToken(rule, 'k', t0));
  assert(answers.slice(0, 3).every((a) => a.allowed), 'first 3 allowed');
  assert(!answers[3].allowed && answers[3].retryAfterMs === 1000, `4th waits 1000 ms, got ${answers[3].retryAfterMs}`);
  assert(!takeMemoryToken(rule, 'k', t0 + 500).allowed, 'half a second later: still empty');
  assert(takeMemoryToken(rule, 'k', t0 + 1000).allowed, 'a second later: one more');
  assert(takeMemoryToken(rule, 'other', t0).allowed, 'another caller has its own bucket');
});

await test('A refused request does not use up a token (waiting people are not punished)', () => {
  const rule = { name: 't2', capacity: 1, perMinute: 60 };
  const t0 = 5_000_000;
  takeMemoryToken(rule, 'k', t0);
  for (let i = 0; i < 20; i++) takeMemoryToken(rule, 'k', t0 + 10);
  assert(takeMemoryToken(rule, 'k', t0 + 1000).allowed, 'one second after the first, allowed despite 20 refusals');
});

await test('Network addresses: IPv6 counted by /64, IPv4 as is, never stored in the clear', () => {
  assert(networkOf('2001:db8:85a3:12:8a2e:370:7334:1') === '2001:db8:85a3:12::/64', networkOf('2001:db8:85a3:12:8a2e:370:7334:1'));
  assert(networkOf('2001:db8::1') === '2001:db8:0:0::/64', networkOf('2001:db8::1'));
  assert(networkOf('::ffff:203.0.113.9') === '203.0.113.9', 'IPv4-mapped');
  assert(networkOf('203.0.113.9') === '203.0.113.9', 'IPv4');
  const a = networkKey(fakeReq({ 'x-real-ip': '2001:db8:85a3:12:1::1' }));
  const b = networkKey(fakeReq({ 'x-real-ip': '2001:db8:85a3:12:ffff::9' }));
  assert(a === b && /^[0-9a-f]{32}$/.test(a), 'same /64, same hashed key');
  assert(!a.includes('2001'), 'address not in the key');
});

await test("Vercel's own address header wins over one the caller sends", () => {
  const req = fakeReq({ 'x-vercel-forwarded-for': '198.51.100.7', 'x-forwarded-for': '10.0.0.1, 198.51.100.7' });
  assert(clientAddress(req) === '198.51.100.7', String(clientAddress(req)));
  assert(clientAddress(fakeReq({}, { socket: { remoteAddress: '127.0.0.1' } } as any)) === '127.0.0.1', 'local dev: socket');
});

await test('Shared count: a wait from the database is passed on; a missing function or slow database lets requests through', async () => {
  const rule = LIMITS.functionsPerNetwork;
  const says = (answer: any) => ({ rpc: async () => answer }) as any;
  const denied = await takeSharedToken(says({ data: 4200, error: null }), rule, 'k');
  assert(!denied.allowed && denied.retryAfterMs === 4200, 'denied with the wait');
  assert((await takeSharedToken(says({ data: 0, error: null }), rule, 'k')).allowed, '0 = allowed');
  let calls = 0;
  const missing = { rpc: async () => { calls++; return { data: null, error: { code: 'PGRST202', message: 'no function' } }; } } as any;
  assert((await takeSharedToken(missing, rule, 'k')).allowed, 'missing function: allowed');
  await takeSharedToken(missing, rule, 'k');
  assert(calls === 1, `not asked again for a minute (asked ${calls} times)`);
  __resetRateLimitsForTests();
  const slow = { rpc: () => new Promise((r) => setTimeout(() => r({ data: 99999, error: null }), 2000)) } as any;
  const started = Date.now();
  const answer = await takeSharedToken(slow, rule, 'k');
  assert(answer.allowed && Date.now() - started < 1500, 'slow database: allowed within the timeout');
});

await test('/api/functions: a flood from one network gets 429 with Retry-After; another network is unaffected', async () => {
  const admin = {
    // Each token is its own account, so only the per-network limit is in play.
    auth: { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) },
    rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'none' } }),
    from: () => emptyQuery,
  } as any;
  __setSupabaseAdminForTests(admin);
  const call = async (ip: string, token: string) => {
    const res = fakeRes();
    await functionsHandler(
      fakeReq({ 'x-real-ip': ip, authorization: `Bearer ${token}` }, { url: '/api/functions/check-gitlab-connection', query: { name: 'check-gitlab-connection' } } as any),
      res,
    );
    return res;
  };
  try {
    const capacity = LIMITS.functionsPerNetwork.capacity;
    const statuses: number[] = [];
    for (let i = 0; i < capacity + 5; i++) statuses.push((await call('203.0.113.50', `t${i}`)).statusCode);
    const limited = statuses.filter((s) => s === 429).length;
    assert(statuses.slice(0, capacity).every((s) => s !== 429), 'the first burst goes through');
    assert(limited >= 3 && limited <= 5, `the rest get 429 (got ${limited})`);
    const last = await call('203.0.113.50', 'another');
    assert(last.statusCode === 429 && Number(last.headers['retry-after']) >= 1, 'Retry-After header');
    const body = JSON.parse(last.body);
    assert(body.code === 'RATE_LIMITED' && /wait \d+ seconds?/.test(body.error), body.error);
    const other = await call('198.51.100.99', 'someone-else');
    assert(other.statusCode !== 429, `another network goes through (got ${other.statusCode})`);
    const unknown = fakeRes();
    await functionsHandler(fakeReq({ 'x-real-ip': '203.0.113.50' }, { url: '/api/functions/nope', query: { name: 'nope' } } as any), unknown);
    assert(unknown.statusCode === 404, 'unknown operations are refused before any limit or sign-in check');
  } finally {
    __setSupabaseAdminForTests(null);
  }
});

await test('/api/functions: one account sending too much gets 429 even from different networks', async () => {
  const admin = {
    auth: { getUser: async () => ({ data: { user: { id: 'same-account' } }, error: null }) },
    rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'none' } }),
    from: () => emptyQuery,
  } as any;
  __setSupabaseAdminForTests(admin);
  try {
    let limited = 0;
    for (let i = 0; i < LIMITS.functionsPerAccount.capacity + 3; i++) {
      const res = fakeRes();
      await functionsHandler(fakeReq({ 'x-real-ip': `198.51.100.${i % 250}`, authorization: 'Bearer x' }, { url: '/api/functions/check-gitlab-connection', query: { name: 'check-gitlab-connection' } } as any), res);
      if (res.statusCode === 429) limited++;
    }
    assert(limited >= 2 && limited <= 3, `the account's extra requests get 429 (got ${limited})`);
  } finally {
    __setSupabaseAdminForTests(null);
  }
});

await test('Scan servers: each account has its own bucket; the network key is hashed and /64-grouped', async () => {
  edge.__resetRequestLimitsForTests();
  (globalThis as any).Deno ??= { env: { get: () => undefined } };
  const noDb = { rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'none' } }) } as any;
  const rule = edge.EDGE_LIMITS.scanCallsPerAccount;
  const answers: boolean[] = [];
  for (let i = 0; i < rule.capacity + 2; i++) answers.push((await edge.checkAccountLimit(noDb, rule, 'acct-1')).allowed);
  assert(answers.filter((a) => !a).length === 2, `2 over the burst refused (got ${answers.filter((a) => !a).length})`);
  assert((await edge.checkAccountLimit(noDb, rule, 'acct-2')).allowed, 'another account unaffected');
  const body = edge.tooManyRequestsBody({ allowed: false, retryAfterMs: 90_000 });
  assert(body.code === 'RATE_LIMITED' && body.retryAfterSeconds === 90, JSON.stringify(body));
  const key = (ip: string) => edge.networkKey(new Request('https://x', { headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` } }));
  const a = await key('2001:db8:1:2:aaaa::1');
  assert(a !== null && a === (await key('2001:db8:1:2:bbbb::2')) && a !== (await key('2001:db8:1:3::1')), 'same /64 same key, other /64 other key');
  assert((await edge.networkKey(new Request('https://x'))) === null, 'no address: no network limit');
  edge.__resetRequestLimitsForTests();
});

await test('The unused email lookup endpoint is gone (it told anyone whether an email had an account)', () => {
  assert(!fs.existsSync('api/auth/check-email.ts'), 'api/auth/check-email.ts removed');
  assert(!fs.readFileSync('server.ts', 'utf8').includes('/api/auth/check-email'), 'dev server route removed');
});

console.log('\nThe scan waiting line');

await test('Server: queued answers say where you are and when to ask again; further back asks less often', async () => {
  assert(lineRetryAfterSeconds(1) === 4 && lineRetryAfterSeconds(3) === 5 && lineRetryAfterSeconds(50) === 10, 'retry spacing');
  const admin = { rpc: async (name: string) => (name === 'reserve_review_slot_in_line' ? { data: { queued: true, position: 3, running: 20, capacity: 20 }, error: null } : { data: null, error: null }) } as any;
  const r = await reserveScan(admin, { userId: 'u', name: 'n', reviewType: 'paste' }, { network: 'abc' });
  assert(!r.ok && r.status === 202, 'queued is 202, not an error');
  assert(!r.ok && (r.body as any).queued === true && (r.body as any).position === 3 && (r.body as any).retryAfterSeconds === 5, JSON.stringify(!r.ok && r.body));
});

await test('Server: too many scans from one network gets a wait, not a scan', async () => {
  const admin = { rpc: async () => ({ data: { limited: 'network', retry_after_ms: 125_000 }, error: null }) } as any;
  const r = await reserveScan(admin, { userId: 'u', name: 'n', reviewType: 'paste' });
  assert(!r.ok && r.status === 429 && (r.body as any).code === 'RATE_LIMITED' && (r.body as any).retryAfterSeconds === 125, JSON.stringify(!r.ok && r.body));
});

await test('Server: before the database change is applied, scans reserve the old way (no line)', async () => {
  const called: string[] = [];
  const admin = {
    rpc: async (name: string) => {
      called.push(name);
      if (name === 'reserve_review_slot_in_line') return { data: null, error: { code: 'PGRST202', message: 'none' } };
      return { data: 'reservation-1', error: null };
    },
  } as any;
  const r = await reserveScan(admin, { userId: 'u', name: 'n', reviewType: 'paste' });
  assert(r.ok && r.reservationId === 'reservation-1', 'reserved');
  assert(called.join(',') === 'reserve_review_slot_in_line,reserve_review_slot', called.join(','));
});

await test('Server: the daily limit and "already scanned" answers are unchanged', async () => {
  const limit = await reserveScan({ rpc: async (n: string) => n === 'scan_quota_for' ? { data: { limit: 10, used: 10, remaining: 0, resets_at: null }, error: null } : { data: null, error: { message: 'Daily scan limit exceeded' } } } as any, { userId: 'u', name: 'n', reviewType: 'paste' });
  assert(!limit.ok && limit.status === 429 && (limit.body as any).code === 'DAILY_LIMIT_REACHED', 'daily limit');
  const dup = await reserveScan({ rpc: async () => ({ data: null, error: { message: 'Idempotency conflict: x' } }) } as any, { userId: 'u', name: 'n', reviewType: 'github' });
  assert(!dup.ok && dup.status === 409, 'already scanned');
});

await test('App: waits in line by itself, shows the place, then returns the scan', async () => {
  const answers = [
    { data: { queued: true, position: 3, retryAfterSeconds: 5 }, error: null },
    { data: { queued: true, position: 1, retryAfterSeconds: 4 }, error: null },
    { data: { report: { verdict: 'PASS' } }, error: null },
  ];
  const seen: (number | null)[] = [];
  const stop = subscribeScanLine(() => seen.push(getScanLinePlace()?.position ?? null));
  const waits: number[] = [];
  let calls = 0;
  const result = await invokeWaitingInLine(async () => answers[calls++], {
    sleep: async (ms) => { waits.push(ms); },
    random: () => 0.5,
  });
  stop();
  assert(calls === 3 && result.data.report.verdict === 'PASS', 'scan returned after 3 calls');
  assert(waits.join(',') === '5500,4500', `waited as asked plus a random part: ${waits.join(',')}`);
  assert(seen.join(',') === '3,1,', `place shown 3 then 1, then cleared: ${seen.join(',')}`);
  assert(getScanLinePlace() === null, 'nothing shown afterwards');
});

await test('App: the real Supabase client waits in line for scans (and not for other functions)', async () => {
  const { supabase } = await import('../src/lib/supabase');
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  let scanCalls = 0;
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url ?? input);
    asked.push(url.split('/functions/v1/')[1] ?? url);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.includes('/functions/v1/analyze-snippet')) {
      return scanCalls++ === 0 ? json(202, { queued: true, position: 1, retryAfterSeconds: 2 }) : json(200, { report: { verdict: 'PASS' } });
    }
    if (url.includes('/functions/v1/fetch-gitlab-projects')) return json(202, { queued: true, position: 1 });
    return json(200, {});
  }) as typeof fetch;
  try {
    const scan = await supabase.functions.invoke('analyze-snippet', { body: {} });
    assert(scanCalls === 2 && (scan.data as any)?.report?.verdict === 'PASS', `scan asked ${scanCalls} times`);
    const list = await supabase.functions.invoke('fetch-gitlab-projects', { body: {} });
    assert((list.data as any)?.queued === true && asked.filter((a) => a.startsWith('fetch-gitlab')).length === 1, 'other functions are not held in line');
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test('App: a short "wait" while in line keeps the place; other errors come back at once', async () => {
  const rateLimited = { data: null, error: { context: { status: 429, clone: () => ({ json: async () => ({ code: 'RATE_LIMITED', retryAfterSeconds: 3 }) }) } } };
  const answers = [{ data: { queued: true, position: 2 }, error: null }, rateLimited, { data: { report: {} }, error: null }];
  let calls = 0;
  const r = await invokeWaitingInLine(async () => answers[calls++], { sleep: async () => {}, random: () => 0 });
  assert(calls === 3 && r.data.report, 'kept waiting through the 429');
  let once = 0;
  const direct = await invokeWaitingInLine(async () => { once++; return rateLimited as any; }, { sleep: async () => {} });
  assert(once === 1 && direct.error, 'a 429 without waiting first is returned as is');
});

await test('App: gives up after 20 minutes in line with a clear message', async () => {
  let clock = 0;
  const r = await invokeWaitingInLine(async () => ({ data: { queued: true, position: 9 }, error: null }), {
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    random: () => 0,
  });
  assert(r.error && /taking too long/.test(r.error.message), String(r.error?.message));
  assert(getScanLinePlace() === null, 'notice cleared');
});

await test('App: "too many requests" is a short wait, not the daily scan limit', () => {
  const rate = { message: 'Too many requests right now.', status: 429, code: 'RATE_LIMITED' };
  assert(isRateLimitedError(rate) && !isDailyLimitError(rate), 'rate limit');
  assert(isDailyLimitError({ message: 'x', status: 429, code: 'DAILY_LIMIT_REACHED' }), 'daily limit still recognised');
  assert(isDailyLimitError({ message: 'x', status: 429 }), 'an older server without a code still reads as the daily limit');
});

await test('Pictures: too many at once gets a plain wait message', async () => {
  const req = new Request('https://x/read-picture', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: '{}' });
  const res = await handlePictureRequest(req, {
    authenticate: async () => 'u1',
    useSlot: async () => ({ data: { allowed: true }, error: null }),
    callModel: null,
    checkLimit: async () => ({ allowed: false, retryAfterMs: 61_000 }),
  });
  const body = await res.json();
  assert(res.status === 429 && body.code === 'RATE_LIMITED' && /wait 2 minutes/.test(body.error), `${res.status} ${body.error}`);
});

console.log('\nThe bot check');

await test('Off until a site key is set: sign-in calls get no token and work as before', async () => {
  assert(!isBotCheckEnabled(), 'off in tests');
  assert((await getBotCheckToken()) === undefined, 'no token');
  assert(isBotCheckError({ message: 'captcha protection: request disallowed (timeout-or-duplicate)' }), 'Supabase captcha message');
  assert(isBotCheckError({ code: 'captcha_failed' }), 'captcha code');
  assert(!isBotCheckError({ message: 'Invalid login credentials' }), 'wrong password is not a bot-check failure');
});

await test('Every password sign-in, sign-up and reset in the app sends a bot-check token', () => {
  const files = ['src/Onboarding.tsx', 'src/components/auth/AccountSwitcherModal.tsx', 'src/components/auth/ProfileModal.tsx', 'src/lib/directAccountAuth.ts'];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const calls = text.match(/supabase\.auth\.(signInWithPassword|signUp|resetPasswordForEmail)\([\s\S]*?\}\);/g) || [];
    assert(calls.length > 0, `${file}: calls found`);
    for (const call of calls) assert(/captchaToken(: await getBotCheckToken\(\))?[\s,}]/.test(call), `${file}: ${call.slice(0, 60)}…`);
  }
});

await test('A failed bot check on sign-in never goes on to create an account', () => {
  for (const file of ['src/Onboarding.tsx', 'src/components/auth/AccountSwitcherModal.tsx']) {
    const text = fs.readFileSync(file, 'utf8');
    const check = text.indexOf('isBotCheckError(signInError)');
    const signUp = text.indexOf('supabase.auth.signUp(');
    assert(check > 0 && check < signUp, `${file}: bot-check failure handled before sign-up`);
  }
});

console.log(`\nRequest limits: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
