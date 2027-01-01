import React, { useState, useEffect, useRef } from 'react';
import { Search, ChevronDown, FileText, ChevronRight, AlertTriangle, ArrowLeft, X, ExternalLink } from 'lucide-react';
import { safePrUrl, type ReviewedItem, peekReviewReport, preloadReviewReport, withFullReport } from '../../lib/reviewsService';
import { prefetchIntent } from '../../lib/prefetchIntent';
import { formatTimeAgo } from '../../lib/timeAgo';
import { HistoricalReportView } from './HistoricalReportView';
import { ErrorBoundary, ReviewCrashFallback } from '../common/ErrorBoundary';
import { readProjectProgress } from '../../lib/projectScan';
import { REVIEW_LIST_OPTIONS, listReviews, reviewVerdict } from '../../lib/reviewsList';

interface HistoryViewProps {
  reviewedItems: ReviewedItem[];
  isSearchExpanded: boolean;
  setIsSearchExpanded: (expanded: boolean) => void;
  isFilterOpen: boolean;
  setIsFilterOpen: (open: boolean) => void;
  filterOption: string;
  setFilterOption: (option: string) => void;
  setActiveTab: (tab: string) => void;
  setAnalysisResult: (result: any) => void;
  /** Told when a saved review is opened or closed (the scans-left counter steps aside for it). */
  onReviewOpenChange?: (open: boolean) => void;
}

// Built once: creating a date formatter for every row is slow on long lists.
const MONTH_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short' });
const TIME_FORMAT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });

function formatReviewDate(date: Date): string {
  const valid = !isNaN(date.getTime());
  const month = valid ? MONTH_FORMAT.format(date) : date.toLocaleString('en-US', { month: 'short' });
  const day = date.getDate();
  const time = valid ? TIME_FORMAT.format(date) : date.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  return `${month} ${day} at ${time}`;
}

/** The review with its whole report if that is already here; undefined while it must be fetched. */
function readyReview(review: ReviewedItem): ReviewedItem | undefined {
  if (review.reportLoaded !== false) return review;
  const report = review.id ? peekReviewReport(review.id) : null;
  return report ? { ...review, result: report, reportLoaded: true } : undefined;
}

/**
 * A saved review, opened. The Reviews list holds only what its rows show, so a report that has
 * not been loaded yet (rows load theirs when the pointer rests on them) is fetched here first.
 */
