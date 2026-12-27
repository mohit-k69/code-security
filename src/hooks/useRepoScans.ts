import React, { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { fetchPullRequestList, type PullRequestList, type RepoRequest } from '../lib/pullRequestList';
import { type ReviewedItem, reviewedItemFromServerScan, fetchReviewReport } from '../lib/reviewsService';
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
export function useRepoScans({
  target,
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

  const load = useCallback(async (repo: RepoScanTarget) => {
    currentKeyRef.current = repo.key;
    setIsLoading(true);
    setListError(null);
    try {
      const next = await fetchPullRequestList({ ...repo.request, provider: repo.provider });
      if (currentKeyRef.current === repo.key) setList(next);
    } catch (err: any) {
      if (currentKeyRef.current === repo.key) setListError(err.message || 'Could not load the list.');
    } finally {
      if (currentKeyRef.current === repo.key) setIsLoading(false);
    }
  }, []);

  // Load the list whenever a repository is opened; clear it when one is closed.
  const targetKey = target?.key ?? null;
  useEffect(() => {
    setList(null);
    setListError(null);
    setScanError('');
    if (target) {
      load(target);
    } else {
      currentKeyRef.current = null;
      setIsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, load]);

  const reload = useCallback(() => {
    if (target) load(target);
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
      if (currentKeyRef.current === repo.key) load(repo);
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
    const saved = reviewedItems.find((item) => item.id === reviewId)?.result;
    const report = saved && saved.verdict ? saved : await fetchReviewReport(reviewId);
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
    scan,
    scanPending,
    openReport,
  };
}
