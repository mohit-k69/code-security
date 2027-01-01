import { useState, useCallback, useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { type User } from './useAuth';
import { trackEvent } from '../lib/posthog';
import { readCache, writeCache, dropCache, loadShared } from '../lib/sessionCache';

export interface GitlabProject {
  id: number;
  name: string;
  name_with_namespace: string;
  path: string;
  path_with_namespace: string;
  description: string | null;
  default_branch: string;
  visibility: 'private' | 'internal' | 'public' | string;
  web_url: string;
  avatar_url: string | null;
  star_count: number;
  last_activity_at: string;
  namespace?: {
    id?: number;
    name?: string;
    path?: string;
    avatar_url?: string | null;
  };
}

export interface GitlabMergeRequest {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  description: string;
  state: 'opened' | 'closed' | 'merged' | string;
  draft: boolean;
  created_at: string;
  updated_at: string;
  web_url: string;
  author: {
    id: number;
    name: string;
    username: string;
    avatar_url: string;
  };
  source_branch: string;
  target_branch: string;
  sha: string;
}

export type GitlabConnectionStatus = 'checking' | 'disconnected' | 'connected' | 'expired';

// Kept for the signed-in person (src/lib/sessionCache.ts). The app checks the connection at
// sign-in; the GitLab screen reuses that answer instead of checking again before it can show.
const CONNECTION_KEY = 'gitlab:connection';
const PROJECTS_KEY = 'gitlab:projects';
// An answer this recent is used as it is; an older one is shown while a fresh one loads.
const FRESH_MS = 60_000;
type ConnectionAnswer = { status: GitlabConnectionStatus; username: string | null };

export function useGitlab(activeWorkflow: string, user?: User | null) {
  const [gitlabProjects, setGitlabProjects] = useState<GitlabProject[]>(() => readCache<GitlabProject[]>(user?.id, PROJECTS_KEY) ?? []);
  const [isFetchingProjects, setIsFetchingProjects] = useState(false);
  // A list loaded in the last minute is not loaded again when the screen opens.
  const [hasFetchedRepos, setHasFetchedRepos] = useState(() => readCache(user?.id, PROJECTS_KEY, FRESH_MS) !== undefined);
  const [gitlabProjectsError, setGitlabProjectsError] = useState('');
  const [gitlabSearchQuery, setGitlabSearchQuery] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);

  const [gitlabMergeRequests, setGitlabMergeRequests] = useState<GitlabMergeRequest[]>([]);
  const [isFetchingMRs, setIsFetchingMRs] = useState(false);
  const [gitlabMRsError, setGitlabMRsError] = useState('');
  const [selectedMR, setSelectedMR] = useState<GitlabMergeRequest | null>(null);

  const [gitlabConnectionStatus, setGitlabConnectionStatus] = useState<GitlabConnectionStatus>(
    () => readCache<ConnectionAnswer>(user?.id, CONNECTION_KEY)?.status ?? 'checking',
  );
  const [checkedUserId, setCheckedUserId] = useState<string | null>(
    () => (readCache(user?.id, CONNECTION_KEY) !== undefined ? user?.id ?? null : null),
  );
  const [gitlabUsername, setGitlabUsername] = useState<string | null>(
    () => readCache<ConnectionAnswer>(user?.id, CONNECTION_KEY)?.username ?? null,
  );
  const [isDisconnectingGitlab, setIsDisconnectingGitlab] = useState(false);
  const connectionInstanceRef = useRef(0);
  const checkSeqRef = useRef(0);

  const checkConnection = useCallback(async () => {
    if (!user?.id) {
      setCheckedUserId(null);
      setGitlabConnectionStatus('checking');
      checkSeqRef.current += 1; // a check still running for the previous user no longer counts
      return;
    }
    
    const currentInstance = connectionInstanceRef.current;
    // Only the latest check may set state: an older one (another user, or a re-check) that
    // answers late would otherwise overwrite the newer answer.
    const seq = ++checkSeqRef.current;
    const isStale = () => connectionInstanceRef.current !== currentInstance || checkSeqRef.current !== seq;
    const apply = (answer: ConnectionAnswer) => {
      setGitlabConnectionStatus(answer.status);
      if (answer.username) setGitlabUsername(answer.username);
    };
    // Checked a moment ago (at sign-in, or by the other screen): use that answer.
    const recent = readCache<ConnectionAnswer>(user.id, CONNECTION_KEY, FRESH_MS);
    if (recent) {
      apply(recent);
      setCheckedUserId(user.id);
      return;
    }
    // An older answer stays on screen while the new check runs; only a first check shows "checking".
    if (readCache(user.id, CONNECTION_KEY) === undefined) setGitlabConnectionStatus('checking');
    try {
      const answer = await loadShared<ConnectionAnswer | null>(user.id, CONNECTION_KEY, async () => {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) return null;

        const res = await fetch('/api/functions/check-gitlab-connection', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${session.access_token}`,
            'Content-Type': 'application/json'
          }
        });
        if (!res.ok) throw new Error(`HTTP Error: ${res.status}`);

        const data = await res.json();
        if (data.error) throw new Error(data.error);
        return { status: data.status || 'disconnected', username: data.username || null };
      });

      if (isStale()) return;
      if (!answer) {
        dropCache(user.id, CONNECTION_KEY);
        setGitlabConnectionStatus('disconnected');
        return;
      }
      apply(answer);
    } catch (err) {
      if (isStale()) return;
      console.warn('Failed to check gitlab connection:', err);
      setGitlabConnectionStatus('disconnected');
    } finally {
      if (!isStale() && user?.id) {
        setCheckedUserId(user.id);
      }
    }
  }, [user?.id]);

  useEffect(() => {
    checkConnection();
  }, [checkConnection]);

  const isGitlabConnected = gitlabConnectionStatus === 'connected';

  const fetchGitlabProjects = useCallback(async () => {
    if (gitlabConnectionStatus === 'disconnected' || gitlabConnectionStatus === 'expired') return;

    const currentInstance = connectionInstanceRef.current;
    setIsFetchingProjects(true);
    setGitlabProjectsError('');
    try {
      // Shared with the app's early load on the Sync screen, so opening GitLab reuses it.
      const data = await loadShared<GitlabProject[]>(user?.id, PROJECTS_KEY, async () => {
        const { data: { session } } = await supabase.auth.getSession();
        const headers = session?.access_token
          ? { Authorization: `Bearer ${session.access_token}` }
          : undefined;

        const { data, error } = await supabase.functions.invoke('fetch-gitlab-projects', {
          headers
        });

        if (error) {
          let errorMsg = error.message;
          if (error.context) {
            try {
              const body = await error.context.json();
              if (body?.error) {
                errorMsg = body.error;
              }
            } catch {}
          }
          throw new Error(errorMsg);
        }
        if (data?.error) throw new Error(data.error);
        return Array.isArray(data) ? data : [];
      });

      if (connectionInstanceRef.current !== currentInstance) return;
      setGitlabProjects(data);
      setGitlabProjectsError('');
      window.dispatchEvent(new CustomEvent('codevibe_gitlab_projects_loaded'));
    } catch (err: any) {
      if (connectionInstanceRef.current !== currentInstance) return;
      const msg = err.message || 'Failed to fetch GitLab projects.';
      if (msg.includes('expired')) dropCache(user?.id, 'gitlab:');
      setGitlabProjectsError(msg);
      if (msg.includes('expired')) {
         setGitlabConnectionStatus('expired');
      }
    } finally {
      if (connectionInstanceRef.current === currentInstance) {
        setHasFetchedRepos(true);
        setIsFetchingProjects(false);
      }
    }
  }, [gitlabConnectionStatus, user?.id]);

  const fetchGitlabMergeRequests = useCallback(async (projectId: number) => {
    setIsFetchingMRs(true);
    setGitlabMRsError('');
    setSelectedMR(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const headers = session?.access_token
        ? { Authorization: `Bearer ${session.access_token}` }
        : undefined;

      const { data, error } = await supabase.functions.invoke('fetch-gitlab-merge-requests', {
        headers,
        body: { projectId }
      });

      if (error) {
        let errorMsg = error.message;
        if (error.context) {
          try {
            const body = await error.context.json();
            if (body?.error) {
              errorMsg = body.error;
            }
          } catch {}
        }
        throw new Error(errorMsg);
      }
      if (data?.error) throw new Error(data.error);
      setGitlabMergeRequests(data || []);
      setGitlabMRsError('');
    } catch (err: any) {
      console.error('Fetch GitLab MRs Error:', err);
      setGitlabMRsError(err.message || 'Failed to fetch merge requests.');
    } finally {
      setIsFetchingMRs(false);
    }
  }, []);

  // Opening a project shows the shared merge request picker, which loads its own list.
  const selectProject = useCallback((project: GitlabProject) => {
    setSelectedProjectId(project.id);
    setSelectedMR(null);
  }, []);

  const selectMergeRequest = useCallback((mr: GitlabMergeRequest) => {
    setSelectedMR(mr);
  }, []);

  useEffect(() => {
    // On the Sync screen the list loads early, so it is ready when GitLab is opened.
    if ((activeWorkflow === 'gitlab' || activeWorkflow === 'sync') && gitlabConnectionStatus === 'connected') {
      if (!hasFetchedRepos && !isFetchingProjects && !gitlabProjectsError) {
        fetchGitlabProjects();
      }
    }
  }, [activeWorkflow, gitlabConnectionStatus, hasFetchedRepos, isFetchingProjects, gitlabProjectsError, fetchGitlabProjects]);

  // Listen for connection completion and disconnection events from OAuth linking
  useEffect(() => {
    const handleConnected = () => {
      trackEvent('gitlab_connected');
      dropCache(user?.id, 'gitlab:');
      setGitlabProjects([]);
      setHasFetchedRepos(false);
      setSelectedProjectId(null);
      setSelectedMR(null);
      setGitlabSearchQuery('');
      setGitlabProjectsError('');
      checkConnection();
    };
    
    const handleDisconnected = () => {
      connectionInstanceRef.current += 1;
      dropCache(user?.id, 'gitlab:');
      setGitlabConnectionStatus('disconnected');
      setGitlabUsername(null);
      setGitlabProjects([]);
      setHasFetchedRepos(false);
      setIsFetchingProjects(false);
      setGitlabProjectsError('');
      setGitlabSearchQuery('');
      setSelectedProjectId(null);
      setSelectedMR(null);
      setGitlabMergeRequests([]);
    };
    
    const searchParams = new URLSearchParams(window.location.search);
    if (user?.id && searchParams.get('gitlab_connected') === 'true') {
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.delete('gitlab_connected');
      window.history.replaceState({}, '', newUrl.toString());
      window.dispatchEvent(new CustomEvent('codevibe_gitlab_connected'));
    }
    
    window.addEventListener('codevibe_gitlab_connected', handleConnected);
    window.addEventListener('codevibe_gitlab_disconnected', handleDisconnected);
    return () => {
      window.removeEventListener('codevibe_gitlab_connected', handleConnected);
      window.removeEventListener('codevibe_gitlab_disconnected', handleDisconnected);
    };
  }, [user?.id, checkConnection]);

  const clearGitlabSelection = useCallback(() => {
    setGitlabSearchQuery('');
    setSelectedProjectId(null);
    setSelectedMR(null);
    setGitlabMergeRequests([]);
  }, []);

  const clearGitlabCache = useCallback(() => {
    setGitlabProjects([]);
    setIsFetchingProjects(false);
    setHasFetchedRepos(false);
    setGitlabProjectsError('');
    setGitlabSearchQuery('');
    setSelectedProjectId(null);
    setSelectedMR(null);
    setGitlabMergeRequests([]);
  }, []);

  const disconnectGitlab = useCallback(async () => {
    setIsDisconnectingGitlab(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch('/api/functions/disconnect-gitlab', {
        method: 'POST',
        headers: session?.access_token 
          ? { 
              'Authorization': `Bearer ${session.access_token}`,
              'Content-Type': 'application/json'
            }
          : { 'Content-Type': 'application/json' }
      });

      if (!res.ok) {
        let errorMsg = `HTTP Error: ${res.status}`;
        try {
          const body = await res.json();
          if (body?.error) errorMsg = body.error;
        } catch {}
        throw new Error(errorMsg);
      }

      const data = await res.json();
      if (data?.error) {
        throw new Error(data.error);
      }

      setGitlabConnectionStatus('disconnected');
      clearGitlabCache();
      trackEvent('gitlab_disconnected');
      window.dispatchEvent(new CustomEvent('codevibe_gitlab_disconnected'));
    } catch (err) {
      console.error('Failed to disconnect GitLab:', err);
    } finally {
      setIsDisconnectingGitlab(false);
    }
  }, [clearGitlabCache]);

  const effectiveConnectionStatus: GitlabConnectionStatus =
    !user?.id || checkedUserId !== user.id ? 'checking' : gitlabConnectionStatus;
  const effectiveIsFetchingProjects =
    isFetchingProjects ||
    effectiveConnectionStatus === 'checking' ||
    (activeWorkflow === 'gitlab' && isGitlabConnected && !hasFetchedRepos && gitlabProjects.length === 0 && !gitlabProjectsError);

  return {
    gitlabProjects,
    isFetchingProjects: effectiveIsFetchingProjects,
    gitlabProjectsError,
    gitlabSearchQuery,
    setGitlabSearchQuery,
    selectedProjectId,
    setSelectedProjectId,
    selectedProject: gitlabProjects.find(p => p.id === selectedProjectId) || null,
    gitlabMergeRequests,
    isFetchingMRs,
    gitlabMRsError,
    selectedMR,
    selectProject,
    selectMergeRequest,
    fetchGitlabProjects,
    fetchGitlabMergeRequests,
    gitlabConnectionStatus: effectiveConnectionStatus,
    isGitlabConnected,
    gitlabUsername,
    clearGitlabSelection,
    clearGitlabCache,
    disconnectGitlab,
    isDisconnectingGitlab
  };
}
