import React, { useState, useEffect, useRef, useCallback, Suspense } from 'react';
import { useIsPhone } from './hooks/useIsPhone';
import { motion, useReducedMotion } from 'motion/react';
import { ChevronLeft } from 'lucide-react';
import { supabase, hasSavedSession } from './lib/supabase';
import { lazyWithPreload, preloadWhenIdle } from './lib/lazyWithPreload';
import { clearSessionCache } from './lib/sessionCache';
import { forgetReviewReports } from './lib/reviewsService';
import { identifyUser, resetUser, trackPageView, trackEvent } from './lib/posthog';

// Hooks
import { useAuth } from './hooks/useAuth';
import { useRecoveryPhrase } from './hooks/useRecoveryPhrase';
import { RecoveryPhraseScreen } from './components/auth/RecoveryPhraseScreen';
import { useWorkflow } from './hooks/useWorkflow';
import { useAnalysis } from './hooks/useAnalysis';
import { useGithub } from './hooks/useGithub';
import { useGitlab } from './hooks/useGitlab';
import { useBitbucket } from './hooks/useBitbucket';

// Core Layout & Home Components (Direct Imports)
import { Header } from './components/layout/Header';
import { DesktopMainTabs, PhoneMainTabs } from './components/layout/MainTabs';
import { DesktopScanLimit, PhoneScanLimit } from './components/layout/ScanLimit';
import { WorkflowSelector } from './components/workflows/WorkflowSelector';
import { ErrorBoundary, ReportCrashFallback } from './components/common/ErrorBoundary';

// Screens and dialogs download separately from the start-up code; once home is showing, they
// download in the background (see preloadWhenIdle below) so the first tap on each opens it at once.
const Onboarding = lazyWithPreload(() => import('./Onboarding'));
const AccountSwitcherModal = lazyWithPreload(() => import('./components/auth/AccountSwitcherModal').then(m => ({ default: m.AccountSwitcherModal })));
const UploadWorkflow = lazyWithPreload(() => import('./components/workflows/UploadWorkflow').then(m => ({ default: m.UploadWorkflow })));
const PasteWorkflow = lazyWithPreload(() => import('./components/workflows/PasteWorkflow').then(m => ({ default: m.PasteWorkflow })));
const SecurityReportPanel = lazyWithPreload(() => import('./components/workflows/SecurityReportPanel').then(m => ({ default: m.SecurityReportPanel })));
const GithubWorkflow = lazyWithPreload(() => import('./components/workflows/GithubWorkflow').then(m => ({ default: m.GithubWorkflow })));
const GitlabWorkflow = lazyWithPreload(() => import('./components/workflows/GitlabWorkflow').then(m => ({ default: m.GitlabWorkflow })));
const BitbucketWorkflow = lazyWithPreload(() => import('./components/workflows/BitbucketWorkflow').then(m => ({ default: m.BitbucketWorkflow })));
const SyncCodeWorkflow = lazyWithPreload(() => import('./components/workflows/SyncCodeWorkflow').then(m => ({ default: m.SyncCodeWorkflow })));
const HistoryView = lazyWithPreload(() => import('./components/analysis/HistoryView').then(m => ({ default: m.HistoryView })));
const ProfileModal = lazyWithPreload(() => import('./components/auth/ProfileModal').then(m => ({ default: m.ProfileModal })));

// In the order people usually open them.
const SIGNED_IN_SCREENS = [SyncCodeWorkflow, PasteWorkflow, UploadWorkflow, SecurityReportPanel, HistoryView, GithubWorkflow, GitlabWorkflow, BitbucketWorkflow, ProfileModal];

// No saved sign-in: the sign-in screen is what shows first, so download it alongside the app
// rather than after the app has started. (A wrong guess only downloads it a little early.)
if (typeof window !== 'undefined' && !hasSavedSession()) {
  Onboarding.preload().catch(() => {});
}

import { saveRememberedAccount } from './lib/accountSwitcher';
import { ScanLineNotice } from './components/ScanLineNotice';

const FallbackSpinner = () => (
  <div className="w-full h-full min-h-[300px] flex items-center justify-center">
    <div className="w-7 h-7 border-3 border-[#3f2a24] border-t-transparent rounded-full animate-spin" />
  </div>
);

