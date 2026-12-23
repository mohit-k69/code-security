/**
 * BEHAVIOURAL TEST SUITE: SERVER PROVIDER API (api/functions/[name].ts + api/_lib)
 *
 * Unlike the source-text checks elsewhere, this suite executes the real
 * handlers against an in-memory Supabase fake and a mocked global fetch.
 *
 * Verifies:
 *  1. Origin allowlist: production, legacy, local and this-deployment origins are trusted; others are not.
 *  2. Dispatcher: unknown operations 404, missing/invalid auth 401, OCR requires auth.
 *  3. Path-segment injection (../, encoded slashes) is rejected before any provider call.
 *  4. Bitbucket repoFullName is sent as two encoded path segments.
 *  5. Concurrent requests share one token refresh (rotating refresh tokens are spent once).
 *  6. store-provider-token validates the token and rejects unknown providers.
 *  7. OAuth init stores a trusted origin even when the Origin header is hostile.
 *  8. OAuth callback: claims state once, stores the connection, burns state, redirects to the stored origin.
 *  9. Disconnect keeps the stored row when provider revocation fails.
 * 10. Internal errors never leak exception messages to the client.
 * 11. Screenshot reading (OCR) is checked against the daily limit before the model is called.
 */
import assert from 'assert';
import type { ApiRequest } from '../api/_lib/http';
import { isTrustedOrigin, resolveTrustedOrigin, PRODUCTION_SITE_URL } from '../api/_lib/origins';
import { __setSupabaseAdminForTests } from '../api/_lib/supabaseAdmin';
import functionsHandler from '../api/functions/[name]';
import gitlabInit from '../api/auth/gitlab/init';
import gitlabCallback from '../api/auth/gitlab/callback';

console.log('==================================================================');
console.log('   BEHAVIOURAL TEST SUITE: SERVER PROVIDER API');
console.log('==================================================================\n');

// -----------------------------------------------------------------------------
// In-memory Supabase fake (only the query-builder surface the handlers use)
// -----------------------------------------------------------------------------

type Row = Record<string, any>;
const tables: Record<string, Row[]> = { oauth_connections: [], oauth_states: [] };
const USERS: Record<string, { id: string; email: string }> = { 'good-token': { id: 'user-1', email: 'a@example.com' } };

function query(table: string) {
  const filters: Array<(row: Row) => boolean> = [];
  let op: 'select' | 'update' | 'delete' | 'insert' | 'upsert' = 'select';
  let payload: Row = {};
  const rows = () => (tables[table] ||= []);
  const matching = () => rows().filter((row) => filters.every((f) => f(row)));

  const run = () => {
    if (op === 'insert') {
      const row = { id: '11111111-2222-4333-8444-555555555555', ...payload };
      rows().push(row);
      return [row];
    }
    if (op === 'upsert') {
      const existing = rows().find((r) => r.user_id === payload.user_id && r.provider === payload.provider);
      if (existing) Object.assign(existing, payload);
      else rows().push({ ...payload });
      return [payload];
    }
    const hit = matching();
    if (op === 'update') hit.forEach((row) => Object.assign(row, payload));
    if (op === 'delete') tables[table] = rows().filter((row) => !hit.includes(row));
    return hit.map((row) => ({ ...row }));
  };

  const builder: any = {
    select: () => builder,
    insert: (p: Row) => ((op = 'insert'), (payload = p), builder),
    upsert: (p: Row) => ((op = 'upsert'), (payload = p), builder),
    update: (p: Row) => ((op = 'update'), (payload = p), builder),
    delete: () => ((op = 'delete'), builder),
    eq: (col: string, val: unknown) => (filters.push((r) => r[col] === val), builder),
    gt: (col: string, val: string) => (filters.push((r) => r[col] > val), builder),
    or: (expr: string) => {
      const cutoff = expr.split('locked_at.lt.')[1];
      filters.push((r) => r.locked_at == null || r.locked_at < cutoff);
      return builder;
    },
    maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
    single: async () => {
      const data = run()[0];
      return data ? { data, error: null } : { data: null, error: { message: 'no rows' } };
    },
    then: (resolve: (v: unknown) => void) => resolve({ data: run(), error: null }),
  };
  return builder;
}

