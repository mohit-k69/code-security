import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { useBitbucket } from '../../hooks/useBitbucket';
import { useRepoScans, listRequest, type RepoScanTarget } from '../../hooks/useRepoScans';
import { preloadPullRequestLists } from '../../lib/pullRequestList';
import { User } from '../../hooks/useAuth';
import { BitbucketHeader } from './bitbucket/BitbucketHeader';
import { BitbucketConnectCard } from './bitbucket/BitbucketConnectCard';
import { BitbucketRepoList } from './bitbucket/BitbucketRepoList';
import { PullRequestPicker } from './shared/PullRequestPicker';
import { RepoListPlaceholder } from './shared/RepoListPlaceholder';
import { ReviewedItem } from '../../lib/reviewsService';
import type { BitbucketRepo } from '../../hooks/useBitbucket';

/** A Bitbucket repository as the server identifies it ("workspace/slug"), for its PR list and scans. */
function bitbucketScanTarget(repoInfo: BitbucketRepo): RepoScanTarget {
  const [workspace, slug] = repoInfo.full_name.split('/');
  const owner = workspace || repoInfo.owner || repoInfo.workspace;
  const repo = slug || repoInfo.name;
  return {
    key: `bitbucket:${repoInfo.full_name}`,
    provider: 'bitbucket',
    request: { owner, repo },
    name: repoInfo.full_name,
    repoOwner: owner,
    repoName: repo,
  };
}

interface BitbucketWorkflowProps {
  user?: User | null;
  setActiveWorkflow: (workflow: any) => void;
  analysisResult?: any;
  setAnalysisResult: (result: any) => void;
  isAnalyzing: boolean;
  setIsAnalyzing: (analyzing: boolean) => void;
  reviewedItems: ReviewedItem[];
  setReviewedItems: React.Dispatch<React.SetStateAction<ReviewedItem[]>>;
  isLimitReached?: boolean;
  /** Called after a scan fails, so the "scans left today" counter can reload. */
  onScanQuotaChanged?: () => void;
  /** Hands this screen's "Scan Pending" to the results panel (null when the screen closes). */
  onScanPendingReady?: (handler: ((report: any) => void) | null) => void;
}