export default function App() {
  const { user, setUser, isInitializing, providerTokenSetupError, retryProviderTokenSetup } = useAuth();
  const {
    activeWorkflow,
    setActiveWorkflow,
    activeTab,
    setActiveTab,
    isSearchExpanded,
    setIsSearchExpanded,
    isFilterOpen,
    setIsFilterOpen,
    filterOption,
    setFilterOption,
    isProfileOpen,
    setIsProfileOpen
  } = useWorkflow();

  const {
    isAnalyzing,
    setIsAnalyzing,
    analysisResult,
    setAnalysisResult,
    analysisError,
    pastedCode,
    setPastedCode,
    uploadedFiles,
    setUploadedFiles,
    setFileContents,
    reviewedItems,
    setReviewedItems,
    handleFileUpload,
    handleCheckVibe,
    handleStartUploadReview,
    isLimitReached,
    scanQuota,
    refreshScanQuota
  } = useAnalysis(user);

  // The pointer resting on Sync Code (or pressing it) on home: the repository lists start loading
  // as if Sync Code were open, so they are ready by the time a provider is chosen.
  const [isAboutToSync, setIsAboutToSync] = useState(false);
  const syncListsWanted = activeWorkflow === 'sync' || (isAboutToSync && activeWorkflow === 'none');

  const {
    githubRepos,
    isFetchingRepos,
    githubReposError,
    githubSearchQuery,
    setGithubSearchQuery,
    selectedRepoId,
    setSelectedRepoId,
    fetchGithubRepositories,
    githubConnectionStatus,
    isGithubConnected,
    githubUsername,
    disconnectGithub,
    isDisconnecting,
    clearGithubSelection,
    clearGithubCache
  } = useGithub(syncListsWanted ? 'sync' : activeWorkflow, user);

  const {
    gitlabConnectionStatus,
    clearGitlabCache
  } = useGitlab(syncListsWanted ? 'sync' : 'none', user);

  const {
    bitbucketConnectionStatus,
    isBitbucketConnected,
    clearBitbucketCache
  } = useBitbucket(syncListsWanted ? 'sync' : 'none', user);


  // Automatically switch to the correct workflow if redirected back from OAuth Linking
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    
    // Only use localStorage/sessionStorage intents if we are actually returning from an OAuth flow
    const hasCallbackParams = 
      urlParams.has('code') || 
      hashParams.has('access_token') || 
      hashParams.has('provider_token') ||
      urlParams.has('workflow') || 
      hashParams.has('workflow');

    const workflow = urlParams.get('workflow') || hashParams.get('workflow');
    
    let sessionFlow = null;
    let localFlow = null;
    
    if (hasCallbackParams) {
      sessionFlow = window.sessionStorage?.getItem('cody_oauth_flow_provider');
      localFlow = window.localStorage?.getItem('cody_oauth_flow_provider');
    }
    
    // Clear the intent immediately so it doesn't survive across unrelated future logins
    try {
      window.sessionStorage?.removeItem('cody_oauth_flow_provider');
      window.localStorage?.removeItem('cody_oauth_flow_provider');
    } catch {}

    let targetWorkflow = (workflow || sessionFlow || localFlow)?.toLowerCase();

    // The new GitHub integration explicitly passes ?workflow=github in the URL.
    // If we only have 'github' from a stale storage intent, ignore it to prevent 
    // fresh Google logins from inappropriately landing in the GitHub workflow.
    if (!workflow && (sessionFlow === 'github' || localFlow === 'github')) {
      targetWorkflow = null;
    }

    if (targetWorkflow === 'github' || urlParams.get('workflow') === 'github') {
      setActiveWorkflow('github');
    } else if (targetWorkflow === 'gitlab' || urlParams.get('workflow') === 'gitlab') {
      setActiveWorkflow('gitlab');
    } else if (targetWorkflow === 'bitbucket' || urlParams.get('workflow') === 'bitbucket') {
      setActiveWorkflow('bitbucket');
    } else if (urlParams.get('tab') === 'reviewed' || urlParams.get('reviewId')) {
      setActiveTab('reviewed');
    }
  }, [setActiveWorkflow, setActiveTab]);

  // Identify user in PostHog upon authentication
  useEffect(() => {
    if (user?.id) {
      identifyUser(user.id);
    }
  }, [user?.id]);

  // Track page views and review history navigation
  const signedInUserId = user?.id;
  useEffect(() => {
    if (!signedInUserId) return;

    if (activeTab === 'reviewed') {
      trackPageView('/reviewed', 'Cody - Review History');
      trackEvent('review_history_opened');
    } else {
      const path = activeWorkflow === 'none' ? '/home' : `/${activeWorkflow}`;
      const title = `Cody - ${activeWorkflow === 'none' ? 'Home' : activeWorkflow.toUpperCase()}`;
      trackPageView(path, title);
    }
  }, [activeTab, activeWorkflow, signedInUserId]);

  const shouldReduceMotion = useReducedMotion();

  const [isReviewOpen, setIsReviewOpen] = useState(false);

  // The 5-word recovery phrase is shown once, right after sign-up (or at the first sign-in of an
  // account made before phrases existed), and never again.
  const [justSignedUp, setJustSignedUp] = useState(false);
  const recoveryPhrase = useRecoveryPhrase(user?.id ?? null, justSignedUp);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [isSwitchingAccount, setIsSwitchingAccount] = useState(false);
  const [switchAccountError, setSwitchAccountError] = useState<string | null>(null);
  const [prefillEmail, setPrefillEmail] = useState<string>('');
  const [mobilePasteView, setMobilePasteView] = useState<'entry' | 'results'>('entry');

  // Every scan belongs to the screen that started it (Paste Code, Upload Files, GitHub, GitLab,
  // Bitbucket), and its report shows only there: a pasted-code report never appears on the GitLab
  // page. Earlier reports are in Reviews. The scan state is shared, so remember who started it.
  // "Scan Pending" on a whole-project report: the open repository screen (GitHub, GitLab or
  // Bitbucket) runs it, so it hands its handler up for the results panel's button.
  const [scanPendingHandler, setScanPendingHandler] = useState<((report: any) => void) | null>(null);
  const registerScanPending = useCallback((handler: ((report: any) => void) | null) => {
    setScanPendingHandler(() => handler);
  }, []);
  const [scanStartedIn, setScanStartedIn] = useState<string | null>(null);
  const [resultOwner, setResultOwner] = useState<{ result: unknown; workflow: string } | null>(null);
  const [errorOwner, setErrorOwner] = useState<{ error: string; workflow: string } | null>(null);
  // Declared before the scan-start effect: when a scan finishes, its result is tagged with the
  // screen it started in, before that is cleared.
  useEffect(() => {
    setResultOwner(analysisResult ? { result: analysisResult, workflow: scanStartedIn ?? activeWorkflow } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysisResult]);
  useEffect(() => {
    setErrorOwner(analysisError ? { error: analysisError, workflow: scanStartedIn ?? activeWorkflow } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysisError]);
  useEffect(() => {
    setScanStartedIn(isAnalyzing ? activeWorkflow : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAnalyzing]);
  // The tags above land one render late, so fall back to where things are happening now.
  const scanningIn = isAnalyzing ? (scanStartedIn ?? activeWorkflow) : null;
  const resultIn = !analysisResult ? null
    : resultOwner?.result === analysisResult ? resultOwner.workflow : (scanStartedIn ?? activeWorkflow);
  const errorIn = !analysisError ? null
    : errorOwner?.error === analysisError ? errorOwner.workflow : (scanStartedIn ?? activeWorkflow);
  const resultFor = (workflow: string) => (resultIn === workflow ? analysisResult : null);
  const hasScanFor = (workflow: string) => scanningIn === workflow || Boolean(resultFor(workflow)?.verdict);

  // Leaving GitLab or Bitbucket drops its finished result, as closing a GitHub repository
  // does: otherwise reopening that provider showed the old report beside the project list.
  const previousWorkflowRef = useRef(activeWorkflow);
  useEffect(() => {
    const left = previousWorkflowRef.current;
    previousWorkflowRef.current = activeWorkflow;
    if (left === activeWorkflow || (left !== 'gitlab' && left !== 'bitbucket')) return;
    if (!isAnalyzing && resultIn === left) setAnalysisResult(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWorkflow]);

  // A repository scan (PR or whole project) is running or its result is showing.
  // It then uses the Upload Files 2-pane layout: no main tabs, repo & PRs left, results right.
  const isGithubAnalysisActive = activeWorkflow === 'github' && selectedRepoId !== null && hasScanFor('github');
  const isGitlabAnalysisActive = activeWorkflow === 'gitlab' && hasScanFor('gitlab');
  const isBitbucketAnalysisActive = activeWorkflow === 'bitbucket' && hasScanFor('bitbucket');
  const isRepoScanActive = activeTab === 'new' && (isGithubAnalysisActive || isGitlabAnalysisActive || isBitbucketAnalysisActive);

  // Upload Files and repository scans show files and report side by side on tablets and computers.
  // On a phone there is no room for two panes: the report opens as its own page once the scan
  // finishes (or a saved report is opened), with a Back button to the files or pull requests.
  const isPhone = useIsPhone();
  const [phoneResultsOpen, setPhoneResultsOpen] = useState(false);
  const isPhoneSplitWorkflow = activeTab === 'new' && ['upload', 'github', 'gitlab', 'bitbucket'].includes(activeWorkflow);
  useEffect(() => {
    if (!isPhone || !isPhoneSplitWorkflow || isAnalyzing) {
      setPhoneResultsOpen(false);
      return;
    }
    const hasReport = Boolean(resultFor(activeWorkflow)?.verdict);
    const hasUploadError = activeWorkflow === 'upload' && errorIn === 'upload';
    setPhoneResultsOpen(hasReport || hasUploadError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPhone, isPhoneSplitWorkflow, activeWorkflow, isAnalyzing, analysisResult, analysisError]);

  // Inside a workflow (phone: the header shows Back instead of the main tabs).
  const isInWorkflow = activeTab === 'new' && ['paste', 'upload', 'github', 'gitlab', 'bitbucket', 'sync'].includes(activeWorkflow);
  // Where the scans-left counter stays on screen: home and the Reviews list (not an open review,
  // where it would sit on the report's text).
  const isHomeOrReviews = (activeTab === 'reviewed' && !isReviewOpen) || (activeTab === 'new' && activeWorkflow === 'none');
  // Computer: the main tabs give the 2-pane screens their whole height.
  const desktopNavClass = (activeTab === 'new' && (activeWorkflow === 'paste' || activeWorkflow === 'upload')) || isRepoScanActive ? 'hidden' : 'hidden md:flex';

  // Derived states
  const hasUploadedCode = uploadedFiles.length > 0;
  const hasPastedCode = pastedCode.trim().length > 0;
  const githubConnected = selectedRepoId !== null;

  // Keep remembered account updated when authenticated user is present
  useEffect(() => {
    if (user?.email) {
      saveRememberedAccount({
        email: user.email,
        name: user.name,
        avatar: user.avatar,
        provider: user.authProvider,
      });
      setIsSwitchingAccount(false);
    }
  }, [user]);

  const handleReturnHome = () => {
    setActiveWorkflow('none');
    setMobilePasteView('entry');
    setAnalysisResult(null);
    setIsAnalyzing(false);
    setPastedCode('');
    setUploadedFiles([]);
    setFileContents(new Map());
    clearGithubSelection();
  };

  const handleSignOut = async () => {
    try {
      if (user?.email) {
        saveRememberedAccount({
          email: user.email,
          name: user.name,
          avatar: user.avatar,
          provider: user.authProvider,
        });
      }
      trackEvent('user_signed_out');
      resetUser();
      await supabase.auth.signOut();
      clearGithubCache();
      clearGitlabCache();
      clearBitbucketCache();
      handleReturnHome();
      setReviewedItems([]);
      setUser(null);
    } catch (err) {
      console.error('Error signing out:', err);
    }
  };

  const handleSwitchAccount = async () => {
    try {
      setSwitchAccountError(null);

      // 1. Identify currently authenticated user and record non-sensitive metadata
      if (user?.email) {
        saveRememberedAccount({
          email: user.email,
          name: user.name,
          avatar: user.avatar,
          provider: user.authProvider,
        });
      }

      // 2. Explicitly sign out current user via existing Supabase Auth mechanism
      trackEvent('user_switch_account_initiated');
      const { error } = await supabase.auth.signOut();
      if (error) {
        console.error('[AUTH] Sign-out failed during switch account:', error);
        setSwitchAccountError('Could not switch accounts. Please try again.');
        return; // Invariant: DO NOT proceed to unauthenticated / new login if sign-out fails!
      }

      // 3. Clear all client-side authenticated-user state belonging to previous account
      resetUser();
      clearGithubCache();
      clearGitlabCache();
      clearBitbucketCache();
      handleReturnHome();
      setReviewedItems([]);
      setUser(null);

      // 4. Confirm application is now unauthenticated
      const { data: { session } } = await supabase.auth.getSession();
      if (session) {
        console.warn('[AUTH] Session still present after switch account sign-out');
      }

      // 5. Only AFTER previous session is fully terminated, show account selection
      setIsSwitchingAccount(true);
    } catch (err: any) {
      console.error('[AUTH] Unexpected error in switch account:', err);
      setSwitchAccountError('Could not switch accounts. Please try again.');
    }
  };

  // Signed in and home showing: fetch the other screens' code while the person looks around.
  const isSignedIn = Boolean(user);
  useEffect(() => {
    if (!isSignedIn || isInitializing) return;
    return preloadWhenIdle(SIGNED_IN_SCREENS);
  }, [isSignedIn, isInitializing]);

  // Signed out (here or in another tab): forget the lists kept in memory for the last account.
  useEffect(() => {
    if (isSignedIn) return;
    clearSessionCache();
    forgetReviewReports();
    setIsAboutToSync(false);
  }, [isSignedIn]);

  const handleOpenProfileModal = () => {
    setIsProfileOpen(false);
    setIsProfileModalOpen(true);
  };

  if (isInitializing) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-[#3f2a24] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!user) {
    if (isSwitchingAccount) {
      return (
        <Suspense fallback={
          <div className="min-h-screen bg-gray-50 flex items-center justify-center">
            <div className="w-8 h-8 border-4 border-[#3f2a24] border-t-transparent rounded-full animate-spin" />
          </div>
        }>
          <AccountSwitcherModal
            onAuthenticated={(authenticatedUser) => {
              setJustSignedUp(false);
              setUser(authenticatedUser);
              setIsSwitchingAccount(false);
              setPrefillEmail('');
            }}
            onSelectAccount={(selectedEmail) => {
              setPrefillEmail(selectedEmail);
              setIsSwitchingAccount(false);
            }}
            onUseAnotherAccount={() => {
              setPrefillEmail('');
              setIsSwitchingAccount(false);
            }}
            onCancel={() => {
              setIsSwitchingAccount(false);
            }}
            error={switchAccountError}
          />
        </Suspense>
      );
    }

    return (
      <Suspense fallback={
        <div className="min-h-screen bg-white flex items-center justify-center">
          <div className="w-8 h-8 border-4 border-[#3f2a24] border-t-transparent rounded-full animate-spin" />
        </div>
      }>
        <Onboarding
          initialEmail={prefillEmail}
          onLogin={(loggedInUser, details) => {
            setPrefillEmail('');
            setIsSwitchingAccount(false);
            setJustSignedUp(Boolean(details?.newAccount));
            setUser(loggedInUser);
          }}
        />
      </Suspense>
    );
  }

  // Until Done is pressed, the recovery phrase is the only thing on screen.
  if (recoveryPhrase.view.kind !== 'hidden') {
    return (
      <RecoveryPhraseScreen
        view={recoveryPhrase.view}
        onDone={recoveryPhrase.confirm}
        onRetry={recoveryPhrase.retry}
        onNotNow={recoveryPhrase.dismissFailure}
      />
    );
  }

  return (
    <div className="flex h-screen bg-white font-sans overflow-hidden relative">
      <ScanLineNotice />
      <div className="flex flex-col flex-1 bg-gray-50 min-w-0 w-full">
        <Header 
          user={user}
          isProfileOpen={isProfileOpen}
          setIsProfileOpen={setIsProfileOpen}
          openProfileModal={handleOpenProfileModal}
          onSignOut={handleSignOut}
          onSwitchAccount={handleSwitchAccount}
          showBackButton={isInWorkflow}
          onBack={() => {
            if (phoneResultsOpen) {
              // On a phone the report is its own page: Back returns to the files or pull requests.
              setPhoneResultsOpen(false);
            } else if (activeWorkflow === 'paste') {
              if (mobilePasteView === 'results') {
                setMobilePasteView('entry');
              } else {
                setActiveWorkflow('none');
                setMobilePasteView('entry');
              }
            } else if (activeWorkflow === 'github') {
              clearGithubSelection();
              setActiveWorkflow('sync');
            } else if (activeWorkflow === 'gitlab' || activeWorkflow === 'bitbucket') {
              setActiveWorkflow('sync');
            } else if (activeWorkflow === 'sync') {
              setActiveWorkflow('none');
            } else {
              handleReturnHome();
            }
          }}
        />

        {/* Main tabs (New review / Reviews) under the header, where the sidebar used to be.
            Computer: centred, hidden in the 2-pane screens (Paste Code, Upload Files, repository scans).
            Phone: full width on home and Reviews; inside a workflow the header has a Back button instead. */}
        <div className={`${desktopNavClass} relative z-[1] justify-center pt-6 pb-2 shrink-0 ${activeTab === 'reviewed' ? 'bg-white' : 'bg-[#FAFAFA]'}`}>
          <DesktopMainTabs activeTab={activeTab} setActiveTab={setActiveTab} reviewCount={reviewedItems.length} />
        </div>
        {!isInWorkflow && (
          <div className={`md:hidden relative z-[1] px-4 pt-3.5 pb-1 shrink-0 ${activeTab === 'reviewed' ? 'bg-white' : 'bg-[#FAFAFA]'}`}>
            <PhoneMainTabs activeTab={activeTab} setActiveTab={setActiveTab} reviewCount={reviewedItems.length} />
          </div>
        )}

        <div className="flex-1 flex overflow-hidden">
          {activeTab === 'reviewed' ? (
            <Suspense fallback={<FallbackSpinner />}>
              <HistoryView
                reviewedItems={reviewedItems}
                isSearchExpanded={isSearchExpanded}
                setIsSearchExpanded={setIsSearchExpanded}
                isFilterOpen={isFilterOpen}
                setIsFilterOpen={setIsFilterOpen}
                filterOption={filterOption}
                setFilterOption={setFilterOption}
                setActiveTab={setActiveTab}
                setAnalysisResult={setAnalysisResult}
                onReviewOpenChange={setIsReviewOpen}
              />
            </Suspense>
          ) : (
            <div className="flex-1 flex min-h-0 bg-white w-full">
              {(() => {
                const isPasteCodeMode = activeTab === 'new' && activeWorkflow === 'paste';
                const isUploadMode = activeTab === 'new' && activeWorkflow === 'upload';
                const isFullWorkspaceMode = isPasteCodeMode || isUploadMode;
                // Upload Files and active repository scans share one 2-pane layout.
                const isSplitPaneMode = isUploadMode || isRepoScanActive;
                const isStandardAnalysisActive = activeWorkflow === 'upload' || activeWorkflow === 'paste';
                const shouldShowResultsPanel = isStandardAnalysisActive || isGithubAnalysisActive || isGitlabAnalysisActive || isBitbucketAnalysisActive;

                // Upload Files and repository scans: side by side on tablets and computers; on a
                // phone either the files / pull requests or the report, one page at a time.
                const isPhoneSplit = isSplitPaneMode && isPhone;
                const isTabletSplit = isSplitPaneMode && !isPhone;

                const leftContainerClass = isPhoneSplit
                  ? `${phoneResultsOpen ? 'hidden' : 'w-full'} shrink-0`
                  : isTabletSplit
                    ? 'flex w-[45%] h-full flex-col shrink-0 border-r border-gray-200'
                    : isFullWorkspaceMode || isRepoScanActive
                      ? `${isPasteCodeMode && mobilePasteView === 'results' ? 'hidden' : 'w-full'} lg:flex lg:w-[45%] lg:h-full lg:flex-col shrink-0 border-r border-gray-200`
                      : shouldShowResultsPanel
                        ? 'w-full lg:w-[35%] shrink-0 border-r border-gray-200'
                        : 'flex-1';

                const rightContainerClass = isPhoneSplit
                  ? `${phoneResultsOpen ? 'flex' : 'hidden'} flex-col w-full h-full min-w-0`
                  : isTabletSplit
                    ? 'flex h-full flex-1 min-w-0 w-[55%] shrink-0'
                    : isFullWorkspaceMode || isRepoScanActive
                      ? `${isPasteCodeMode && mobilePasteView === 'entry' ? 'hidden' : 'w-full'} lg:flex h-full flex-1 min-w-0 lg:w-[55%] shrink-0`
                      : 'h-full flex flex-1 min-w-0 w-full lg:w-[65%] shrink-0';

                // Only the report and scan of this screen show here (see scanStartedIn above).
                const reportHere = resultFor(activeWorkflow);
                const isAnalyzingHere = scanningIn === activeWorkflow;
                const errorHere = errorIn === activeWorkflow ? analysisError : null;

                const handleAnalysePasteCode = () => {
                  if (!pastedCode.trim() || isAnalyzing || isLimitReached) return;
                  setMobilePasteView('results');
                  handleCheckVibe();
                };

                return (
                  <>
                    <div className={`${isPasteCodeMode ? 'h-full flex flex-col overflow-hidden' : isSplitPaneMode ? 'h-full flex flex-col overflow-y-auto overflow-x-hidden custom-scrollbar' : 'overflow-y-auto overflow-x-hidden custom-scrollbar'} relative bg-[#FAFAFA] transition-all duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] ${leftContainerClass}`}>
                      {/* Scanning Line Animation during active analysis */}
                      {isAnalyzingHere && (
                        <div 
                          className="absolute inset-0 pointer-events-none overflow-hidden z-30" 
                          aria-hidden="true"
                        >
                          {shouldReduceMotion ? (
                            <div className="absolute top-0 left-0 right-0 h-[2px] bg-blue-500/60 shadow-[0_0_8px_1px_rgba(59,130,246,0.4)]" />
                          ) : (
                            <div className="absolute left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-blue-500 to-transparent shadow-[0_0_12px_2px_rgba(59,130,246,0.6)] animate-scan-line" />
                          )}
                        </div>
                      )}

                      <div className={`${isPasteCodeMode ? 'h-full flex-1 flex flex-col min-h-0 w-full p-4 sm:p-5 lg:p-6' : isSplitPaneMode ? 'min-h-full flex flex-col items-center py-6 px-4 sm:px-6 md:px-8' : 'min-h-full flex flex-col items-center py-6 px-3 sm:py-8 sm:px-4 md:py-12 md:px-6'}`}>
                        <div 
                          className={`w-full ${isPasteCodeMode ? 'max-w-full' : isUploadMode ? 'max-w-full' : isRepoScanActive ? 'max-w-full' : activeWorkflow === 'github' ? 'max-w-6xl' : 'max-w-4xl'} ${isPasteCodeMode ? 'h-full flex-1 flex flex-col min-h-0' : 'space-y-4 sm:space-y-6 md:space-y-8 pb-10 sm:pb-20 md:pb-32'} mx-auto`}
                          onClick={activeWorkflow === 'none' ? handleReturnHome : undefined}
                        >
                          {activeWorkflow === 'none' && (
                            <WorkflowSelector 
                              setActiveWorkflow={setActiveWorkflow}
                              hasUploadedCode={hasUploadedCode}
                              uploadedFilesCount={uploadedFiles.length}
                              hasPastedCode={hasPastedCode}
                              githubConnected={githubConnected}
                              onClearState={handleReturnHome}
                              onAboutToSync={() => setIsAboutToSync(true)}
                            />
                          )}

                          <Suspense fallback={<FallbackSpinner />}>
                            {activeWorkflow === 'upload' && (
                              <UploadWorkflow 
                                setActiveWorkflow={handleReturnHome}
                                uploadedFiles={uploadedFiles}
                                setUploadedFiles={setUploadedFiles}
                                setFileContents={setFileContents}
                                handleFileUpload={handleFileUpload}
                                handleStartReview={handleStartUploadReview}
                                isAnalyzing={isAnalyzing}
                                isLimitReached={isLimitReached}
                                analysisResult={reportHere}
                              />
                            )}

                            {activeWorkflow === 'paste' && (
                              <PasteWorkflow 
                                setActiveWorkflow={() => {
                                  setActiveWorkflow('none');
                                  setMobilePasteView('entry');
                                }}
                                pastedCode={pastedCode}
                                setPastedCode={setPastedCode}
                                handleCheckVibe={handleAnalysePasteCode}
                                isAnalyzing={isAnalyzing}
                                isLimitReached={isLimitReached}
                              />
                            )}

                            {activeWorkflow === 'sync' && (
                              <SyncCodeWorkflow 
                                setActiveWorkflow={setActiveWorkflow}
                                githubConnectionStatus={githubConnectionStatus}
                                gitlabConnectionStatus={gitlabConnectionStatus}
                                bitbucketConnectionStatus={bitbucketConnectionStatus}
                                isBitbucketConnected={isBitbucketConnected}
                              />
                            )}

                            {activeWorkflow === 'gitlab' && (
                              <GitlabWorkflow 
                                user={user}
                                setActiveWorkflow={setActiveWorkflow}
                                analysisResult={reportHere}
                                setAnalysisResult={setAnalysisResult}
                                isAnalyzing={isAnalyzing}
                                setIsAnalyzing={setIsAnalyzing}
                                reviewedItems={reviewedItems}
                                setReviewedItems={setReviewedItems}
                                isLimitReached={isLimitReached}
                                onScanQuotaChanged={refreshScanQuota}
                                onScanPendingReady={registerScanPending}
                              />
                            )}

                            {activeWorkflow === 'bitbucket' && (
                              <BitbucketWorkflow 
                                user={user}
                                setActiveWorkflow={setActiveWorkflow}
                                analysisResult={reportHere}
                                setAnalysisResult={setAnalysisResult}
                                isAnalyzing={isAnalyzing}
                                setIsAnalyzing={setIsAnalyzing}
                                reviewedItems={reviewedItems}
                                setReviewedItems={setReviewedItems}
                                isLimitReached={isLimitReached}
                                onScanQuotaChanged={refreshScanQuota}
                                onScanPendingReady={registerScanPending}
                              />
                            )}

                            {activeWorkflow === 'github' && (
                                <GithubWorkflow 
                                  user={user}
                                  setActiveWorkflow={(wf) => {
                                    clearGithubSelection();
                                    setActiveWorkflow('sync');
                                  }}
                                  isFetchingRepos={isFetchingRepos}
                                  githubReposError={githubReposError}
                                  githubConnectionStatus={githubConnectionStatus}
                                  isGithubConnected={isGithubConnected}
                                  githubUsername={githubUsername}
                                  disconnectGithub={disconnectGithub}
                                  isDisconnecting={isDisconnecting}
                                  fetchGithubRepositories={fetchGithubRepositories}
                                githubSearchQuery={githubSearchQuery}
                                setGithubSearchQuery={setGithubSearchQuery}
                                githubRepos={githubRepos}
                                selectedRepoId={selectedRepoId}
                                setSelectedRepoId={setSelectedRepoId}
                                providerTokenSetupError={providerTokenSetupError}
                                retryProviderTokenSetup={retryProviderTokenSetup}
                                reviewedItems={reviewedItems}
                                setReviewedItems={setReviewedItems}
                                analysisResult={reportHere}
                                setAnalysisResult={setAnalysisResult}
                                isAnalyzing={isAnalyzing}
                                setIsAnalyzing={setIsAnalyzing}
                                isLimitReached={isLimitReached}
                                onScanQuotaChanged={refreshScanQuota}
                                onScanPendingReady={registerScanPending}
                              />
                            )}
                          </Suspense>
                        </div>
                      </div>
                    </div>
                    
                    {/* Phone, back on the files or pull requests: a way to reopen the report */}
                    {isPhoneSplit && !phoneResultsOpen && !isAnalyzingHere && (reportHere?.verdict || (isUploadMode && errorHere)) && (
                      <button
                        id="mobile-scan-view-results-btn"
                        type="button"
                        onClick={() => setPhoneResultsOpen(true)}
                        className="fixed bottom-4 left-4 right-4 z-30 flex items-center justify-center gap-2 rounded-xl bg-[#3f2a24] px-4 py-3 text-[14px] font-semibold text-white shadow-lg active:bg-[#2c1d19] cursor-pointer"
                      >
                        View security results
                      </button>
                    )}

                    {/* Analysis Results Panel */}
                    {shouldShowResultsPanel && (
                      <motion.div
                        key={isGithubAnalysisActive ? 'github-results' : 'standard-results'}
                        initial={shouldReduceMotion ? { opacity: 1, x: 0 } : { opacity: 0, x: 24 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={shouldReduceMotion ? { duration: 0 } : { duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
                        className={rightContainerClass}
                      >
                        {/* Mobile Results Header when in Paste Code results view */}
                        {isPasteCodeMode && (
                          <div className="lg:hidden flex items-center justify-between px-4 py-3 bg-white border-b border-gray-200 shrink-0">
                            <button
                              id="mobile-paste-results-back-btn"
                              type="button"
                              onClick={() => setMobilePasteView('entry')}
                              className="flex items-center gap-1.5 text-[13px] font-medium text-[#3f2a24] hover:text-[#2c1d19] px-2.5 py-1.5 -ml-2 rounded-lg hover:bg-gray-100 transition-colors cursor-pointer"
                              aria-label="Back to code editor"
                            >
                              <ChevronLeft className="w-4 h-4 text-[#3f2a24]" />
                              <span>Edit Code</span>
                            </button>
                            <h2 className="text-[15px] font-semibold text-gray-900">Security Results</h2>
                            <div className="w-16" />
                          </div>
                        )}
                        {/* Phone: the report is its own page, with a way back to the files or pull requests */}
                        {isPhoneSplit && (
                          <div className="flex items-center justify-between px-4 py-3 bg-white border-b border-gray-200 shrink-0">
                            <button
                              id="mobile-scan-results-back-btn"
                              type="button"
                              onClick={() => setPhoneResultsOpen(false)}
                              className="flex items-center gap-1.5 text-[13px] font-medium text-[#3f2a24] hover:text-[#2c1d19] px-2.5 py-1.5 -ml-2 rounded-lg hover:bg-gray-100 transition-colors cursor-pointer"
                              aria-label={isUploadMode ? 'Back to your files' : 'Back to pull requests'}
                            >
                              <ChevronLeft className="w-4 h-4 text-[#3f2a24]" />
                              <span>{isUploadMode ? 'Files' : 'Back'}</span>
                            </button>
                            <h2 className="text-[15px] font-semibold text-gray-900">Security Results</h2>
                            <div className="w-16" />
                          </div>
                        )}
                        <div className={isPhoneSplit ? 'flex-1 min-h-0 flex' : 'contents'}>
                          <ErrorBoundary fallback={<ReportCrashFallback />} resetKey={reportHere}>
                            <Suspense fallback={<FallbackSpinner />}>
                              <SecurityReportPanel
                                report={reportHere?.verdict ? reportHere : null}
                                isAnalyzing={isAnalyzingHere}
                                workflow={activeWorkflow}
                                analysisError={errorHere}
                                onScanPending={['github', 'gitlab', 'bitbucket'].includes(activeWorkflow) ? scanPendingHandler ?? undefined : undefined}
                                isLimitReached={isLimitReached}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        </div>
                      </motion.div>
                    )}
                  </>
                );
              })()}
            </div>
          )}
        </div>
      </div>

      {/* Scans left today: a card in the bottom-right corner on computers (home and Reviews);
          a small circle on phones that opens after each scan. */}
      {isHomeOrReviews && <DesktopScanLimit quota={scanQuota} />}
      <PhoneScanLimit quota={scanQuota} pinned={isHomeOrReviews} />

      <Suspense fallback={null}>
        {isProfileModalOpen && (
          <ProfileModal 
            user={user}
            setUser={setUser}
            isOpen={isProfileModalOpen}
            setIsOpen={setIsProfileModalOpen}
          />
        )}
      </Suspense>
    </div>
  );
}
