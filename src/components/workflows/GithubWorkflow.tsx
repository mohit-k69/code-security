import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { supabase } from '../../lib/supabase';
import { GithubRepo, GithubConnectionStatus } from '../../hooks/useGithub';
import { type ReviewedItem, reviewedItemFromServerScan, loadReviewReport } from '../../lib/reviewsService';
import { cachedPullRequestList, loadPullRequestList, preloadPullRequestLists, type PullRequestList, type PullRequestListItem } from '../../lib/pullRequestList';
import { DAILY_LIMIT_REACHED_MESSAGE, readFunctionError, isDailyLimitError } from '../../lib/scanQuota';
import { type User } from '../../hooks/useAuth';
import { trackEvent } from '../../lib/posthog';
import { reportCommit } from '../../lib/projectScan';

// Extracted Components
import { GithubHeader } from './github/GithubHeader';
import { SetupIncompleteError, ConnectionError, GenericError } from './github/GithubErrorStates';
import { GithubRepoList } from './github/GithubRepoList';
import { GithubAnalysisModals, AnalysisState } from './github/GithubAnalysisModals';
import { PullRequestPicker } from './shared/PullRequestPicker';
import { RepoListPlaceholder } from './shared/RepoListPlaceholder';

/** A GitHub repository as the server identifies it, for its pull request list. */
const prListRequest = (repo: GithubRepo) => ({ provider: 'github', owner: repo.owner.login, repo: repo.name });

interface GithubWorkflowProps {
  user?: User | null;
  setActiveWorkflow: (workflow?: any) => void;
  isFetchingRepos: boolean;
  githubReposError: string;
  githubConnectionStatus?: GithubConnectionStatus;
  isGithubConnected?: boolean;
  githubUsername?: string | null;
  disconnectGithub?: () => void;
  isDisconnecting?: boolean;
  fetchGithubRepositories: () => void;
  githubSearchQuery: string;
  setGithubSearchQuery: (query: string) => void;
  githubRepos: GithubRepo[];
  selectedRepoId: number | null;
  setSelectedRepoId: (id: number | null) => void;
  providerTokenSetupError?: string | null;
  retryProviderTokenSetup?: () => void;
  reviewedItems: ReviewedItem[];
  setReviewedItems: React.Dispatch<React.SetStateAction<ReviewedItem[]>>;
  analysisResult: any;
  setAnalysisResult: (result: any) => void;
  isAnalyzing: boolean;
  setIsAnalyzing: (isAnalyzing: boolean) => void;
  /** True when the server reports no scans left in the last 24 hours. */
  isLimitReached?: boolean;
  /** Called after a scan fails, so the "scans left today" counter can reload. */
  onScanQuotaChanged?: () => void;
  /** Hands this screen's "Scan Pending" to the results panel (null when the screen closes). */
  onScanPendingReady?: (handler: ((report: any) => void) | null) => void;
}

