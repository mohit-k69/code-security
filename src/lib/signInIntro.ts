/**
 * The sign-in screen's opening (src/Onboarding.tsx), played once each time the screen opens.
 *
 * 1. The Cody "C" appears on its own, larger, in the middle of the screen.
 * 2. The word "Cody" slides in from the right edge of the page and settles beside it. The C moves
 *    over to make room as the word arrives (same timing and curve, so the two never touch), and
 *    the pair ends up centred.
 * 3. The logo glides up to its place, shrinking to its normal size, and the sign-in options rise
 *    in from below under it, each one as soon as the logo has passed above it, so logo and
 *    buttons never cross. The buttons are in place as the logo lands.
 *
 * Every step moves only transform and opacity, as Web Animations, which the browser plays off the
 * main thread, so the page's own loading work cannot make it stutter. Nothing is held once done
 * (fill: backwards): each element returns to its normal style, which is its last frame. So a
 * disabled button still dims, and options shown again later (after Back) appear at once instead
 * of replaying. An option can't be clicked or reached by Tab until it starts to show (`inert`,
 * lifted by a timer rather than animated, so the movement itself stays off the main thread).
 */

/** Milliseconds from when the sign-in screen opens. */
export const INTRO = {
  /** The C starts to appear, mid-screen. */
  appearAt: 100,
  appearMs: 650,
  /** The word starts sliding in from the right edge... */
  slideAt: 750,
  /** ...and takes this long to settle beside the C. */
  slideMs: 1050,
  /** The word fades in over the first part of its slide. */
  wordFadeMs: 320,
  /** The logo starts gliding up... */
  travelAt: 2150,
  /** ...and takes this long to land. */
  travelMs: 1100,
  /** How long each option takes to rise into place. */
  riseMs: 640,
} as const;

/** How much larger the logo is in the middle of the screen than in its place. */
export const CENTER_SCALE = 1.4;
/** The C grows to full size from this, as it appears. */
const APPEAR_FROM_SCALE = 0.82;
/** Each option rises from this far below its place. */
const RISE_FROM_PX = 28;
/** Space kept between the gliding logo and an option before it starts to show. */
export const CLEARANCE_PX = 10;

const APPEAR_EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';
/** Quick entry, long soft settle. The C and the word share it, so the gap between them only shrinks. */
const SLIDE_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
/** Gentle start, long soft landing. Also used below to know where the logo is at each moment. */
const TRAVEL_CURVE = [0.65, 0, 0.25, 1] as const;
const TRAVEL_EASE = `cubic-bezier(${TRAVEL_CURVE.join(', ')})`;
const RISE_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

export interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** One coordinate of a CSS cubic-bezier curve (ends fixed at 0 and 1) at curve parameter s. */
function bezierAt(s: number, p1: number, p2: number): number {
  const u = 1 - s;
  return 3 * u * u * s * p1 + 3 * u * s * s * p2 + s * s * s;
}

/**
 * Where the logo is while gliding: `logo` is its box in place, `fromY` how far below it the
 * middle of the screen is, `progress` 0 = mid-screen (and larger), 1 = in place.
 */
export function logoBoxAt(logo: Box, fromY: number, progress: number): Box {
  const scale = CENTER_SCALE + (1 - CENTER_SCALE) * progress;
  const centerX = (logo.left + logo.right) / 2;
  const centerY = (logo.top + logo.bottom) / 2 + fromY * (1 - progress);
  const halfWidth = ((logo.right - logo.left) * scale) / 2;
  const halfHeight = ((logo.bottom - logo.top) * scale) / 2;
  return {
    top: centerY - halfHeight,
    bottom: centerY + halfHeight,
    left: centerX - halfWidth,
    right: centerX + halfWidth,
  };
}

const CURVE_STEPS = 200;

/**
 * When an option starts rising: as the glide begins, or, for an option the logo passes over on
 * its way up, once the logo is clear above it. Never later than the landing.
 */
export function riseStartMs(logo: Box, fromY: number, option: Box): number {
  const widest = logoBoxAt(logo, fromY, 0);
  const inPath = fromY > 0 && option.right > widest.left && option.left < widest.right;
  if (!inPath) return INTRO.travelAt;
  for (let i = 0; i <= CURVE_STEPS; i++) {
    const s = i / CURVE_STEPS;
    const box = logoBoxAt(logo, fromY, bezierAt(s, TRAVEL_CURVE[1], TRAVEL_CURVE[3]));
    if (box.bottom + CLEARANCE_PX <= option.top) {
      return INTRO.travelAt + Math.round(bezierAt(s, TRAVEL_CURVE[0], TRAVEL_CURVE[2]) * INTRO.travelMs);
    }
  }
  return INTRO.travelAt + INTRO.travelMs;
}

/**
 * Sideways starting points, in the logo's own (unscaled) pixels: `markFromX` puts the C in the
 * middle of the logo's spot (the middle of the screen, as the logo starts out), `wordFromX` puts
 * the word just past the right edge of the page (`pageRight`), with the logo at CENTER_SCALE.
 */
