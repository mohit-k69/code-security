import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';

/**
 * The once-only recovery phrase screen.
 *
 * After sign-in the app asks the server whether this account has saved its recovery phrase. If not
 * (a new account, or an account made before phrases existed) the server makes one and the screen
 * shows it until the person presses Done. After Done the phrase is permanent and never shown again:
 * the server keeps only a hash, so there is nothing it could show.
 *
 * The words live only in this hook's state while the screen is open; they are never stored.
 */
export type RecoveryPhraseView =
  | { kind: 'hidden' }
  | { kind: 'loading' }
  | { kind: 'show'; words: string[]; replaced: boolean; saving: boolean; error: string }
  | { kind: 'failed'; message: string };

const ENDPOINT = '/api/auth/recovery-phrase';
const GENERIC_ERROR = "We couldn't create your recovery phrase. Check your connection and try again.";

async function authorizedFetch(init: RequestInit = {}): Promise<Response> {
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  if (!token) throw new Error('Not signed in');
  return fetch(ENDPOINT, {
    ...init,
    headers: { ...(init.headers || {}), Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    cache: 'no-store',
  });
}

async function readJson(res: Response): Promise<Record<string, any>> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

/**
 * @param userId the signed-in account (null when signed out)
 * @param showRightAway true right after an email sign-up: the screen opens at once (loading)
 *                      instead of after the status check, so the app never flashes first.
 */
export function useRecoveryPhrase(userId: string | null, showRightAway = false) {
  const [view, setView] = useState<RecoveryPhraseView>({ kind: 'hidden' });
  const phraseIdRef = useRef<string | null>(null);
  // One check per signed-in account (React may run effects twice in development).
  const checkedForRef = useRef<string | null>(null);
  // Answers that arrive after a sign-out or an account switch are ignored.
  const currentUserRef = useRef(userId);
  currentUserRef.current = userId;
  const showRightAwayRef = useRef(showRightAway);
  showRightAwayRef.current = showRightAway;

  const createPhrase = useCallback(async () => {
    const forUser = currentUserRef.current;
    setView({ kind: 'loading' });
    try {
      const res = await authorizedFetch({ method: 'POST', body: JSON.stringify({ action: 'create' }) });
      const data = await readJson(res);
      if (currentUserRef.current !== forUser) return;
      if (res.status === 409 && data.error === 'RECOVERY_PHRASE_ALREADY_SAVED') {
        setView({ kind: 'hidden' });
        return;
      }
      if (!res.ok || typeof data.phrase !== 'string' || typeof data.phraseId !== 'string') {
        setView({ kind: 'failed', message: GENERIC_ERROR });
        return;
      }
      phraseIdRef.current = data.phraseId;
      setView({ kind: 'show', words: data.phrase.split(' '), replaced: Boolean(data.replaced), saving: false, error: '' });
    } catch {
      if (currentUserRef.current === forUser) setView({ kind: 'failed', message: GENERIC_ERROR });
    }
  }, []);

  useEffect(() => {
    if (!userId) {
      checkedForRef.current = null;
      phraseIdRef.current = null;
      setView({ kind: 'hidden' });
      return;
    }
    if (checkedForRef.current === userId) return;
    checkedForRef.current = userId;

    if (showRightAwayRef.current) setView({ kind: 'loading' });

    (async () => {
      try {
        const res = await authorizedFetch({ method: 'GET' });
        const data = await readJson(res);
        if (currentUserRef.current !== userId) return;
        if (!res.ok || data.success !== true) {
          // Can't tell right now: let the person in and ask again next time they open the app.
          setView({ kind: 'hidden' });
          return;
        }
        if (data.saved === true) {
          setView({ kind: 'hidden' });
          return;
        }
        await createPhrase();
      } catch {
        if (currentUserRef.current === userId) setView({ kind: 'hidden' });
      }
    })();
  }, [userId, createPhrase]);

  /** The Done button: marks the phrase as saved, which makes it permanent, then closes the screen. */
  const confirm = useCallback(async () => {
    const phraseId = phraseIdRef.current;
    if (!phraseId) return;
    setView((current) => (current.kind === 'show' ? { ...current, saving: true, error: '' } : current));
    try {
      const res = await authorizedFetch({ method: 'POST', body: JSON.stringify({ action: 'confirm', phraseId }) });
      const data = await readJson(res);
      if (res.ok && data.success === true) {
        phraseIdRef.current = null;
        setView({ kind: 'hidden' });
        return;
      }
      const message =
        typeof data.message === 'string' && data.message
          ? data.message
          : "We couldn't save that. Check your connection and press Done again.";
      setView((current) => (current.kind === 'show' ? { ...current, saving: false, error: message } : current));
    } catch {
      setView((current) =>
        current.kind === 'show'
          ? { ...current, saving: false, error: "We couldn't save that. Check your connection and press Done again." }
          : current,
      );
    }
  }, []);

  /** "Not now" after a failure: the phrase is offered again the next time the app opens. */
  const dismissFailure = useCallback(() => setView({ kind: 'hidden' }), []);

  return { view, confirm, retry: createPhrase, dismissFailure };
}
