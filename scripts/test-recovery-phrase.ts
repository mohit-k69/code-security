/**
 * Recovery phrase: one permanent 5-word phrase per account, shown once after sign-up.
 *
 * Covers: the word list, how phrases are made, read, hashed and checked; the
 * /api/auth/recovery-phrase endpoint (status, create, confirm) against a fake database that
 * behaves like the SQL functions in migration 20261228100000; recovery by email + phrase; the
 * migration itself; and the screens (shown once with the notice, Copy and Done; gone from the
 * Profile; recovery form asks for email + phrase).
 */
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import { RECOVERY_WORDS } from '../api/_lib/recoveryWords';
import {
  RECOVERY_PHRASE_WORDS,
  generateRecoveryPhrase,
  hashRecoveryPhrase,
  normalizeRecoveryPhrase,
  verifyRecoveryPhrase,
} from '../api/_lib/recoveryPhrase';
import recoveryPhraseHandler from '../api/auth/recovery-phrase';
import { __setSupabaseAdminForTests } from '../api/_lib/supabaseAdmin';
import { __resetRateLimitsForTests } from '../api/_lib/rateLimit';
import type { ApiRequest } from '../api/_lib/http';
import {
  clearMemoryRateLimits,
  handleRecoveryVerification,
  GENERIC_RECOVERY_ERROR,
} from '../src/lib/recoveryVerification';

let passed = 0;
let failed = 0;

