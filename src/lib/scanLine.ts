import { useSyncExternalStore } from 'react';

/**
 * The scan waiting line, as the app sees it. When too many scans are running at once, the
 * scan server answers "queued" with a place in line instead of starting the scan. The app
 * then waits and asks again by itself (the person does nothing), and this store holds the
 * place in line so a notice can show it on any screen.
 */

export interface ScanLinePlace {
  position: number;
}

const waits = new Map<symbol, number>();
const listeners = new Set<() => void>();
let snapshot: ScanLinePlace | null = null;

function publish() {
  const positions = [...waits.values()];
  const position = positions.length > 0 ? Math.min(...positions) : null;
  if ((snapshot?.position ?? null) === position) return;
  snapshot = position === null ? null : { position };
  listeners.forEach((listener) => listener());
}

export function getScanLinePlace(): ScanLinePlace | null {
  return snapshot;
}

export function subscribeScanLine(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The place in line of a scan this tab is waiting to start, or null when none is waiting. */
export function useScanLinePlace(): ScanLinePlace | null {
  return useSyncExternalStore(subscribeScanLine, getScanLinePlace, () => null);
}

// Give up after this long in line (the server keeps the place only while the tab asks).
const MAX_WAIT_MS = 20 * 60 * 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface InvokeResult {
  data: any;
  error: any;
}

async function readErrorBody(error: any): Promise<any> {
  const context = error?.context;
  if (!context || typeof context !== 'object') return null;
  try {
    return typeof context.clone === 'function' ? await context.clone().json() : null;
  } catch {
    return null;
  }
}

/**
 * Calls a scan function and, while the server answers "queued", waits the time it asks
 * (plus a random second, so waiting screens don't all ask at the same moment) and calls
 * again, in order, until the scan starts or fails. Any other answer is returned as is.
 */
export async function invokeWaitingInLine(
  call: () => Promise<InvokeResult>,
  options: { sleep?: (ms: number) => Promise<unknown>; now?: () => number; random?: () => number } = {},
): Promise<InvokeResult> {
  const wait = options.sleep ?? sleep;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const id = Symbol('scan-wait');
  const startedAt = now();
  let waited = false;
  try {
    for (;;) {
      let result: InvokeResult;
      try {
        result = await call();
      } catch (err) {
        return { data: null, error: err };
      }

      const data = result?.data;
      if (!result?.error && data && data.queued === true) {
        waited = true;
        waits.set(id, Math.max(1, Number(data.position) || 1));
        publish();
        if (now() - startedAt > MAX_WAIT_MS) {
          return {
            data: null,
            error: new Error('The wait to start your scan is taking too long. Please try again in a few minutes.'),
          };
        }
        const seconds = Math.min(15, Math.max(2, Number(data.retryAfterSeconds) || 5));
        await wait(seconds * 1000 + random() * 1000);
        continue;
      }

      // Asking about the place too often got a short "wait N seconds": wait, keep the place.
      if (waited && result?.error && result.error?.context?.status === 429) {
        const body = await readErrorBody(result.error);
        if (body?.code === 'RATE_LIMITED' && now() - startedAt <= MAX_WAIT_MS) {
          const seconds = Math.min(30, Math.max(2, Number(body.retryAfterSeconds) || 5));
          await wait(seconds * 1000 + random() * 1000);
          continue;
        }
      }
      return result;
    }
  } finally {
    waits.delete(id);
    publish();
  }
}
