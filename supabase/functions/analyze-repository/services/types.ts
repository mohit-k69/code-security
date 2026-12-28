import type { ScanScope } from "../orchestrator/report/types.ts";
// ─── Shared Type Definitions ─────────────────────────────────────
// Central home for types consumed across multiple pipeline components.
// This breaks the tight coupling where security components previously
// imported from ContextManager.ts just for type definitions.

// ─── File Types ──────────────────────────────────────────────────

export interface ContextFile {
  path: string;
  content?: string;
  deleted: boolean;
}

export interface DependencyFile {
  path: string;
  content: string;
}

// ─── Context Package ─────────────────────────────────────────────

/** Where code that was not read from a connected repository came from. */
export type CodeSource = "paste" | "upload";

export interface ContextPackage {
  repository: string;
  prNumber: number;
  commitSha: string;
  /** Pasted code or uploaded files; absent for a connected repository. */
  source?: CodeSource;
  changedFiles: ContextFile[];
  fullRepositoryFiles: ContextFile[];
  dependencies: DependencyFile[];
  missingDependencies: string[];
  metadata: {
    totalFiles: number;
    totalChars: number;
    truncated: boolean;
    /**
     * The PR changed no code, only .env-style files. They sit in fullRepositoryFiles
     * for the secret detector; no AI check runs.
     */
    secretsOnly?: boolean;
    /** Files the scan had to leave out, for the report (never sent to the AI) */
    scope?: ScanScope;
  };
}

// ─── Sanitized Context Package ───────────────────────────────────

export interface SanitizationMetadata {
  totalSecretsReplaced: number;
  replacementTypes: Record<string, number>;
  ignoredReplacements: number;
  processingTimeMs: number;
  secretFindings?: any[];
}

export interface SanitizedContextPackage {
  repository: string;
  prNumber: number;
  commitSha: string;
  /** Pasted code or uploaded files; absent for a connected repository. */
  source?: CodeSource;
  changedFiles: ContextFile[];
  fullRepositoryFiles: ContextFile[];
  dependencies: DependencyFile[];
  metadata: SanitizationMetadata;
}

// ─── Pipeline Error ──────────────────────────────────────────────

export interface PipelineError {
  stage: string;
  message: string;
  fatal: boolean;
  /** For a scan with nothing the checks can read: whether it held no code or code we can't read */
  scope?: ScanScope;
}

// ─── Utilities ───────────────────────────────────────────────────

/**
 * Generic grouping utility. Groups an array of items into a Map
 * keyed by the result of `keyFn`.
 */
export function groupBy<T, K>(items: T[], keyFn: (item: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const item of items) {
    const key = keyFn(item);
    if (!map.has(key)) {
      map.set(key, []);
    }
    map.get(key)!.push(item);
  }
  return map;
}
