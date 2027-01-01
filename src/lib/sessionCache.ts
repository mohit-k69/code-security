/**
 * Answers kept in memory for the signed-in person: connection states, repository lists and pull
 * request lists. Reopening a screen shows what it showed last time straight away, and a fresh copy
 * loads quietly behind it, so a tap never waits on a list it has already seen.
 *
 * - Every key starts with the user's id, so one account never sees another's answers.
 * - Nothing is written to disk; signing out clears it all (clearSessionCache).
 * - Two screens asking for the same thing at once share one request (loadShared).
 */
type Entry = { value: unknown; at: number };

const entries = new Map<string, Entry>();
const inFlight = new Map<string, Promise<unknown>>();
// Bumped by clearSessionCache: an answer to a request started before it is not kept.
let generation = 0;

const fullKey = (userId: string, key: string) => `${userId}|${key}`;

/** The kept answer, if there is one no older than maxAgeMs. */
export function readCache<T>(userId: string | null | undefined, key: string, maxAgeMs = Infinity): T | undefined {
  if (!userId) return undefined;
  const entry = entries.get(fullKey(userId, key));
  if (!entry || Date.now() - entry.at > maxAgeMs) return undefined;
  return entry.value as T;
}

export function writeCache(userId: string | null | undefined, key: string, value: unknown): void {
  if (!userId) return;
  entries.set(fullKey(userId, key), { value, at: Date.now() });
}

/** Forgets the answers whose key starts with `prefix` (e.g. "gitlab:" after a disconnect). */
export function dropCache(userId: string | null | undefined, prefix: string): void {
  if (!userId) return;
  const start = fullKey(userId, prefix);
  for (const key of Array.from(entries.keys())) if (key.startsWith(start)) entries.delete(key);
  for (const key of Array.from(inFlight.keys())) if (key.startsWith(start)) inFlight.delete(key);
}

/** Sign-out or account switch: forget everything. */
export function clearSessionCache(): void {
  entries.clear();
  inFlight.clear();
  generation += 1;
}

/**
 * Runs `load` and keeps its answer. A caller that asks while the same request is running gets that
 * request's answer instead of starting another. `force` always starts a new request (after a scan,
 * when the running one may predate it). Failures are not kept.
 */
export function loadShared<T>(
  userId: string | null | undefined,
  key: string,
  load: () => Promise<T>,
  { force = false }: { force?: boolean } = {},
): Promise<T> {
  if (!userId) return load();
  const k = fullKey(userId, key);
  const running = inFlight.get(k);
  if (running && !force) return running as Promise<T>;
  const startedIn = generation;
  const request: Promise<T> = load().then(
    (value) => {
      if (generation === startedIn && inFlight.get(k) === request) entries.set(k, { value, at: Date.now() });
      return value;
    },
  ).finally(() => {
    if (inFlight.get(k) === request) inFlight.delete(k);
  });
  inFlight.set(k, request);
  return request;
}