export function BitbucketWorkflow({
  user,
  setActiveWorkflow,
  analysisResult,
  setAnalysisResult,
  isAnalyzing,
  setIsAnalyzing,
  reviewedItems,
  setReviewedItems,
  isLimitReached = false,
  onScanQuotaChanged,
  onScanPendingReady,
}: BitbucketWorkflowProps) {
  const [viewStyle, setViewStyle] = useState<'grid' | 'list'>('grid');
  const [isSearchExpanded, setIsSearchExpanded] = useState(false);
  const [linkError, setLinkError] = useState('');

  const {
    bitbucketRepos,
    isFetchingRepos,
    bitbucketReposError,
    bitbucketSearchQuery,
    setBitbucketSearchQuery,
    selectedRepoFullName,
    selectedRepo,
    selectRepo,
    fetchBitbucketRepos,
    isBitbucketConnected,
    bitbucketUsername,
    isCheckingConnection,
    clearBitbucketSelection,
    disconnectBitbucket,
    isDisconnecting,
  } = useBitbucket('bitbucket', user);

  // The open repository, as the server identifies it ("workspace/slug"). Scans and
  // the list use the same owner/repo, so each PR's "Scanned" status matches its scans.
  const scanTarget = useMemo<RepoScanTarget | null>(
    () => (selectedRepo ? bitbucketScanTarget(selectedRepo) : null),
    [selectedRepo],
  );

  const scans = useRepoScans({
    target: scanTarget,
    userId: user?.id,
    isLimitReached,
    reviewedItems,
    setReviewedItems,
    setAnalysisResult,
    setIsAnalyzing,
    onScanQuotaChanged,
  });

  // The results panel's "Scan Pending" runs here, where the open repository is known.
  const { scanPending } = scans;
  useEffect(() => {
    onScanPendingReady?.(scanPending);
    return () => onScanPendingReady?.(null);
  }, [onScanPendingReady, scanPending]);

  // With the repository list on screen, the first repositories' pull requests load in the background.
  const topReposKey = bitbucketRepos.slice(0, 3).map((repoInfo) => repoInfo.full_name).join(',');
  const isListShowing = !selectedRepoFullName && bitbucketRepos.length > 0;
  useEffect(() => {
    if (!isListShowing) return;
    return preloadPullRequestLists(user?.id, bitbucketRepos.slice(0, 3).map((repoInfo) => listRequest(bitbucketScanTarget(repoInfo))));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the first repositories' names
  }, [isListShowing, topReposKey, user?.id]);

  const closeRepo = () => {
    clearBitbucketSelection();
    setAnalysisResult(null);
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className="flex-1 flex flex-col max-w-4xl mx-auto w-full px-2 sm:px-4 py-2 sm:py-6"
    >
      <BitbucketHeader
        onBack={() => {
          if (selectedRepoFullName) {
            closeRepo();
          } else {
            setActiveWorkflow('sync');
          }
        }}
        isSearchExpanded={isSearchExpanded}
        setIsSearchExpanded={setIsSearchExpanded}
        searchQuery={bitbucketSearchQuery}
        setSearchQuery={setBitbucketSearchQuery}
        onRefresh={selectedRepo ? scans.reload : fetchBitbucketRepos}
        isFetching={isFetchingRepos || scans.isLoading}
        title={selectedRepo ? selectedRepo.full_name : 'Bitbucket Repositories'}
        subtitle={selectedRepo ? 'Scan the whole project or one pull request. Each scan uses 1 of your daily scans.' : 'Select a repository to review'}
        viewStyle={viewStyle}
        setViewStyle={setViewStyle}
        showSearch={!selectedRepoFullName}
        disconnectBitbucket={disconnectBitbucket}
        isDisconnecting={isDisconnecting}
        isBitbucketConnected={isBitbucketConnected}
        bitbucketUsername={bitbucketUsername || user?.bitbucketUsername || null}
      />

      {/* A failed scan (or the daily limit) */}
      {scans.scanError && (
        <div role="alert" className="mb-4 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center justify-between gap-3">
          <span>{scans.scanError}</span>
          <button
            type="button"
            onClick={scans.clearScanError}
            className="px-2.5 py-1 bg-rose-100 hover:bg-rose-200 text-rose-800 rounded-lg text-xs font-medium cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Repositories could not be loaded */}
      {bitbucketReposError && !selectedRepo && (
        <div className="mb-6 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center justify-between">
          <span>{bitbucketReposError}</span>
          <button
            type="button"
            onClick={fetchBitbucketRepos}
            className="px-2.5 py-1 bg-rose-100 hover:bg-rose-200 text-rose-800 rounded-lg text-xs font-medium cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Flow View Switch */}
      {isCheckingConnection ? (
        <RepoListPlaceholder viewStyle={viewStyle} label="Loading your Bitbucket repositories..." />
      ) : !isBitbucketConnected && bitbucketRepos.length === 0 ? (
        <BitbucketConnectCard
          linkError={linkError}
          setLinkError={setLinkError}
          bitbucketUsername={bitbucketUsername || user?.bitbucketUsername || null}
        />
      ) : selectedRepo ? (
        // Keyed by repository so each one opens on the "Needs review" tab.
        <div key={selectedRepo.full_name}>
          <PullRequestPicker
            repoName={selectedRepo.full_name}
            list={scans.list}
            isLoading={scans.isLoading}
            error={scans.listError}
            onRetry={scans.reload}
            onBack={closeRepo}
            onScan={(item) => scans.scan(item.number)}
            onScanProject={() => scans.scan('project')}
            onScanPending={(commitSha) => scans.scan('project', commitSha)}
            onOpenReport={scans.openReport}
            scanning={scans.scanning}
            isLimitReached={isLimitReached}
            showHeader={false}
          />
        </div>
      ) : bitbucketReposError && bitbucketRepos.length === 0 ? (
        null
      ) : (
        <BitbucketRepoList
          repos={bitbucketRepos}
          isFetching={isFetchingRepos}
          searchQuery={bitbucketSearchQuery}
          viewStyle={viewStyle}
          onSelectRepo={selectRepo}
          onPrefetchRepo={(repoInfo) => scans.prefetch(bitbucketScanTarget(repoInfo))}
          selectedRepoFullName={selectedRepoFullName}
        />
      )}
    </motion.div>
  );
}
