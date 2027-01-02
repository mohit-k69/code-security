/**
 * The bot check on sign-up, password sign-in and password reset: Cloudflare Turnstile.
 *
 * Why: a script can send thousands of sign-ups or password guesses a minute. Turnstile
 * checks in the background that a real browser with a person is there; most people never
 * see anything (no puzzles). Supabase Auth verifies each token itself, so a script that
 * skips this code is refused by the server, not just by the page.
 *
 * Off until VITE_TURNSTILE_SITE_KEY is set: then every call returns undefined and sign-in
 * works as before. Switching it on takes both halves, in this order:
 *   1. VITE_TURNSTILE_SITE_KEY in Vercel (this code sends tokens), then
 *   2. the CAPTCHA setting in Supabase Auth with the Turnstile secret key (the server
 *      requires them). The other order would refuse every sign-in in between.
 *
 * Speed: the Turnstile script loads only on the sign-in screens, after they show
 * (prepareBotCheck), and a token is made ahead, so pressing "Continue" doesn't wait for it.
 * Tokens work once and for 5 minutes, so a fresh one is made after each use.
 */

const SITE_KEY: string | undefined =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_TURNSTILE_SITE_KEY) || undefined;

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
// Turnstile tokens last 300 s; one older than this is not handed out.
const TOKEN_FRESH_MS = 4 * 60 * 1000;
const TOKEN_TIMEOUT_MS = 30_000;

interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  execute(widgetId: string): void;
  reset(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export function isBotCheckEnabled(): boolean {
  return Boolean(SITE_KEY);
}

let scriptPromise: Promise<TurnstileApi> | null = null;
let widgetId: string | null = null;
let readyToken: { value: string; at: number } | null = null;
let inFlight: Promise<string> | null = null;
// A token already given to a sign-in call: never handed out again, even if a background
// preparation that shared the same request finishes afterwards.
let lastHandedOut: string | null = null;
let settle: { resolve: (token: string) => void; reject: (err: Error) => void } | null = null;

function loadScript(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not start')));
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error('Turnstile could not be loaded'));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

/** One hidden widget for the whole app. It shows itself only if Turnstile needs a click. */
async function ensureWidget(): Promise<{ api: TurnstileApi; id: string }> {
  const api = await loadScript();
  if (widgetId) return { api, id: widgetId };
  const container = document.createElement('div');
  container.id = 'bot-check';
  container.className = 'fixed bottom-4 left-1/2 -translate-x-1/2 z-[100]';
  document.body.appendChild(container);
  widgetId = api.render(container, {
    sitekey: SITE_KEY,
    appearance: 'interaction-only',
    execution: 'execute',
    callback: (token: string) => {
      settle?.resolve(token);
      settle = null;
    },
    'error-callback': () => {
      settle?.reject(new Error('The security check could not finish.'));
      settle = null;
      return true;
    },
    'expired-callback': () => {
      readyToken = null;
    },
  });
  return { api, id: widgetId };
}

function fetchToken(): Promise<string> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const { api, id } = await ensureWidget();
    return await new Promise<string>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        settle = null;
        reject(new Error('The security check took too long.'));
      }, TOKEN_TIMEOUT_MS);
      settle = {
        resolve: (token) => {
          window.clearTimeout(timer);
          resolve(token);
        },
        reject: (err) => {
          window.clearTimeout(timer);
          reject(err);
        },
      };
      api.reset(id);
      api.execute(id);
    });
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** Makes a token ahead of time, so the next sign-in doesn't wait. Safe to call often. */
export function prepareBotCheck(): void {
  if (!SITE_KEY || typeof window === 'undefined') return;
  if (readyToken && Date.now() - readyToken.at < TOKEN_FRESH_MS) return;
  fetchToken()
    .then((value) => {
      if (value !== lastHandedOut) readyToken = { value, at: Date.now() };
    })
    .catch(() => {
      // Tried again when a token is needed.
    });
}

/**
 * A fresh, unused token for one Supabase Auth call (signUp, signInWithPassword,
 * resetPasswordForEmail), or undefined when the bot check is off. Throws with a message for
 * the person when the check can't run (for example Cloudflare blocked by the network).
 */
export async function getBotCheckToken(): Promise<string | undefined> {
  if (!SITE_KEY || typeof window === 'undefined') return undefined;
  let token: string;
  if (readyToken && Date.now() - readyToken.at < TOKEN_FRESH_MS) {
    token = readyToken.value;
    readyToken = null;
  } else {
    readyToken = null;
    try {
      token = await fetchToken();
    } catch {
      throw new Error("We couldn't run the security check. Check your connection and try again.");
    }
  }
  lastHandedOut = token;
  // Tokens work once: have the next one ready (a failed sign-in is often followed by another).
  window.setTimeout(prepareBotCheck, 0);
  return token;
}

/** Supabase's answer when a token was missing, used or wrong. */
export function isBotCheckError(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === 'captcha_failed' || /captcha/i.test(error.message || '');
}

export const BOT_CHECK_FAILED_MESSAGE = 'The security check did not pass. Please try again.';
