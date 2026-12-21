import { useState, useCallback, useEffect, useRef } from 'react';
import { analyzeCode, type AnalysisResult, type Category, type Finding } from '../analyzer';
import { supabase } from '../lib/supabase';
import { type ReviewedItem, fetchUserReviews, saveUserReview, getCachedUserReviews } from '../lib/reviewsService';
import { type ScanQuota, fetchScanQuota, readFunctionError, isDailyLimitError, dailyLimitMessage } from '../lib/scanQuota';
import { type User } from './useAuth';
import { trackEvent } from '../lib/posthog';
import { getFailedChecks, getPasteVerdict } from '../lib/findingsGrouping';
import { PreflightResult } from '../lib/upload/types';
import { pastedSnippetFileName } from '../lib/pastedCodeLanguage';

export type { ReviewedItem, ScanQuota };

export function useAnalysis(user?: User | null) {
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisResult, setAnalysisResult] = useState<AnalysisResult | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState<Category | 'all'>('all');
  const [expandedFinding, setExpandedFinding] = useState<number | null>(null);

  const [pastedCode, setPastedCode] = useState('');
  const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);
  const [fileContents, setFileContents] = useState<Map<string, string>>(new Map());

  // Initialize with cached reviews immediately for instant render without waiting for network
  const [reviewedItems, setReviewedItems] = useState<ReviewedItem[]>(() => {
    if (user?.id) {
      return getCachedUserReviews(user.id) || [];
    }
    return [];
  });

  const lastLoadedUserIdRef = useRef<string | null>(null);

  // Daily scan limit, read from the server. null until loaded (or if it cannot be loaded).
  const [scanQuota, setScanQuota] = useState<ScanQuota | null>(null);

  const refreshScanQuota = useCallback(async () => {
    if (!user?.id) {
      setScanQuota(null);
      return;
    }
    const quota = await fetchScanQuota();
    if (quota) setScanQuota(quota);
  }, [user?.id]);

  // Reload the quota on sign-in and whenever history changes. History is keyed on the
  // list itself, not its length: re-scanning a PR replaces its entry without adding one.
  useEffect(() => {
    refreshScanQuota();
  }, [refreshScanQuota, reviewedItems]);

  // When the limit is reached, reload the quota as soon as the next scan frees up.
  useEffect(() => {
    if (!scanQuota || scanQuota.remaining > 0 || !scanQuota.resetsAt) return;
    const wait = Math.max(scanQuota.resetsAt.getTime() - Date.now(), 0) + 1000;
    const timer = setTimeout(refreshScanQuota, Math.min(wait, 2_147_000_000));
    return () => clearTimeout(timer);
  }, [scanQuota, refreshScanQuota]);

  const isLimitReached = scanQuota !== null && scanQuota.remaining <= 0;

  // Fetch reviews from Supabase when user logs in, session initializes, or user changes
  useEffect(() => {
    if (!user?.id) {
      setReviewedItems([]);
      lastLoadedUserIdRef.current = null;
      return;
    }

    let isMounted = true;
    const currentUserId = user.id;

    // Check if we have cached reviews to show immediately
    const cached = getCachedUserReviews(currentUserId);
    if (cached && cached.length > 0) {
      setReviewedItems(cached);
    }

    const loadReviews = async (targetUserId: string) => {
      try {
        const items = await fetchUserReviews(targetUserId);
        if (isMounted) {
          setReviewedItems(items);
        }
      } catch (err) {
        console.error('Error fetching user reviews:', err);
      }
    };

    if (lastLoadedUserIdRef.current !== currentUserId) {
      lastLoadedUserIdRef.current = currentUserId;
      loadReviews(currentUserId);
    }

    // Subscribe to auth state changes to reload reviews on sign-in / session restore
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!isMounted) return;

      if (event === 'SIGNED_OUT' || !session?.user) {
        setReviewedItems([]);
        lastLoadedUserIdRef.current = null;
      } else if (session?.user?.id && session.user.id !== lastLoadedUserIdRef.current) {
        lastLoadedUserIdRef.current = session.user.id;
        loadReviews(session.user.id);
      }
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, [user?.id]);

  const handleFileUpload = useCallback((files: File[]) => {
    const MAX_SIZE = 2 * 1024 * 1024; // 2MB
    const validFiles = files.filter(file => {
      if (file.size > MAX_SIZE) {
        setAnalysisError(`File ${file.name} is too large (>${MAX_SIZE / 1024 / 1024}MB).`);
        return false;
      }
      return true;
    });

    if (validFiles.length === 0) return;

    setUploadedFiles(prev => [...prev, ...validFiles]);
    validFiles.forEach(file => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const content = e.target?.result as string;
        setFileContents(prev => {
          const next = new Map(prev);
          next.set(file.name, content);
          return next;
        });
      };
      reader.readAsText(file);
    });
  }, []);

  const getFindingCount = (res: any): number => {
    if (!res) return 0;
    if (Array.isArray(res.findings)) return res.findings.length;
    if (res.findings && typeof res.findings === 'object') {
      return (
        (res.findings.critical?.length || 0) +
        (res.findings.warning?.length || 0) +
        (res.findings.info?.length || 0)
      );
    }
    return typeof res.totalFindings === 'number' ? res.totalFindings : 0;
  };

  /**
   * Runs a Paste Code or Upload scan on the server. The server enforces the daily
   * limit and saves the scan to history. If the server cannot be reached, the local
   * analyzer runs instead and its result is saved from the browser.
   */
  const runSnippetScan = useCallback(async (
    reviewType: 'paste' | 'upload',
    displayName: string,
    files: { name: string; content: string }[],
    localFallbackCode: string,
  ) => {
    if (isLimitReached) {
      setAnalysisError(dailyLimitMessage(scanQuota));
      trackEvent('free_limit_reached', { review_type: reviewType });
      return;
    }

    trackEvent('analysis_started', { review_type: reviewType });
    setIsAnalyzing(true);
    setAnalysisResult(null);
    setAnalysisError(null);

    let finalResult: any = null;
    let reviewId: string | null = null;
    let savedByServer = false;

    const applyPasteVerdict = (res: any) => {
      if (!res || reviewType !== 'paste') return res;
      // FAIL if anything was found; PASS only if every check finished.
      return { ...res, reviewType: 'paste', verdict: getPasteVerdict(getFindingCount(res), getFailedChecks(res)) };
    };

    try {
      const { data, error } = await supabase.functions.invoke('analyze-snippet', {
        body: { files, reviewType, name: displayName }
      });

      if (error) {
        const details = await readFunctionError(error);
        if (isDailyLimitError(details)) {
          // The server refused the scan: show the limit, do not fall back to the local analyzer.
          if (details.quota) setScanQuota(details.quota);
          else refreshScanQuota();
          trackEvent('free_limit_reached', { review_type: reviewType });
          setAnalysisError(details.message);
          setIsAnalyzing(false);
          return;
        }
        throw new Error(details.message);
      }
      if (data?.error) throw new Error(data.error);

      finalResult = applyPasteVerdict(data.report);
      reviewId = typeof data.reviewId === 'string' ? data.reviewId : null;
      savedByServer = true;
      setAnalysisResult(finalResult);
    } catch (err: any) {
      console.error('Remote analysis failed, falling back to local analyzer:', err);
      try {
        finalResult = applyPasteVerdict(analyzeCode(localFallbackCode));
        setAnalysisResult(finalResult as any);
      } catch (fallbackErr: any) {
        trackEvent('analysis_failed', { review_type: reviewType });
        setAnalysisError(err?.message || fallbackErr?.message || 'Security analysis encountered an error. Please try again.');
        setAnalysisResult(null);
      }
    } finally {
      setIsAnalyzing(false);
    }

    if (!finalResult) return;

    const verdict = finalResult.verdict || 'NOT_VERIFIED';
    trackEvent('analysis_completed', {
      review_type: reviewType,
      verdict,
      finding_count: Array.isArray(finalResult.findings) ? finalResult.findings.length : 0,
    });

    const localItem: ReviewedItem = {
      ...(reviewId ? { id: reviewId } : {}),
      name: displayName,
      verdict,
      pr: null,
      date: new Date(),
      result: finalResult,
      reviewType
    };
    setReviewedItems(prev => [localItem, ...prev]);

    // The server already saved its scans. Only local-analyzer results are saved from here.
    if (!savedByServer && user?.id) {
      saveUserReview({
        userId: user.id,
        name: displayName,
        reviewType,
        verdict,
        report: finalResult
      }).then(savedItem => {
        if (savedItem?.id) {
          setReviewedItems(prev => [
            savedItem,
            ...prev.filter(item => item !== localItem)
          ]);
        }
      }).catch(err => {
        console.error('Failed to persist review:', err);
      });
    }
  }, [isLimitReached, scanQuota, refreshScanQuota, user?.id]);

  const handleCheckVibe = useCallback(async () => {
    let allCode = '';

    fileContents.forEach((content, name) => {
      allCode += `// ─── File: ${name} ───\n${content}\n\n`;
    });

    if (pastedCode.trim()) {
      allCode += `// ─── Pasted Code ───\n${pastedCode}\n\n`;
    }

    if (!allCode.trim()) return;

    const reviewType: 'upload' | 'paste' = uploadedFiles.length > 0 ? 'upload' : 'paste';
    const name = uploadedFiles.length > 0
      ? uploadedFiles.map(f => f.name).join(', ')
      : 'Pasted Code';
    const displayName = name.length > 40 ? name.slice(0, 37) + '...' : name;

    const files = [
      ...Array.from(fileContents.entries()).map(([fileName, content]) => ({ name: fileName, content })),
      ...(pastedCode.trim() ? [{ name: pastedSnippetFileName(pastedCode), content: pastedCode }] : [])
    ];

    await runSnippetScan(reviewType, displayName, files, allCode);
  }, [fileContents, pastedCode, uploadedFiles, runSnippetScan]);

  const handleStartUploadReview = useCallback(async (preflightResult: PreflightResult) => {
    // Invariant: BLOCK content NEVER reaches the review coordinator
    if (
      !preflightResult ||
      preflightResult.threatGateDecision === 'BLOCK' ||
      preflightResult.overallStatus === 'rejected' ||
      !preflightResult.safeFiles ||
      preflightResult.safeFiles.length === 0
    ) {
      console.warn('[ThreatGate] Blocked or unverified content rejected prior to review coordinator.');
      return;
    }

    // Direct 1-to-1 mapping of safe files without synthetic wrappers or context injections
    const files = preflightResult.safeFiles.map((file) => ({
      name: file.relativePath,
      content: file.untrustedContent,
    }));

    // Sync fileContents map for inspector views
    const nextMap = new Map<string, string>();
    preflightResult.safeFiles.forEach(f => {
      nextMap.set(f.relativePath, f.untrustedContent);
    });
    setFileContents(nextMap);

    const displayName = preflightResult.primaryFileName.length > 40
      ? preflightResult.primaryFileName.slice(0, 37) + '...'
      : preflightResult.primaryFileName;

    await runSnippetScan('upload', displayName, files, files.map(f => f.content).join('\n\n'));
  }, [runSnippetScan, setFileContents]);

  const filteredFindings = Array.isArray(analysisResult?.findings) 
    ? analysisResult.findings.filter((f: any) => activeCategory === 'all' || f.category === activeCategory)
    : [];

  return {
    isAnalyzing,
    setIsAnalyzing,
    analysisResult,
    setAnalysisResult,
    analysisError,
    setAnalysisError,
    activeCategory,
    setActiveCategory,
    expandedFinding,
    setExpandedFinding,
    pastedCode,
    setPastedCode,
    uploadedFiles,
    setUploadedFiles,
    fileContents,
    setFileContents,
    reviewedItems,
    setReviewedItems,
    handleFileUpload,
    handleCheckVibe,
    handleStartUploadReview,
    filteredFindings,
    isLimitReached,
    scanQuota,
    refreshScanQuota
  };
}
