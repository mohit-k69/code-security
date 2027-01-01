import type { PostHog } from 'posthog-js';

/**
 * PostHog analytics.
 *
 * The PostHog library is large (about a third of the app's first download), and nothing on screen
 * needs it, so it is not part of the start-up download: it loads once the app is showing, and
 * only when VITE_POSTHOG_KEY is set. Calls made before it has loaded wait in a short queue and
 * are sent, in order, as soon as it is ready. Without a key every call does nothing.
 */
let client: PostHog | null = null;
let isInitialized = false;
let loadFailed = false;
let lastTrackedPath = '';
const pending: ((posthog: PostHog) => void)[] = [];
const MAX_PENDING = 100;

function isEnabled(): boolean {
  return typeof window !== 'undefined' && Boolean(import.meta.env.VITE_POSTHOG_KEY) && !loadFailed;
}

/** Runs `call` now if PostHog is ready, else once it has loaded (dropped when analytics is off). */
function withPostHog(call: (posthog: PostHog) => void): void {
  if (client) {
    call(client);
    return;
  }
  if (!isEnabled() || pending.length >= MAX_PENDING) return;
  pending.push(call);
}

/** Loads PostHog when the browser has a quiet moment after the app is on screen. */
function whenIdle(run: () => void): void {
  const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
  if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(run, { timeout: 4000 });
  else window.setTimeout(run, 1500);
}

/**
 * Initializes PostHog analytics singleton.
 * If VITE_POSTHOG_KEY is not defined, initialization is gracefully skipped.
 */
export function initPostHog(): void {
  if (isInitialized) {
    return;
  }

  if (typeof window === 'undefined') {
    return;
  }

  const posthogKey = import.meta.env.VITE_POSTHOG_KEY;
  const posthogHost = import.meta.env.VITE_POSTHOG_HOST || 'https://us.i.posthog.com';

  if (!posthogKey) {
    if (import.meta.env.DEV) {
      console.info('[PostHog] VITE_POSTHOG_KEY is not set. Analytics initialization skipped.');
    }
    return;
  }

  isInitialized = true;
  whenIdle(() => {
    import('posthog-js')
      .then(({ default: posthog }) => {
        posthog.init(posthogKey, {
          api_host: posthogHost,
          autocapture: false,
          capture_pageview: false,
          capture_pageleave: false,
          persistence: 'localStorage+cookie',
        });
        client = posthog;
        for (const call of pending.splice(0)) {
          try {
            call(posthog);
          } catch (err) {
            console.warn('[PostHog] Queued call failed:', err);
          }
        }
      })
      .catch((err) => {
        // Blocked by the browser or offline: analytics stays off, the app is not affected.
        loadFailed = true;
        pending.length = 0;
        console.warn('[PostHog] Could not load analytics:', err);
      });
  });
}

/**
 * Identify a logged-in user by their unique ID without sending sensitive PII.
 */
export function identifyUser(userId: string): void {
  if (!userId) return;
  withPostHog((posthog) => {
    try {
      posthog.identify(userId);
    } catch (err) {
      console.warn('[PostHog] Failed to identify user:', err);
    }
  });
}

/**
 * Reset user identity and session on logout.
 */
export function resetUser(): void {
  // Queued in order: calls made before the sign-out are still sent as the old user, then reset.
  withPostHog((posthog) => {
    try {
      posthog.reset();
    } catch (err) {
      console.warn('[PostHog] Failed to reset user session:', err);
    }
  });
}

/**
 * Explicitly track page views for SPA route/tab transitions while avoiding duplicate triggers.
 */
export function trackPageView(path: string, title?: string): void {
  if (path === lastTrackedPath) {
    return;
  }
  lastTrackedPath = path;

  // Read now, not when PostHog loads: by then the person may be on another page.
  const currentUrl = typeof window !== 'undefined' ? window.location.href : '';
  const pageTitle = title || (typeof document !== 'undefined' ? document.title : '');
  withPostHog((posthog) => {
    try {
      posthog.capture('$pageview', {
        $current_url: currentUrl,
        path,
        title: pageTitle,
      });
    } catch (err) {
      console.warn('[PostHog] Failed to capture pageview:', err);
    }
  });
}

/**
 * Safely capture a custom event with privacy-safe properties.
 */
export function trackEvent(eventName: string, properties?: Record<string, string | number | boolean | null | undefined>): void {
  withPostHog((posthog) => {
    try {
      posthog.capture(eventName, properties);
    } catch (err) {
      console.warn(`[PostHog] Failed to capture event "${eventName}":`, err);
    }
  });
}