function assert(condition: unknown, msg: string): asserts condition {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    clearMemoryRateLimits();
    // Every test request comes from the same (absent) address: start each test with fresh request limits.
    __resetRateLimitsForTests();
    resetDatabase();
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err.message}`);
  }
}

// -----------------------------------------------------------------------------
// Fake database: user_recovery_phrases + the two SQL functions, same outcomes as the migration.
// -----------------------------------------------------------------------------

interface PhraseRow {
  user_id: string;
  phrase_id: string;
  phrase_hash: string;
  created_at: string;
  confirmed_at: string | null;
}

const USERS: Record<string, { id: string; email: string }> = {
  'token-alice': { id: '11111111-1111-4111-8111-111111111111', email: 'alice@example.com' },
  'token-bob': { id: '22222222-2222-4222-8222-222222222222', email: 'bob@example.com' },
};
const ALICE = USERS['token-alice'];
const BOB = USERS['token-bob'];

let phrases: PhraseRow[] = [];
let tickets: any[] = [];
let rateLimits: any[] = [];
let rpcError: { code?: string; message: string } | null = null;

function resetDatabase() {
  phrases = [];
  tickets = [];
  rateLimits = [];
  rpcError = null;
}

function tableRows(table: string): any[] {
  if (table === 'user_recovery_phrases') return phrases;
  if (table === 'user_recovery_tickets') return tickets;
  if (table === 'recovery_rate_limits') return rateLimits;
  if (table === 'recovery_audit_logs') return [];
  throw new Error(`Unexpected table ${table}`);
}

const fakeAdmin: any = {
  auth: {
    getUser: async (token: string) =>
      USERS[token] ? { data: { user: USERS[token] }, error: null } : { data: { user: null }, error: { message: 'bad jwt' } },
    admin: {
      listUsers: async () => ({
        data: { users: Object.values(USERS).map((u) => ({ ...u, identities: [], user_metadata: {} })) },
        error: null,
      }),
    },
  },
  rpc: async (fn: string, args: any) => {
    if (rpcError) return { data: null, error: rpcError };
    if (fn === 'set_recovery_phrase') {
      if (!String(args.p_phrase_hash).startsWith('scrypt$')) {
        return { data: null, error: { code: '22023', message: 'INVALID_RECOVERY_PHRASE_INPUT' } };
      }
      const row = phrases.find((r) => r.user_id === args.p_user_id);
      if (row?.confirmed_at) return { data: [{ outcome: 'exists', phrase_id: row.phrase_id }], error: null };
      const fresh: PhraseRow = {
        user_id: args.p_user_id,
        phrase_id: randomUUID(),
        phrase_hash: args.p_phrase_hash,
        created_at: new Date().toISOString(),
        confirmed_at: null,
      };
      if (row) {
        Object.assign(row, fresh);
        return { data: [{ outcome: 'replaced', phrase_id: row.phrase_id }], error: null };
      }
      phrases.push(fresh);
      return { data: [{ outcome: 'created', phrase_id: fresh.phrase_id }], error: null };
    }
    if (fn === 'confirm_recovery_phrase') {
      const row = phrases.find((r) => r.user_id === args.p_user_id);
      if (!row) return { data: 'missing', error: null };
      if (row.phrase_id !== args.p_phrase_id) return { data: 'replaced', error: null };
      row.confirmed_at ??= new Date().toISOString();
      return { data: 'confirmed', error: null };
    }
    return { data: null, error: { code: 'PGRST202', message: `function ${fn} does not exist` } };
  },
  from: (table: string) => {
    const rows = tableRows(table);
    const filtered = (filters: Array<[string, unknown]>) => rows.filter((r) => filters.every(([c, v]) => r[c] === v));
    const select = () => {
      const filters: Array<[string, unknown]> = [];
      const query: any = {
        eq: (col: string, val: unknown) => {
          filters.push([col, val]);
          return query;
        },
        is: (col: string, val: unknown) => {
          filters.push([col, val]);
          return query;
        },
        maybeSingle: async () => ({ data: filtered(filters)[0] ?? null, error: null }),
        single: async () => {
          const row = filtered(filters)[0];
          return { data: row ?? null, error: row ? null : { message: 'Not found' } };
        },
        then: (resolve: any) => Promise.resolve({ data: filtered(filters), error: null }).then(resolve),
      };
      return query;
    };
    return {
      select,
      insert: async (input: any) => {
        for (const row of Array.isArray(input) ? input : [input]) {
          rows.push({ id: randomUUID(), consumed_at: null, revoked_at: null, ...row });
        }
        return { data: input, error: null };
      },
      update: (changes: any) => {
        const filters: Array<[string, unknown]> = [];
        const query: any = {
          eq: (col: string, val: unknown) => {
            filters.push([col, val]);
            return query;
          },
          is: (col: string, val: unknown) => {
            filters.push([col, val]);
            return query;
          },
          select: async () => {
            const hit = filtered(filters);
            hit.forEach((r) => Object.assign(r, changes));
            return { data: hit, error: null };
          },
          then: (resolve: any) => {
            filtered(filters).forEach((r) => Object.assign(r, changes));
            return Promise.resolve({ data: null, error: null }).then(resolve);
          },
        };
        return query;
      },
      delete: () => ({
        eq: async (col: string, val: unknown) => {
          for (let i = rows.length - 1; i >= 0; i--) if (rows[i][col] === val) rows.splice(i, 1);
          return { data: null, error: null };
        },
      }),
    };
  },
};
__setSupabaseAdminForTests(fakeAdmin);

function makeRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: '',
    headersSent: false,
    setHeader(k: string, v: string) {
      this.headers[k.toLowerCase()] = v;
    },
    end(chunk?: string) {
      this.body = chunk ?? '';
      this.headersSent = true;
    },
  };
  return res;
}

async function callEndpoint(opts: { method?: string; token?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const req = { method: opts.method ?? 'GET', url: '/api/auth/recovery-phrase', headers, body: opts.body, query: {} } as unknown as ApiRequest;
  const res = makeRes();
  await recoveryPhraseHandler(req, res);
  return { status: res.statusCode as number, body: res.body ? JSON.parse(res.body) : null, headers: res.headers };
}

const create = (token = 'token-alice') => callEndpoint({ method: 'POST', token, body: { action: 'create' } });
const confirm = (phraseId: string, token = 'token-alice') =>
  callEndpoint({ method: 'POST', token, body: { action: 'confirm', phraseId } });
const status = (token = 'token-alice') => callEndpoint({ method: 'GET', token });

const read = (path: string) => fs.readFileSync(path, 'utf-8');

async function main() {
  console.log('\n--- Recovery phrase ---\n');

  // ---------------------------------------------------------------- word list and phrase format
  await test('Word list is the standard 2048-word list, unchanged', () => {
    assert(RECOVERY_WORDS.length === 2048, `expected 2048 words, got ${RECOVERY_WORDS.length}`);
    assert(new Set(RECOVERY_WORDS).size === 2048, 'words must be unique');
    assert(RECOVERY_WORDS.every((w) => /^[a-z]{3,8}$/.test(w)), 'words are 3-8 lowercase letters');
    const digest = createHash('sha256').update(RECOVERY_WORDS.join('\n') + '\n').digest('hex');
    assert(digest === '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda', `word list hash changed: ${digest}`);
  });

  await test('A phrase is 5 different words from the list, picked at random', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const phrase = generateRecoveryPhrase();
      const words = phrase.split(' ');
      assert(words.length === RECOVERY_PHRASE_WORDS && RECOVERY_PHRASE_WORDS === 5, 'exactly 5 words');
      assert(new Set(words).size === 5, 'no word repeats');
      assert(words.every((w) => RECOVERY_WORDS.includes(w)), 'every word is from the list');
      seen.add(phrase);
    }
    assert(seen.size === 500, 'phrases must not repeat');
    const source = read('api/_lib/recoveryPhrase.ts');
    assert(source.includes('randomInt(') && !source.includes('Math.random'), 'must use the crypto random source');
  });

  await test('Typed phrases are read the same whatever the case, spacing, commas or numbering', () => {
    const phrase = generateRecoveryPhrase();
    const words = phrase.split(' ');
    const variants = [
      phrase,
      phrase.toUpperCase(),
      `  ${words.join('   ')}  `,
      words.join(', '),
      words.map((w, i) => `${i + 1}. ${w}`).join('\n'),
      words.join('-'),
    ];
    for (const v of variants) assert(normalizeRecoveryPhrase(v) === phrase, `not read: ${JSON.stringify(v)}`);
  });

  await test('Anything but exactly 5 list words is refused', () => {
    const words = generateRecoveryPhrase().split(' ');
    const bad: unknown[] = [
      words.slice(0, 4).join(' '),
      [...words, 'abandon'].join(' '),
      [...words.slice(0, 4), 'zzzzz'].join(' '),
      `${words.join(' ')}${' '.repeat(400)}`,
      '',
      null,
      undefined,
      42,
      { phrase: words.join(' ') },
    ];
    for (const b of bad) assert(normalizeRecoveryPhrase(b) === null, `should refuse ${JSON.stringify(b)?.slice(0, 40)}`);
  });

  // ---------------------------------------------------------------- hashing
  await test('Only a slow salted hash is stored; it checks the right phrase and nothing else', async () => {
    const phrase = generateRecoveryPhrase();
    const hashA = await hashRecoveryPhrase(phrase);
    const hashB = await hashRecoveryPhrase(phrase);
    assert(/^scrypt\$32768\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/.test(hashA), `unexpected format ${hashA}`);
    assert(hashA !== hashB, 'each hash gets its own salt');
    for (const w of phrase.split(' ')) assert(!hashA.includes(w), 'the hash must not contain the words');
    assert(await verifyRecoveryPhrase(phrase, hashA), 'right phrase must match');
    assert(await verifyRecoveryPhrase(phrase.toUpperCase(), hashB), 'typing differences must still match');
    let other = generateRecoveryPhrase();
    while (other === phrase) other = generateRecoveryPhrase();
    assert(!(await verifyRecoveryPhrase(other, hashA)), 'another phrase must not match');
    assert(!(await verifyRecoveryPhrase(phrase, null)), 'no stored hash: no match');
    assert(!(await verifyRecoveryPhrase('', hashA)), 'empty input: no match');
  });

  await test('Tampered or unsafe stored hashes are refused, not run', async () => {
    const phrase = generateRecoveryPhrase();
    const [, , r, p, salt, key] = (await hashRecoveryPhrase(phrase)).split('$');
    const tampered = [
      `scrypt$1073741824$${r}$${p}$${salt}$${key}`, // huge cost: would hang the server
      `scrypt$1000$${r}$${p}$${salt}$${key}`, // not a power of 2
      `scrypt$32768$99$${p}$${salt}$${key}`,
      `scrypt$32768$${r}$${p}$${salt}$`,
      `bcrypt$32768$${r}$${p}$${salt}$${key}`,
      'garbage',
    ];
    for (const t of tampered) {
      const started = Date.now();
      assert(!(await verifyRecoveryPhrase(phrase, t)), `must refuse ${t.slice(0, 30)}`);
      assert(Date.now() - started < 2000, 'must not run an expensive hash');
    }
  });

  await test('A miss takes about as long as a match (no timing hint about the account)', async () => {
    const phrase = generateRecoveryPhrase();
    const hash = await hashRecoveryPhrase(phrase);
    const time = async (fn: () => Promise<unknown>) => {
      const t = process.hrtime.bigint();
      await fn();
      return Number(process.hrtime.bigint() - t) / 1e6;
    };
    const match = await time(() => verifyRecoveryPhrase(phrase, hash));
    const noAccount = await time(() => verifyRecoveryPhrase(phrase, null));
    const malformed = await time(() => verifyRecoveryPhrase('not five words', hash));
    for (const t of [noAccount, malformed]) {
      assert(t > match * 0.4, `a miss ran much faster than a match (${t.toFixed(0)} vs ${match.toFixed(0)} ms)`);
    }
  });

  // ---------------------------------------------------------------- the endpoint
  await test('Endpoint needs a signed-in user', async () => {
    const res = await callEndpoint({ method: 'GET' });
    assert(res.status === 401, `expected 401, got ${res.status}`);
    const bad = await callEndpoint({ method: 'POST', token: 'token-nobody', body: { action: 'create' } });
    assert(bad.status === 401, `expected 401, got ${bad.status}`);
    assert(phrases.length === 0, 'nothing may be created');
  });

  await test('New account: not saved -> create shows 5 words once -> Done makes it saved', async () => {
    const before = await status();
    assert(before.status === 200 && before.body.saved === false, 'a new account has no saved phrase');

    const made = await create();
    assert(made.status === 200, `create failed: ${made.status}`);
    assert(made.body.replaced === false, 'first phrase is not a replacement');
    assert(normalizeRecoveryPhrase(made.body.phrase) === made.body.phrase, 'returns a proper 5-word phrase');
    assert(made.headers['cache-control']?.includes('no-store'), 'the phrase response must not be cached');
    assert(phrases.length === 1 && phrases[0].phrase_hash.startsWith('scrypt$'), 'only the hash is stored');
    assert(!JSON.stringify(phrases).includes(made.body.phrase), 'the words are never stored');

    const midway = await status();
    assert(midway.body.saved === false, 'not saved until Done');
    assert(!('phrase' in midway.body), 'status never returns the words');

    const done = await confirm(made.body.phraseId);
    assert(done.status === 200 && done.body.success === true, `confirm failed: ${done.status}`);
    const after = await status();
    assert(after.body.saved === true, 'saved after Done');
  });

  await test('After Done the phrase can never be shown or changed again', async () => {
    const made = await create();
    await confirm(made.body.phraseId);
    const storedHash = phrases[0].phrase_hash;

    const again = await create();
    assert(again.status === 409 && again.body.error === 'RECOVERY_PHRASE_ALREADY_SAVED', `expected 409, got ${again.status}`);
    assert(!('phrase' in again.body), 'no words in the refusal');
    assert(phrases.length === 1 && phrases[0].phrase_hash === storedHash, 'the stored phrase is unchanged');

    const doneTwice = await confirm(made.body.phraseId);
    assert(doneTwice.status === 200, 'pressing Done twice is harmless');
  });

  await test('Closed before Done: the next visit gets a fresh phrase and the old one stops working', async () => {
    const first = await create();
    const second = await create();
    assert(second.status === 200 && second.body.replaced === true, 'second create must replace the unsaved phrase');
    assert(second.body.phrase !== first.body.phrase, 'a different phrase');
    assert(phrases.length === 1, 'still one phrase per account');

    const stale = await confirm(first.body.phraseId);
    assert(stale.status === 409 && stale.body.error === 'RECOVERY_PHRASE_REPLACED', 'Done on the old screen must be refused');
    assert((await status()).body.saved === false, 'refused Done saves nothing');

    assert(!(await verifyRecoveryPhrase(first.body.phrase, phrases[0].phrase_hash)), 'old phrase no longer works');
    assert(await verifyRecoveryPhrase(second.body.phrase, phrases[0].phrase_hash), 'new phrase works');
    assert((await confirm(second.body.phraseId)).status === 200, 'Done on the current screen works');
  });

  await test('Each account has its own phrase; one account cannot confirm another', async () => {
    const alice = await create('token-alice');
    const bob = await create('token-bob');
    assert(alice.body.phrase !== bob.body.phrase, 'different phrases');
    const cross = await confirm(alice.body.phraseId, 'token-bob');
    assert(cross.status === 409, `Bob must not confirm Alice's phrase, got ${cross.status}`);
    assert(phrases.find((r) => r.user_id === ALICE.id)?.confirmed_at === null, "Alice's phrase stays unconfirmed");
  });

  await test('Bad requests are refused', async () => {
    assert((await callEndpoint({ method: 'POST', token: 'token-alice', body: { action: 'reveal' } })).status === 400, 'unknown action');
    assert((await confirm('not-a-uuid')).status === 400, 'bad phrase id');
    assert((await confirm(randomUUID())).status === 404, 'confirm with no phrase');
    assert((await callEndpoint({ method: 'DELETE', token: 'token-alice' })).status === 405, 'other methods');
  });

  await test('Database not migrated yet -> 503, and nothing about the request is logged', async () => {
    rpcError = { code: 'PGRST202', message: 'Could not find the function public.set_recovery_phrase' };
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => logged.push(args.map(String).join(' '));
    try {
      const res = await create();
      assert(res.status === 503 && res.body.error === 'RECOVERY_PHRASE_UNAVAILABLE', `expected 503, got ${res.status}`);
      rpcError = { code: 'XX000', message: 'boom' };
      const other = await create();
      assert(other.status === 500, `expected 500, got ${other.status}`);
    } finally {
      console.error = original;
    }
    assert(!logged.some((l) => l.includes('token-alice') || l.includes('scrypt$')), 'no token or hash in logs');
  });

  // ---------------------------------------------------------------- recovery with email + phrase
  await test('Recovery: right email + phrase gets a ticket; wrong pairs get the same generic answer', async () => {
    const made = await create();
    const ok = await handleRecoveryVerification(fakeAdmin, { identifier: 'alice@example.com', phrase: made.body.phrase, ip: '10.1.0.1' });
    assert(ok.success === true && typeof ok.ticket === 'string', 'right pair must succeed (even before Done)');

    const bobMade = await create('token-bob');
    const answers = await Promise.all([
      handleRecoveryVerification(fakeAdmin, { identifier: 'alice@example.com', phrase: bobMade.body.phrase, ip: '10.1.0.2' }),
      handleRecoveryVerification(fakeAdmin, { identifier: 'nobody@example.com', phrase: made.body.phrase, ip: '10.1.0.3' }),
      handleRecoveryVerification(fakeAdmin, { identifier: 'alice@example.com', phrase: 'four words only here', ip: '10.1.0.4' }),
    ]);
    for (const a of answers) {
      assert(a.success === false && a.status === 400, 'wrong pair must fail');
      assert(JSON.stringify(a.body) === JSON.stringify(GENERIC_RECOVERY_ERROR), 'generic answer only');
    }
    assert(GENERIC_RECOVERY_ERROR.message.includes('recovery phrase'), 'message speaks of the recovery phrase');
  });

  await test('Recovery API (Vercel and local server) reads email + phrase', () => {
    const vercel = read('api/auth/recovery/verify.ts');
    assert(vercel.includes('normalizeRecoveryPhrase(body.phrase)'), 'Vercel verify reads body.phrase');
    assert(vercel.includes('verifyRecoveryPhrase('), 'Vercel verify checks the hash');
    assert(!/consume_recovery_code|user_recovery_codes/.test(vercel), 'no recovery codes left');
    const local = read('server.ts');
    assert(local.includes('const phrase = req.body?.phrase;'), 'local server passes the phrase');
    assert(local.includes('"/api/auth/recovery-phrase"'), 'local server serves the phrase endpoint');
    assert(!local.includes('recovery-codes'), 'local server has no recovery-code routes');
  });

  // ---------------------------------------------------------------- migration
  await test('Migration: one phrase per account, permanent once saved, server-only, old codes dropped', () => {
    const sql = read('supabase/migrations/20261228100000_recovery_phrase.sql');
    assert(/user_id UUID PRIMARY KEY REFERENCES auth\.users\(id\) ON DELETE CASCADE/i.test(sql), 'one row per account, removed with it');
    assert(/CHECK \(phrase_hash LIKE 'scrypt\$%'\)/i.test(sql), 'only scrypt hashes accepted');
    assert(/RECOVERY_PHRASE_IS_PERMANENT/.test(sql) && /BEFORE UPDATE ON public\.user_recovery_phrases/i.test(sql), 'confirmed phrase cannot change');
    assert(/ENABLE ROW LEVEL SECURITY/i.test(sql), 'RLS on');
    for (const role of ['PUBLIC', 'anon', 'authenticated']) {
      assert(sql.includes(`REVOKE ALL ON TABLE public.user_recovery_phrases FROM ${role};`), `no ${role} access to the table`);
    }
    assert(!/GRANT [^;]*user_recovery_phrases TO (anon|authenticated)/i.test(sql), 'never granted to clients');
    for (const fn of ['set_recovery_phrase', 'confirm_recovery_phrase']) {
      assert(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\([^)]*\\) TO service_role`, 'i').test(sql), `${fn} for the server only`);
      for (const role of ['PUBLIC', 'anon', 'authenticated']) {
        assert(new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\([^)]*\\) FROM ${role};`).test(sql), `${fn} not for ${role}`);
      }
      assert(!new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\([^)]*\\) TO (anon|authenticated)`, 'i').test(sql), `${fn} never for clients`);
    }
    assert(/SET search_path = ''/i.test(sql), 'functions pin search_path');
    assert(/DROP TABLE IF EXISTS public\.user_recovery_codes/i.test(sql), 'old codes table dropped');
    assert(/DROP FUNCTION IF EXISTS public\.consume_recovery_code/i.test(sql), 'old code functions dropped');
  });

  // ---------------------------------------------------------------- screens
  await test('Phrase screen: 5 words, the notice right under them, then Copy and Done', () => {
    const screen = read('src/components/auth/RecoveryPhraseScreen.tsx');
    assert(screen.includes("'Please save this code phrase for recovery process.'"), 'exact notice text');
    const words = screen.indexOf('data-testid="recovery-phrase-words"');
    const notice = screen.indexOf('data-testid="recovery-phrase-notice"');
    const copy = screen.indexOf('data-testid="recovery-phrase-copy"');
    const done = screen.indexOf('data-testid="recovery-phrase-done"');
    assert(words > 0 && words < notice && notice < copy && copy < done, 'order: words, notice, Copy, Done');
    assert(/> Copy\n/.test(screen) || screen.includes('<Copy className="w-4 h-4" /> Copy'), 'Copy button label');
    assert(screen.includes("'Done'"), 'Done button label');
    assert(screen.includes('navigator.clipboard'), 'Copy uses the clipboard');
    assert(screen.includes('ph-no-capture'), 'words are kept out of analytics recordings');
    assert(screen.includes('aria-modal="true"'), 'blocks the app behind it');
  });

  await test('The words live only in memory while the screen is open', () => {
    const hook = read('src/hooks/useRecoveryPhrase.ts');
    assert(!/localStorage|sessionStorage|document\.cookie/.test(hook), 'never stored in the browser');
    assert(!/trackEvent|posthog|console\./.test(hook), 'never sent to analytics or logs');
    assert(hook.includes("setView({ kind: 'hidden' })"), 'cleared when done');
    const app = read('src/App.tsx');
    assert(app.includes('<RecoveryPhraseScreen'), 'App shows the screen');
    assert(app.indexOf("recoveryPhrase.view.kind !== 'hidden'") < app.indexOf('<Header'), 'shown before the app itself');
    assert(read('src/Onboarding.tsx').includes('onLogin(userObj, { newAccount: true })'), 'email sign-up opens it at once');
  });

  await test('Recovery codes are gone from the Profile and the header', () => {
    const profile = read('src/components/auth/profile/ProfileSecuritySettings.tsx') + read('src/components/auth/ProfileModal.tsx');
    assert(!/Recovery codes?|ProfileRecoveryCodes|recovery phrase/i.test(profile), 'no recovery section in the Profile');
    assert(!fs.existsSync('src/components/auth/profile/ProfileRecoveryCodes.tsx'), 'old Profile section deleted');
    const header = read('src/components/layout/Header.tsx');
    assert(!/recovery/i.test(header), 'no recovery reminder in the header');
    for (const gone of ['src/lib/recoveryCodes.ts', 'src/lib/recoveryReauth.ts', 'api/auth/recovery-codes/generate.ts', 'api/auth/recovery-codes/status.ts']) {
      assert(!fs.existsSync(gone), `${gone} must be deleted`);
    }
  });

  await test('Forgot password: the form asks for email + 5-word phrase', () => {
    const form = read('src/components/auth/onboarding/OnboardingSteps.tsx');
    assert(form.includes("JSON.stringify({ email: email.trim(), phrase: words.join(' ') })"), 'sends email + phrase');
    assert(form.includes('Recovery Phrase') && form.includes('5-word recovery phrase'), 'labels speak of the phrase');
    assert(form.includes('autoCorrect="off"') && form.includes('spellCheck={false}'), 'phone keyboards must not change the words');
    const all = form + read('src/components/auth/AccountSwitcherModal.tsx');
    assert(!/recovery code/i.test(all), 'no recovery-code wording left');
  });

  console.log(`\nRecovery phrase: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Test runner error:', err);
  process.exit(1);
});
