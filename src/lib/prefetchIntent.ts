import type React from 'react';

// A mouse resting this long on something counts as about to open it (passing over does not).
const HOVER_MS = 200;
// Loads started by resting the mouse, at most, in any minute: reading down a long list of
// repositories must not turn into a request per card (each one asks GitHub, GitLab or Bitbucket).
const HOVER_LOADS_PER_MINUTE = 6;

let hoverTimer: number | null = null;
const hoverLoads: number[] = [];

function clearHoverTimer() {
  if (hoverTimer !== null) {
    window.clearTimeout(hoverTimer);
    hoverTimer = null;
  }
}

function hoverBudgetLeft(now: number): boolean {
  while (hoverLoads.length > 0 && now - hoverLoads[0] > 60_000) hoverLoads.shift();
  return hoverLoads.length < HOVER_LOADS_PER_MINUTE;
}

/**
 * Handlers for something that opens a slow-to-load view (a repository's pull requests, a saved
 * report): `run` starts that load when the person is about to open it, so it is ready, or
 * nearly, on the click. A mouse resting on it for a moment counts; a mouse or pen press counts
 * at once, a little before the click itself. `run` returns whether it started a request (false when the
 * data is already here or on its way), so only real requests count against the hover limit.
 */
export function prefetchIntent(run: () => boolean) {
  return {
    onPointerEnter: (event: React.PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      clearHoverTimer();
      hoverTimer = window.setTimeout(() => {
        hoverTimer = null;
        const now = Date.now();
        if (!hoverBudgetLeft(now)) return;
        if (run()) hoverLoads.push(now);
      }, HOVER_MS);
    },
    onPointerLeave: clearHoverTimer,
    onPointerDown: (event: React.PointerEvent) => {
      clearHoverTimer();
      // Not a finger: on a phone a touch that lands on a card is often the start of a scroll.
      if (event.pointerType !== 'touch') run();
    },
  };
}
