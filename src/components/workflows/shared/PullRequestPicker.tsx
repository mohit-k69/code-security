import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  FileText,
  GitPullRequest,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Star,
} from 'lucide-react';
import {
  PR_TABS,
  type PrTab,
  type ProjectStatus,
  type PullRequestList,
  type PullRequestListItem,
  formatUpdatedAgo,
  groupPullRequests,
} from '../../../lib/pullRequestList';
import { checkedPercent, nextBatchSize } from '../../../lib/projectScan';

interface PullRequestPickerProps {
  /** "owner/repo", shown at the top. */
  repoName: string;
  /** "pull request" or "merge request", for the words on screen. */
  itemLabel?: string;
  /** "#" for pull requests, "!" for GitLab merge requests. */
  numberPrefix?: string;
  list: PullRequestList | null;
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onBack: () => void;
  onScan: (item: PullRequestListItem) => void;
  /** Scan the whole project: the live code on the default branch. */
  onScanProject: () => void;
  /** "Scan Pending": check the next files of the whole-project scan at this commit. */
  onScanPending?: (commitSha: string) => void;
  onOpenReport: (reviewId: string) => void;
  /** What is being scanned right now: a PR number, the whole project, or nothing. */
  scanning: number | 'project' | null;
  isLimitReached: boolean;
  /** Off when the page header already shows the repository name, back and refresh. */
  showHeader?: boolean;
}

function ProjectCard({
  project,
  scanning,
  isLimitReached,
  onScanProject,
  onScanPending,
  onOpenReport,
}: {
  project: ProjectStatus;
  scanning: number | 'project' | null;
  isLimitReached: boolean;
  onScanProject: () => void;
  onScanPending?: (commitSha: string) => void;
  onOpenReport: (reviewId: string) => void;
}) {
  const isBusy = scanning !== null;
  const isScanning = scanning === 'project';
  const lastScanned = formatUpdatedAgo(project.lastScannedAt);
  const canScan = project.status !== 'scanned';
  // The latest scan is of the live code but didn't reach every file yet: Scan Pending checks the next ones.
  const pending = project.status === 'scanned' && project.progress && project.progress.pendingFiles > 0 ? project.progress : null;
  const canScanPending = Boolean(pending && onScanPending);
  const hasAction = canScan || canScanPending;
  const statusLine =
    project.status === 'new'
      ? 'Not scanned yet'
      : project.status === 'updated'
        ? `Changed since your last scan${lastScanned ? ` (${lastScanned})` : ''}`
        : pending
          ? `${pending.checkedFiles} of ${pending.totalFiles} files checked · ${pending.pendingFiles} pending`
          : `Up to date${lastScanned ? ` · scanned ${lastScanned}` : ''} · ${verdictLabel(project.lastVerdict)}`;
  const scanButtonClass = `inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[13px] font-medium transition-colors ${
    isBusy || isLimitReached ? 'bg-gray-100 text-gray-400 cursor-not-allowed' : 'bg-[#3f2a24] text-white hover:bg-[#2c1d19]'
  }`;
  return (
    <section
      aria-label="Whole project"
      className={`bg-white rounded-2xl border p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center gap-3 ${
        hasAction ? 'border-emerald-200 ring-1 ring-emerald-100' : 'border-gray-200'
      }`}
    >
      <div className="flex items-start gap-3 min-w-0 flex-1">
        <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
          <ShieldCheck className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <p className="text-[14px] font-semibold text-gray-900">
            Whole project <span className="font-normal text-gray-500">· {project.branch}</span>
          </p>
          <p className="text-[12px] text-gray-500">Checks the code that is live now, not just one change.</p>
          <p
            className={`text-[12px] mt-0.5 ${
              project.status === 'updated' || pending
                ? 'text-blue-700'
                : project.status === 'scanned'
                  ? project.lastVerdict === 'FAIL' ? 'text-red-700' : 'text-emerald-700'
                  : 'text-gray-600'
            }`}
            data-testid="project-card-status"
          >
            {statusLine}
          </p>
          {pending && (
            <div
              className="mt-2 h-1.5 w-full max-w-[220px] rounded-full bg-gray-100 overflow-hidden"
              role="progressbar"
              aria-label="Files checked"
              aria-valuemin={0}
              aria-valuemax={pending.totalFiles}
              aria-valuenow={pending.checkedFiles}
            >
              <div className="h-full rounded-full bg-emerald-500" style={{ width: `${checkedPercent(pending)}%` }} />
            </div>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0 sm:justify-end">
        {project.lastReviewId && (
          <button
            type="button"
            onClick={() => onOpenReport(project.lastReviewId!)}
            disabled={isBusy}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[13px] font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
              hasAction ? 'text-gray-600 hover:bg-gray-100' : 'bg-gray-100 text-gray-800 hover:bg-gray-200'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            {canScan ? 'Last report' : 'View report'}
          </button>
        )}
        {canScanPending && pending && (
          <button
            type="button"
            onClick={() => onScanPending!(project.headSha)}
            disabled={isBusy || isLimitReached}
            title={isLimitReached ? 'Daily scan limit reached' : `Check up to ${nextBatchSize(pending)} more files`}
            data-testid="project-card-scan-pending"
            className={scanButtonClass}
          >
            {isScanning ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Scanning…
              </>
            ) : isLimitReached ? (
              'Limit reached'
            ) : (
              'Scan Pending'
            )}
          </button>
        )}
        {canScan && (
          <button
            type="button"
            onClick={onScanProject}
            disabled={isBusy || isLimitReached}
            title={isLimitReached ? 'Daily scan limit reached' : 'Scan the whole project'}
            className={scanButtonClass}
          >
            {isScanning ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Scanning…
              </>
            ) : isLimitReached ? (
              'Limit reached'
            ) : project.status === 'updated' ? (
              'Scan again'
            ) : (
              'Scan project'
            )}
          </button>
        )}
      </div>
    </section>
  );
}

