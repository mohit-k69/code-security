/**
 * Picture scans (a screenshot or a phone photo of code).
 *
 * 1. The read code is named after the picture with its language's extension, so the scanner
 *    reads it (a ".txt" name made the scanner skip it: every picture said "Nothing to check").
 * 2. That file gets the same checks as the same code pasted or uploaded.
 * 3. Each way reading can fail gets its own message and next step.
 * 4. Photos are shrunk before sending: the reading server takes about 3 MB at most.
 * 5. Several pictures at once are refused with a clear message, not silently cut to one.
 */
import { strict as assert } from 'node:assert';
import {
  extensionForOcrLanguage,
  ocrFilePath,
  extractCodeFromImage,
  ocrErrorHint,
  failedPreparation,
} from '../src/lib/upload/ocrEngine';
import { fitWithin, needsRedraw, prepareImageForOcr, OCR_MAX_IMAGE_BYTES } from '../src/lib/upload/imageResize';
import { runPreflightPipeline } from '../src/lib/upload/preflightPipeline';
import { isSupportedCode, isUnreadCode } from '../supabase/functions/analyze-repository/services/ReviewFiles';
import { CheckpointRouter } from '../supabase/functions/analyze-repository/orchestrator/router/CheckpointRouter';
import { getEnabledCheckpoints } from '../supabase/functions/analyze-repository/orchestrator/registry/CheckpointRegistry';
import { pastedSnippetFileName } from '../src/lib/pastedCodeLanguage';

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

const FLASK = [
  'import sqlite3',
  'from flask import Flask, request',
  'app = Flask(__name__)',
  '@app.route("/user")',
  'def get_user():',
  '    user_id = request.args.get("id", "")',
  '    conn = sqlite3.connect("users.db")',
  '    return conn.execute(f"SELECT * FROM users WHERE id = \'{user_id}\'").fetchall()',
].join('\n');

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x03, 0x20, 0x00, 0x00, 0x02, 0x58,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x5d, 0x88, 0x9f, 0x6d,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

/** Replaces fetch for one call and records what was sent. */
function stubFetch(status: number, body: string, contentType = 'application/json') {
  const sent: { body?: any; url?: string } = {};
  (globalThis as any).fetch = async (url: string, init: any) => {
    sent.url = url;
    sent.body = JSON.parse(init.body);
    return new Response(body, { status, headers: { 'Content-Type': contentType } });
  };
  return sent;
}

const META = { fileName: 'IMG_4512.jpg', mimeType: 'image/jpeg', size: 1000, isDecoded: true, preparedForOcr: true };