function SavedReview({ review, onBack }: { key?: React.Key; review: ReviewedItem; onBack: () => void }) {
  const [full, setFull] = useState<ReviewedItem | null | undefined>(() => readyReview(review));
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (full !== undefined) return;
    let live = true;
    withFullReport(review).then((item) => {
      if (live) setFull(item);
    });
    return () => {
      live = false;
    };
  }, [review, full, attempt]);

  if (full === undefined) {
    // The report's outline (with a working Back button) while its full text loads.
    const bar = 'rounded-full bg-gray-100 animate-pulse motion-reduce:animate-none';
    return (
      <div className="flex-1 flex flex-col min-w-0 bg-white overflow-hidden" role="status" aria-live="polite">
        <span className="sr-only">Opening this review</span>
        <div className="w-full max-w-5xl mx-auto px-3.5 sm:px-6 md:px-8 pt-4 pb-12 space-y-4 text-left">
          <div>
            <button
              onClick={onBack}
              aria-label="Back to Reviews"
              title="Back to Reviews"
              className="p-2 -ml-1 sm:-ml-2 rounded-lg text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors cursor-pointer inline-flex items-center shrink-0"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          </div>
          <div aria-hidden="true" className="bg-gray-50 border border-gray-200 rounded-xl p-3.5 sm:p-5 flex flex-col gap-3">
            <div className={`${bar} bg-white h-5 w-24`} />
            <p className="text-lg sm:text-xl font-bold text-gray-900 tracking-tight break-words">{review.name}</p>
            <div className="pt-1 grid grid-cols-2 sm:grid-cols-4 gap-4">
              {[0, 1, 2, 3].map((i) => <div key={i} className={`${bar} bg-white h-3.5 w-3/4`} />)}
            </div>
          </div>
          {[0, 1].map((i) => (
            <div key={i} aria-hidden="true" className="border border-gray-200 rounded-xl p-5 flex flex-col gap-3">
              <div className={`${bar} h-4 w-1/3`} />
              <div className={`${bar} h-3 w-5/6`} />
              <div className={`${bar} h-3 w-2/3`} />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (full === null) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-white">
        <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center mb-4">
          <AlertTriangle className="w-6 h-6 text-red-600" />
        </div>
        <h3 className="text-xl font-bold text-gray-900 mb-2">Unable to load this review.</h3>
        <p className="text-gray-500 text-sm max-w-md mb-6">
          Check your connection and try again.
        </p>
        <div className="flex items-center gap-2">
          <button
            onClick={onBack}
            className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-gray-200 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Reviews
          </button>
          <button
            onClick={() => {
              setFull(undefined);
              setAttempt((n) => n + 1);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 bg-gray-900 text-white rounded-lg text-sm font-medium hover:bg-gray-800 transition-colors cursor-pointer"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  return <HistoricalReportView review={full} onBack={onBack} />;
}

// How many of the newest reviews get their reports loaded while the Reviews list is open, so
// the ones most likely to be opened next open at once.
const PRELOAD_NEWEST = 3;

export function HistoryView({
  reviewedItems,
  isSearchExpanded,
  setIsSearchExpanded,
  isFilterOpen,
  setIsFilterOpen,
  filterOption,
  setFilterOption,
  setActiveTab,
  setAnalysisResult: _setAnalysisResult,
  onReviewOpenChange
}: HistoryViewProps) {
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      return params.get('reviewId') || null;
    }
    return null;
  });

  const [cachedReview, setCachedReview] = useState<ReviewedItem | null>(() => {
    if (typeof window !== 'undefined') {
      try {
        const stored = sessionStorage.getItem('cody_active_historical_review');
        if (stored) return JSON.parse(stored);
      } catch {
        // Safe fallback
      }
    }
    return null;
  });

  const [searchQuery, setSearchQuery] = useState('');
  // "Verdict" in the sort menu opens to Pass and Fail (open from the start when one is chosen).
  const isVerdictChoice = filterOption === REVIEW_LIST_OPTIONS.pass || filterOption === REVIEW_LIST_OPTIONS.fail;
  const [isVerdictOpen, setIsVerdictOpen] = useState(isVerdictChoice);

  // The sort menu closes on a click anywhere outside it.
  const filterMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isFilterOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (filterMenuRef.current && !filterMenuRef.current.contains(event.target as Node)) {
        setIsFilterOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isFilterOpen, setIsFilterOpen]);

  useEffect(() => {
    onReviewOpenChange?.(selectedReviewId !== null);
  }, [selectedReviewId, onReviewOpenChange]);

  // Load the newest reviews' reports in a quiet moment, one after another.
  const newestIds = reviewedItems.slice(0, PRELOAD_NEWEST).map((item) => `${item.id}:${item.reportLoaded}`).join(',');
  useEffect(() => {
    const newest = reviewedItems.slice(0, PRELOAD_NEWEST).filter((item) => item.reportLoaded === false);
    if (newest.length === 0) return;
    const start = () => newest.forEach((item) => preloadReviewReport(item));
    const idle = (window as any).requestIdleCallback as ((cb: () => void, opts?: { timeout: number }) => number) | undefined;
    if (idle) {
      const handle = idle(start, { timeout: 3000 });
      return () => (window as any).cancelIdleCallback?.(handle);
    }
    const timer = window.setTimeout(start, 500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the newest reviews' ids
  }, [newestIds]);
  useEffect(() => () => onReviewOpenChange?.(false), [onReviewOpenChange]);

  // Synchronize browser history / popstate
  useEffect(() => {
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      setSelectedReviewId(params.get('reviewId') || null);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const handleSelectReview = (item: ReviewedItem | null) => {
    if (item) {
      const id = item.id || item.name;
      setSelectedReviewId(id);
      setCachedReview(item);
      try {
        sessionStorage.setItem('cody_active_historical_review', JSON.stringify(item));
      } catch {
        // Safe fallback
      }
      const url = new URL(window.location.href);
      url.searchParams.set('tab', 'reviewed');
      url.searchParams.set('reviewId', id);
      window.history.pushState({ reviewId: id }, '', url.toString());
    } else {
      setSelectedReviewId(null);
      setCachedReview(null);
      try {
        sessionStorage.removeItem('cody_active_historical_review');
      } catch {
        // Safe fallback
      }
      const url = new URL(window.location.href);
      url.searchParams.delete('reviewId');
      window.history.pushState({}, '', url.toString());
    }
  };

  // If a historical review is currently selected, render the dedicated report view
  if (selectedReviewId) {
    const activeReview = 
      reviewedItems.find(item => (item.id && item.id === selectedReviewId) || item.name === selectedReviewId) ||
      (cachedReview && ((cachedReview.id && cachedReview.id === selectedReviewId) || cachedReview.name === selectedReviewId) ? cachedReview : null);

    if (activeReview) {
      return (
        <ErrorBoundary
          resetKey={activeReview.id || activeReview.name}
          fallback={<ReviewCrashFallback onBack={() => handleSelectReview(null)} />}
        >
          <SavedReview
            key={activeReview.id || activeReview.name}
            review={activeReview}
            onBack={() => handleSelectReview(null)}
          />
        </ErrorBoundary>
      );
    }

    // Historical review was not found (or failed to load) - show clear error state, NOT PASS
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-white">
        <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center mb-4">
          <AlertTriangle className="w-6 h-6 text-red-600" />
        </div>
        <h3 className="text-xl font-bold text-gray-900 mb-2">Unable to load this review.</h3>
        <p className="text-gray-500 text-sm max-w-md mb-6">
          The requested historical review could not be found or has expired.
        </p>
        <button
          onClick={() => handleSelectReview(null)}
          className="inline-flex items-center gap-2 px-4 py-2 bg-gray-900 text-white rounded-lg text-sm font-medium hover:bg-gray-800 transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Reviews
        </button>
      </div>
    );
  }

  // Filter and sort items (src/lib/reviewsList.ts)
  const filteredItems = listReviews(reviewedItems, filterOption, searchQuery, Date.now());

  const chooseListOption = (option: string) => {
    setFilterOption(option);
    setIsFilterOpen(false);
  };
  const menuItemClass = (option: string) =>
    `w-full text-left px-3.5 py-2 text-[12px] sm:text-[13px] hover:bg-gray-50 transition-colors cursor-pointer ${
      filterOption === option ? 'text-gray-900 font-medium' : 'text-gray-600 hover:text-gray-900'
    }`;
  const verdictItem = (option: string, label: string, dotClass: string) => (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={filterOption === option}
      onClick={() => chooseListOption(option)}
      className={`${menuItemClass(option)} flex items-center gap-2 pl-6`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} aria-hidden="true" />
      {label}
    </button>
  );

  // Standard Reviews list view
  return (
    <div className="flex-1 flex flex-col min-w-0 bg-white">
      {/* Header with Title and Search/Filter Controls */}
      <div className="px-4 py-4 sm:px-6 sm:py-5 md:px-8 md:py-6 border-b border-gray-100 flex flex-col md:flex-row md:items-center md:justify-between gap-3 md:gap-4">
        <div>
          <h2 className="text-[18px] sm:text-[20px] font-semibold text-gray-900 tracking-tight">Previous Reviews</h2>
          <p className="text-[13px] sm:text-[14px] text-gray-500 mt-0.5 md:mt-1">View history of your code analysis.</p>
        </div>
        
        <div className="flex items-center gap-2.5 sm:gap-4 w-full md:w-auto">
          {/* Search bar */}
          <div className={`flex items-center bg-gray-50 border border-gray-200 rounded-full transition-all duration-300 overflow-hidden ${
            isSearchExpanded 
              ? 'flex-1 md:flex-initial md:w-[280px]' 
              : 'w-[38px] sm:w-[40px]'
          } h-[38px] sm:h-[40px]`}>
            <button 
              id="search-reviews-btn"
              onClick={() => setIsSearchExpanded(true)}
              className="w-[38px] sm:w-[40px] h-[38px] sm:h-[40px] shrink-0 flex items-center justify-center text-gray-500 hover:text-gray-900 transition-colors focus:outline-none cursor-pointer"
              title="Search reviews"
              aria-label="Search reviews"
            >
              <Search className="w-4 h-4" />
            </button>
            <input 
              id="search-reviews-input"
              type="text"
              placeholder="Search reviews..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className={`w-full bg-transparent pr-2 py-1.5 text-[13px] sm:text-[14px] text-gray-900 placeholder:text-gray-500 outline-none min-w-0 ${isSearchExpanded ? 'opacity-100' : 'opacity-0'}`}
              onBlur={(e) => {
                if (e.target.value === '') {
                  setIsSearchExpanded(false);
                }
              }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="pr-3 text-gray-400 hover:text-gray-600 focus:outline-none cursor-pointer"
                title="Clear search"
                aria-label="Clear search input"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Filter Dropdown */}
          <div className="relative shrink-0" ref={filterMenuRef}>
            <button 
              id="filter-dropdown-btn"
              aria-haspopup="menu"
              aria-expanded={isFilterOpen}
              onClick={() => {
                if (!isFilterOpen) setIsVerdictOpen(isVerdictChoice);
                setIsFilterOpen(!isFilterOpen);
              }}
              className="flex items-center gap-1.5 sm:gap-2 px-3.5 sm:px-5 h-[38px] sm:h-[40px] rounded-full bg-white text-gray-900 text-[12px] sm:text-[13px] font-medium hover:bg-gray-50 transition-colors border border-gray-200 shadow-xs focus:outline-none cursor-pointer whitespace-nowrap"
            >
              <span>{filterOption}</span>
              <ChevronDown className={`w-3.5 h-3.5 sm:w-4 sm:h-4 text-gray-500 transition-transform duration-200 ${isFilterOpen ? 'rotate-180' : ''}`} />
            </button>
            {isFilterOpen && (
              <div role="menu" className="absolute top-full right-0 mt-1.5 w-36 sm:w-40 bg-white border border-gray-200 rounded-xl overflow-hidden z-20 shadow-lg">
                <button 
                  type="button"
                  role="menuitemradio"
                  aria-checked={filterOption === REVIEW_LIST_OPTIONS.alphabetical}
                  onClick={() => chooseListOption(REVIEW_LIST_OPTIONS.alphabetical)}
                  className={menuItemClass(REVIEW_LIST_OPTIONS.alphabetical)}
                >
                  Alphabetically
                </button>
                <button 
                  type="button"
                  role="menuitemradio"
                  aria-checked={filterOption === REVIEW_LIST_OPTIONS.byDate}
                  onClick={() => chooseListOption(REVIEW_LIST_OPTIONS.byDate)}
                  className={menuItemClass(REVIEW_LIST_OPTIONS.byDate)}
                >
                  By date
                </button>
                <button
                  type="button"
                  id="filter-verdict-btn"
                  role="menuitem"
                  aria-haspopup="true"
                  aria-expanded={isVerdictOpen}
                  aria-controls="filter-verdict-options"
                  onClick={() => setIsVerdictOpen(!isVerdictOpen)}
                  className={`w-full flex items-center justify-between px-3.5 py-2 text-[12px] sm:text-[13px] hover:bg-gray-50 transition-colors cursor-pointer ${
                    isVerdictChoice ? 'text-gray-900 font-medium' : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  <span>Verdict</span>
                  <ChevronRight className={`w-3.5 h-3.5 text-gray-400 transition-transform duration-200 ${isVerdictOpen ? 'rotate-90' : ''}`} />
                </button>
                {isVerdictOpen && (
                  <div id="filter-verdict-options" role="group" aria-label="Verdict" className="border-t border-gray-100 bg-gray-50/60 py-1">
                    {verdictItem(REVIEW_LIST_OPTIONS.pass, 'Pass', 'bg-emerald-500')}
                    {verdictItem(REVIEW_LIST_OPTIONS.fail, 'Fail', 'bg-red-500')}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Desktop Table Header (hidden on mobile) */}
      <div className="hidden md:flex items-center justify-between px-4 py-3 border-b border-gray-200 text-gray-500 text-[14px]">
        <div className="flex-1">Name</div>
        <div className="w-[120px] text-center">Verdict</div>
        <div className="w-[120px] text-center">PR</div>
        <div className="w-[150px] text-right">Date</div>
        <div className="w-[60px]"></div>
      </div>
      
      {/* Reviews List */}
      <div className="flex-1 overflow-y-auto custom-scrollbar">
        {/* Bottom room so the last reviews can scroll clear of the scans-left counter */}
        <div className="flex flex-col pb-24 md:pb-32">
          {filteredItems.map((item, i) => {
            const itemDate = item.date instanceof Date ? item.date : new Date(item.date || Date.now());
            const formattedDate = formatReviewDate(itemDate);
            // "2h ago" on the row; the exact date shows on hover.
            const timeAgo = formatTimeAgo(itemDate) ?? formattedDate;
            // The verdict saved with the scan (src/lib/reviewsList.ts; the Verdict menu uses it too).
            const { code: verdictCode, label: displayVerdict } = reviewVerdict(item);
            const verdictColor = verdictCode === 'FAIL' ? 'bg-red-100 text-red-700'
              : verdictCode === 'NOT_VERIFIED' ? 'bg-orange-100 text-orange-700'
              : verdictCode === 'NOTHING' ? 'bg-gray-100 text-gray-600'
              : 'bg-emerald-100 text-emerald-700';

            // The report loads while the pointer rests on the row (or as it is pressed).
            const rowPrefetch = item.reportLoaded === false ? prefetchIntent(() => preloadReviewReport(item)) : {};

            const isProjectScan = item.result?.scope === 'project' || item.result?.pullRequest?.scope === 'project';
            const prDisplay = isProjectScan ? 'Whole project' : item.pr ? `PR #${item.pr}` : 'PR —';
            const desktopPrDisplay = isProjectScan ? 'Whole project' : item.pr ? `PR #${item.pr}` : '—';
            // "Add login page · feature/login": which PR this scan was for. A whole project
            // scanned in parts also says how far it got: "Whole project · main · 100 of 150 files".
            const progress = isProjectScan ? readProjectProgress(item.result?.projectScan) : null;
            const progressText = progress && (progress.pendingFiles > 0 || progress.batch > 1)
              ? `${progress.checkedFiles} of ${progress.totalFiles} files`
              : '';
            const prDetail = [item.prTitle, item.prBranch, progressText]
              .map((value) => (typeof value === 'string' ? value.trim() : ''))
              .filter(Boolean)
              .join(' · ');
            const prUrl = isProjectScan ? null : safePrUrl(item.prUrl ?? item.result?.pullRequest?.url);
            const prLink = (label: string, className: string) =>
              prUrl ? (
                <a
                  href={prUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className={`inline-flex items-center gap-1 hover:text-gray-900 hover:underline ${className}`}
                  title="Open on the provider's site"
                  aria-label={`Open ${label} on the provider's site`}
                >
                  {label}
                  <ExternalLink className="w-3 h-3" />
                </a>
              ) : (
                <span className={className}>{label}</span>
              );

            return (
              <React.Fragment key={item.id || `${item.name}-${i}`}>
                {/* ─── Mobile Review Item (md:hidden) ─── */}
                <div 
                  onClick={() => handleSelectReview(item)}
                  {...rowPrefetch}
                  className="md:hidden flex items-center justify-between px-4 py-3.5 border-b border-gray-100 hover:bg-gray-50 active:bg-gray-100/70 transition-colors group cursor-pointer gap-3 w-full"
                >
                  {/* Left: Document Icon */}
                  <div className="w-8 h-8 rounded-lg bg-gray-100 flex items-center justify-center text-gray-400 group-hover:bg-white group-hover:shadow-xs transition-all shrink-0 self-start mt-0.5">
                    <FileText className="w-4 h-4" />
                  </div>

                  {/* Middle Content Hierarchy */}
                  <div className="flex-1 min-w-0 flex flex-col gap-1">
                    {/* Primary: Repository Name */}
                    <span 
                      className="text-[14px] font-semibold text-gray-900 truncate leading-snug"
                      title={item.name}
                    >
                      {item.name}
                    </span>
                    {prDetail && (
                      <span className="text-[12px] text-gray-600 truncate leading-snug" title={prDetail}>
                        {prDetail}
                      </span>
                    )}

                    {/* Secondary: Verdict Badge */}
                    <div className="flex items-center pt-0.5">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-bold tracking-wide ${verdictColor}`}>
                        {displayVerdict}
                      </span>
                    </div>

                    {/* Tertiary: PR + Date/Time (Single compact line, no awkward wraps) */}
                    <div className="flex items-center gap-1.5 text-[12px] text-gray-500 whitespace-nowrap overflow-hidden pt-0.5 leading-tight">
                      {prLink(prDisplay, 'font-medium text-gray-600 shrink-0')}
                      <span className="text-gray-300 shrink-0">·</span>
                      <span className="text-gray-500 shrink-0" title={formattedDate}>
                        {timeAgo}
                      </span>
                    </div>
                  </div>

                  {/* Right: Chevron */}
                  <div className="shrink-0 flex items-center justify-center pl-1 text-gray-300">
                    <ChevronRight className="w-5 h-5 text-gray-400 group-hover:text-gray-600 transition-colors" />
                  </div>
                </div>

                {/* ─── Desktop Table Row (hidden md:flex) ─── */}
                <div 
                  onClick={() => handleSelectReview(item)}
                  {...rowPrefetch}
                  className="hidden md:flex items-center justify-between px-4 py-4 border-b border-gray-100 hover:bg-gray-50 transition-colors group cursor-pointer"
                >
                  <div className="flex-1 flex items-center gap-3 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-gray-100 flex items-center justify-center text-gray-400 group-hover:bg-white group-hover:shadow-sm transition-all shrink-0">
                      <FileText className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex flex-col pr-4">
                      <span className="text-[14px] font-medium text-gray-900 truncate">{item.name}</span>
                      {prDetail && (
                        <span className="text-[12px] text-gray-500 truncate" title={prDetail}>{prDetail}</span>
                      )}
                    </div>
                  </div>
                  
                  <div className="w-[120px] flex justify-center shrink-0">
                    <span className={`px-2.5 py-1 rounded-md text-[12px] font-bold text-center ${verdictColor}`}>
                      {displayVerdict}
                    </span>
                  </div>
                  
                  <div className="w-[120px] flex justify-center shrink-0">
                    {prLink(desktopPrDisplay, 'text-[13px] text-gray-600 font-medium')}
                  </div>
                  
                  <div className="w-[150px] text-right shrink-0">
                    <span className="text-[13px] text-gray-500" title={formattedDate}>
                      {timeAgo}
                    </span>
                  </div>
                  
                  <div className="w-[60px] flex justify-end shrink-0">
                    <ChevronRight className="w-5 h-5 text-gray-300 group-hover:text-gray-600 transition-colors" />
                  </div>
                </div>
              </React.Fragment>
            );
          })}

          {filteredItems.length === 0 && (
            <div className="flex flex-col items-center justify-center py-16 sm:py-20 text-gray-500 px-4 text-center">
              <FileText className="w-12 h-12 text-gray-300 mb-4" />
              <p className="text-[14px] font-medium text-gray-700">
                {searchQuery
                  ? 'No reviews match your search.'
                  : isVerdictChoice
                    ? `No reviews ${filterOption === REVIEW_LIST_OPTIONS.pass ? 'passed' : 'failed'} in the last 30 days.`
                    : 'No reviews yet.'}
              </p>
              {searchQuery ? (
                <button 
                  onClick={() => { setSearchQuery(''); setIsSearchExpanded(false); }}
                  className="mt-3 px-4 py-2 bg-white border border-gray-200 rounded-lg text-[13px] font-medium text-gray-700 hover:bg-gray-50 transition-colors cursor-pointer"
                >
                  Clear Search
                </button>
              ) : isVerdictChoice ? (
                <button
                  onClick={() => setFilterOption(REVIEW_LIST_OPTIONS.byDate)}
                  className="mt-3 px-4 py-2 bg-white border border-gray-200 rounded-lg text-[13px] font-medium text-gray-700 hover:bg-gray-50 transition-colors cursor-pointer"
                >
                  Show all reviews
                </button>
              ) : (
                <button 
                  onClick={() => setActiveTab('new')}
                  className="mt-4 px-4 py-2 bg-white border border-gray-200 rounded-lg text-[13px] font-medium text-gray-700 hover:bg-gray-50 transition-colors cursor-pointer"
                >
                  Start a Review
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

