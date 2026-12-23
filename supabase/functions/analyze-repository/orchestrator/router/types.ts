// ─── Router Types ───────────────────────────────────────────────
// Data-driven routing configuration for checkpoint selection.
// No provider awareness. Pattern matching on file names and code.

/**
 * A single routing rule. A file matches the rule when its path or its code
 * matches; every checkpoint the rule names then reviews that file.
 */
export interface RoutingRule {
  /** Human-readable name for debugging (e.g., "Authentication") */
  name: string;

  /**
   * Words looked for in the file path. The path is split into words at
   * "/", ".", "_", "-" and camelCase, so "src/AuthService.ts" gives
   * src, auth, service, ts. Each term is one of:
   *   - "word"   a word of 4 letters or fewer must equal a path word; a longer
   *              one may also sit inside a path word ("password" in "hashpassword")
   *   - "=word"  must equal a path word exactly
   *   - "word*"  a path word starts with it
   *   - "!word*" / "!word" a path word that matches this never counts
   */
  pathTerms?: string[];

  /** Regular expressions tested against the whole path (e.g. exact file names). */
  pathPatterns?: RegExp[];

  /**
   * Regular expressions tested against the file's code, with comments removed.
   * Keep them specific (whole words, API calls), never bare words like "key".
   */
  contentPatterns?: RegExp[];

  /** Legacy: lowercase substrings of the path. */
  fileMatchPatterns?: string[];

  /** Legacy: lowercase substrings of the code. */
  contentMatchPatterns?: string[];

  /** Checkpoint IDs to execute when this rule matches */
  checkpointIds: string[];

  /** Only for repository scans, never for Paste Code snippets. */
  repoOnly?: boolean;
}

/** A file to route: its path and, when known, its code. */
export interface RoutingFile {
  path: string;
  content?: string;
}

/**
 * The output of the routing decision.
 */
export interface RoutingDecision {
  /** Checkpoint IDs selected for execution */
  selectedCheckpointIds: string[];

  /** Checkpoint IDs excluded from this run */
  skippedCheckpointIds: string[];

  /** Whether the router fell back to executing all checkpoints */
  isFallback: boolean;

  /** Human-readable, deterministic explanation of the routing decision */
  explanation: string[];

  /**
   * For each selected checkpoint, the paths of the files that made it run.
   * Empty on a fallback, where every checkpoint reviews every file.
   */
  filesByCheckpoint: Record<string, string[]>;

  /** The pasted text holds no code (only comments or blank lines): nothing to check */
  noCode?: boolean;
}
