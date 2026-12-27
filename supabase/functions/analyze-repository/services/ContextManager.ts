import { ProviderService } from "./ProviderService.ts";
import { DependencyResolver } from "./DependencyResolver.ts";
import { ContextPackage, ContextFile, DependencyFile, PipelineError } from "./types.ts";
import { isIgnoredProjectPath, selectProjectFiles } from "./ProjectFiles.ts";
import type { ScanScope } from "../orchestrator/report/types.ts";
import { isConfigFile, isEnvFile, isSupportedCode, UnreadCodeCounter, withinConfigSizeLimit } from "./ReviewFiles.ts";

// Re-export for backward compatibility
export type { ContextPackage } from "./types.ts";

// ─── File-Type Configuration ─────────────────────────────────────
// Consolidated into Sets for clean O(1) lookups.


// Code file types: SUPPORTED_CODE_EXTS in ReviewFiles.ts, shared with pasted and uploaded code.

// ─── Context Manager ─────────────────────────────────────────────

export class ContextManager {
  private provider: ProviderService;
  private resolver: DependencyResolver;
  
  // Configurable constant for context limits
  private readonly CONTEXT_MAX_SIZE = 200000;

  constructor(provider: ProviderService, resolver: DependencyResolver) {
    this.provider = provider;
    this.resolver = resolver;
  }

