import React from 'react';

type Loader<T> = () => Promise<{ default: T }>;

export type PreloadableComponent<T extends React.ComponentType<any>> = React.LazyExoticComponent<T> & {
  /** Starts downloading the screen's code now; safe to call any number of times. */
  preload: () => Promise<{ default: T }>;
};

/**
 * React.lazy with a preload() that fetches the screen's code ahead of time.
 *
 * Once the code is here, React renders the screen in the same frame as the tap, with no loading
 * spinner: React.lazy checks its loader's answer synchronously, so a loader that answers at once
 * (a ready-made thenable) never suspends. A failed download is forgotten, so the next
 * preload() or render tries again.
 */
export function lazyWithPreload<T extends React.ComponentType<any>>(load: Loader<T>): PreloadableComponent<T> {
  let loaded: { default: T } | null = null;
  let inFlight: Promise<{ default: T }> | null = null;

  const preload = () => {
    if (loaded) return Promise.resolve(loaded);
    if (!inFlight) {
      inFlight = load().then(
        (module) => {
          loaded = module;
          return module;
        },
        (error) => {
          inFlight = null;
          throw error;
        },
      );
    }
    return inFlight;
  };

  const Component = React.lazy(() => {
    if (loaded) {
      const ready = loaded;
      // Answers inside then(): React marks the screen as loaded before it would suspend.
      return { then: (resolve: (m: { default: T }) => void) => resolve(ready) } as unknown as Promise<{ default: T }>;
    }
    return preload();
  }) as PreloadableComponent<T>;
  Component.preload = preload;
  return Component;
}

/**
 * Downloads screens' code in the background, one after another, when the browser is idle, so the
 * first tap on each option shows it at once. Stops quietly on a failed download (the screen then
 * loads when it is opened, as before).
 */
export function preloadWhenIdle(screens: { preload: () => Promise<unknown> }[]): () => void {
  if (typeof window === 'undefined') return () => {};
  let cancelled = false;
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  let handle: number | null = null;
  const schedule = (run: () => void) => {
    handle = typeof w.requestIdleCallback === 'function'
      ? w.requestIdleCallback(run, { timeout: 2000 })
      : window.setTimeout(run, 200);
  };
  const next = (index: number) => {
    if (cancelled || index >= screens.length) return;
    schedule(() => {
      if (cancelled) return;
      screens[index].preload().then(() => next(index + 1), () => {});
    });
  };
  next(0);
  return () => {
    cancelled = true;
    if (handle === null) return;
    if (typeof w.cancelIdleCallback === 'function') w.cancelIdleCallback(handle);
    else window.clearTimeout(handle);
  };
}