function verdictLabel(verdict: string | null): string {
  if (verdict === 'PASS') return 'Passed';
  if (verdict === 'FAIL') return 'Issues found';
  return 'Scanned';
}

function StatusBadge({ item, isRecommended }: { item: PullRequestListItem; isRecommended: boolean }) {
  const base = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap';
  return (
    <>
      {isRecommended && (
        <span className={`${base} bg-amber-50 text-amber-700 border border-amber-200`}>
          <Star className="w-3 h-3 fill-amber-400 text-amber-500" /> Recommended
        </span>
      )}
      {item.status === 'new' && <span className={`${base} bg-gray-100 text-gray-600`}>Not scanned</span>}
      {item.status === 'updated' && (
        <span className={`${base} bg-blue-50 text-blue-700`}>Updated since last scan</span>
      )}
      {item.status === 'scanned' && (
        <span
          className={`${base} ${item.lastVerdict === 'FAIL' ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'}`}
        >
          <CheckCircle2 className="w-3 h-3" /> {verdictLabel(item.lastVerdict)}
        </span>
      )}
      {item.status === 'no_code' && <span className={`${base} bg-gray-100 text-gray-600`}>No code to check</span>}
      {item.draft && <span className={`${base} bg-gray-50 text-gray-500 border border-gray-200`}>Draft</span>}
    </>
  );
}

/**
 * The list's outline while it loads for the first time: the page keeps its shape (project card,
 * then rows) and fills in, instead of a spinner in an empty page.
 */
function ListPlaceholder({ itemLabel }: { itemLabel: string }) {
  const bar = 'rounded-full bg-gray-100 animate-pulse motion-reduce:animate-none';
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-2.5">
      <span className="sr-only">Loading {itemLabel}s…</span>
      {[0, 1, 2].map((row) => (
        <div key={row} aria-hidden="true" className="bg-white border border-gray-200 rounded-2xl p-4 flex items-center gap-3">
          <div className="min-w-0 flex-1 flex flex-col gap-2">
            <div className={`${bar} h-4 w-16`} />
            <div className={`${bar} h-3.5 ${row === 1 ? 'w-2/5' : 'w-3/5'}`} />
            <div className={`${bar} h-3 w-1/3`} />
          </div>
          <div className={`${bar} h-8 w-20 shrink-0`} />
        </div>
      ))}
    </div>
  );
}