export function slideStarts(logo: Box, mark: Box, word: Box, pageRight: number): { markFromX: number; wordFromX: number } {
  const centerX = (logo.left + logo.right) / 2;
  return {
    markFromX: Math.round(centerX - (mark.left + mark.right) / 2),
    wordFromX: Math.ceil((pageRight - centerX) / CENTER_SCALE - (word.left - centerX)),
  };
}

function boxOf(element: Element): Box {
  const { top, bottom, left, right } = element.getBoundingClientRect();
  return { top, bottom, left, right };
}

export interface SignInIntro {
  /** The animations playing the opening. */
  readonly animations: Animation[];
  /** Jump to the end (e.g. an error needs showing). */
  finish(): void;
  /** Stop and undo it (the screen is closing). */
  cancel(): void;
}

const NOTHING_PLAYING: SignInIntro = { animations: [], finish() {}, cancel() {} };

/**
 * Plays the opening on the sign-in page: the logo is the element marked data-intro-logo, holding
 * the C (data-intro-mark) and the word (data-intro-word); the options are every element marked
 * data-intro-rise. Call it before the first paint (useLayoutEffect). Plays nothing when the
 * person asks for less motion.
 */
export function playSignInIntro(page: HTMLElement): SignInIntro {
  const view = page.ownerDocument.defaultView;
  if (!view || view.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return NOTHING_PLAYING;
  const logo = page.querySelector<HTMLElement>('[data-intro-logo]');
  const mark = page.querySelector<HTMLElement>('[data-intro-mark]');
  const word = page.querySelector<HTMLElement>('[data-intro-word]');
  if (!logo || !mark || !word || typeof logo.animate !== 'function') return NOTHING_PLAYING;

  // Read every position first, before anything starts to move.
  const logoBox = boxOf(logo);
  const fromY = Math.round(view.innerHeight / 2 - (logoBox.top + logoBox.bottom) / 2);
  const { markFromX, wordFromX } = slideStarts(logoBox, boxOf(mark), boxOf(word), view.innerWidth);
  const options = Array.from(page.querySelectorAll<HTMLElement>('[data-intro-rise]'));
  const optionStarts = options.map((option) => riseStartMs(logoBox, fromY, boxOf(option)));

  const logoMs = INTRO.travelAt + INTRO.travelMs - INTRO.appearAt;
  const midScreen = `translate3d(0, ${fromY}px, 0) scale(${CENTER_SCALE})`;
  const markMs = INTRO.slideAt + INTRO.slideMs - INTRO.appearAt;
  const markAside = `translate3d(${markFromX}px, 0, 0) scale(1)`;

  const animations = [
    // The whole logo: mid-screen and larger, then up to its place (step 3).
    logo.animate(
      [
        { offset: 0, transform: midScreen },
        { offset: (INTRO.travelAt - INTRO.appearAt) / logoMs, transform: midScreen, easing: TRAVEL_EASE },
        { offset: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
      ],
      { delay: INTRO.appearAt, duration: logoMs, fill: 'backwards' },
    ),
    // The C: appears alone in the middle (step 1), then moves over for the word (step 2).
    mark.animate(
      [
        {
          offset: 0,
          opacity: 0,
          transform: `translate3d(${markFromX}px, 0, 0) scale(${APPEAR_FROM_SCALE})`,
          easing: APPEAR_EASE,
        },
        { offset: INTRO.appearMs / markMs, opacity: 1, transform: markAside },
        { offset: (INTRO.slideAt - INTRO.appearAt) / markMs, opacity: 1, transform: markAside, easing: SLIDE_EASE },
        { offset: 1, opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
      ],
      { delay: INTRO.appearAt, duration: markMs, fill: 'backwards' },
    ),
    // The word: slides in from the right edge of the page (step 2).
    word.animate(
      [{ transform: `translate3d(${wordFromX}px, 0, 0)` }, { transform: 'translate3d(0, 0, 0)' }],
      { delay: INTRO.slideAt, duration: INTRO.slideMs, easing: SLIDE_EASE, fill: 'backwards' },
    ),
    word.animate([{ opacity: 0 }, { opacity: 1 }], {
      delay: INTRO.slideAt,
      duration: INTRO.wordFadeMs,
      easing: 'ease-out',
      fill: 'backwards',
    }),
  ];

  const timers: number[] = [];
  const madeInert: HTMLElement[] = [];
  options.forEach((option, i) => {
    animations.push(
      option.animate(
        [
          { opacity: 0, transform: `translate3d(0, ${RISE_FROM_PX}px, 0)` },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ],
        { delay: optionStarts[i], duration: INTRO.riseMs, easing: RISE_EASE, fill: 'backwards' },
      ),
    );
    if (!option.hasAttribute('inert')) {
      option.setAttribute('inert', '');
      madeInert.push(option);
      timers.push(view.setTimeout(() => option.removeAttribute('inert'), optionStarts[i]));
    }
  });

  const release = () => {
    timers.forEach((timer) => view.clearTimeout(timer));
    madeInert.forEach((option) => option.removeAttribute('inert'));
  };

  return {
    animations,
    finish() {
      release();
      animations.forEach((animation) => animation.finish());
    },
    cancel() {
      release();
      animations.forEach((animation) => animation.cancel());
    },
  };
}
