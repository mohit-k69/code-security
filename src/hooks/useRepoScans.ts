import React, { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { cachedPullRequestList, loadPullRequestList, type PullRequestList, type RepoRequest } from '../lib/pullRequestList';
import { type ReviewedItem, reviewedItemFromServerScan, loadReviewReport } from '../lib/reviewsService';
import { DAILY_LIMIT_REACHED_MESSAGE, readFunctionError, isDailyLimitError } from '../lib/scanQuota';
import { trackEvent } from '../lib/posthog';
import { reportCommit } from '../lib/projectScan';

/** The open repository: how the server identifies it, and how history names it. */
export interface RepoScanTarget {
  /** Stable id of the repository in the app, so answers for another one are dropped. */
  key: string;
  provider: 'github' | 'gitlab' | 'bitbucket';
  /** Body fields that identify the repository to analyze-repository. */
  request: RepoRequest;
  /** "owner/repo", as History shows it. */
  name: string;
  repoOwner: string;
  repoName: string;
}

interface Options {
  target: RepoScanTarget | null;
  /** The signed-in person: each repository's list is kept for them, so reopening it is instant. */
  userId?: string | null;
  isLimitReached: boolean;
  reviewedItems: ReviewedItem[];
  setReviewedItems: React.Dispatch<React.SetStateAction<ReviewedItem[]>>;
  setAnalysisResult: (result: any) => void;
  setIsAnalyzing: (analyzing: boolean) => void;
  /** Called after a scan fails, so the "scans left today" counter can reload. */
  onScanQuotaChanged?: () => void;
}

/**
 * The PR picker for one repository: loads open PRs with this user's scan status,
 * scans one PR or the whole project, and opens earlier reports. Scans run on the
 * server, which checks the daily limit and saves each finished scan to history.
 */
/** What the server is asked for a repository's pull request list. */
export const listRequest = (repo: RepoScanTarget): RepoRequest => ({ ...repo.request, provider: repo.provider });

export function useRepoScans({
  target,
  userId,
  isLimitReached,
  reviewedItems,
  setReviewedItems,
  setAnalysisResult,
  setIsAnalyzing,
  onScanQuotaChanged,
}: Options) {
  const [list, setList] = useState<PullRequestList | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [scanning, setScanning] = useState<number | 'project' | null>(null);
  const [scanError, setScanError] = useState('');
  // The repository whose list is wanted now; answers for any other one are dropped.
  const currentKeyRef = useRef<string | null>(null);

  // Whether the open repository's list is on screen: a failed refresh then keeps it.
  const shownForRef = useRef<string | null>(null);

  const load = useCallback(async (repo: RepoScanTarget, options: { force?: boolean } = {}) => {
    currentKeyRef.current = repo.key;
    setIsLoading(true);
    setListError(null);
    try {
      const next = await loadPullRequestList(userId, listRequest(repo), options);
      if (currentKeyRef.current === repo.key) {
        setList(next);
        shownForRef.current = repo.key;
      }
    } catch (err: any) {
      if (currentKeyRef.current !== repo.key) return;
      if (shownForRef.current === repo.key) console.warn('Could not refresh the list:', err?.message || err);
      else setListError(err.message || 'Could not load the list.');
    } finally {
      if (currentKeyRef.current === repo.key) setIsLoading(false);
    }
  }, [userId]);

  /** Starts loading a repository's list before it is opened (the pointer is resting on its card). */
  const prefetch = useCallback((repo: RepoScanTarget): boolean => {
    if (cachedPullRequestList(userId, listRequest(repo))) return false;
    loadPullRequestList(userId, listRequest(repo)).catch(() => {});
    return true;
  }, [userId]);

  // Load the list whenever a repository is opened; clear it when one is closed. A list loaded
  // before shows at once, and the fresh one replaces it when it arrives.
  const targetKey = target?.key ?? null;
  useEffect(() => {
    const kept = target ? cachedPullRequestList(userId, listRequest(target)) : null;
    setList(kept);
    shownForRef.current = kept && target ? target.key : null;
    setListError(null);
    setScanError('');
    if (target) {
      if (cachedPullRequestList(userId, listRequest(target), { freshOnly: true })) {
        currentKeyRef.current = target.key;
        setIsLoading(false);
      } else {
        load(target);
      }
    } else {
      currentKeyRef.current = null;
      setIsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, load]);

  const reload = useCallback(() => {
    if (target) load(target, { force: true });
  }, [target, load]);

  /**
   * Scan one PR (by number) or the whole project: the live code on the default branch.
   * `pendingCommit` ("Scan Pending"): check the next files of the whole-project scan at
   * that commit instead; the report covers every part so far.
   */
  const scan = useCallback(async (what: number | 'project', pendingCommit?: string | null) => {
    if (!target) return;
    if (isLimitReached) {
      setScanError(DAILY_LIMIT_REACHED_MESSAGE);
      return;
    }
    const repo = target;
    const scope = what === 'project' ? 'project' : 'pr';
    setScanning(what);
    setScanError('');
    setIsAnalyzing(true);
    setAnalysisResult(null);
    trackEvent('analysis_started', { review_type: repo.provider, scope, ...(pendingCommit ? { pending: true } : {}) });
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const headers = session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : undefined;
      const { data, error } = await supabase.functions.invoke('analyze-repository', {
        headers,
        body: what === 'project'
          ? { ...repo.request, provider: repo.provider, scope: 'project', ...(pendingCommit ? { pendingCommit } : {}) }
          : { ...repo.request, provider: repo.provider, prNumber: what },
      });

      if (error) {
        const details = await readFunctionError(error);
        if (isDailyLimitError(details)) {
          onScanQuotaChanged?.();
          setIsAnalyzing(false);
          setScanError(details.message || DAILY_LIMIT_REACHED_MESSAGE);
          return;
        }
        throw new Error(details.message);
      }
      if (data?.error) throw new Error(data.error);
      if (!data?.report) throw new Error('No report was returned from the scan.');

      setAnalysisResult(data.report);
      setIsAnalyzing(false);
      trackEvent('analysis_completed', {
        review_type: repo.provider,
        verdict: data.report.verdict || 'NOT_VERIFIED',
        finding_count: Array.isArray(data.report.findings) ? data.report.findings.length : 0,
      });

      // The server saved this scan; mirror it in the local history list.
      // Scans with nothing to check are not saved.
      const savedItem = reviewedItemFromServerScan(data, {
        name: repo.name,
        reviewType: repo.provider,
        repoOwner: repo.repoOwner,
        repoName: repo.repoName,
        pr: what === 'project' ? null : what,
      });
      if (savedItem) {
        setReviewedItems((prev) => [savedItem, ...prev.filter((item) => item.id !== savedItem.id)]);
      }
    } catch (err: any) {
      console.error(`[${repo.provider}] Scan failed:`, err);
      onScanQuotaChanged?.();
      const message = err?.message || 'The scan failed. Please try again.';
      setScanError(message);
      setIsAnalyzing(false);
      trackEvent('analysis_failed', { review_type: repo.provider });
    } finally {
      setScanning(null);
      // The scanned PR moves to "Scanned" (or stays put if the scan failed).
      if (currentKeyRef.current === repo.key) load(repo, { force: true });
    }
  }, [target, isLimitReached, load, onScanQuotaChanged, setAnalysisResult, setIsAnalyzing, setReviewedItems]);

  /** "Scan Pending" on a whole-project report: the next files, at the commit it read. */
  const scanPending = useCallback((report: any) => {
    const commit = reportCommit(report);
    if (commit) scan('project', commit);
  }, [scan]);

  /** Open an earlier report from history. Uses no scan. */
  const openReport = useCallback(async (reviewId: string) => {
    setScanError('');
    const saved = reviewedItems.find((item) => item.id === reviewId);
    // The history list may hold only a short summary; the whole report is then fetched (and kept).
    const report = saved?.reportLoaded !== false && saved?.result?.verdict ? saved.result : await loadReviewReport(reviewId);
    if (report) {
      setAnalysisResult(report);
    } else {
      setScanError('This report could not be loaded. It may have been deleted from your history.');
    }
  }, [reviewedItems, setAnalysisResult]);

  return {
    list,
    isLoading,
    listError,
    scanning,
    scanError,
    clearScanError: () => setScanError(''),
    reload,
    prefetch,
    scan,
    scanPending,
    openReport,
  };
}