const rpcCalls: Array<{ fn: string; args: unknown }> = [];
let rpcResult: { data: unknown; error: { message: string } | null } = { data: { allowed: true }, error: null };

const fakeAdmin: any = {
  from: query,
  rpc: async (fn: string, args: unknown) => (rpcCalls.push({ fn, args }), rpcResult),
  auth: {
    getUser: async (token: string) =>
      USERS[token] ? { data: { user: USERS[token] }, error: null } : { data: { user: null }, error: { message: 'bad jwt' } },
  },
};
__setSupabaseAdminForTests(fakeAdmin);

// -----------------------------------------------------------------------------
// Fetch mock and request/response doubles
// -----------------------------------------------------------------------------

const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
let fetchRoutes: Array<[RegExp, () => Response | Promise<Response>]> = [];
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

globalThis.fetch = (async (input: any, init?: RequestInit) => {
  const url = String(input);
  fetchCalls.push({ url, init });
  const route = fetchRoutes.find(([pattern]) => pattern.test(url));
  if (!route) throw new Error(`Unexpected fetch: ${url}`);
  return route[1]();
}) as typeof fetch;

function makeReq(opts: { method?: string; url: string; headers?: Record<string, string>; body?: unknown; query?: Record<string, unknown> }): ApiRequest {
  return { method: opts.method ?? 'POST', url: opts.url, headers: opts.headers ?? {}, body: opts.body, query: opts.query ?? {} } as any;
}

function makeRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: '',
    headersSent: false,
    setHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v; },
    end(chunk?: string) { this.body = chunk ?? ''; this.headersSent = true; },
  };
  return res;
}

async function call(name: string, opts: { token?: string; body?: unknown; method?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const req = makeReq({ method: opts.method, url: `/api/functions/${name}`, headers, body: opts.body, query: { name } });
  const res = makeRes();
  await functionsHandler(req, res);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null, headers: res.headers };
}

function reset() {
  tables.oauth_connections = [];
  tables.oauth_states = [];
  fetchCalls.length = 0;
  fetchRoutes = [];
  rpcCalls.length = 0;
  rpcResult = { data: { allowed: true }, error: null };
}

function connect(provider: string, extra: Row = {}) {
  tables.oauth_connections.push({
    user_id: 'user-1', provider, access_token: `${provider}-token`, refresh_token: null, expires_at: null, provider_user_id: 'p-1', ...extra,
  });
}