  public async buildContext(owner: string, repo: string, prNumber: number, commitSha: string): Promise<ContextPackage | PipelineError> {
    try {
      // 1. Fetch changed files
      const prFiles = await this.provider.getChangedFiles(owner, repo, prNumber);
      
      if (!prFiles || prFiles.length === 0) {
        return { stage: 'context_manager', message: 'No changed files available for analysis.', fatal: false, scope: { nothingToCheck: 'no_code' } };
      }

      let currentChars = 0;
      let truncated = false;
      const changedFiles: ContextFile[] = [];
      const dependencies: DependencyFile[] = [];
      const missingDependencies: string[] = [];

      const visitedFiles = new Set<string>();
      const dependencyQueue: string[] = [];
      const unread = new UnreadCodeCounter();

      // Process changed files first (Priority)
      for (const file of prFiles) {
        visitedFiles.add(file.filename);
        
        // Edge Case: Deleted files -> Include deletion metadata only
        if (file.status === 'removed') {
          changedFiles.push({ path: file.filename, deleted: true });
          continue;
        }

        // Edge Case: Binary/Unsupported files -> Ignore, but code we can't read yet is counted
        // so the report can say so. .env files go to the secret detector only, never to the AI.
        if (!this.isReviewableFile(file.filename)) {
          unread.note(file.filename);
          continue;
        }

        // Fetch content
        try {
          const content = await this.provider.getFileContent(owner, repo, file.filename, commitSha);
          if (!withinConfigSizeLimit(file.filename, content)) continue;
          
          if (currentChars + content.length > this.CONTEXT_MAX_SIZE) {
            truncated = true;
            break; // Stop adding files if we hit the limit
          }

          changedFiles.push({ path: file.filename, content, deleted: false });
          currentChars += content.length;

          // Resolve imports of code files (config files import nothing)
          const deps = this.isSupportedFile(file.filename) ? this.resolver.resolveDependencies(content, file.filename) : [];
          for (const dep of deps) {
            if (!visitedFiles.has(dep)) {
              dependencyQueue.push(dep);
            }
          }
        } catch (err) {
          console.error(`Failed to fetch changed file: ${file.filename}`);
        }
      }

      // Process dependencies if limit not reached
      while (dependencyQueue.length > 0 && !truncated) {
        const depPath = dependencyQueue.shift()!;
        
        // Prevent circular dependencies (Rule Circular imports)
        if (visitedFiles.has(depPath)) continue;
        visitedFiles.add(depPath);

        // Attempt to fetch dependency with extension fallback
        const fileContent = await this.fetchDependencyWithFallback(owner, repo, depPath, commitSha);
        
        if (!fileContent) {
          missingDependencies.push(depPath);
          continue;
        }
        // An imported .env file stays with the secret detector, never the AI
        if (isEnvFile(fileContent.path)) continue;

        if (currentChars + fileContent.content.length > this.CONTEXT_MAX_SIZE) {
          truncated = true;
          break;
        }

        dependencies.push({ path: fileContent.path, content: fileContent.content });
        currentChars += fileContent.content.length;
        
        // Add its dependencies to the queue (recursive resolution)
        const nestedDeps = this.resolver.resolveDependencies(fileContent.content, fileContent.path);
        for (const nd of nestedDeps) {
          if (!visitedFiles.has(nd)) {
            dependencyQueue.push(nd);
          }
        }
      }

      // A PR scan checks only what the PR changed; the rest of the repository is not
      // read. PR files the AI checks do not get (.env files, and files past the size
      // budget) still go to the secret detector.
      const forAi = new Set(changedFiles.map((f) => f.path));
      const secretOnlyPaths = prFiles
        .filter((f) => f.status !== 'removed' && this.isSecretScanFile(f.filename) && !forAi.has(f.filename))
        .map((f) => f.filename);
      const envFiles: ContextFile[] = [];
      for (const path of secretOnlyPaths) {
        try {
          envFiles.push({ path, content: await this.provider.getFileContent(owner, repo, path, commitSha), deleted: false });
        } catch (err) {
          console.error(`Failed to fetch ${path} for the secret check`, err);
        }
      }

      // Code files the PR changed that the AI checks did not get: past the size limit.
      const reviewablePr = prFiles.filter((f) => f.status !== 'removed' && this.isReviewableFile(f.filename));
      const overLimit = truncated
        ? reviewablePr.filter((f) => !forAi.has(f.filename) && this.isSupportedFile(f.filename)).length
        : 0;
      const scope: ScanScope = {
        ...(unread.summary() ? { unreadFiles: unread.summary() } : {}),
        ...(overLimit ? { notCheckedFiles: { count: overLimit, checked: changedFiles.length } } : {}),
      };

      // No code for the AI. If the PR touched .env (or other) files, check those for secrets.
      if (changedFiles.length === 0) {
        if (envFiles.length === 0) {
          // Nothing the checks can read: say whether that is "no code" or "code we can't read".
          return {
            stage: 'context_manager',
            message: 'No supported source files were available for security analysis.',
            fatal: false,
            scope: scope.unreadFiles ? scope : { nothingToCheck: 'no_code' },
          };
        }
        return {
          repository: `${owner}/${repo}`,
          prNumber,
          commitSha,
          changedFiles: [],
          fullRepositoryFiles: envFiles,
          dependencies: [],
          missingDependencies: [],
          metadata: { totalFiles: 0, totalChars: 0, truncated: false, secretsOnly: true, scope: { ...scope, ...(scope.unreadFiles ? {} : { nothingToCheck: 'env_no_secrets' as const }) } },
        };
      }

      return {
        repository: `${owner}/${repo}`,
        prNumber,
        commitSha,
        changedFiles,
        fullRepositoryFiles: envFiles,
        dependencies,
        missingDependencies,
        metadata: {
          totalFiles: changedFiles.length + dependencies.length,
          totalChars: currentChars,
          truncated,
          scope,
        }
      };

    } catch (err: any) {
      console.error('ContextManager Error:', err.message);
      return { stage: 'context_manager', message: 'Failed to build context package.', fatal: true };
    }
  }

