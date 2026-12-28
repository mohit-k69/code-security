/**
 * The upload screen shows only the outcome: ready to review, or why not, in plain words.
 * It never shows how the upload was checked: no list of checks, no counts, and none of the
 * checks' own wording (which would tell people what Cody looks for).
 *
 * Each refusal below comes from the real upload checks (runPreflightPipeline).
 */
import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import JSZip from 'jszip';
import { runPreflightPipeline } from '../src/lib/upload/preflightPipeline';
import { describeRefusal, uploadOutcome, leftOutNote, CANT_REVIEW, NO_CODE } from '../src/lib/upload/uploadOutcome';
import { PreflightResult } from '../src/lib/upload/types';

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

type Input = { name: string; bytes: Uint8Array; size: number };
const text = (name: string, body: string): Input => {
  const bytes = new TextEncoder().encode(body);
  return { name, bytes, size: bytes.byteLength };
};
async function zip(name: string, entries: Record<string, string | Uint8Array>): Promise<Input> {
  const z = new JSZip();
  for (const [path, body] of Object.entries(entries)) z.file(path, body, { createFolders: false });
  const bytes = await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return { name, bytes, size: bytes.byteLength };
}
// A real 1x1 PNG.
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
const EXE = Uint8Array.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);

/** Words from the checks themselves: none may reach the screen. */
const INTERNAL_WORDS = /zip ?slip|traversal|decompression|bomb|symbolic|symlink|binary|signature|threat|null byte|reserved|quarantine|ratio|payload|sandbox|inert|preflight|policy|violation|masked|secret|suspicious|injection/i;

function shown(result: PreflightResult) {
  const r = describeRefusal(result);
  return { refusal: r, text: [r.title, r.message, r.hint ?? ''].join(' ') };
}

function assertPlain(result: PreflightResult, expectedTitle: string) {
  assert.equal(result.overallStatus, 'rejected', 'the checks refused it');
  const { refusal, text: t } = shown(result);
  assert.equal(refusal.title, expectedTitle, `title for: ${result.errorMessage}`);
  assert.ok(!INTERNAL_WORDS.test(t), `no check wording on screen: "${t}"`);
  if (result.errorMessage && !result.refusedForUploadRule) {
    assert.ok(!t.includes(result.errorMessage), 'the internal message is never shown as is');
  }
  const outcome = uploadOutcome(false, result);
  assert.equal(outcome.kind, 'refused');
}

