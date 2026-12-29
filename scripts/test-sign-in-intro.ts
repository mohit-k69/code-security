/**
 * Sign-in screen opening (src/lib/signInIntro.ts, src/Onboarding.tsx):
 *  1. The steps happen in the agreed order: the C appears alone mid-screen, the word slides in from
 *     the right edge to sit beside it, then the logo glides up while the options rise in under it.
 *  2. The word starts past the right edge of the page, the C in the middle, and the two never touch.
 *  3. An option the gliding logo passes over starts rising only once the logo is clear above it.
 *  4. Nothing is held once done (fill: backwards), and nothing plays with Reduce Motion.
 *  5. An option can't be clicked or reached by Tab until it starts to show; finishing or cancelling
 *     the opening frees them all at once.
 *  6. The screen is wired to it (skipped when it opens with an error, ended by a later error), with
 *     no "Welcome to Cody" left, and no Terms note under the options or on the email form.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  INTRO,
  CENTER_SCALE,
  CLEARANCE_PX,
  riseStartMs,
  logoBoxAt,
  slideStarts,
  playSignInIntro,
  type Box,
} from '../src/lib/signInIntro';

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

const landAt = INTRO.travelAt + INTRO.travelMs;
const slideEndAt = INTRO.slideAt + INTRO.slideMs;

test('1. steps run in order: C appears, word slides in, a beat, then the logo glides up', () => {
  assert(INTRO.appearAt + INTRO.appearMs <= INTRO.slideAt, 'the C must be in before the word comes');
  assert(INTRO.wordFadeMs < INTRO.slideMs, 'the word is fully visible well before it settles');
  assert(INTRO.travelAt >= slideEndAt + 300, 'the logo must rest mid-screen for a beat before gliding up');
});

// A phone-sized layout (393 x 658): the logo rests at 163-197, centred at x 196.5; the middle of
// the screen is 149 px lower.
const pageWidth = 393;
const logo: Box = { top: 163, bottom: 197, left: 134, right: 259 };
const mark: Box = { top: 163, bottom: 197, left: 134, right: 168 };
const word: Box = { top: 165, bottom: 196, left: 180, right: 259 };
const fromY = 149;
const option = (top: number, height = 56): Box => ({ top, bottom: top + height, left: 24, right: 369 });

test('2. the C starts in the middle, the word just past the right edge, and they never touch', () => {
  const { markFromX, wordFromX } = slideStarts(logo, mark, word, pageWidth);
  const center = (logo.left + logo.right) / 2;
  assert(Math.abs(mark.left + markFromX + (mark.right - mark.left) / 2 - center) <= 0.5, 'the C sits in the middle at first');
  // The logo is CENTER_SCALE larger around its centre while the word slides in.
  const wordLeftOnScreen = center + CENTER_SCALE * (word.left + wordFromX - center);
  assert(wordLeftOnScreen >= pageWidth && wordLeftOnScreen < pageWidth + 2, `the word starts just past the edge (${wordLeftOnScreen.toFixed(1)})`);
  // Both move on the same curve over the same time, so at progress p each is (1 - p) of the way back.
  const restingGap = word.left - mark.right;
  for (let p = 0; p <= 1; p += 0.01) {
    const gap = word.left + wordFromX * (1 - p) - (mark.right + markFromX * (1 - p));
    assert(gap >= restingGap - 1e-9, `the word would touch the C at p=${p.toFixed(2)}`);
  }
});

test('3. options below the logo\'s starting point rise as the glide begins', () => {
  assert(riseStartMs(logo, fromY, option(420)) === INTRO.travelAt, 'an option well below starts with the glide');
});

test('4. options the logo passes over wait until the logo is clear above them', () => {
  for (const top of [215, 250, 285, 320]) {
    const start = riseStartMs(logo, fromY, option(top));
    assert(start > INTRO.travelAt && start <= landAt, `option at ${top}: start ${start} must fall inside the glide`);
    // Where the logo is at that moment (same curve as the animation): clear above the option.
    const curve = (s: number, p1: number, p2: number) => 3 * (1 - s) ** 2 * s * p1 + 3 * (1 - s) * s * s * p2 + s ** 3;
    let s = 0;
    while (curve(s, 0.65, 0.25) * INTRO.travelMs < start - INTRO.travelAt) s += 0.0005;
    const box = logoBoxAt(logo, fromY, curve(s, 0, 1));
    assert(box.bottom + CLEARANCE_PX <= option(top).top + 1, `option at ${top}: logo still over it (bottom ${box.bottom.toFixed(1)})`);
  }
  assert(riseStartMs(logo, fromY, option(215)) > riseStartMs(logo, fromY, option(320)), 'higher options rise later, following the logo up');
});

test('5. options outside the logo\'s path (the computer side panel) rise as the glide begins', () => {
  assert(riseStartMs(logo, fromY, { top: 300, bottom: 400, left: -600, right: -100 }) === INTRO.travelAt, 'side panel rises with the glide');
  assert(riseStartMs(logo, -20, option(220)) === INTRO.travelAt, 'no glide up, nothing to wait for');
});

// A tiny stand-in for the page, enough for playSignInIntro.
type Call = { target: string; keyframes: Keyframe[]; options: KeyframeAnimationOptions; state: string[] };
function fakePage(reduceMotion: boolean) {
  const calls: Call[] = [];
  const timers = new Map<number, { ms: number; run: () => void }>();
  const element = (name: string, box: Box) => {
    const attributes = new Set<string>();
    return {
      attributes,
      getBoundingClientRect: () => ({ ...box, width: box.right - box.left, height: box.bottom - box.top }),
      hasAttribute: (attr: string) => attributes.has(attr),
      setAttribute: (attr: string) => attributes.add(attr),
      removeAttribute: (attr: string) => attributes.delete(attr),
      animate: (keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
        const state: string[] = [];
        calls.push({ target: name, keyframes, options, state });
        return { finish: () => state.push('finished'), cancel: () => state.push('cancelled') } as unknown as Animation;
      },
    };
  };
  const parts: Record<string, ReturnType<typeof element>> = {
    '[data-intro-logo]': element('logo', logo),
    '[data-intro-mark]': element('mark', mark),
    '[data-intro-word]': element('word', word),
  };
  const options = [option(215), option(285), option(355), option(425)].map((box, i) => element(`option${i}`, box));
  let nextTimer = 1;
  const page = {
    ownerDocument: {
      defaultView: {
        innerHeight: 658,
        innerWidth: pageWidth,
        matchMedia: () => ({ matches: reduceMotion }),
        setTimeout: (run: () => void, ms: number) => { timers.set(nextTimer, { ms, run }); return nextTimer++; },
        clearTimeout: (id: number) => timers.delete(id),
      },
    },
    querySelector: (selector: string) => parts[selector] ?? null,
    querySelectorAll: (selector: string) => (selector === '[data-intro-rise]' ? options : []),
  };
  return { page: page as unknown as HTMLElement, calls, options, timers };
}
const end = (call: Call) => (call.options.delay as number) + (call.options.duration as number);

test('6. the logo starts mid-screen and larger with the C alone, and lands in its place', () => {
  const { page, calls } = fakePage(false);
  const { animations } = playSignInIntro(page);
  assert(animations.length === 8 && calls.length === 8, `expected logo, C, word x2 + 4 options, got ${calls.length}`);
  const [logoCall, markCall, wordMove, wordFade] = calls;
  assert(logoCall.target === 'logo' && markCall.target === 'mark' && wordMove.target === 'word' && wordFade.target === 'word', 'targets');
  // Screen middle 329, logo middle 180: the logo starts 149 px lower, at CENTER_SCALE.
  assert(String(logoCall.keyframes[0].transform) === `translate3d(0, 149px, 0) scale(${CENTER_SCALE})`, `logo start: ${logoCall.keyframes[0].transform}`);
  assert(String(logoCall.keyframes[logoCall.keyframes.length - 1].transform) === 'translate3d(0, 0, 0) scale(1)', 'logo lands at normal size');
  assert(logoCall.options.delay === INTRO.appearAt && end(logoCall) === landAt, 'the logo lands at landAt');
  const { markFromX, wordFromX } = slideStarts(logo, mark, word, pageWidth);
  assert(markCall.keyframes[0].opacity === 0 && String(markCall.keyframes[0].transform).startsWith(`translate3d(${markFromX}px, 0, 0)`), 'the C fades in, in the middle');
  assert(markCall.options.delay === INTRO.appearAt, 'the C appears first');
  assert(String(wordMove.keyframes[0].transform) === `translate3d(${wordFromX}px, 0, 0)`, 'the word starts past the right edge');
  assert(wordFade.keyframes[0].opacity === 0 && wordFade.options.delay === INTRO.slideAt, 'the word fades in as it slides');
  // The C makes room on the same curve and in the same time as the word slides (so they never touch).
  const markSlide = markCall.keyframes[markCall.keyframes.length - 2];
  assert(markSlide.easing === wordMove.options.easing, 'same curve for the C and the word');
  assert(Math.abs((markSlide.offset as number) * (markCall.options.duration as number) + INTRO.appearAt - INTRO.slideAt) < 1e-6, 'the C starts moving as the word does');
  assert(end(markCall) === slideEndAt && wordMove.options.delay === INTRO.slideAt && end(wordMove) === slideEndAt, 'and both settle together');
  assert(String(markCall.keyframes[markCall.keyframes.length - 1].transform) === 'translate3d(0, 0, 0) scale(1)', 'the C ends in its place');
  assert(String(wordMove.keyframes[1].transform) === 'translate3d(0, 0, 0)', 'the word ends in its place');
});

test('7. nothing is held once done, so later style changes (disabled buttons) still show', () => {
  const { page, calls } = fakePage(false);
  playSignInIntro(page);
  for (const call of calls) assert(call.options.fill === 'backwards', `${call.target}: fill must be backwards, got ${call.options.fill}`);
  for (const call of calls.slice(4)) {
    const last = call.keyframes[call.keyframes.length - 1];
    assert(last.opacity === 1 && String(last.transform) === 'translate3d(0, 0, 0)', 'each option ends in its normal place');
    assert((call.options.delay as number) >= INTRO.travelAt, 'options rise only as the logo moves up');
  }
});

test('8. Reduce Motion: nothing plays', () => {
  const { page, calls } = fakePage(true);
  assert(playSignInIntro(page).animations.length === 0 && calls.length === 0, 'no animations with Reduce Motion');
});

test('9. an option can\'t be clicked or reached by Tab until it starts to show', () => {
  const { page, calls, options, timers } = fakePage(false);
  playSignInIntro(page);
  assert(options.every((o) => o.attributes.has('inert')), 'every option starts inert');
  assert(timers.size === options.length, 'one timer per option');
  const optionCalls = calls.slice(4);
  [...timers.values()].forEach((timer, i) => {
    assert(timer.ms === optionCalls[i].options.delay, `option ${i}: freed at ${timer.ms}, starts showing at ${optionCalls[i].options.delay}`);
    timer.run();
    assert(!options[i].attributes.has('inert'), `option ${i} freed by its timer`);
  });
});

test('10. finishing the opening frees every option and jumps every step to its end', () => {
  const { page, calls, options, timers } = fakePage(false);
  playSignInIntro(page).finish();
  assert(options.every((o) => !o.attributes.has('inert')) && timers.size === 0, 'all options freed, timers cleared');
  assert(calls.every((call) => call.state.includes('finished')), 'every animation finished (logo in place)');
});

test('11. cancelling (screen closes) frees every option and clears the timers', () => {
  const { page, calls, options, timers } = fakePage(false);
  playSignInIntro(page).cancel();
  assert(options.every((o) => !o.attributes.has('inert')) && timers.size === 0, 'all options freed, timers cleared');
  assert(calls.every((call) => call.state.includes('cancelled')), 'animations cancelled');
});

test('12. the screen is wired to the opening, with no "Welcome to Cody" and no Terms notes', () => {
  const read = (file: string) => fs.readFileSync(path.resolve(file), 'utf-8');
  const onboarding = read('src/Onboarding.tsx');
  assert(onboarding.includes('playSignInIntro(pageRef.current)'), 'Onboarding plays the opening');
  assert(onboarding.includes('useLayoutEffect('), 'played before the first paint');
  for (const marker of ['data-intro-logo', 'data-intro-mark', 'data-intro-word']) {
    assert(onboarding.includes(marker), `${marker} marked`);
  }
  assert(onboarding.includes('<h2 data-intro-logo'), 'the logo is the screen\'s heading');
  assert(onboarding.includes('overflow-x-hidden'), 'the panel clips sideways, so the word can start past the edge');
  assert(onboarding.includes('if (!pageRef.current || loadError) return;'), 'no opening when the screen opens with an error');
  assert(onboarding.includes('if (emailError) introRef.current?.finish();'), 'a later error ends the opening');
  const steps = read('src/components/auth/onboarding/OnboardingSteps.tsx');
  assert(!/welcome to cody/i.test(onboarding + steps), 'no "Welcome to Cody" left on the screen');
  assert(!read('src/index.css').includes('cody-intro'), 'the old flip and drop are gone');
  const optionsView = steps.slice(steps.indexOf('key="auth-options"'), steps.indexOf('key="auth-form"'));
  assert((optionsView.match(/data-intro-rise/g) || []).length >= 5, 'subtitle, GitHub, Google, OR and email rise in');
  assert(!optionsView.includes('Terms of Service'), 'no Terms note under Continue with email');
  assert(!steps.includes('Terms of Service') && !steps.includes('By continuing'), 'no Terms note on the email form either');
});

console.log(`\nSign-in intro: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