export function GithubWorkflow({
  user,
  setActiveWorkflow,
  isFetchingRepos,
  githubReposError,
  githubConnectionStatus = 'checking',
  isGithubConnected = false,
  githubUsername = null,
  disconnectGithub,
  isDisconnecting = false,
  fetchGithubRepositories,
  githubSearchQuery,
  setGithubSearchQuery,
  githubRepos,
  selectedRepoId,
  setSelectedRepoId,
  providerTokenSetupError,
  retryProviderTokenSetup,
  reviewedItems = [],
  setReviewedItems,
  analysisResult,
  setAnalysisResult,
  isAnalyzing,
  setIsAnalyzing,
  isLimitReached = false,
  onScanQuotaChanged,
  onScanPendingReady,
}: GithubWorkflowProps) {
  const [isSearchExpanded, setIsSearchExpanded] = useState(false);
  const [viewStyle, setViewStyle] = useState<'grid' | 'list'>('grid');
  const [analysisState, setAnalysisState] = useState<AnalysisState>({ status: 'idle' });
  const [linkError, setLinkError] = useState<string>('');
  const [isConnectingGithub, setIsConnectingGithub] = useState<boolean>(false);
  const [prList, setPrList] = useState<PullRequestList | null>(null);
  const [isLoadingPrs, setIsLoadingPrs] = useState(false);
  const [prListError, setPrListError] = useState<string | null>(null);
  const [scanning, setScanning] = useState<number | 'project' | null>(null);
  // The repository whose list is wanted now; answers for any other one are dropped.
  const listRepoIdRef = useRef<number | null>(null);

  const selectedRepo = selectedRepoId !== null ? githubRepos.find(r => r.id === selectedRepoId) || null : null;

  // Whether the open repository's list is on screen: a failed refresh then keeps it.
  const listShownForRef = useRef<number | null>(null);
  const userId = user?.id;

  const loadPrList = useCallback(async (repo: GithubRepo, options: { force?: boolean } = {}) => {
    listRepoIdRef.current = repo.id;
    setIsLoadingPrs(true);
    setPrListError(null);
    try {
      const list = await loadPullRequestList(userId, prListRequest(repo), options);
      if (listRepoIdRef.current === repo.id) {
        setPrList(list);
        listShownForRef.current = repo.id;
      }
    } catch (err: any) {
      if (listRepoIdRef.current !== repo.id) return;
      if (listShownForRef.current === repo.id) console.warn('Could not refresh pull requests:', err?.message || err);
      else setPrListError(err.message || 'Could not load pull requests.');
    } finally {
      if (listRepoIdRef.current === repo.id) setIsLoadingPrs(false);
    }
  }, [userId]);

  /** Starts loading a repository's pull requests before it is opened (the pointer rests on its card). */
  const prefetchPrList = useCallback((repo: GithubRepo): boolean => {
    if (cachedPullRequestList(userId, prListRequest(repo))) return false;
    loadPullRequestList(userId, prListRequest(repo)).catch(() => {});
    return true;
  }, [userId]);

  // Load the PR list whenever a repository is opened. A list loaded before shows at once, and
  // the fresh one replaces it when it arrives.
  const selectedRepoKey = selectedRepo?.id ?? null;
  useEffect(() => {
    const kept = selectedRepo ? cachedPullRequestList(userId, prListRequest(selectedRepo)) : null;
    setPrList(kept);
    listShownForRef.current = kept && selectedRepo ? selectedRepo.id : null;
    setPrListError(null);
    if (selectedRepo) {
      if (cachedPullRequestList(userId, prListRequest(selectedRepo), { freshOnly: true })) {
        listRepoIdRef.current = selectedRepo.id;
        setIsLoadingPrs(false);
      } else {
        loadPrList(selectedRepo);
      }
    } else {
      listRepoIdRef.current = null;
      setIsLoadingPrs(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRepoKey, loadPrList]);

  // With the repository list on screen, the first repositories' pull requests load in the background.
  const topReposKey = githubRepos.slice(0, 3).map((repo) => repo.id).join(',');
  const isListShowing = !selectedRepo && githubRepos.length > 0;
  useEffect(() => {
    if (!isListShowing) return;
    return preloadPullRequestLists(userId, githubRepos.slice(0, 3).map(prListRequest));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the first repositories' ids
  }, [isListShowing, topReposKey, userId]);

  const openRepo = (repo: GithubRepo) => {
    setAnalysisResult(null);
    setAnalysisState({ status: 'idle' });
    setSelectedRepoId(repo.id);
  };

  const closeRepo = () => {
    setAnalysisResult(null);
    setAnalysisState({ status: 'idle' });
    setSelectedRepoId(null);
  };

  const openReport = async (reviewId: string) => {
    const saved = reviewedItems.find(item => item.id === reviewId);
    // The history list may hold only a short summary; the whole report is then fetched (and kept).
    const report = saved?.reportLoaded !== false && saved?.result?.verdict ? saved.result : await loadReviewReport(reviewId);
    if (report) {
      setAnalysisState({ status: 'success', report });
      setAnalysisResult(report);
    } else {
      setAnalysisState({ status: 'error', message: 'This report could not be loaded. It may have been deleted from your history.' });
    }
  };

  React.useEffect(() => {
    const handleOAuthError = (e: any) => {
      setIsConnectingGithub(false);
      if (e.detail?.message) {
        setLinkError(e.detail.message);
      }
    };
    window.addEventListener('codevibe_github_oauth_error', handleOAuthError);
    return () => {
      window.removeEventListener('codevibe_github_oauth_error', handleOAuthError);
    };
  }, []);

  const handleConnectGithub = async () => {
    if (isConnectingGithub) return;
    setIsConnectingGithub(true);
    setLinkError('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      
      if (!session) {
        setLinkError('You must be logged in to connect GitHub.');
        setIsConnectingGithub(false);
        return;
      }

      const res = await fetch('/api/functions/github-init', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.access_token}`
        }
      });

      if (!res.ok) {
        let errorMsg = 'Failed to initiate GitHub connection.';
        try {
          const body = await res.json();
          if (body.error) errorMsg = body.error;
        } catch {}
        setLinkError(errorMsg);
        setIsConnectingGithub(false);
        return;
      }

      const data = await res.json();
      if (data.url) {
        window.location.assign(data.url);
      } else {
        setLinkError('Invalid response from server.');
        setIsConnectingGithub(false);
      }
    } catch (err: any) {
      console.error('[GITHUB_OAUTH] Error:', err);
      setIsConnectingGithub(false);
      setLinkError(err.message || 'An unexpected error occurred.');
    }
  };

  /**
   * Scan one PR (by number), or the whole project: the live code on the default branch.
   * `pendingCommit` ("Scan Pending"): check the next files of the whole-project scan at
   * that commit instead; the report covers every part so far.
   */
  const handleAnalyze = async (repo: GithubRepo, target: number | 'project', pendingCommit?: string | null) => {
    const prNumber = target === 'project' ? undefined : target;
    if (isLimitReached) {
      setAnalysisState({
        status: 'limit_reached',
        message: DAILY_LIMIT_REACHED_MESSAGE
      });
      return;
    }

    setScanning(target);
    setIsAnalyzing(true);
    setAnalysisResult(null);
    setAnalysisState({ status: 'loading' });
    trackEvent('analysis_started', { review_type: 'github', scope: target === 'project' ? 'project' : 'pr', ...(pendingCommit ? { pending: true } : {}) });
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const headers = session?.access_token
        ? { Authorization: `Bearer ${session.access_token}` }
        : undefined;

      const { data, error } = await supabase.functions.invoke('analyze-repository', {
        headers,
        body: target === 'project'
          ? { owner: repo.owner.login, repo: repo.name, scope: 'project', ...(pendingCommit ? { pendingCommit } : {}) }
          : { owner: repo.owner.login, repo: repo.name, prNumber }
      });
      
      if (error) {
        const details = await readFunctionError(error);
        if (isDailyLimitError(details)) {
          onScanQuotaChanged?.();
          setIsAnalyzing(false);
          setAnalysisState({ status: 'limit_reached', message: details.message });
          return;
        }
        throw new Error(details.message);
      }
      if (data?.error) throw new Error(data.error);

      if (data.report) {
        setAnalysisState({ status: 'success', report: data.report });
        setAnalysisResult(data.report);
        setIsAnalyzing(false);

        const findingCount = Array.isArray(data.report.findings) ? data.report.findings.length : 0;
        trackEvent('analysis_completed', {
          review_type: 'github',
          verdict: data.report.verdict || 'NOT_VERIFIED',
          finding_count: findingCount,
        });

        // The server saves every finished scan to history (see finalize_review), so the
        // browser only mirrors it locally. Scans with nothing to check are not saved.
        const savedItem = reviewedItemFromServerScan(data, {
          name: `${repo.owner.login}/${repo.name}`,
          reviewType: 'github',
          repoOwner: repo.owner.login,
          repoName: repo.name,
          pr: prNumber ?? null,
        });
        if (savedItem) {
          setReviewedItems(prev => [savedItem, ...prev.filter(item => item.id !== savedItem.id)]);
        }
      } else {
        throw new Error('Unknown response from server');
      }
    } catch (err: any) {
      console.error('Analyze Error:', err);
      onScanQuotaChanged?.();
      trackEvent('analysis_failed', { review_type: 'github' });
      setIsAnalyzing(false);
      setAnalysisState({ status: 'error', message: err.message || 'Failed to start analysis.' });
    } finally {
      setScanning(null);
      // The scanned PR moves to "Scanned" and the project card to "Up to date" (or they
      // stay as they were if the scan failed).
      if (listRepoIdRef.current === repo.id) loadPrList(repo, { force: true });
    }
  };

  const handleScanPr = (item: PullRequestListItem) => {
    if (selectedRepo) handleAnalyze(selectedRepo, item.number);
  };

  const handleScanProject = () => {
    if (selectedRepo) handleAnalyze(selectedRepo, 'project');
  };

  /** "Scan Pending" on the Whole project card: the next files at the commit it scanned. */
  const handleScanPending = (commitSha: string) => {
    if (selectedRepo) handleAnalyze(selectedRepo, 'project', commitSha);
  };

  // The results panel's "Scan Pending" runs here, where the open repository is known.
  // A ref keeps the handler the panel holds the same while this screen re-renders.
  const scanPendingRef = useRef<(report: any) => void>(() => {});
  useEffect(() => {
    scanPendingRef.current = (report: any) => {
      const commit = reportCommit(report);
      if (commit) handleScanPending(commit);
    };
  });
  const scanPending = useCallback((report: any) => scanPendingRef.current(report), []);
  useEffect(() => {
    onScanPendingReady?.(scanPending);
    return () => onScanPendingReady?.(null);
  }, [onScanPendingReady, scanPending]);

  const repoBody = selectedRepo ? (
    // Keyed by repository so each one opens on the "Needs review" tab.
    <div key={selectedRepo.id} className="overflow-y-auto pr-2 pt-3 pl-1 custom-scrollbar">
      <PullRequestPicker
        repoName={selectedRepo.full_name || `${selectedRepo.owner.login}/${selectedRepo.name}`}
        list={prList}
        isLoading={isLoadingPrs}
        error={prListError}
        onRetry={() => loadPrList(selectedRepo, { force: true })}
        onBack={closeRepo}
        onScan={handleScanPr}
        onScanProject={handleScanProject}
        onScanPending={handleScanPending}
        onOpenReport={openReport}
        scanning={scanning}
        isLimitReached={isLimitReached}
        showHeader={false}
      />
    </div>
  ) : (
    <GithubRepoList 
      githubRepos={githubRepos}
      githubSearchQuery={githubSearchQuery}
      selectedRepoId={selectedRepoId}
      handleAnalyze={openRepo}
      onPrefetchRepo={prefetchPrList}
      viewStyle={viewStyle}
    />
  );

  return (
    <motion.div 
      initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}
      className="flex-1 flex flex-col h-full"
    >
      <GithubHeader 
        setActiveWorkflow={setActiveWorkflow}
        isSearchExpanded={isSearchExpanded}
        setIsSearchExpanded={setIsSearchExpanded}
        githubSearchQuery={githubSearchQuery}
        setGithubSearchQuery={setGithubSearchQuery}
        viewStyle={viewStyle}
        setViewStyle={setViewStyle}
        onRefresh={fetchGithubRepositories}
        isRefreshingRepos={isFetchingRepos}
        isAnalysisMode={selectedRepoId !== null || isAnalyzing || Boolean(analysisResult?.verdict)}
        githubUsername={githubUsername}
        isConnectingGithub={isConnectingGithub}
        disconnectGithub={disconnectGithub}
        isDisconnecting={isDisconnecting}
        openRepo={selectedRepo ? {
          name: selectedRepo.full_name || `${selectedRepo.owner.login}/${selectedRepo.name}`,
          subtitle: 'Scan the whole project or one pull request. Each scan uses 1 of your daily scans.',
          onBack: closeRepo,
          onRefresh: () => loadPrList(selectedRepo, { force: true }),
          isRefreshing: isLoadingPrs,
        } : null}
      />
      
      <div className={`flex-1 flex flex-col ${selectedRepoId !== null ? 'max-w-full' : 'max-w-6xl'} mx-auto w-full pt-4 h-[calc(100vh-200px)]`}>
        {githubConnectionStatus === 'checking' ? (
          <RepoListPlaceholder viewStyle={viewStyle} label="Fetching your repositories..." />
        ) : !isGithubConnected ? (
          <ConnectionError 
            githubReposError={githubReposError} 
            handleConnectGithub={handleConnectGithub} 
            linkError={linkError} 
            isConnecting={isConnectingGithub}
            githubUsername={githubUsername}
          />
        ) : isFetchingRepos && githubRepos.length === 0 ? (
          // First load only: a refresh keeps the list on screen (the header's icon spins).
          <RepoListPlaceholder viewStyle={viewStyle} label="Fetching your repositories..." />
        ) : githubRepos.length > 0 ? (
          <div className="flex flex-col h-full">
            {repoBody}

            <GithubAnalysisModals 
              analysisState={analysisState}
              setAnalysisState={setAnalysisState}
            />
          </div>
        ) : providerTokenSetupError ? (
          <SetupIncompleteError 
            providerTokenSetupError={providerTokenSetupError} 
            retryProviderTokenSetup={retryProviderTokenSetup || (() => {})} 
            handleConnectGithub={handleConnectGithub}
          />
        ) : githubReposError ? (
          <GenericError 
            githubReposError={githubReposError} 
            fetchGithubRepositories={fetchGithubRepositories} 
          />
        ) : (
          <div className="flex flex-col h-full">
            {repoBody}

            <GithubAnalysisModals 
              analysisState={analysisState}
              setAnalysisState={setAnalysisState}
            />
          </div>
        )}
      </div>
    </motion.div>
  );
}
