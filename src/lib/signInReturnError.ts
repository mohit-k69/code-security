/**
 * The error a sign-in provider (Google, GitHub) sends back in the address, e.g. `access_denied`
 * when someone cancels the sign-in.
 *
 * useAuth reads it and clears the address while the app is still loading, before the sign-in
 * screen exists (that screen loads lazily), so the screen could no longer see it and the message
 * was lost. useAuth now keeps it here for a short while; the sign-in screen reads it as it opens
 * and clears it once open, so it shows once.
 */

export interface SignInReturnError {
  /** The `error` value, e.g. access_denied. */
  code: string;
  /** The `error_description` value, e.g. "The user has denied your application access". */
  description: string;
}

/** Long enough for the app to finish loading; short enough that a stale error never shows later. */
export const KEEP_MS = 30_000;

let kept: { error: SignInReturnError; at: number } | null = null;

/** The provider's error in the address (query or #fragment), or null when there is none. */
export function signInErrorFromAddress(
  location: Pick<Location, 'search' | 'hash'> = window.location,
): SignInReturnError | null {
  const search = new URLSearchParams(location.search);
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  const code = search.get('error') || hash.get('error') || '';
  const description = search.get('error_description') || hash.get('error_description') || '';
  return code || description ? { code, description } : null;
}

/** Called by useAuth before it clears the address. */
export function keepSignInError(error: SignInReturnError, now: number = Date.now()): void {
  kept = { error, at: now };
}

/**
 * The error for the sign-in screen: still in the address, or kept by useAuth while fresh. Only
 * reads (safe to call while rendering); clearSignInError() marks it shown.
 */
export function pendingSignInError(
  location: Pick<Location, 'search' | 'hash'> = window.location,
  now: number = Date.now(),
): SignInReturnError | null {
  const fromKept = kept && now - kept.at <= KEEP_MS ? kept.error : null;
  return signInErrorFromAddress(location) || fromKept;
}

/** The sign-in screen has shown the kept error: it won't show again. */
export function clearSignInError(): void {
  kept = null;
}

/** What the sign-in screen says about it. */
export function signInErrorMessage(error: SignInReturnError): string {
  const cancelled =
    error.code.toLowerCase() === 'access_denied' || /denied|cancel/i.test(`${error.code} ${error.description}`);
  return cancelled ? 'Sign-in was cancelled.' : `Authentication error: ${error.description || error.code}`;
}
