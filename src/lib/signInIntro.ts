/**
 * The sign-in screen's opening (src/Onboarding.tsx), played once each time the screen opens.
 *
 * 1. "Welcome to Cody" fades in, a little larger, in the middle of the screen.
 * 2. It glides up to its place. The sign-in options rise in from below behind it, each one as
 *    soon as the words have passed above it, so words and buttons never cross. The buttons are
 *    in place as the words land.
 * 3. A beat later the words flip forward and down, and the Cody sign drops into their place
 *    (index.css, .cody-intro-*, started at the times INTRO_CSS_TIMING hands to the CSS).
 *
 * Steps 1 and 2 depend on where things sit on this screen, so they are measured and played here
 * as Web Animations; step 3 is plain CSS. Every step moves only transform and opacity, which the
 * browser animates off the main thread, so the page's own loading work cannot make it stutter.
 * Steps 1 and 2 hold nothing once done (fill: backwards): each element returns to its normal
 * style, which is its last frame. So a disabled button still dims, and options shown again later
 * (after Back) appear at once instead of replaying. An option can't be clicked or reached by Tab
 * until it starts to show (`inert`, lifted by a timer rather than animated, so the movement
 * itself stays off the main thread).
 */

/** Milliseconds from when the sign-in screen opens. */
export const INTRO = {
  /** The words start fading in, mid-screen. */
  appearAt: 100,
  appearMs: 550,
  /** The words start gliding up... */
  travelAt: 1250,
  /** ...and take this long to land. */
  travelMs: 1100,
  /** How long each option takes to rise into place. */
  riseMs: 640,
  /** The words flip away (CSS). */
  flipAt: 2850,
  /** The Cody sign starts to drop (CSS). */
  markAt: 3330,
  /** The word "Cody" starts to drop (CSS). */
  wordAt: 3420,
} as const;

/** Start times for the CSS part (step 3), set as variables on the intro's spot. */
export const INTRO_CSS_TIMING: Record<string, string> = {
  '--intro-flip-at': `${INTRO.flipAt}ms`,
  '--intro-mark-at': `${INTRO.markAt}ms`,
  '--intro-word-at': `${INTRO.wordAt}ms`,
};

/** How much larger the words are in the middle of the screen than in their place. */
export const CENTER_SCALE = 1.1;
/** The words fade in while floating up this far. */
const APPEAR_FROM_PX = 14;
/** Each option rises from this far below its place. */
const RISE_FROM_PX = 28;
/** Space kept between the gliding words and an option before it starts to show. */
export const CLEARANCE_PX = 10;

const APPEAR_EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';
/** Gentle start, long soft landing. Also used below to know where the words are at each moment. */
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
 * Where the words are while gliding: `welcome` is their box in place, `fromY` how far below it
 * the middle of the screen is, `progress` 0 = mid-screen (and larger), 1 = in place.
 */
export function welcomeBoxAt(welcome: Box, fromY: number, progress: number): Box {
  const scale = CENTER_SCALE + (1 - CENTER_SCALE) * progress;
  const centerX = (welcome.left + welcome.right) / 2;
  const centerY = (welcome.top + welcome.bottom) / 2 + fromY * (1 - progress);
  const halfWidth = ((welcome.right - welcome.left) * scale) / 2;
  const halfHeight = ((welcome.bottom - welcome.top) * scale) / 2;
  return {
    top: centerY - halfHeight,
    bottom: centerY + halfHeight,
    left: centerX - halfWidth,
    right: centerX + halfWidth,
  };
}

const CURVE_STEPS = 200;

/**
 * When an option starts rising: as the glide begins, or, for an option the words pass over on
 * their way up, once the words are clear above it. Never later than the landing.
 */
export function riseStartMs(welcome: Box, fromY: number, option: Box): number {
  const widest = welcomeBoxAt(welcome, fromY, 0);
  const inPath = fromY > 0 && option.right > widest.left && option.left < widest.right;
  if (!inPath) return INTRO.travelAt;
  for (let i = 0; i <= CURVE_STEPS; i++) {
    const s = i / CURVE_STEPS;
    const box = welcomeBoxAt(welcome, fromY, bezierAt(s, TRAVEL_CURVE[1], TRAVEL_CURVE[3]));
    if (box.bottom + CLEARANCE_PX <= option.top) {
      return INTRO.travelAt + Math.round(bezierAt(s, TRAVEL_CURVE[0], TRAVEL_CURVE[2]) * INTRO.travelMs);
    }
  }
  return INTRO.travelAt + INTRO.travelMs;
}

function boxOf(element: Element): Box {
  const { top, bottom, left, right } = element.getBoundingClientRect();
  return { top, bottom, left, right };
}

export interface SignInIntro {
  /** The animations playing steps 1 and 2. */
  readonly animations: Animation[];
  /** Jump to the end of the whole opening, step 3 included (e.g. an error needs showing). */
  finish(): void;
  /** Stop and undo it (the screen is closing). */
  cancel(): void;
}

const NOTHING_PLAYING: SignInIntro = { animations: [], finish() {}, cancel() {} };

/**
 * Plays steps 1 and 2 on the sign-in page: the words are the element marked data-intro-welcome
 * (inside data-intro-slot, its resting spot), the options every element marked data-intro-rise.
 * Call it before the first paint (useLayoutEffect). Plays nothing when the person asks for less
 * motion.
 */
export function playSignInIntro(page: HTMLElement): SignInIntro {
  const view = page.ownerDocument.defaultView;
  if (!view || view.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return NOTHING_PLAYING;
  const slot = page.querySelector('[data-intro-slot]');
  const welcome = page.querySelector<HTMLElement>('[data-intro-welcome]');
  if (!slot || !welcome || typeof welcome.animate !== 'function') return NOTHING_PLAYING;

  // Read every position first, before anything starts to move.
  const slotBox = boxOf(slot);
  const fromY = Math.round(view.innerHeight / 2 - (slotBox.top + slotBox.bottom) / 2);
  const welcomeBox = boxOf(welcome);
  const options = Array.from(page.querySelectorAll<HTMLElement>('[data-intro-rise]'));
  const optionStarts = options.map((option) => riseStartMs(welcomeBox, fromY, boxOf(option)));

  const welcomeMs = INTRO.travelAt + INTRO.travelMs - INTRO.appearAt;
  const at = (ms: number) => (ms - INTRO.appearAt) / welcomeMs;
  const midScreen = `translate3d(0, ${fromY}px, 0) scale(${CENTER_SCALE})`;

  const animations = [
    welcome.animate(
      [
        {
          offset: 0,
          opacity: 0,
          transform: `translate3d(0, ${fromY + APPEAR_FROM_PX}px, 0) scale(${CENTER_SCALE})`,
          easing: APPEAR_EASE,
        },
        { offset: at(INTRO.appearAt + INTRO.appearMs), opacity: 1, transform: midScreen },
        { offset: at(INTRO.travelAt), opacity: 1, transform: midScreen, easing: TRAVEL_EASE },
        { offset: 1, opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
      ],
      { delay: INTRO.appearAt, duration: welcomeMs, fill: 'backwards' },
    ),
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
      slot.getAnimations?.({ subtree: true })
        .filter((animation) => String((animation as CSSAnimation).animationName).startsWith('cody-intro'))
        .forEach((animation) => animation.finish());
    },
    cancel() {
      release();
      animations.forEach((animation) => animation.cancel());
    },
  };
}