async function main() {
  console.log('Upload screen: outcome only, never the checks');

  await test('1. An unsafe ZIP (path tricks) gets a plain "can\'t review", nothing more', async () => {
    const r = await runPreflightPipeline([await zip('project.zip', { '../../etc/evil.js': 'x', 'app.js': 'const a = 1;' })]);
    assertPlain(r, CANT_REVIEW.title);
    assert.deepEqual(describeRefusal(r), CANT_REVIEW);
  });

  await test('2. A ZIP that expands enormously gets the same plain answer', async () => {
    const r = await runPreflightPipeline([await zip('big.zip', { 'data.js': new Uint8Array(12 * 1024 * 1024) })]);
    assertPlain(r, r.errorMessage && /extracted-content/.test(r.errorMessage) ? 'Project Too Large' : CANT_REVIEW.title);
  });

  await test('3. A program or installer: says Cody doesn\'t open programs', async () => {
    const onlyExe = await runPreflightPipeline([await zip('tools.zip', { 'setup.exe': EXE })]);
    assertPlain(onlyExe, CANT_REVIEW.title);
    assert.match(describeRefusal(onlyExe).message, /programs or installers/);
    const mixed = await runPreflightPipeline([await zip('app.zip', { 'app.js': 'const a = 1;', 'setup.exe': EXE })]);
    assertPlain(mixed, CANT_REVIEW.title);
  });

  await test('4. Size and count limits say the limit and what to do', async () => {
    const bigZip = await zip('huge.zip', { 'a.js': 'x' });
    assertPlain(await runPreflightPipeline([{ ...bigZip, size: 30 * 1024 * 1024 }]), 'ZIP Too Large');
    assertPlain(await runPreflightPipeline([{ name: 'photo.png', bytes: PNG, size: 6 * 1024 * 1024 }]), 'Picture Too Large');
    const eleven = Array.from({ length: 11 }, (_, i) => text(`f${i}.js`, 'const a = 1;'));
    assertPlain(await runPreflightPipeline(eleven), 'Too Many Files');
    const many: Record<string, string> = {};
    for (let i = 0; i < 101; i++) many[`src/f${i}.js`] = `export const v${i} = ${i};`;
    const r101 = await runPreflightPipeline([await zip('many.zip', many)]);
    assertPlain(r101, 'Too Many Files');
    assert.match(describeRefusal(r101).message, /up to 100 code files/);
  });

  await test('5. Files Cody can\'t open, or with nothing to review', async () => {
    assertPlain(await runPreflightPipeline([text('broken.zip', 'PK\u0003\u0004 not really a zip')]), "Can't Open This ZIP");
    assertPlain(await runPreflightPipeline([text('picture.png', 'not a picture at all')]), "Can't Open This Picture");
    assertPlain(await runPreflightPipeline([text('notes.docx', 'hello')]), NO_CODE.title);
    const twoZips = [await zip('a.zip', { 'a.js': 'x' }), await zip('b.zip', { 'b.js': 'x' })];
    assertPlain(await runPreflightPipeline(twoZips), 'One ZIP at a Time');
  });

  await test('6. A file name that isn\'t allowed: asks to rename, without saying why', async () => {
    const r = await runPreflightPipeline([text('CON.js', 'const a = 1;')]);
    assertPlain(r, 'File Name Not Allowed');
  });

  await test('7. Two pictures at once: the upload rule, in its own plain words', async () => {
    const r = await runPreflightPipeline([{ name: 'a.png', bytes: PNG, size: PNG.byteLength }, { name: 'b.png', bytes: PNG, size: PNG.byteLength }]);
    assertPlain(r, 'One Picture at a Time');
    assert.match(describeRefusal(r).message, /one picture at a time/i);
  });

  await test('8. An unknown reason never leaks: the plain answer stands in', () => {
    const r = { overallStatus: 'rejected', errorMessage: 'Some new internal rule matched entry x', safeFiles: [] } as unknown as PreflightResult;
    assert.deepEqual(describeRefusal(r), CANT_REVIEW);
  });

  await test('9. A clean upload, or one with a key in it, is simply ready', async () => {
    const clean = await runPreflightPipeline([text('app.py', 'def add(a, b):\n    return a + b\n')]);
    assert.deepEqual(uploadOutcome(false, clean), { kind: 'ready' });
    const withKey = await runPreflightPipeline([text('config.js', `const key = "${'sk_live_'}${'51Habc'.padEnd(30, '9')}";\nexport default key;\n`)]);
    assert.notEqual(withKey.overallStatus, 'rejected');
    assert.deepEqual(uploadOutcome(false, withKey), { kind: 'ready' }, 'the report, not this screen, tells about keys');
  });

  await test('9b. Files left out of a review are mentioned, without naming any check', async () => {
    const big = text('bundle.js', 'x'.repeat(3 * 1024 * 1024));
    const r = await runPreflightPipeline([text('app.js', 'const a = 1;'), text('util.ts', 'export const b = 2;'), big]);
    assert.deepEqual(uploadOutcome(false, r), { kind: 'ready' });
    assert.equal(leftOutNote(r), '1 file left out: too large or not code');
    const z = await runPreflightPipeline([await zip('p.zip', { 'app.js': 'const a = 1;', 'notes.docx': 'x', 'logo.bin': 'y' })]);
    assert.equal(leftOutNote(z), '2 files left out: too large or not code');
    assert.equal(leftOutNote(await runPreflightPipeline([text('app.py', 'x = 1')])), undefined);
  });

  await test('10. Pictures: reading, no code, couldn\'t read, read', async () => {
    const pic = await runPreflightPipeline([{ name: 'image.png', bytes: PNG, size: PNG.byteLength }]);
    assert.equal(pic.uploadType, 'image');
    assert.deepEqual(uploadOutcome(true, null, { isRunning: true, isComplete: false }), { kind: 'checking', title: 'Reading the code in your picture…' });
    assert.deepEqual(uploadOutcome(true, null), { kind: 'checking', title: 'Checking your upload…' });
    const noCode = uploadOutcome(false, pic, { isRunning: false, isComplete: false, error: 'This picture has no code in it.', hint: 'Cody only scans pictures of code.', noCode: true });
    assert.deepEqual(noCode, { kind: 'refused', refusal: { title: 'No Code Found', message: 'This picture has no code in it.', hint: 'Cody only scans pictures of code.' } });
    const down = uploadOutcome(false, pic, { isRunning: false, isComplete: false, error: "Reading pictures isn't available right now." });
    assert.equal(down.kind === 'refused' && down.refusal.title, "Couldn't Read the Code");
    assert.deepEqual(uploadOutcome(false, pic, { isRunning: false, isComplete: true }), { kind: 'ready' });
  });

  await test('11. The screen\'s code has no checklist, counts or check names', () => {
    const view = fs.readFileSync('src/components/workflows/upload/UploadPreflightView.tsx', 'utf8');
    for (const word of ['Threat Gate', 'steps', 'Secrets', 'Suspicious', 'OCR', 'confidence', 'Reviewable', 'Excluded', 'findings', 'errorMessage', 'blockedViolations']) {
      assert.ok(!view.includes(word), `the upload screen does not show "${word}"`);
    }
    const workflow = fs.readFileSync('src/components/workflows/UploadWorkflow.tsx', 'utf8');
    assert.ok(!workflow.includes('onStepProgress'), 'no step-by-step progress is tracked for display');
  });

  console.log(`Upload screen: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main();
