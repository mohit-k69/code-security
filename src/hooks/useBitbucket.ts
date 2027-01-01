import { useState, useCallback, useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { type User } from './useAuth';
import { trackEvent } from '../lib/posthog';
import { readCache, dropCache, loadShared } from '../lib/sessionCache';

export interface BitbucketRepo {
  id: string;
  uuid: string;
  name: string;
  full_name: string;
  owner: string;
  workspace: string;
  description: string | null;
  is_private: boolean;
  default_branch: string;
  updated_on: string;
  avatar_url: string | null;
  html_url: string;
}

export interface BitbucketPullRequest {
  id: number;
  number: number;
  title: string;
  description: string;
  state: 'open' | 'merged' | 'declined' | string;
  created_at: string;
  updated_at: string;
  html_url: string;
  author: {
    name: string;
    username: string;
    avatar_url: string;
  };
  source_branch: string;
  target_branch: string;
  sha: string;
}

export type BitbucketConnectionStatus = 'checking' | 'disconnected' | 'connected' | 'expired';

// Kept for the signed-in person (src/lib/sessionCache.ts). The app checks the connection at
// sign-in; the Bitbucket screen reuses that answer instead of checking again before it can show.
const CONNECTION_KEY = 'bitbucket:connection';
const REPOS_KEY = 'bitbucket:repos';
// An answer this recent is used as it is; an older one is shown while a fresh one loads.
const FRESH_MS = 60_000;
type ConnectionAnswer = { status: 'connected' | 'expired' | 'disconnected'; username: string | null };

export function useBitbucket(activeWorkflow: string, user?: User | null) {
  const cachedConnection = readCache<ConnectionAnswer>(user?.id, CONNECTION_KEY);
  const [bitbucketRepos, setBitbucketRepos] = useState<BitbucketRepo[]>(() => readCache<BitbucketRepo[]>(user?.id, REPOS_KEY) ?? []);
  const [isFetchingRepos, setIsFetchingRepos] = useState(false);
  // A list loaded in the last minute is not loaded again when the screen opens.
  const [hasFetchedRepos, setHasFetchedRepos] = useState(() => readCache(user?.id, REPOS_KEY, FRESH_MS) !== undefined);
  const [bitbucketReposError, setBitbucketReposError] = useState('');
  const [bitbucketSearchQuery, setBitbucketSearchQuery] = useState('');
  const [selectedRepoFullName, setSelectedRepoFullName] = useState<string | null>(null);

  const [bitbucketPRs, setBitbucketPRs] = useState<BitbucketPullRequest[]>([]);
  const [isFetchingPRs, setIsFetchingPRs] = useState(false);
  const [bitbucketPRsError, setBitbucketPRsError] = useState('');
  const [selectedPR, setSelectedPR] = useState<BitbucketPullRequest | null>(null);

  const [isBitbucketConnected, setIsBitbucketConnected] = useState(() => cachedConnection?.status === 'connected');
  const [isBitbucketExpired, setIsBitbucketExpired] = useState(() => cachedConnection?.status === 'expired');
  const [bitbucketUsername, setBitbucketUsername] = useState<string | null>(() => cachedConnection?.username || user?.bitbucketUsername || null);
  const [isCheckingConnection, setIsCheckingConnection] = useState(() => !cachedConnection);
  const [checkedUserId, setCheckedUserId] = useState<string | null>(() => (cachedConnection ? user?.id ?? null : null));
  const connectionInstanceRef = useRef(0);
  const checkSeqRef = useRef(0);

  const checkConnection = useCallback(async () => {
    if (!user?.id) {
      setCheckedUserId(null);
      setIsCheckingConnection(true);
      checkSeqRef.current += 1; // a check still running for the previous user no longer counts
      return;
    }

    const currentInstance = connectionInstanceRef.current;
    // Only the latest check may set state: an older one (another user, or a re-check) that
    // answers late would otherwise overwrite the newer answer.
    const seq = ++checkSeqRef.current;
    const isStale = () => connectionInstanceRef.current !== currentInstance || checkSeqRef.current !== seq;
    const apply = (answer: ConnectionAnswer) => {
      setIsBitbucketConnected(answer.status === 'connected');
      setIsBitbucketExpired(answer.status === 'expired');
      if (answer.status === 'connected' && answer.username) setBitbucketUsername(answer.username);
    };
    // Checked a moment ago (at sign-in, or by the other screen): use that answer.
    const recent = readCache<ConnectionAnswer>(user.id, CONNECTION_KEY, FRESH_MS);
    if (recent) {
      apply(recent);
      setIsCheckingConnection(false);
      setCheckedUserId(user.id);
      return;
    }
    // An older answer stays on screen while the new check runs; only a first check shows "checking".
    if (readCache(user.id, CONNECTION_KEY) === undefined) setIsCheckingConnection(true);
    try {
      const answer = await loadShared<ConnectionAnswer | null>(user.id, CONNECTION_KEY, async () => {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.access_token) return null;

        const res = await fetch('/api/functions/check-bitbucket-connection', {
          headers: {
            'Authorization': `Bearer ${session.access_token}`
          }
        });
        // Not kept: a failed check is asked again next time.
        if (!res.ok) throw new Error(`HTTP Error: ${res.status}`);

        const data = await res.json();
        const status = data.status === 'connected' || data.status === 'expired' ? data.status : 'disconnected';
        return { status, username: data.username || null };
      });

      if (isStale()) return;
      if (!answer) {
        dropCache(user.id, CONNECTION_KEY);
        setIsBitbucketConnected(false);
        setIsBitbucketExpired(false);
        return;
      }
      apply(answer);
    } catch (err) {
      if (isStale()) return;
      console.error('Check Bitbucket connection error:', err);
      setIsBitbucketConnected(false);
      setIsBitbucketExpired(false);
    } finally {
      if (!isStale()) {
        setIsCheckingConnection(false);
        if (user?.id) {
          setCheckedUserId(user.id);
        }
      }
    }
  }, [user?.id]);

  useEffect(() => {
    checkConnection();
  }, [checkConnection, user?.isBitbucketLinked]);

  const fetchBitbucketRepos = useCallback(async () => {
    const currentInstance = connectionInstanceRef.current;
    setIsFetchingRepos(true);
    setBitbucketReposError('');
    try {
      // Shared with the app's early load on the Sync screen, so opening Bitbucket reuses it.
      const data = await loadShared<BitbucketRepo[]>(user?.id, REPOS_KEY, async () => {
        const { data: { session } } = await supabase.auth.getSession();
        const headers = session?.access_token
          ? { Authorization: `Bearer ${session.access_token}` }
          : undefined;

        const res = await fetch('/api/functions/fetch-bitbucket-repos', {
          headers
        });

        let data;
        try {
          data = await res.json();
        } catch (e) {
          throw new Error('Failed to parse response from server');
        }

        if (!res.ok) {
          throw new Error(data?.error || 'Failed to fetch Bitbucket repositories');
        }
        return Array.isArray(data) ? data : [];
      });

      if (connectionInstanceRef.current !== currentInstance) return;
      setBitbucketRepos(data);
      setBitbucketReposError('');
    } catch (err: any) {
      if (connectionInstanceRef.current !== currentInstance) return;
      console.error('Fetch Bitbucket Repos Error:', err);
      setBitbucketReposError(err.message || 'Failed to fetch Bitbucket repositories.');
    } finally {
      if (connectionInstanceRef.current === currentInstance) {
        setHasFetchedRepos(true);
        setIsFetchingRepos(false);
      }
    }
  }, [user?.id]);

  const fetchBitbucketPRs = useCallback(async (repoFullName: string) => {
    setIsFetchingPRs(true);
    setBitbucketPRsError('');
    setSelectedPR(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const headers = session?.access_token
        ? { Authorization: `Bearer ${session.access_token}` }
        : undefined;

      const res = await fetch('/api/functions/fetch-bitbucket-prs', {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ repoFullName })
      });

      let data;
      try {
        data = await res.json();
      } catch (e) {
        throw new Error('Failed to parse response from server');
      }

      if (!res.ok) {
        throw new Error(data?.error || 'Failed to fetch pull requests');
      }

      setBitbucketPRs(data || []);
      setBitbucketPRsError('');
    } catch (err: any) {
      console.error('Fetch Bitbucket PRs Error:', err);
      setBitbucketPRsError(err.message || 'Failed to fetch Bitbucket pull requests.');
    } finally {
      setIsFetchingPRs(false);
    }
  }, []);

  // Opening a repository shows the shared pull request picker, which loads its own list.
  const selectRepo = useCallback((repo: BitbucketRepo) => {
    setSelectedRepoFullName(repo.full_name);
    setSelectedPR(null);
  }, []);

  const selectPullRequest = useCallback((pr: BitbucketPullRequest) => {
    setSelectedPR(pr);
  }, []);

  const [isDisconnecting, setIsDisconnecting] = useState(false);

  useEffect(() => {
    // On the Sync screen the list loads early, so it is ready when Bitbucket is opened.
    if ((activeWorkflow === 'bitbucket' || activeWorkflow === 'sync') && isBitbucketConnected) {
      if (!hasFetchedRepos && !isFetchingRepos && !bitbucketReposError) {
        fetchBitbucketRepos();
      }
    }
  }, [activeWorkflow, isBitbucketConnected, hasFetchedRepos, isFetchingRepos, bitbucketReposError, fetchBitbucketRepos]);

  // Listen for connection completion event from OAuth linking
  useEffect(() => {
    const handleConnected = () => {
      trackEvent('bitbucket_connected');
      dropCache(user?.id, 'bitbucket:');
      setBitbucketRepos([]);
      setHasFetchedRepos(false);
      setSelectedRepoFullName(null);
      setSelectedPR(null);
      setBitbucketSearchQuery('');
      setBitbucketReposError('');
      checkConnection();
    };
    
    const handleDisconnected = () => {
      connectionInstanceRef.current += 1;
      dropCache(user?.id, 'bitbucket:');
      setIsBitbucketConnected(false);
      setIsBitbucketExpired(false);
      setIsCheckingConnection(false);
      setBitbucketRepos([]);
      setHasFetchedRepos(false);
      setSelectedRepoFullName(null);
      setSelectedPR(null);
      setBitbucketSearchQuery('');
      setBitbucketReposError('');
      setBitbucketPRs([]);
    };

    const searchParams = new URLSearchParams(window.location.search);
    if (user?.id && searchParams.get('bitbucket_connected') === 'true') {
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.delete('bitbucket_connected');
      window.history.replaceState({}, '', newUrl.toString());
      handleConnected();
    }
    
    window.addEventListener('codevibe_bitbucket_connected', handleConnected);
    window.addEventListener('codevibe_bitbucket_disconnected', handleDisconnected);
    return () => {
      window.removeEventListener('codevibe_bitbucket_connected', handleConnected);
      window.removeEventListener('codevibe_bitbucket_disconnected', handleDisconnected);
    };
  }, [user?.id, checkConnection]);

  const clearBitbucketSelection = useCallback(() => {
    setBitbucketSearchQuery('');
    setSelectedRepoFullName(null);
    setSelectedPR(null);
    setBitbucketPRs([]);
  }, []);

  const clearBitbucketCache = useCallback(() => {
    setBitbucketRepos([]);
    setIsFetchingRepos(false);
    setHasFetchedRepos(false);
    setBitbucketReposError('');
    setBitbucketSearchQuery('');
    setSelectedRepoFullName(null);
    setSelectedPR(null);
    setBitbucketPRs([]);
  }, []);

  const disconnectBitbucket = useCallback(async () => {
    if (isDisconnecting) return;
    setIsDisconnecting(true);
    
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      // 1. Delete credentials from the backend oauth_connections table
      const res = await fetch('/api/functions/disconnect-bitbucket', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.access_token}`,
          'Content-Type': 'application/json'
        }
      });

      if (!res.ok) {
        let errorMsg = 'Failed to disconnect Bitbucket from backend.';
        try {
          const body = await res.json();
          if (body.error) errorMsg = body.error;
        } catch {}
        throw new Error(errorMsg);
      }
      
      // 2. ONLY if backend deletion succeeds, remove the local Supabase identity
      try {
        const { data: { identities } } = await supabase.auth.getUserIdentities();
        const bitbucketIdentity = identities?.find(id => id.provider === 'bitbucket');
        
        if (bitbucketIdentity) {
          const { error } = await supabase.auth.unlinkIdentity(bitbucketIdentity);
          if (error) {
            console.warn('[disconnectBitbucket] unlinkIdentity failed:', error.message);
          }
        }
      } catch (err) {
         console.warn('[disconnectBitbucket] Failed to get or unlink identity:', err);
      }
      
      // 3. Clear the frontend UI
      window.dispatchEvent(new CustomEvent('codevibe_bitbucket_disconnected'));
      trackEvent('bitbucket_disconnected');
    } catch (err) {
      console.error('Failed to disconnect bitbucket:', err);
    } finally {
      setIsDisconnecting(false);
    }
  }, [isDisconnecting]);

  const effectiveIsCheckingConnection =
    !user?.id || checkedUserId !== user.id || isCheckingConnection;
  const effectiveIsFetchingRepos =
    isFetchingRepos ||
    effectiveIsCheckingConnection ||
    (activeWorkflow === 'bitbucket' && isBitbucketConnected && !hasFetchedRepos && bitbucketRepos.length === 0 && !bitbucketReposError);

  const bitbucketConnectionStatus: BitbucketConnectionStatus = effectiveIsCheckingConnection
    ? 'checking'
    : isBitbucketConnected
    ? 'connected'
    : isBitbucketExpired
    ? 'expired'
    : 'disconnected';

  return {
    bitbucketRepos,
    isFetchingRepos: effectiveIsFetchingRepos,
    bitbucketReposError,
    bitbucketSearchQuery,
    setBitbucketSearchQuery,
    selectedRepoFullName,
    setSelectedRepoFullName,
    selectedRepo: bitbucketRepos.find(r => r.full_name === selectedRepoFullName) || null,
    bitbucketPRs,
    isFetchingPRs,
    bitbucketPRsError,
    selectedPR,
    selectRepo,
    selectPullRequest,
    fetchBitbucketRepos,
    fetchBitbucketPRs,
    bitbucketConnectionStatus,
    isBitbucketConnected,
    isBitbucketExpired,
    bitbucketUsername,
    isCheckingConnection: effectiveIsCheckingConnection,
    checkConnection,
    clearBitbucketSelection,
    clearBitbucketCache,
    disconnectBitbucket,
    isDisconnecting,
  };
}
