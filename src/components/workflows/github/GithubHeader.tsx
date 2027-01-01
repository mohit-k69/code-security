import React, { useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ChevronLeft, Search, LayoutGrid, List, RefreshCw } from 'lucide-react';

interface GithubHeaderProps {
  setActiveWorkflow: (workflow?: any) => void;
  isSearchExpanded: boolean;
  setIsSearchExpanded: (expanded: boolean) => void;
  githubSearchQuery: string;
  setGithubSearchQuery: (query: string) => void;
  viewStyle: 'grid' | 'list';
  setViewStyle: (style: 'grid' | 'list') => void;
  onRefresh: () => void;
  /** The repository list is reloading (its refresh icon spins; the list stays on screen). */
  isRefreshingRepos?: boolean;
  isAnalysisMode?: boolean;
  githubUsername?: string;
  isConnectingGithub?: boolean;
  disconnectGithub?: () => void;
  isDisconnecting?: boolean;
  /**
   * The open repository, when one is: the header then shows its name, the back arrow
   * returns to the repository list and refresh reloads its pull requests.
   */
  openRepo?: { name: string; subtitle: string; onBack: () => void; onRefresh: () => void; isRefreshing?: boolean } | null;
}

export function GithubHeader({
  setActiveWorkflow,
  isSearchExpanded,
  setIsSearchExpanded,
  githubSearchQuery,
  setGithubSearchQuery,
  viewStyle,
  setViewStyle,
  onRefresh,
  isRefreshingRepos = false,
  isAnalysisMode = false,
  githubUsername,
  isConnectingGithub = false,
  disconnectGithub,
  isDisconnecting = false,
  openRepo = null
}: GithubHeaderProps) {
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(event.target as Node)) {
        setIsSearchExpanded(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [setIsSearchExpanded]);

  useEffect(() => {
    if (isSearchExpanded && searchInputRef.current) {
      searchInputRef.current.focus();
    } else if (!isSearchExpanded) {
      setGithubSearchQuery('');
    }
  }, [isSearchExpanded, setGithubSearchQuery]);

  return (
    <div className="flex items-center justify-between mb-8 relative w-full h-10" ref={searchContainerRef}>
      <AnimatePresence>
        {!isSearchExpanded && (
          <motion.div
            key="title"
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -10 }}
            transition={{ duration: 0.2 }}
            className={`flex items-center gap-3 absolute left-0 top-1/2 -translate-y-1/2 ${openRepo ? 'right-12 min-w-0' : ''}`}
          >
            <button
              onClick={() => (openRepo ? openRepo.onBack() : setActiveWorkflow('none'))}
              className="p-1 rounded-lg hover:bg-gray-100 text-gray-500 transition-colors"
              title={openRepo ? 'Back to repositories' : 'Back'}
              aria-label={openRepo ? 'Back to repositories' : 'Back'}
            >
              <ChevronLeft className="w-6 h-6" />
            </button>
            <div className="flex flex-col min-w-0">
              <h2 className="text-[18px] font-semibold text-gray-900 leading-tight truncate" title={openRepo?.name}>
                {openRepo ? openRepo.name : 'GitHub Repository'}
              </h2>
              {openRepo ? (
                <span className="text-[12px] text-gray-500 font-normal truncate" title={openRepo.subtitle}>{openRepo.subtitle}</span>
              ) : githubUsername && (
                <span className="text-[12px] text-gray-500 font-normal">
                  Connected as <span className="font-medium text-gray-700">@{githubUsername}</span>
                </span>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="absolute right-0 flex items-center justify-end h-10 top-1/2 -translate-y-1/2 gap-2">
        {isAnalysisMode ? (
          <div key="actions-analysis" className="flex items-center gap-1">
            <motion.button
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={openRepo ? openRepo.onRefresh : onRefresh}
              disabled={openRepo ? openRepo.isRefreshing : isRefreshingRepos}
              className="p-2 rounded-full hover:bg-gray-100 text-gray-500 transition-colors h-10 w-10 flex items-center justify-center disabled:opacity-50"
              title={openRepo ? 'Refresh' : 'Refresh repositories'}
              aria-label={openRepo ? 'Refresh' : 'Refresh repositories'}
            >
              <RefreshCw className={`w-5 h-5 ${(openRepo ? openRepo.isRefreshing : isRefreshingRepos) ? 'animate-spin' : ''}`} />
            </motion.button>
          </div>
        ) : (
          <AnimatePresence>
            {isSearchExpanded ? (
              <motion.div
                key="search-input"
                initial={{ width: 40, opacity: 0 }}
                animate={{ width: 624, maxWidth: 'calc(100vw - 32px)', opacity: 1 }}
                exit={{ width: 40, opacity: 0 }}
                transition={{ duration: 0.3, ease: "easeInOut" }}
                className="relative h-full overflow-hidden rounded-full"
              >
                <Search className="w-5 h-5 text-gray-400 absolute left-4 top-1/2 -translate-y-1/2 z-10" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={githubSearchQuery}
                  onChange={(e) => setGithubSearchQuery(e.target.value)}
                  placeholder="Search repositories..."
                  className="w-full h-full bg-white border border-gray-200 rounded-full pl-11 pr-4 text-[14px] outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 shadow-sm"
                />
              </motion.div>
            ) : (
              <div key="actions" className="flex items-center gap-1.5">
                {disconnectGithub && githubUsername && (
                  <motion.button
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.2 }}
                    onClick={disconnectGithub}
                    disabled={isDisconnecting || isConnectingGithub}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 hover:text-red-800 text-[13px] font-medium transition-colors shadow-xs h-9 disabled:opacity-50"
                    title="Disconnect GitHub"
                  >
                    <span className="hidden sm:inline">{isDisconnecting ? 'Disconnecting...' : 'Disconnect'}</span>
                    <span className="sm:hidden">{isDisconnecting ? '...' : 'Disconnect'}</span>
                  </motion.button>
                )}
                <motion.button
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  onClick={() => setViewStyle(viewStyle === 'grid' ? 'list' : 'grid')}
                  className="p-2 rounded-full hover:bg-gray-100 text-gray-500 transition-colors h-10 w-10 flex items-center justify-center"
                  title={`Switch to ${viewStyle === 'grid' ? 'list' : 'grid'} view`}
                >
                  {viewStyle === 'grid' ? <List className="w-5 h-5" /> : <LayoutGrid className="w-5 h-5" />}
                </motion.button>
                <motion.button
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  onClick={onRefresh}
                  className="p-2 rounded-full hover:bg-gray-100 text-gray-500 transition-colors h-10 w-10 flex items-center justify-center"
                  title="Refresh repositories"
                >
                  <RefreshCw className="w-5 h-5" />
                </motion.button>
                <motion.button
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  onClick={() => setIsSearchExpanded(true)}
                  className="p-2 rounded-full hover:bg-gray-100 text-gray-500 transition-colors h-10 w-10 flex items-center justify-center"
                >
                  <Search className="w-5 h-5" />
                </motion.button>
              </div>
            )}
          </AnimatePresence>
        )}
      </div>
    </div>
  );
}