async function main() {
  console.log('Picture scans');

  await test('1. The language the reader names picks the extension', () => {
    assert.equal(extensionForOcrLanguage('python', ''), 'py');
    assert.equal(extensionForOcrLanguage('Python 3', ''), 'py');
    assert.equal(extensionForOcrLanguage('TypeScript', ''), 'ts');
    assert.equal(extensionForOcrLanguage('TypeScript (React)', ''), 'tsx');
    assert.equal(extensionForOcrLanguage('JavaScript (React)', ''), 'jsx');
    assert.equal(extensionForOcrLanguage('C#', ''), 'cs');
    assert.equal(extensionForOcrLanguage('C++', ''), 'cpp');
    assert.equal(extensionForOcrLanguage('Go', ''), 'go');
    assert.equal(extensionForOcrLanguage('Kotlin', ''), 'kt');
  });

  await test('2. A vague or missing language is told from the code, as for pasted code', () => {
    assert.equal(extensionForOcrLanguage('text', FLASK), 'py');
    assert.equal(extensionForOcrLanguage(undefined, FLASK), 'py');
    assert.equal(`snippet.${extensionForOcrLanguage('Unknown', FLASK)}`, pastedSnippetFileName(FLASK));
  });

  await test('3. The file is named after the picture', () => {
    assert.equal(ocrFilePath('IMG_4512.jpg', 'python', FLASK), 'images/IMG_4512.py');
    assert.equal(ocrFilePath('my photo (1).jpeg', 'python', FLASK), 'images/my-photo-1.py');
    assert.equal(ocrFilePath('', 'go', 'package main'), 'images/screenshot.go');
  });

  await test('4. The scanner reads the file (it skipped the old ".txt" name)', () => {
    assert.equal(isSupportedCode('images/IMG_4512.jpg.txt'), false, 'old name: skipped');
    for (const language of ['python', 'TypeScript', 'JavaScript', 'Go', 'Java', 'C#', 'PHP', 'Ruby', 'C++', 'C']) {
      const path = ocrFilePath('IMG_4512.jpg', language, '');
      assert.ok(isSupportedCode(path), `${language} -> ${path} is read`);
    }
    // A language the checks can't read yet is reported as such, never passed over in silence.
    assert.ok(isUnreadCode(ocrFilePath('IMG_4512.jpg', 'Kotlin', '')));
  });

  await test('5. A picture of code gets the same checks as the same code pasted', async () => {
    const router = new CheckpointRouter(getEnabledCheckpoints().map((c) => c.id));
    const picture = await router.routeFiles([{ path: ocrFilePath('IMG_4512.jpg', 'python', FLASK), content: FLASK }]);
    const pasted = await router.routeFiles([{ path: pastedSnippetFileName(FLASK), content: FLASK }]);
    assert.deepEqual(picture.selectedCheckpointIds, pasted.selectedCheckpointIds);
    for (const id of ['SEC-AUTH-001', 'SEC-AUTHZ-001', 'SEC-INPUT-001']) {
      assert.ok(picture.selectedCheckpointIds.includes(id), `${id} runs`);
    }
  });

  await test('6. The prepared picture is what gets sent, not the original', async () => {
    const sent = stubFetch(200, JSON.stringify({ isReadable: true, confidence: 0.95, language: 'python', content: FLASK }));
    const prepared = new Uint8Array([1, 2, 3, 4]);
    const result = await extractCodeFromImage({ ...META, dataUrl: 'data:image/jpeg;base64,AAAA' }, prepared);
    assert.equal(sent.body.base64, Buffer.from(prepared).toString('base64'));
    assert.match(sent.url || '', /\/functions\/v1\/read-picture$/, 'read by the Edge Function next to the scans');
    assert.ok(result.isReadable);
    assert.equal(result.content, FLASK);
  });

  await test('7. Each failure says what happened and what to try', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    // A gateway's own answer to an oversized request is plain text.
    stubFetch(413, 'Request Entity Too Large\n\nFUNCTION_PAYLOAD_TOO_LARGE', 'text/plain');
    let r = await extractCodeFromImage(META, bytes);
    assert.equal(r.errorKind, 'too_large');
    assert.equal(r.error, 'This picture is too large to read.');

    stubFetch(429, JSON.stringify({ error: "You've read the most screenshots allowed today." }));
    r = await extractCodeFromImage(META, bytes);
    assert.equal(r.errorKind, 'limit');
    assert.equal(r.error, "You've read the most screenshots allowed today.");

    stubFetch(401, '{}');
    assert.equal((await extractCodeFromImage(META, bytes)).errorKind, 'signed_out');
    stubFetch(415, '{}');
    assert.equal((await extractCodeFromImage(META, bytes)).errorKind, 'unsupported');
    stubFetch(500, JSON.stringify({ error: "Couldn't reliably extract code from this image." }));
    r = await extractCodeFromImage(META, bytes);
    assert.equal(r.errorKind, 'unavailable', 'a failed model call is not blamed on the picture');

    stubFetch(200, JSON.stringify({ isReadable: false, confidence: 0, error: 'Image contains no readable source code.' }));
    r = await extractCodeFromImage(META, bytes);
    assert.equal(r.errorKind, 'unreadable');
    assert.equal(r.error, 'Image contains no readable source code.');

    (globalThis as any).fetch = async () => { throw new TypeError('Failed to fetch'); };
    assert.equal((await extractCodeFromImage(META, bytes)).errorKind, 'unavailable');

    assert.match(ocrErrorHint('too_large') || '', /screenshot|smaller/);
    assert.match(ocrErrorHint('unreadable') || '', /sharper|crop/);
    assert.equal(ocrErrorHint('limit'), undefined, 'the limit message already says what to do');
  });

  await test('8. Photos are shrunk to at most 2400 px on the long side', () => {
    assert.deepEqual(fitWithin(4032, 3024, 2400), { width: 2400, height: 1800 });
    assert.deepEqual(fitWithin(3024, 4032, 2400), { width: 1800, height: 2400 });
    assert.deepEqual(fitWithin(800, 600, 2400), { width: 800, height: 600 }, 'never enlarged');
  });

  await test('9. JPEG/WebP are always redrawn; a small PNG screenshot is sent as it is', async () => {
    assert.equal(needsRedraw('image/jpeg', 50_000, 800, 600), true, 'JPEG: turn upright, drop camera data');
    assert.equal(needsRedraw('image/webp', 50_000, 800, 600), true);
    assert.equal(needsRedraw('image/png', 90_000, 1800, 660), false);
    assert.equal(needsRedraw('image/png', OCR_MAX_IMAGE_BYTES + 1, 1800, 660), true);
    assert.equal(needsRedraw('image/png', 90_000, 3000, 2000), true);
    const png = await prepareImageForOcr(PNG_BYTES, 'image/png', 800, 600);
    assert.ok(png.ok && png.bytes === PNG_BYTES && !png.redrawn);
  });

  await test('10. A picture that can\'t be redrawn: a photo is never sent as it is; a PNG is if small enough', async () => {
    // No browser here, as when a browser can't open the picture.
    const photo = await prepareImageForOcr(new Uint8Array(2000), 'image/jpeg', 800, 600);
    assert.equal(!photo.ok && photo.reason, 'cant_open', 'a photo may hold where it was taken');
    const bigPng = await prepareImageForOcr(new Uint8Array(OCR_MAX_IMAGE_BYTES + 1), 'image/png', 1800, 660);
    assert.equal(!bigPng.ok && bigPng.reason, 'too_large');
    const cantOpen = failedPreparation('IMG_1.heic.jpg', 'cant_open');
    assert.equal(cantOpen.errorKind, 'cant_open');
    assert.equal(cantOpen.error, "This picture couldn't be opened.");
    assert.match(ocrErrorHint('cant_open') || '', /screenshot/);
    assert.equal(failedPreparation('a.jpg', 'too_large').errorKind, 'too_large');
  });

  await test('11. Several pictures at once are refused with a clear message', async () => {
    const two = await runPreflightPipeline([
      { name: 'a.png', bytes: PNG_BYTES },
      { name: 'b.png', bytes: PNG_BYTES },
    ]);
    assert.equal(two.overallStatus, 'rejected');
    assert.match(two.errorMessage || '', /one picture at a time/);
    assert.equal(two.refusedForUploadRule, true, 'shown as an upload rule, not as unsafe content');
    const one = await runPreflightPipeline([{ name: 'a.png', bytes: PNG_BYTES }]);
    assert.notEqual(one.overallStatus, 'rejected');
  });

  console.log(`Picture scans: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main();
