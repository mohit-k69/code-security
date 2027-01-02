import { createClient } from '@supabase/supabase-js';
import { invokeWaitingInLine } from './scanLine';

export const supabaseUrl = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_URL) || 'https://placeholder.supabase.co';
export const supabaseAnonKey = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_ANON_KEY) || 'placeholder-anon-key';

// Prioritize localStorage for fast, persistent sessions across tabs & reloads.
// Seamlessly migrate any active tokens previously written to sessionStorage.
const getAuthStorage = () => {
  if (typeof window === 'undefined') return undefined;
  try {
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const key = window.sessionStorage.key(i);
      if (key && (key.startsWith('sb-') || key.includes('auth-token') || key.includes('supabase'))) {
        const val = window.sessionStorage.getItem(key);
        if (val && !window.localStorage.getItem(key)) {
          window.localStorage.setItem(key, val);
        }
      }
    }
  } catch {}
  return window.localStorage;
};

/**
 * True when this browser holds a saved sign-in (it may still need refreshing). Read synchronously
 * at start-up to guess which screen comes first, before the auth client has checked it.
 */
export function hasSavedSession(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    for (const store of [window.localStorage, window.sessionStorage]) {
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key && key.startsWith('sb-') && key.endsWith('-auth-token') && store.getItem(key)) return true;
      }
    }
  } catch {}
  return false;
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: getAuthStorage(),
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

// Functions the server proxy (api/functions/[name].ts, OPERATIONS) can also answer.
// Every other function (analyze-repository, analyze-snippet, delete-account…) exists
// only as an Edge Function: retrying it on the proxy would only turn its real error
// into "Function not found".
const PROXY_FUNCTIONS = new Set([
  'github-init',
  'store-provider-token',
  'fetch-github-repositories',
  'fetch-github-pull-requests',
  'fetch-gitlab-projects',
  'fetch-gitlab-merge-requests',
  'fetch-bitbucket-repos',
  'fetch-bitbucket-prs',
  'check-github-connection',
  'check-gitlab-connection',
  'check-bitbucket-connection',
  'disconnect-github',
  'disconnect-gitlab',
  'disconnect-bitbucket',
]);

// Scans may be asked to wait in line when many are running: the wait and the asking again
// happen here, so every screen that starts a scan gets it without changes.
// `supabase.functions` makes a new client on every read, so a method set on it is lost:
// the getter itself is wrapped.
const functionsGetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(supabase), 'functions')?.get;
if (functionsGetter) {
  Object.defineProperty(supabase, 'functions', {
    configurable: true,
    get() {
      const client = functionsGetter.call(supabase);
      const invoke = client.invoke.bind(client);
      client.invoke = ((functionName: string, options?: any) =>
        PROXY_FUNCTIONS.has(functionName)
          ? invoke(functionName, options)
          : invokeWaitingInLine(() => invoke(functionName, options))) as typeof client.invoke;
      return client;
    },
  });
}

// Resilient Edge Function invoker with server-side proxy fallback
const originalInvoke = supabase.functions.invoke.bind(supabase.functions);
supabase.functions.invoke = async function (functionName: string, options?: any) {
  try {
    const result = await originalInvoke(functionName, options);
    // If the remote function returned an error:
    // (e.g. 400 Bad Request because remote edge function is outdated or only supports GitHub,
    // or 404 Not Found, or network / send failure), fall back to server proxy!
    if (result.error) {
      // 409 (already scanned) and 429 (daily scan limit) are deliberate answers from the
      // function, not a missing or outdated deployment: pass them through so the user sees them.
      const status = (result.error as any)?.context?.status;
      if (status === 409 || status === 429) {
        return result;
      }
      console.warn(`[FUNCTIONS] Remote invocation of "${functionName}" returned error (${result.error.message}), attempting server fallback...`);
      const fallback = await fallbackInvoke(functionName, options);
      if (!fallback.error) {
        return fallback;
      }
      console.warn(`[FUNCTIONS] Fallback invocation of "${functionName}" also returned error (${fallback.error.message})`);
      return fallback;
    }
    return result;
  } catch (err: any) {
    console.warn(`[FUNCTIONS] Exception during remote invocation of "${functionName}", attempting server fallback...`, err);
    return await fallbackInvoke(functionName, options);
  }
};

async function fallbackInvoke(functionName: string, options?: any) {
  if (typeof window === 'undefined') {
    return { data: null, error: new Error('Fallback invoker requires browser context') };
  }
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options?.headers || {}),
    };
    // supabase.functions.invoke attaches the session token itself; the fallback must too.
    if (!Object.keys(headers).some((key) => key.toLowerCase() === 'authorization')) {
      const { data } = await supabase.auth.getSession();
      if (data.session?.access_token) headers.Authorization = `Bearer ${data.session.access_token}`;
    }
    const response = await fetch(`/api/functions/${functionName}`, {
      method: options?.method || 'POST',
      headers,
      body: options?.body ? JSON.stringify(options.body) : undefined,
    });
    
    let data: any = null;
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      data = await response.json().catch(() => null);
    }
    
    if (!response.ok) {
      const errorMsg = data?.error || `HTTP ${response.status}: Failed to invoke function`;
      return { data: null, error: new Error(errorMsg) };
    }
    return { data: data ?? {}, error: null };
  } catch (err: any) {
    return { data: null, error: err };
  }
}