  /**
   * Whole-project scan: the code on the default branch at commitSha. Every code,
   * config and .env file goes to the secret detector; the most security-relevant
   * code and config files (capped) go to the AI checks as the files under review.
   */
  /**
   * The code on the default branch at `commitSha`, most security-relevant files first,
   * up to 100 files / 200,000 characters. `earlier`: the parts of this project scan
   * already done ("Scan Pending"). Their files are not read again, and the next most
   * security-relevant files are picked, in the same order.
   */
  public async buildProjectContext(
    owner: string,
    repo: string,
    commitSha: string,
    earlier?: { checkedPaths: string[]; batch: number },
  ): Promise<ContextPackage | PipelineError> {
    try {
      const alreadyChecked = new Set(earlier?.checkedPaths ?? []);
      // The listing passes every path through this filter: note code we can't read, and
      // count the code files there are, so files the scan leaves out are reported.
      const unread = new UnreadCodeCounter();
      const listedCode = new Set<string>();
      const repoFiles = await this.provider.getRepositoryFiles(
        owner,
        repo,
        commitSha,
        (path) => {
          if (isIgnoredProjectPath(path)) return false;
          if (this.isSecretScanFile(path)) {
            if (this.isSupportedFile(path)) listedCode.add(path);
            // A file an earlier part checked is not downloaded again: its findings,
            // secrets included, are already in the report.
            return !alreadyChecked.has(path);
          }
          unread.note(path);
          return false;
        },
      );
      // An empty code file holds nothing to check: it is neither checked nor waiting.
      for (const file of repoFiles) {
        if (!file.content.trim()) listedCode.delete(file.path);
      }
      // .env files are for the secret detector only; the AI checks get code and config.
      const reviewable = repoFiles.filter((file) => !isEnvFile(file.path) && withinConfigSizeLimit(file.path, file.content));
      const limits = { maxFiles: 100, maxChars: this.CONTEXT_MAX_SIZE };
      const { selected, truncated } = selectProjectFiles(reviewable, limits, alreadyChecked);
      // Code files listed but not reviewed yet: past the provider's read cap or the scan's
      // size limit, counted over every part of the scan so far.
      const selectedCode = selected.filter((file) => this.isSupportedFile(file.path)).length;
      const checkedBefore = [...listedCode].filter((path) => alreadyChecked.has(path)).length;
      const checked = checkedBefore + selectedCode;
      const notChecked = Math.max(0, listedCode.size - checked);
      // A code file bigger than one part's whole budget: no part can check it.
      const selectedPaths = new Set(selected.map((file) => file.path));
      const tooBig = reviewable.filter((file) =>
        this.isSupportedFile(file.path) && !selectedPaths.has(file.path) && file.content.length > limits.maxChars).length;
      const project = {
        batch: (earlier?.batch ?? 0) + 1,
        totalFiles: listedCode.size,
        checkedFiles: checked,
        pendingFiles: Math.max(0, notChecked - tooBig),
        checkedPaths: [...new Set([...alreadyChecked, ...selectedPaths])],
      };
      const scope: ScanScope = {
        ...(unread.summary() ? { unreadFiles: unread.summary() } : {}),
        ...(notChecked ? { notCheckedFiles: { count: notChecked, checked } } : {}),
        project,
      };
      if (selected.length === 0) {
        return {
          stage: 'context_manager',
          message: 'No supported source files were available for security analysis.',
          fatal: false,
          scope: scope.unreadFiles ? scope : { nothingToCheck: 'no_code' },
        };
      }
      const changedFiles: ContextFile[] = selected.map((file) => ({ path: file.path, content: file.content, deleted: false }));
      const totalChars = selected.reduce((sum, file) => sum + file.content.length, 0);
      return {
        repository: `${owner}/${repo}`,
        prNumber: 0,
        commitSha,
        changedFiles,
        fullRepositoryFiles: repoFiles.map((file) => ({ path: file.path, content: file.content, deleted: false })),
        dependencies: [],
        missingDependencies: [],
        metadata: { totalFiles: changedFiles.length, totalChars, truncated, scope },
      };
    } catch (err: any) {
      console.error('ContextManager project error:', err.message);
      return { stage: 'context_manager', message: 'Failed to build context package.', fatal: true };
    }
  }

  /** Code or config the AI checks may read. Never a .env file. */
  public isReviewableFile(filename: string): boolean {
    if (isEnvFile(filename)) return false;
    return this.isSupportedFile(filename) || isConfigFile(filename);
  }

  /** Every file the deterministic secret detector reads: reviewable files plus .env files. */
  public isSecretScanFile(filename: string): boolean {
    return isEnvFile(filename) || this.isReviewableFile(filename);
  }

  public isSupportedFile(filename: string): boolean {
    return isSupportedCode(filename);
  }

  private async fetchDependencyWithFallback(owner: string, repo: string, basePath: string, commitSha: string): Promise<{ path: string; content: string } | null> {
    const extensionsToTry = ['', '.ts', '.tsx', '.js', '.jsx', '.py', '/index.ts', '/index.js'];
    
    for (const ext of extensionsToTry) {
      const tryPath = basePath + ext;
      try {
        const content = await this.provider.getFileContent(owner, repo, tryPath, commitSha);
        return { path: tryPath, content };
      } catch (_err) {
        // Ignored, try next extension
      }
    }
    return null; // All attempts failed
  }
}
