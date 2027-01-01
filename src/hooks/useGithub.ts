import { useState, useCallback, useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { type User } from './useAuth';
import { trackEvent } from '../lib/posthog';

export interface GithubRepo {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  description: string | null;
  default_branch: string;
  language: string | null;
  updated_at: string;
  owner: {
    login: string;
    avatar_url: string;
  };
}

export type GithubConnectionStatus = 'checking' | 'disconnected' | 'connected' | 'expired';

export function useGithub(activeWorkflow: string, user?: User | null) {
  const [githubRepos, setGithubRepos] = useState<GithubRepo[]>([]);
  const [isFetchingRepos, setIsFetchingRepos] = useState(false);
  const [hasFetchedRepos, setHasFetchedRepos] = useState(false);
  const [githubReposError, setGithubReposError] = useState('');
  const [githubSearchQuery, setGithubSearchQuery] = useState('');
  const [selectedRepoId, setSelectedRepoId] = useState<number | null>(null);

  const [githubConnectionStatus, setGithubConnectionStatus] = useState<GithubConnectionStatus>('checking');
  const [checkedUserId, setCheckedUserId] = useState<string | null>(null);
  const [githubUsername, setGithubUsername] = useState<string | null>(user?.githubUsername || null);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const connectionInstanceRef = useRef(0);
  const checkSeqRef = useRef(0);

  const checkConnection = useCallback(async () => {
    if (!user?.id) {
      setCheckedUserId(null);
      setGithubConnectionStatus('checking');
      checkSeqRef.current += 1; // a check still running for the previous user no longer counts
      return;
    }
    
    const currentInstance = connectionInstanceRef.current;
    // Only the latest check may set state: an older one (another user, or a re-check) that
    // answers late would otherwise overwrite the newer answer.
    const seq = ++checkSeqRef.current;
    const isStale = () => connectionInstanceRef.current !== currentInstance || checkSeqRef.current !== seq;
    setGithubConnectionStatus('checking');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
         if (!isStale()) {
           setGithubConnectionStatus('disconnected');
           setCheckedUserId(user.id);
         }
         return;
      }
      
      const res = await fetch('/api/functions/check-github-connection', {
         method: 'POST',
         headers: {
           'Authorization': `Bearer ${session.access_token}`,
           'Content-Type': 'application/json'
         }
      });
      
      if (isStale()) return;
      if (!res.ok) throw new Error(`HTTP Error: ${res.status}`);
      
      const data = await res.json();
      if (isStale()) return;
      if (data.error) throw new Error(data.error);
      
      setGithubConnectionStatus(data.status || 'disconnected');
      if (data.username) {
        setGithubUsername(data.username);
      }
    } catch (err) {
      if (isStale()) return;
      console.warn('Failed to check github connection:', err);
      setGithubConnectionStatus('disconnected');
    } finally {
      if (!isStale() && user?.id) {
        setCheckedUserId(user.id);
      }
    }
  }, [user?.id]);

  useEffect(() => {
    checkConnection();
  }, [checkConnection]);

  const disconnectGithub = useCallback(async () => {
    if (isDisconnecting) return;
    setIsDisconnecting(true);
    
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      
      const res = await fetch('/api/functions/disconnect-github', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.access_token}`,
          'Content-Type': 'application/json'
        }
      });
      
      if (!res.ok) {
        let errorMsg = 'Failed to disconnect github.';
        try {
          const body = await res.json();
          if (body.error) errorMsg = body.error;
        } catch {}
        throw new Error(errorMsg);
      }
      
      // Successfully disconnected on the server. Now update the UI and invalidate stale requests.
      connectionInstanceRef.current += 1;
      setGithubConnectionStatus('disconnected');
      setGithubRepos([]);
      setHasFetchedRepos(false);
      setGithubUsername(null);
      setSelectedRepoId(null);
      setGithubReposError('');
      window.dispatchEvent(new CustomEvent('codevibe_github_disconnected'));
      
      trackEvent('github_disconnected');
    } catch (err) {
      console.error('Failed to disconnect github:', err);
    } finally {
      setIsDisconnecting(false);
    }
  }, [isDisconnecting]);

  const fetchGithubRepositories = useCallback(async () => {
    if (githubConnectionStatus === 'disconnected' || githubConnectionStatus === 'expired') return;

    const currentInstance = connectionInstanceRef.current;
    setIsFetchingRepos(true);
    setGithubReposError('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const headers = session?.access_token
        ? { Authorization: `Bearer ${session.access_token}` }
        : undefined;

      const res = await fetch('/api/functions/fetch-github-repositories', {
        method: 'POST',
        headers: headers ? { ...headers, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' }
      });
      
      if (connectionInstanceRef.current !== currentInstance) return;
      
      if (!res.ok) {
        let errorMsg = `HTTP Error: ${res.status}`;
        try {
          const body = await res.json();
          if (body?.error) {
            errorMsg = body.error;
          }
        } catch {}
        
        if (res.status === 401 || errorMsg.includes('expired')) {
          setGithubConnectionStatus('expired');
        }
        
        throw new Error(errorMsg);
      }
      
      const data = await res.json();
      if (data?.error) {
         if (data.error.includes('expired')) {
           setGithubConnectionStatus('expired');
         }
         throw new Error(data.error);
      }
      setGithubRepos(data || []);
      setGithubReposError('');
      window.dispatchEvent(new CustomEvent('codevibe_github_repos_loaded'));
    } catch (err: any) {
      if (connectionInstanceRef.current !== currentInstance) return;
      const msg = err.message || 'Failed to fetch repositories.';
      setGithubReposError(msg);
      if (msg.includes('expired')) {
         setGithubConnectionStatus('expired');
      }
    } finally {
      if (connectionInstanceRef.current === currentInstance) {
        setHasFetchedRepos(true);
        setIsFetchingRepos(false);
      }
    }
  }, [githubConnectionStatus]);

  useEffect(() => {
    // On the Sync screen the list loads early, so it is ready when GitHub is opened.
    if ((activeWorkflow === 'github' || activeWorkflow === 'sync') && githubConnectionStatus === 'connected') {
      if (!hasFetchedRepos && !isFetchingRepos && !githubReposError) {
        fetchGithubRepositories();
      }
    }
  }, [activeWorkflow, githubConnectionStatus, hasFetchedRepos, isFetchingRepos, githubReposError, fetchGithubRepositories]);

  // Listen for connection completion event from OAuth linking
  useEffect(() => {
    const handleConnected = () => {
      trackEvent('github_connected');
      setGithubRepos([]);
      setHasFetchedRepos(false);
      setSelectedRepoId(null);
      setGithubSearchQuery('');
      setGithubReposError('');
      checkConnection(); // Refresh the real connection status
    };

    const searchParams = new URLSearchParams(window.location.search);
    if (user?.id && searchParams.get('github_connected') === 'true') {
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.delete('github_connected');
      window.history.replaceState({}, '', newUrl.toString());
      window.dispatchEvent(new CustomEvent('codevibe_github_connected'));
    }

    window.addEventListener('codevibe_github_connected', handleConnected);
    return () => {
      window.removeEventListener('codevibe_github_connected', handleConnected);
    };
  }, [user?.id, checkConnection]);

  const isGithubConnected = githubConnectionStatus === 'connected';
  const effectiveConnectionStatus: GithubConnectionStatus =
    !user?.id || checkedUserId !== user.id ? 'checking' : githubConnectionStatus;
  const effectiveIsFetchingRepos =
    isFetchingRepos ||
    effectiveConnectionStatus === 'checking' ||
    (activeWorkflow === 'github' && isGithubConnected && !hasFetchedRepos && githubRepos.length === 0 && !githubReposError);

  const clearGithubSelection = useCallback(() => {
    setGithubSearchQuery('');
    setSelectedRepoId(null);
  }, []);

  const clearGithubCache = useCallback(() => {
    setGithubRepos([]);
    setIsFetchingRepos(false);
    setHasFetchedRepos(false);
    setGithubReposError('');
    setGithubSearchQuery('');
    setSelectedRepoId(null);
  }, []);

  return {
    githubRepos,
    isFetchingRepos: effectiveIsFetchingRepos,
    githubReposError,
    githubSearchQuery,
    setGithubSearchQuery,
    selectedRepoId,
    setSelectedRepoId,
    fetchGithubRepositories,
    githubConnectionStatus: effectiveConnectionStatus,
    isGithubConnected,
    githubUsername,
    disconnectGithub,
    isDisconnecting,
    clearGithubSelection,
    clearGithubCache
  };
}