export function PullRequestPicker({
  repoName,
  itemLabel = 'pull request',
  numberPrefix = '#',
  list,
  isLoading,
  error,
  onRetry,
  onBack,
  onScan,
  onScanProject,
  onScanPending,
  onOpenReport,
  scanning,
  isLimitReached,
  showHeader = true,
}: PullRequestPickerProps) {
  const [tab, setTab] = useState<PrTab>('needs_review');
  const groups = useMemo(() => groupPullRequests(list), [list]);
  const items = groups[tab];
  const isBusy = scanning !== null;
  const project = list?.project ?? null;
  const total = list?.pullRequests.length ?? 0;

  const emptyState: { title: string; body: string; action?: { label: string; onClick: () => void } } = (() => {
    if (total === 0) {
      return {
        title: `No open ${itemLabel}s`,
        body: project
          ? `To check the code that is live now, scan the whole project above. ${itemLabel[0].toUpperCase()}${itemLabel.slice(1)}s you open will show up here.`
          : `Open a ${itemLabel} in this repository, then come back to scan it.`,
      };
    }
    if (tab === 'needs_review') {
      return {
        title: 'All caught up ✓',
        body: `Every open ${itemLabel} has been scanned at its latest commit. New commits will show up here.`,
        action: { label: `See scanned ${itemLabel}s`, onClick: () => setTab('scanned') },
      };
    }
    return { title: 'Nothing scanned yet', body: `${itemLabel[0].toUpperCase()}${itemLabel.slice(1)}s you scan will show up here.` };
  })();

  return (
    <div className="w-full flex flex-col gap-4 pb-12">
      {/* Repository header */}
      {showHeader && (
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onBack}
          className="p-2 -ml-2 rounded-xl hover:bg-gray-100 text-gray-500 hover:text-gray-900 transition-colors shrink-0"
          title="Back to repositories"
          aria-label="Back to repositories"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <div className="min-w-0 flex-1">
          <h3 className="text-[16px] font-semibold text-gray-900 truncate" title={repoName}>{repoName}</h3>
          <p className="text-[12px] text-gray-500">Scan the whole project or one {itemLabel}. Each scan uses 1 of your daily scans.</p>
        </div>
        <button
          type="button"
          onClick={onRetry}
          disabled={isLoading}
          className="p-2 rounded-xl hover:bg-gray-100 text-gray-500 hover:text-gray-900 transition-colors shrink-0 disabled:opacity-50"
          title="Refresh"
          aria-label="Refresh list"
        >
          <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>
      )}

      {project && !error && (
        <ProjectCard
          project={project}
          scanning={scanning}
          isLimitReached={isLimitReached}
          onScanProject={onScanProject}
          onScanPending={onScanPending}
          onOpenReport={onOpenReport}
        />
      )}

      {/* Segmented tabs */}
      {project && !error && (
        <h4 className="text-[13px] font-semibold text-gray-700 -mb-1 capitalize">{itemLabel}s</h4>
      )}
      <div className="flex justify-center">
        <div role="tablist" aria-label={`Filter ${itemLabel}s`} className="inline-flex p-1 bg-gray-100 rounded-full">
          {PR_TABS.map(({ id, label }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(id)}
                className={`px-3.5 sm:px-4 py-1.5 rounded-full text-[13px] font-medium transition-all whitespace-nowrap ${
                  active ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-800'
                }`}
              >
                {label}
                {list && <span className={`ml-1 text-[12px] ${active ? 'text-gray-500' : 'text-gray-400'}`}>({groups[id].length})</span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* Body */}
      {error ? (
        <div className="bg-white border border-red-100 rounded-2xl p-6 text-center">
          <p className="text-[14px] text-gray-800 font-medium mb-1">Couldn't load {itemLabel}s</p>
          <p className="text-[13px] text-gray-500 mb-4">{error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="px-4 py-2 rounded-full bg-gray-900 text-white text-[13px] font-medium hover:bg-gray-800"
          >
            Try again
          </button>
        </div>
      ) : !list && isLoading ? (
        <ListPlaceholder itemLabel={itemLabel} />
      ) : items.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-2xl p-8 flex flex-col items-center text-center">
          <div className="w-12 h-12 bg-gray-50 rounded-full flex items-center justify-center mb-3">
            {total > 0 && tab === 'needs_review' ? (
              <Sparkles className="w-6 h-6 text-emerald-500" />
            ) : (
              <GitPullRequest className="w-6 h-6 text-gray-400" />
            )}
          </div>
          <p className="text-[15px] font-semibold text-gray-900 mb-1">{emptyState.title}</p>
          <p className="text-[13px] text-gray-500 max-w-sm">{emptyState.body}</p>
          {emptyState.action && (
            <button
              type="button"
              onClick={emptyState.action.onClick}
              className="mt-4 px-4 py-1.5 rounded-full bg-gray-100 text-gray-800 text-[13px] font-medium hover:bg-gray-200 transition-colors"
            >
              {emptyState.action.label}
            </button>
          )}
        </div>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {items.map((item) => {
            const isRecommended = list?.recommended === item.number;
            const isScanning = scanning === item.number;
            const canScan = item.status === 'new' || item.status === 'updated';
            const updated = formatUpdatedAgo(item.updatedAt);
            return (
              <li
                key={item.number}
                className={`bg-white border rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center gap-3 ${
                  isRecommended && tab !== 'scanned' ? 'border-amber-200 ring-1 ring-amber-100' : 'border-gray-200'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 mb-1">
                    <StatusBadge item={item} isRecommended={isRecommended && canScan} />
                  </div>
                  <p className="text-[14px] font-medium text-gray-900 truncate" title={item.title}>{item.title}</p>
                  <p className="text-[12px] text-gray-500 truncate">
                    {numberPrefix}{item.number}
                    {item.branch && <> · {item.branch}</>}
                    {updated && <> · updated {updated}</>}
                    {item.author && <> · {item.author}</>}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0 sm:justify-end">
                  {item.url && (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-2 rounded-full text-gray-400 hover:text-gray-800 hover:bg-gray-100"
                      title={`Open ${itemLabel}`}
                      aria-label={`Open ${itemLabel} ${numberPrefix}${item.number}`}
                    >
                      <ExternalLink className="w-4 h-4" />
                    </a>
                  )}
                  {item.lastReviewId && (
                    <button
                      type="button"
                      onClick={() => onOpenReport(item.lastReviewId!)}
                      disabled={isBusy}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[13px] font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                        canScan ? 'text-gray-600 hover:bg-gray-100' : 'bg-gray-100 text-gray-800 hover:bg-gray-200'
                      }`}
                    >
                      <FileText className="w-3.5 h-3.5" />
                      {canScan ? 'Last report' : 'View report'}
                    </button>
                  )}
                  {canScan && (
                    <button
                      type="button"
                      onClick={() => onScan(item)}
                      disabled={isBusy || isLimitReached}
                      title={isLimitReached ? 'Daily scan limit reached' : `Scan ${numberPrefix}${item.number}`}
                      className={`inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[13px] font-medium transition-colors ${
                        isBusy || isLimitReached
                          ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                          : 'bg-[#3f2a24] text-white hover:bg-[#2c1d19]'
                      }`}
                    >
                      {isScanning ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Scanning…
                        </>
                      ) : isLimitReached ? (
                        'Limit reached'
                      ) : isRecommended ? (
                        'Scan this'
                      ) : item.status === 'updated' ? (
                        'Scan again'
                      ) : (
                        'Scan'
                      )}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
