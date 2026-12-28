/**
 * The read-picture Edge Function, step by step (supabase/functions/read-picture/handler.ts):
 * signed-in users only, the picture checked before anything is spent, every reading under the
 * daily limit, and no reading when the AI key is missing.
 */
import { strict as assert } from 'node:assert';
import { handlePictureRequest, type PictureRequestDeps } from '../supabase/functions/read-picture/handler';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${err?.message}`);
  }
}

const CODE = 'import os\nprint(os.environ["HOME"])';
const PICTURE = { filename: 'IMG_1.jpg', mimeType: 'image/jpeg', base64: 'iVBORw0KGgo=' };

/** Stand-ins for the database and the AI, recording what was used. */
function deps(overrides: Partial<PictureRequestDeps> = {}) {
  const used = { slots: [] as string[], reads: 0, tokens: [] as string[] };
  const d: PictureRequestDeps = {
    authenticate: async (header) => {
      used.tokens.push(header);
      return header === 'Bearer good-token' ? 'user-1' : null;
    },
    useSlot: async (userId) => {
      used.slots.push(userId);
      return { data: { allowed: true }, error: null };
    },
    callModel: async () => {
      used.reads++;
      return { text: JSON.stringify({ kind: 'code', language: 'python', code: CODE, confidence: 0.97 }) };
    },
    ...overrides,
  };
  return { d, used };
}

function post(body: unknown, token: string | null = 'good-token', raw?: string) {
  return new Request('https://example.supabase.co/functions/v1/read-picture', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: raw ?? JSON.stringify(body),
  });
}

async function send(req: Request, d: PictureRequestDeps) {
  const originals = [console.error, console.warn];
  console.error = () => {};
  console.warn = () => {};
  try {
    const res = await handlePictureRequest(req, d);
    return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
  } finally {
    [console.error, console.warn] = originals;
  }
}

async function main() {
  console.log('Picture reading (read-picture function)');

  await test('1. A signed-in user\'s picture of code is read, once, under the limit', async () => {
    const { d, used } = deps();
    const r = await send(post(PICTURE), d);
    assert.equal(r.status, 200);
    assert.equal(r.body.isReadable, true);
    assert.equal(r.body.content, CODE);
    assert.equal(r.body.language, 'python');
    assert.deepEqual(used.slots, ['user-1']);
    assert.equal(used.reads, 1);
    assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*');
  });

  await test('2. No sign-in, or a bad one: nothing is read or counted', async () => {
    for (const token of [null, 'forged']) {
      const { d, used } = deps();
      const r = await send(post(PICTURE, token), d);
      assert.equal(r.status, 401);
      assert.equal(used.slots.length, 0);
      assert.equal(used.reads, 0);
    }
  });

  await test('3. A bad picture is refused before the limit or the AI is touched', async () => {
    const cases: [unknown, number][] = [
      [{ ...PICTURE, base64: '' }, 400],
      [{ ...PICTURE, base64: 'not base64!' }, 400],
      [{ ...PICTURE, mimeType: 'image/gif' }, 415],
      [{ ...PICTURE, base64: 'A'.repeat(4.5 * 1024 * 1024 + 4) }, 413],
      [null, 400],
    ];
    for (const [body, status] of cases) {
      const { d, used } = deps();
      const r = await send(post(body), d);
      assert.equal(r.status, status, `expected ${status}`);
      assert.equal(used.slots.length, 0, 'no reading counted');
      assert.equal(used.reads, 0);
    }
    const { d, used } = deps();
    assert.equal((await send(post(null, 'good-token', '{not json'), d)).status, 400);
    assert.equal((await send(post(null, 'good-token', 'x'.repeat(5 * 1024 * 1024)), d)).status, 413);
    const declared = new Request('https://x/functions/v1/read-picture', {
      method: 'POST', headers: { Authorization: 'Bearer good-token', 'Content-Length': String(50 * 1024 * 1024) }, body: '{}',
    });
    assert.equal((await send(declared, d)).status, 413, 'a declared size over the limit is refused unread');
    assert.equal(used.slots.length, 0);
  });

  await test('4. Over the daily limit: a clear answer and no reading', async () => {
    const scans = deps({ useSlot: async () => ({ data: { allowed: false, reason: 'scan_limit', resets_at: '2026-12-29T10:00:00Z' }, error: null }) });
    let r = await send(post(PICTURE), scans.d);
    assert.equal(r.status, 429);
    assert.match(r.body.error, /used all your scans/);
    assert.equal(r.body.resetsAt, '2026-12-29T10:00:00Z');
    assert.equal(scans.used.reads, 0);

    const pictures = deps({ useSlot: async () => ({ data: { allowed: false, reason: 'ocr_limit', resets_at: null }, error: null }) });
    r = await send(post(PICTURE), pictures.d);
    assert.equal(r.status, 429);
    assert.match(r.body.error, /screenshots/);
    assert.equal(pictures.used.reads, 0);
  });

  await test('5. If the limit can\'t be checked, nothing is read (and the error stays private)', async () => {
    const { d, used } = deps({ useSlot: async () => ({ data: null, error: { message: 'db down at 10.0.0.5' } }) });
    const r = await send(post(PICTURE), d);
    assert.equal(r.status, 503);
    assert.ok(!JSON.stringify(r.body).includes('db down'));
    assert.equal(used.reads, 0);
  });

  await test('6. Without the AI key: "not available", and no reading counted', async () => {
    const { d, used } = deps({ callModel: null });
    const r = await send(post(PICTURE), d);
    assert.equal(r.status, 503);
    assert.equal(used.slots.length, 0);
  });

  await test('7. Pictures without code come back as such; an AI outage is not blamed on the picture', async () => {
    const note = deps({ callModel: async () => ({ text: JSON.stringify({ kind: 'text', language: '', code: '', confidence: 0 }) }) });
    let r = await send(post(PICTURE), note.d);
    assert.equal(r.status, 200);
    assert.equal(r.body.rejection, 'not_code');
    assert.equal(r.body.content, undefined);

    const down = deps({ callModel: async () => { throw new Error('OpenRouter answered 500'); } });
    r = await send(post(PICTURE), down.d);
    assert.equal(r.status, 502);
    assert.equal(r.body.isReadable, false);
  });

  await test('8. Browser preflight and other methods', async () => {
    const { d } = deps();
    const pre = await handlePictureRequest(new Request('https://x/functions/v1/read-picture', { method: 'OPTIONS' }), d);
    assert.equal(pre.status, 200);
    assert.match(pre.headers.get('Access-Control-Allow-Headers') || '', /authorization/);
    assert.equal((await send(new Request('https://x/functions/v1/read-picture', { method: 'GET' }), d)).status, 405);
  });

  console.log(`Picture reading: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main();
