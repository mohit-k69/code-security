import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { useGitlab } from '../../hooks/useGitlab';
import { useRepoScans, listRequest, type RepoScanTarget } from '../../hooks/useRepoScans';
import { preloadPullRequestLists } from '../../lib/pullRequestList';
import { User } from '../../hooks/useAuth';
import { GitlabHeader } from './gitlab/GitlabHeader';
import { GitlabConnectCard } from './gitlab/GitlabConnectCard';
import { GitlabProjectList } from './gitlab/GitlabProjectList';
import { PullRequestPicker } from './shared/PullRequestPicker';
import { RepoListPlaceholder } from './shared/RepoListPlaceholder';
import { ReviewedItem } from '../../lib/reviewsService';
import type { GitlabProject } from '../../hooks/useGitlab';

/** A GitLab project as the server identifies it, for its merge request list and scans. */
function gitlabScanTarget(project: GitlabProject): RepoScanTarget {
  const repo = project.path_with_namespace || project.name;
  return {
    key: `gitlab:${project.id}`,
    provider: 'gitlab',
    request: { projectId: project.id, owner: project.namespace?.path || '', repo },
    name: repo,
    repoOwner: project.namespace?.path || '',
    repoName: project.name,
  };
}

interface GitlabWorkflowProps {
  user?: User | null;
  setActiveWorkflow: (workflow: 'none' | 'upload' | 'paste' | 'github' | 'gitlab' | 'sync') => void;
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

export function GitlabWorkflow({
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
}: GitlabWorkflowProps) {
  const [viewStyle, setViewStyle] = useState<'grid' | 'list'>('grid');
  const [isSearchExpanded, setIsSearchExpanded] = useState(false);
  const [linkError, setLinkError] = useState('');

  const {
    gitlabProjects,
    isFetchingProjects,
    gitlabProjectsError,
    gitlabSearchQuery,
    setGitlabSearchQuery,
    selectedProjectId,
    selectedProject,
    selectProject,
    fetchGitlabProjects,
    isGitlabConnected,
    gitlabConnectionStatus,
    gitlabUsername,
    clearGitlabSelection,
    disconnectGitlab,
    isDisconnectingGitlab,
  } = useGitlab('gitlab', user);

  // The open project, as the server identifies it. Scans and the list use the same
  // owner/repo, so each merge request's "Scanned" status matches its saved scans.
  const scanTarget = useMemo<RepoScanTarget | null>(
    () => (selectedProject ? gitlabScanTarget(selectedProject) : null),
    [selectedProject],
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

  // With the project list on screen, the first projects' merge requests load in the background.
  const topProjectsKey = gitlabProjects.slice(0, 3).map((project) => project.id).join(',');
  const isListShowing = !selectedProjectId && gitlabProjects.length > 0;
  useEffect(() => {
    if (!isListShowing) return;
    return preloadPullRequestLists(user?.id, gitlabProjects.slice(0, 3).map((project) => listRequest(gitlabScanTarget(project))));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the first projects' ids
  }, [isListShowing, topProjectsKey, user?.id]);

  const closeProject = () => {
    clearGitlabSelection();
    setAnalysisResult(null);
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className="flex-1 flex flex-col max-w-4xl mx-auto w-full px-2 sm:px-4 py-2 sm:py-6"
    >
      <GitlabHeader
        onBack={() => {
          if (selectedProjectId) {
            closeProject();
          } else {
            setActiveWorkflow('sync');
          }
        }}
        isSearchExpanded={isSearchExpanded}
        setIsSearchExpanded={setIsSearchExpanded}
        searchQuery={gitlabSearchQuery}
        setSearchQuery={setGitlabSearchQuery}
        onRefresh={selectedProject ? scans.reload : fetchGitlabProjects}
        isFetching={isFetchingProjects || scans.isLoading}
        title={selectedProject ? selectedProject.path_with_namespace || selectedProject.name : 'GitLab Projects'}
        subtitle={selectedProject ? 'Scan the whole project or one merge request. Each scan uses 1 of your daily scans.' : 'Select a project to review'}
        viewStyle={viewStyle}
        setViewStyle={setViewStyle}
        showSearch={!selectedProjectId}
        disconnectGitlab={disconnectGitlab}
        isDisconnecting={isDisconnectingGitlab}
        isGitlabConnected={isGitlabConnected}
        gitlabUsername={gitlabUsername}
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

      {/* Projects could not be loaded */}
      {gitlabProjectsError && !selectedProject && (
        <div className="mb-6 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center justify-between">
          <span>{gitlabProjectsError}</span>
          <button
            type="button"
            onClick={fetchGitlabProjects}
            className="px-2.5 py-1 bg-rose-100 hover:bg-rose-200 text-rose-800 rounded-lg text-xs font-medium cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Flow View Switch */}
      {gitlabConnectionStatus === 'checking' ? (
        <RepoListPlaceholder viewStyle={viewStyle} label="Connecting to GitLab..." />
      ) : !isGitlabConnected && gitlabProjects.length === 0 ? (
        <GitlabConnectCard
          linkError={linkError}
          setLinkError={setLinkError}
          gitlabUsername={gitlabUsername}
        />
      ) : selectedProject ? (
        // Keyed by project so each one opens on the "Needs review" tab.
        <div key={selectedProject.id}>
          <PullRequestPicker
            repoName={selectedProject.path_with_namespace || selectedProject.name}
            itemLabel="merge request"
            numberPrefix="!"
            list={scans.list}
            isLoading={scans.isLoading}
            error={scans.listError}
            onRetry={scans.reload}
            onBack={closeProject}
            onScan={(item) => scans.scan(item.number)}
            onScanProject={() => scans.scan('project')}
            onScanPending={(commitSha) => scans.scan('project', commitSha)}
            onOpenReport={scans.openReport}
            scanning={scans.scanning}
            isLimitReached={isLimitReached}
            showHeader={false}
          />
        </div>
      ) : gitlabProjectsError && gitlabProjects.length === 0 ? (
        null
      ) : (
        <GitlabProjectList
          projects={gitlabProjects}
          isFetching={isFetchingProjects}
          searchQuery={gitlabSearchQuery}
          viewStyle={viewStyle}
          onSelectProject={selectProject}
          onPrefetchProject={(project) => scans.prefetch(gitlabScanTarget(project))}
          selectedProjectId={selectedProjectId}
        />
      )}
    </motion.div>
  );
}