async function runTest(name: string, fn: () => Promise<void> | void) {
  reset();
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.message}`);
    process.exit(1);
  }
}

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

async function main() {
  process.env.GITLAB_CLIENT_ID = 'gl-client';
  process.env.GITLAB_CLIENT_SECRET = 'gl-secret';
  process.env.VERCEL_URL = 'codyreview-git-feature-team.vercel.app';
  delete process.env.PUBLIC_SITE_URL;

  await runTest('1. Origin allowlist trusts known origins only', () => {
    assert(isTrustedOrigin('https://codyreview.vercel.app'), 'production origin');
    assert(isTrustedOrigin('https://code-security-review.vercel.app'), 'legacy origin');
    assert(isTrustedOrigin('http://localhost:3000'), 'local dev server');
    assert(isTrustedOrigin('https://codyreview-git-feature-team.vercel.app'), 'this deployment (VERCEL_URL)');
    assert(!isTrustedOrigin('https://codyreview-evil.vercel.app'), 'look-alike vercel project rejected');
    assert(!isTrustedOrigin('https://evil.example'), 'arbitrary origin rejected');
    assert(!isTrustedOrigin('javascript:alert(1)'), 'non-http scheme rejected');
    assert.strictEqual(resolveTrustedOrigin('https://evil.example', 'https://codyreview.vercel.app/page'), PRODUCTION_SITE_URL);
    assert.strictEqual(resolveTrustedOrigin(undefined), PRODUCTION_SITE_URL, 'falls back to production');
  });

  await runTest('2. Dispatcher: unknown op 404, auth required (OCR included)', async () => {
    assert.strictEqual((await call('does-not-exist', { token: 'good-token' })).status, 404);
    assert.strictEqual((await call('__proto__', { token: 'good-token' })).status, 404, 'prototype keys are not operations');
    for (const removed of ['fetch-azure-repos', 'fetch-azure-prs']) {
      assert.strictEqual((await call(removed, { token: 'good-token' })).status, 404, `${removed} was removed with Azure DevOps`);
    }
    assert.strictEqual((await call('fetch-github-repositories')).status, 401, 'missing token');
    assert.strictEqual((await call('fetch-github-repositories', { token: 'forged' })).status, 401, 'invalid token');
    assert.strictEqual((await call('upload-ocr', { body: { base64: 'AAAA' } })).status, 401, 'OCR requires auth');
    const preflight = makeRes();
    await functionsHandler(makeReq({ method: 'OPTIONS', url: '/api/functions/x' }), preflight);
    assert.strictEqual(preflight.statusCode, 204);
    assert.strictEqual(fetchCalls.length, 0, 'no provider calls for rejected requests');
  });

  await runTest('3. Path-segment injection is rejected before any provider call', async () => {
    connect('github');
    for (const body of [{ owner: '..', repo: 'x' }, { owner: 'a/b', repo: 'x' }, { owner: 'a', repo: 'x?y=1' }, { owner: ['a'], repo: 'x' }]) {
      assert.strictEqual((await call('fetch-github-pull-requests', { token: 'good-token', body })).status, 400, JSON.stringify(body));
    }
    assert.strictEqual(fetchCalls.length, 0);
  });

  await runTest('4. GitHub PRs and Bitbucket PRs build correctly encoded provider URLs', async () => {
    connect('github');
    connect('bitbucket');
    fetchRoutes = [
      [/api\.github\.com\/repos\/octo\/my\.repo\/pulls/, () => json(200, [{ id: 1, number: 7, title: 'T', head: { ref: 'f', sha: 's' }, base: { ref: 'main' }, user: { login: 'u' } }])],
      [/api\.bitbucket\.org\/2\.0\/repositories\/ws\/repo-1\/pullrequests/, () => json(200, { values: [{ id: 3, title: 'B', state: 'OPEN' }] })],
    ];
    const gh = await call('fetch-github-pull-requests', { token: 'good-token', body: { owner: 'octo', repo: 'my.repo' } });
    assert.strictEqual(gh.status, 200);
    assert.deepStrictEqual(gh.body[0].head, { ref: 'f', sha: 's' });
    const bb = await call('fetch-bitbucket-prs', { token: 'good-token', body: { repoFullName: 'ws/repo-1' } });
    assert.strictEqual(bb.status, 200);
    assert.strictEqual(bb.body[0].state, 'open');
    assert.strictEqual(bb.body[0].number, 3);
  });

  await runTest('5. Concurrent requests share one GitLab token refresh', async () => {
    connect('gitlab', { refresh_token: 'r-1', expires_at: new Date(Date.now() - 1000).toISOString() });
    let refreshes = 0;
    fetchRoutes = [
      [/gitlab\.com\/oauth\/token/, async () => {
        refreshes++;
        await new Promise((r) => setTimeout(r, 20));
        return json(200, { access_token: 'fresh', refresh_token: 'r-2', expires_in: 7200 });
      }],
      [/gitlab\.com\/api\/v4\/projects/, () => json(200, [{ id: 1, name: 'p' }])],
    ];
    const results = await Promise.all([1, 2, 3].map(() => call('fetch-gitlab-projects', { token: 'good-token' })));
    results.forEach((r) => assert.strictEqual(r.status, 200));
    assert.strictEqual(refreshes, 1, `expected 1 refresh, saw ${refreshes}`);
    const row = tables.oauth_connections[0];
    assert.strictEqual(row.access_token, 'fresh');
    assert.strictEqual(row.refresh_token, 'r-2');
    const projectCalls = fetchCalls.filter((c) => c.url.includes('/projects'));
    assert(projectCalls.every((c) => (c.init!.headers as any).Authorization === 'Bearer fresh'), 'all calls use the refreshed token');
  });

  await runTest('6. store-provider-token validates provider and token', async () => {
    assert.strictEqual((await call('store-provider-token', { token: 'good-token', body: { providerToken: 't', provider: 'evil' } })).status, 400);
    assert.strictEqual((await call('store-provider-token', { token: 'good-token', body: { provider: 'gitlab' } })).status, 400);

    fetchRoutes = [[/gitlab\.com\/api\/v4\/user/, () => json(401, {})]];
    assert.strictEqual((await call('store-provider-token', { token: 'good-token', body: { providerToken: 't', provider: 'gitlab' } })).status, 400);
    assert.strictEqual(tables.oauth_connections.length, 0, 'invalid token not stored');

    fetchRoutes = [[/gitlab\.com\/api\/v4\/user/, () => json(200, { id: 42, username: 'gl' })]];
    const ok = await call('store-provider-token', { token: 'good-token', body: { providerToken: 't', provider: 'gitlab' } });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(tables.oauth_connections[0].provider_user_id, '42');
    assert.strictEqual(ok.headers['cache-control'], 'no-store');
  });

  await runTest('7. OAuth init stores a trusted origin even with a hostile Origin header', async () => {
    const res = makeRes();
    await gitlabInit(makeReq({ url: '/api/auth/gitlab/init', headers: { authorization: 'Bearer good-token', origin: 'https://evil.example' } }), res);
    assert.strictEqual(res.statusCode, 200);
    const url = new URL(JSON.parse(res.body).url);
    assert.strictEqual(url.searchParams.get('redirect_uri'), `${PRODUCTION_SITE_URL}/api/auth/gitlab/callback`);
    assert.strictEqual(url.searchParams.get('scope'), 'read_user read_api read_repository');
    assert.strictEqual(tables.oauth_states[0].origin, PRODUCTION_SITE_URL);
    assert.strictEqual(tables.oauth_states[0].provider, 'gitlab');
  });

  await runTest('8. OAuth callback claims state once and redirects to the stored origin', async () => {
    const stateId = '11111111-2222-4333-8444-555555555555';
    tables.oauth_states.push({ id: stateId, user_id: 'user-1', provider: 'gitlab', origin: 'http://localhost:3000', expires_at: new Date(Date.now() + 60_000).toISOString(), locked_at: null });
    fetchRoutes = [
      [/gitlab\.com\/oauth\/token/, () => json(200, { access_token: 'gl-access', refresh_token: 'gl-refresh', expires_in: 7200 })],
      [/gitlab\.com\/api\/v4\/user/, () => json(200, { id: 99 })],
    ];
    const res = makeRes();
    await gitlabCallback(makeReq({ method: 'GET', url: '/api/auth/gitlab/callback', query: { code: 'abc', state: stateId } }), res);
    assert.strictEqual(res.statusCode, 302);
    const location = new URL(res.headers.location);
    assert.strictEqual(location.origin, 'http://localhost:3000');
    assert.strictEqual(location.pathname, '/sync');
    assert.strictEqual(location.searchParams.get('workflow'), 'gitlab');
    assert.strictEqual(location.searchParams.get('gitlab_connected'), 'true');
    const tokenBody = JSON.parse(String(fetchCalls[0].init!.body));
    assert.strictEqual(tokenBody.redirect_uri, 'http://localhost:3000/api/auth/gitlab/callback', 'redirect_uri matches init');
    assert.strictEqual(tables.oauth_connections[0].access_token, 'gl-access');
    assert.strictEqual(tables.oauth_states.length, 0, 'state burned');

    // Replaying the same state must fail without another token exchange.
    const calls = fetchCalls.length;
    const replay = makeRes();
    await gitlabCallback(makeReq({ method: 'GET', url: '/api/auth/gitlab/callback', query: { code: 'abc', state: stateId } }), replay);
    assert.strictEqual(new URL(replay.headers.location).searchParams.has('error'), true);
    assert.strictEqual(fetchCalls.length, calls, 'no second exchange');

    // A state minted for another provider cannot be used here.
    tables.oauth_states.push({ id: stateId, user_id: 'user-1', provider: 'github', origin: PRODUCTION_SITE_URL, expires_at: new Date(Date.now() + 60_000).toISOString(), locked_at: null });
    const cross = makeRes();
    await gitlabCallback(makeReq({ method: 'GET', url: '/api/auth/gitlab/callback', query: { code: 'abc', state: stateId } }), cross);
    assert(new URL(cross.headers.location).searchParams.has('error'), 'cross-provider state rejected');
  });

  await runTest('9. Disconnect keeps the row when revocation fails', async () => {
    connect('gitlab');
    fetchRoutes = [[/gitlab\.com\/oauth\/revoke/, () => json(500, {})]];
    assert.strictEqual((await call('disconnect-gitlab', { token: 'good-token' })).status, 502);
    assert.strictEqual(tables.oauth_connections.length, 1, 'row kept so the user can retry');
    fetchRoutes = [[/gitlab\.com\/oauth\/revoke/, () => json(200, {})]];
    assert.strictEqual((await call('disconnect-gitlab', { token: 'good-token' })).status, 200);
    assert.strictEqual(tables.oauth_connections.length, 0);
  });

  await runTest('10. Internal errors do not leak exception messages', async () => {
    connect('github');
    fetchRoutes = [[/api\.github\.com/, () => { throw new Error('secret-internal-detail'); }]];
    const originalError = console.error;
    console.error = () => {};
    const result = await call('fetch-github-repositories', { token: 'good-token' });
    console.error = originalError;
    assert.strictEqual(result.status, 500);
    assert(!JSON.stringify(result.body).includes('secret-internal-detail'));
  });

  await runTest('11. OCR is checked against the daily limit before the model runs', async () => {
    const originalError = console.error;
    const originalWarn = console.warn;
    console.error = () => {};
    console.warn = () => {};
    try {
      const body = { base64: 'AAAA', mimeType: 'image/png' };

      rpcResult = { data: { allowed: false, reason: 'scan_limit', resets_at: '2026-12-20T10:00:00Z' }, error: null };
      let result = await call('upload-ocr', { token: 'good-token', body });
      assert.strictEqual(result.status, 429, 'no scans left');
      assert.match(result.body.error, /used all your scans/);
      assert.strictEqual(result.body.resetsAt, '2026-12-20T10:00:00Z');
      assert.deepStrictEqual(rpcCalls[0], { fn: 'use_ocr_slot', args: { p_user_id: 'user-1' } });

      rpcResult = { data: { allowed: false, reason: 'ocr_limit', resets_at: null }, error: null };
      result = await call('upload-ocr', { token: 'good-token', body });
      assert.strictEqual(result.status, 429, 'screenshot limit');
      assert.match(result.body.error, /screenshots/);

      rpcResult = { data: null, error: { message: 'db down' } };
      result = await call('upload-ocr', { token: 'good-token', body });
      assert.strictEqual(result.status, 503, 'fails closed when the check fails');
      assert(!JSON.stringify(result.body).includes('db down'));

      rpcResult = { data: { allowed: true }, error: null };
      const savedKey = process.env.GEMINI_API_KEY;
      delete process.env.GEMINI_API_KEY;
      result = await call('upload-ocr', { token: 'good-token', body });
      if (savedKey !== undefined) process.env.GEMINI_API_KEY = savedKey;
      assert.strictEqual(result.status, 503, 'allowed request reaches the OCR step');
      assert.strictEqual(result.body.error, 'OCR service not configured');
      assert.strictEqual(fetchCalls.length, 0);
    } finally {
      console.error = originalError;
      console.warn = originalWarn;
    }
  });

  console.log('\n==================================================================');
  console.log('   ALL SERVER PROVIDER API BEHAVIOURAL TESTS PASSED!');
  console.log('==================================================================\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
