import { ProviderService } from "./ProviderService.ts";
import { DependencyResolver } from "./DependencyResolver.ts";
import { ContextPackage, ContextFile, DependencyFile, PipelineError } from "./types.ts";
import { isIgnoredProjectPath, selectProjectFiles } from "./ProjectFiles.ts";
import { isConfigFile, isEnvFile, withinConfigSizeLimit } from "./ReviewFiles.ts";

// Re-export for backward compatibility
export type { ContextPackage } from "./types.ts";

// ─── File-Type Configuration ─────────────────────────────────────
// Consolidated into Sets for clean O(1) lookups.

const EXCLUDED_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.webp',   // Images
  '.pdf', '.doc', '.docx',                                     // Documents
  '.md',                                                        // Markdown/docs
  '.json', '.yaml', '.yml', '.toml',                           // Config (not code)
  '.lock', '.sum',                                              // Lockfiles
  '.woff', '.woff2', '.ttf', '.eot',                           // Fonts
  '.mp3', '.mp4', '.wav', '.avi',                              // Media
  '.zip', '.tar', '.gz',                                        // Archives
]);

const SUPPORTED_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx',      // JavaScript/TypeScript
  '.py',                              // Python
  '.go',                              // Go
  '.java',                            // Java
  '.c', '.cpp', '.h', '.hpp',        // C/C++
  '.cs',                              // C#
  '.rb',                              // Ruby
  '.php',                             // PHP
]);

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
        return { stage: 'context_manager', message: 'No changed files available for analysis.', fatal: false };
      }

      let currentChars = 0;
      let truncated = false;
      const changedFiles: ContextFile[] = [];
      const dependencies: DependencyFile[] = [];
      const missingDependencies: string[] = [];
      let fullRepositoryFiles: ContextFile[] = [];
      
      const visitedFiles = new Set<string>();
      const dependencyQueue: string[] = [];
      // .env files the PR adds or changes: for the secret detector only
      const changedEnvFiles: string[] = [];

      // Process changed files first (Priority)
      for (const file of prFiles) {
        visitedFiles.add(file.filename);
        
        // Edge Case: Deleted files -> Include deletion metadata only
        if (file.status === 'removed') {
          changedFiles.push({ path: file.filename, deleted: true });
          continue;
        }

        // Edge Case: Binary/Unsupported files -> Ignore.
        // .env files are left to the secret detector (fullRepositoryFiles) and never reach the AI.
        if (isEnvFile(file.filename)) changedEnvFiles.push(file.filename);
        if (!this.isReviewableFile(file.filename)) {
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

      // No code changed. If the PR touched .env files, scan just those for secrets.
      if (changedFiles.length === 0) {
        if (changedEnvFiles.length === 0) {
          return { stage: 'context_manager', message: 'No supported source files were available for security analysis.', fatal: false };
        }
        const envFiles: ContextFile[] = [];
        for (const path of changedEnvFiles) {
          try {
            envFiles.push({ path, content: await this.provider.getFileContent(owner, repo, path, commitSha), deleted: false });
          } catch (err) {
            console.error('Failed to fetch changed .env file', err);
          }
        }
        if (envFiles.length === 0) {
          return { stage: 'context_manager', message: 'No supported source files were available for security analysis.', fatal: false };
        }
        return {
          repository: `${owner}/${repo}`,
          prNumber,
          commitSha,
          changedFiles: [],
          fullRepositoryFiles: envFiles,
          dependencies: [],
          missingDependencies: [],
          metadata: { totalFiles: 0, totalChars: 0, truncated: false, secretsOnly: true },
        };
      }

      // Fetch full repository files for deterministic security scanning
      try {
        const repoFiles = await this.provider.getRepositoryFiles(owner, repo, commitSha, (path) => this.isSecretScanFile(path));
        fullRepositoryFiles = repoFiles.map(rf => ({ path: rf.path, content: rf.content, deleted: false }));
      } catch (err) {
        console.error('Failed to fetch full repository files', err);
      }

      return {
        repository: `${owner}/${repo}`,
        prNumber,
        commitSha,
        changedFiles,
        fullRepositoryFiles,
        dependencies,
        missingDependencies,
        metadata: {
          totalFiles: changedFiles.length + dependencies.length,
          totalChars: currentChars,
          truncated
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
  public async buildProjectContext(owner: string, repo: string, commitSha: string): Promise<ContextPackage | PipelineError> {
    try {
      const repoFiles = await this.provider.getRepositoryFiles(
        owner,
        repo,
        commitSha,
        (path) => this.isSecretScanFile(path) && !isIgnoredProjectPath(path),
      );
      // .env files are for the secret detector only; the AI checks get code and config.
      const reviewable = repoFiles.filter((file) => !isEnvFile(file.path) && withinConfigSizeLimit(file.path, file.content));
      const { selected, truncated } = selectProjectFiles(reviewable, { maxFiles: 100, maxChars: this.CONTEXT_MAX_SIZE });
      if (selected.length === 0) {
        return { stage: 'context_manager', message: 'No supported source files were available for security analysis.', fatal: false };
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
        metadata: { totalFiles: changedFiles.length, totalChars, truncated },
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
    const lastDot = filename.lastIndexOf('.');
    if (lastDot === -1) return false;

    const ext = filename.substring(lastDot).toLowerCase();
    if (EXCLUDED_EXTS.has(ext)) return false;
    return SUPPORTED_EXTS.has(ext);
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
