/**
 * Sign-in screen opening (src/lib/signInIntro.ts, src/Onboarding.tsx, index.css):
 *  1. The steps happen in the agreed order: words appear mid-screen, glide up while the options
 *     rise in, land, then flip away while the Cody sign drops in.
 *  2. An option the gliding words pass over starts rising only once the words are clear above it.
 *  3. The first two steps hold nothing once done (fill: backwards) and play nothing with Reduce Motion.
 *  4. An option can't be clicked or reached by Tab until it starts to show; finishing or cancelling
 *     the opening frees them all at once.
 *  5. The screen is wired to it (skipped when it opens with an error, ended by a later error), and
 *     neither the sign-in options nor the email form carry a Terms note.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  INTRO,
  INTRO_CSS_TIMING,
  CLEARANCE_PX,
  riseStartMs,
  welcomeBoxAt,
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

const arriveAt = INTRO.travelAt + INTRO.travelMs;

test('1. steps run in order: appear, hold, glide, land, then flip and drop', () => {
  assert(INTRO.appearAt + INTRO.appearMs < INTRO.travelAt, 'words must finish appearing before they glide');
  assert(INTRO.flipAt >= arriveAt + 300, 'words must rest in place for a beat before flipping');
  assert(INTRO.markAt > INTRO.flipAt && INTRO.wordAt > INTRO.markAt, 'the C drops after the flip starts, the word after the C');
  assert(INTRO_CSS_TIMING['--intro-flip-at'] === `${INTRO.flipAt}ms`, 'CSS flip start comes from INTRO');
  assert(INTRO_CSS_TIMING['--intro-mark-at'] === `${INTRO.markAt}ms`, 'CSS C start comes from INTRO');
  assert(INTRO_CSS_TIMING['--intro-word-at'] === `${INTRO.wordAt}ms`, 'CSS word start comes from INTRO');
});

// A phone-sized layout: the words rest at 162-196, the middle of the screen is 150 px lower.
const welcome: Box = { top: 162, bottom: 196, left: 50, right: 343 };
const fromY = 150;
const option = (top: number, height = 56): Box => ({ top, bottom: top + height, left: 24, right: 369 });

test('2. options below the words\' starting point rise as the glide begins', () => {
  assert(riseStartMs(welcome, fromY, option(420)) === INTRO.travelAt, 'an option well below starts with the glide');
});

test('3. options the words pass over wait until the words are clear above them', () => {
  for (const top of [220, 260, 300, 340]) {
    const start = riseStartMs(welcome, fromY, option(top));
    assert(start > INTRO.travelAt && start <= arriveAt, `option at ${top}: start ${start} must fall inside the glide`);
    // Where the words are at that moment (same curve as the animation): clear above the option.
    const curve = (s: number, p1: number, p2: number) => 3 * (1 - s) ** 2 * s * p1 + 3 * (1 - s) * s * s * p2 + s ** 3;
    let s = 0;
    while (curve(s, 0.65, 0.25) * INTRO.travelMs < start - INTRO.travelAt) s += 0.0005;
    const box = welcomeBoxAt(welcome, fromY, curve(s, 0, 1));
    assert(box.bottom + CLEARANCE_PX <= option(top).top + 1, `option at ${top}: words still over it (bottom ${box.bottom.toFixed(1)})`);
  }
  assert(riseStartMs(welcome, fromY, option(220)) > riseStartMs(welcome, fromY, option(340)), 'higher options rise later, following the words up');
});

test('4. options outside the words\' path (the computer side panel) rise as the glide begins', () => {
  assert(riseStartMs(welcome, fromY, { top: 300, bottom: 400, left: -600, right: -100 }) === INTRO.travelAt, 'side panel rises with the glide');
  assert(riseStartMs(welcome, -20, option(220)) === INTRO.travelAt, 'no glide up, nothing to wait for');
});

// A tiny stand-in for the page, enough for playSignInIntro.
type Call = { keyframes: Keyframe[]; options: KeyframeAnimationOptions; state: string[] };
function fakePage(reduceMotion: boolean) {
  const calls: Call[] = [];
  const timers = new Map<number, { ms: number; run: () => void }>();
  const cssAnimations: { animationName: string; finished: boolean; finish(): void }[] = [
    { animationName: 'cody-intro-flip', finished: false, finish() { this.finished = true; } },
    { animationName: 'cody-intro-drop', finished: false, finish() { this.finished = true; } },
  ];
  const element = (box: Box) => {
    const attributes = new Set<string>();
    return {
      attributes,
      getBoundingClientRect: () => ({ ...box, width: box.right - box.left, height: box.bottom - box.top }),
      hasAttribute: (name: string) => attributes.has(name),
      setAttribute: (name: string) => attributes.add(name),
      removeAttribute: (name: string) => attributes.delete(name),
      getAnimations: () => cssAnimations,
      animate: (keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
        const state: string[] = [];
        calls.push({ keyframes, options, state });
        return { finish: () => state.push('finished'), cancel: () => state.push('cancelled') } as unknown as Animation;
      },
    };
  };
  const slot = element({ top: 157, bottom: 201, left: 24, right: 369 });
  const words = element(welcome);
  const options = [option(220), option(290), option(360), option(430)].map(element);
  let nextTimer = 1;
  const page = {
    ownerDocument: {
      defaultView: {
        innerHeight: 658,
        matchMedia: () => ({ matches: reduceMotion }),
        setTimeout: (run: () => void, ms: number) => { timers.set(nextTimer, { ms, run }); return nextTimer++; },
        clearTimeout: (id: number) => timers.delete(id),
      },
    },
    querySelector: (selector: string) => (selector === '[data-intro-slot]' ? slot : selector === '[data-intro-welcome]' ? words : null),
    querySelectorAll: (selector: string) => (selector === '[data-intro-rise]' ? options : []),
  };
  return { page: page as unknown as HTMLElement, calls, options, timers, cssAnimations };
}

test('5. the words start mid-screen and larger, and land at their place at normal size', () => {
  const { page, calls } = fakePage(false);
  const { animations } = playSignInIntro(page);
  assert(animations.length === 5 && calls.length === 5, `expected the words + 4 options, got ${calls.length}`);
  const [first, , , last] = calls[0].keyframes;
  // Screen middle 329, slot middle 179: the words start 150 px lower, at 1.1x.
  assert(String(first.transform).includes('164px') && String(first.transform).includes('scale(1.1)'), `start: ${first.transform}`);
  assert(first.opacity === 0, 'the words fade in');
  assert(String(last.transform) === 'translate3d(0, 0, 0) scale(1)' && last.opacity === 1, `end: ${last.transform}`);
  assert(calls[0].options.delay === INTRO.appearAt, 'the words appear first');
  assert((calls[0].options.delay as number) + (calls[0].options.duration as number) === arriveAt, 'the words land at arriveAt');
});

test('6. nothing is held once done, so later style changes (disabled buttons) still show', () => {
  const { page, calls } = fakePage(false);
  playSignInIntro(page);
  for (const call of calls) assert(call.options.fill === 'backwards', `fill must be backwards, got ${call.options.fill}`);
  for (const call of calls.slice(1)) {
    const end = call.keyframes[call.keyframes.length - 1];
    assert(end.opacity === 1 && String(end.transform) === 'translate3d(0, 0, 0)', 'each option ends in its normal place');
  }
});

test('7. Reduce Motion: nothing plays', () => {
  const { page, calls } = fakePage(true);
  assert(playSignInIntro(page).animations.length === 0 && calls.length === 0, 'no animations with Reduce Motion');
});

test('8. an option can\'t be clicked or reached by Tab until it starts to show', () => {
  const { page, calls, options, timers } = fakePage(false);
  playSignInIntro(page);
  assert(options.every((o) => o.attributes.has('inert')), 'every option starts inert');
  assert(timers.size === options.length, 'one timer per option');
  const optionCalls = calls.slice(1);
  [...timers.values()].forEach((timer, i) => {
    assert(timer.ms === optionCalls[i].options.delay, `option ${i}: freed at ${timer.ms}, starts showing at ${optionCalls[i].options.delay}`);
    timer.run();
    assert(!options[i].attributes.has('inert'), `option ${i} freed by its timer`);
  });
});

test('9. finishing the opening frees every option and jumps every step to its end', () => {
  const { page, calls, options, timers, cssAnimations } = fakePage(false);
  playSignInIntro(page).finish();
  assert(options.every((o) => !o.attributes.has('inert')) && timers.size === 0, 'all options freed, timers cleared');
  assert(calls.every((call) => call.state.includes('finished')), 'steps 1 and 2 finished');
  assert(cssAnimations.every((a) => a.finished), 'the flip and drop finished too (logo in place)');
});

test('10. cancelling (screen closes) frees every option and clears the timers', () => {
  const { page, calls, options, timers } = fakePage(false);
  playSignInIntro(page).cancel();
  assert(options.every((o) => !o.attributes.has('inert')) && timers.size === 0, 'all options freed, timers cleared');
  assert(calls.every((call) => call.state.includes('cancelled')), 'animations cancelled');
});

test('11. the screen is wired to the intro, and the options carry no Terms note', () => {
  const read = (file: string) => fs.readFileSync(path.resolve(file), 'utf-8');
  const onboarding = read('src/Onboarding.tsx');
  assert(onboarding.includes('playSignInIntro(pageRef.current)'), 'Onboarding plays the intro');
  assert(onboarding.includes('useLayoutEffect('), 'played before the first paint');
  assert(onboarding.includes('data-intro-slot') && onboarding.includes('data-intro-welcome'), 'slot and words marked');
  assert(onboarding.includes('style={INTRO_CSS_TIMING as CSSProperties}'), 'CSS start times come from INTRO');
  assert(onboarding.includes('if (!pageRef.current || loadError) return;'), 'no opening when the screen opens with an error');
  assert(onboarding.includes("data-intro-off={loadError ? '' : undefined}"), 'the logo shows at once then');
  assert(onboarding.includes('if (emailError) introRef.current?.finish();'), 'a later error ends the opening');
  const css = read('src/index.css');
  assert(css.includes('[data-intro-off] .cody-intro-welcome { visibility: hidden; animation: none; }'), 'no opening: words hidden');
  for (const name of ['--intro-flip-at', '--intro-mark-at', '--intro-word-at']) {
    assert(css.includes(`var(${name})`), `index.css must start its step at var(${name})`);
  }
  const steps = read('src/components/auth/onboarding/OnboardingSteps.tsx');
  const optionsView = steps.slice(steps.indexOf('key="auth-options"'), steps.indexOf('key="auth-form"'));
  assert((optionsView.match(/data-intro-rise/g) || []).length >= 5, 'subtitle, GitHub, Google, OR and email rise in');
  assert(!optionsView.includes('Terms of Service'), 'no Terms note under Continue with email');
  assert(!steps.includes('Terms of Service') && !steps.includes('By continuing'), 'no Terms note on the email form either');
});

console.log(`\nSign-in intro: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
