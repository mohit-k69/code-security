// ─── Rule-Based Router ──────────────────────────────────────────
// Deterministic checkpoint selection: no AI call decides which checks run.
//
// Repository scans: each file is matched on the words in its path and on its
// code (comments removed). A checkpoint runs when at least one file matches
// one of its rules, and the decision records which files those were, so a
// large scan can send each checkpoint only the files that matter to it.
//
// Fail-open policy: if no file matches any rule, ALL checkpoints execute. That
// holds for pasted code too: code that matches no rule is still reviewed by
// every check, so nothing is called safe without a review. Pasted text with no
// code at all (only comments or blank lines) runs no check.

import type { RoutingRule, RoutingDecision, RoutingFile } from "./types.ts";
import { DEFAULT_ROUTING_RULES } from "./defaultRoutingRules.ts";

/** Lowercase words of a path: split at / . _ - spaces and camelCase. */
export function pathWords(path: string): string[] {
  return path
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\/._\-\s]+/)
    .map((word) => word.toLowerCase())
    .filter(Boolean);
}

function termMatches(term: string, word: string): boolean {
  if (term.startsWith("=")) return word === term.slice(1);
  if (term.endsWith("*")) return word.startsWith(term.slice(0, -1));
  if (term.length <= 4) return word === term;
  return word.includes(term);
}

/** True when a word of the path matches one of the rule's path terms. */
export function pathMatchesTerms(words: string[], terms: string[]): boolean {
  const include = terms.filter((term) => !term.startsWith("!"));
  const exclude = terms.filter((term) => term.startsWith("!")).map((term) => term.slice(1));
  return words.some((word) =>
    !exclude.some((term) => termMatches(term, word)) &&
    include.some((term) => termMatches(term, word))
  );
}

const HASH_COMMENT_FILE = /\.(py|rb|sh|bash|ya?ml|toml|conf|tf|txt|r)$|(^|\/)(dockerfile[^/]*|gemfile|pipfile|\.gitignore|\.npmrc)$/i;

/**
 * Code with comments removed, so explanatory text never triggers a check.
 * Removes block comments, line comments that are not part of a URL, HTML
 * comments, and whole-line "#" comments for languages that use them.
 */
export function stripComments(content: string, path = ""): string {
  let code = content
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
  if (!path || HASH_COMMENT_FILE.test(path)) {
    code = code.replace(/^\s*#(?!!).*$/gm, "");
  }
  return code;
}

interface RuleMatch {
  rule: RoutingRule;
  paths: string[];
}

export class CheckpointRouter {
  private rules: RoutingRule[];
  private allCheckpointIds: string[];

  /**
   * @param allCheckpointIds All enabled checkpoint IDs from the registry.
   * @param rules            Optional custom routing rules. Defaults to the
   *                         standard routing configuration.
   */
  constructor(allCheckpointIds: string[], rules?: RoutingRule[]) {
    this.allCheckpointIds = allCheckpointIds;
    this.rules = rules ?? DEFAULT_ROUTING_RULES;
  }

  /**
   * Older entry point. For a repository scan the inputs are file paths only;
   * for Paste Code they are the snippet contents.
   */
  public route(routingInputs: string[], isPasteCode: boolean = false): Promise<RoutingDecision> {
    const files: RoutingFile[] = isPasteCode
      ? routingInputs.map((content, i) => ({ path: `snippet-${i + 1}`, content }))
      : routingInputs.map((path) => ({ path }));
    return this.routeFiles(files, isPasteCode);
  }

  /**
   * Determine which checkpoints should execute, and for which files.
   *
   * @param files       Files under review, with their code when available.
   * @param isPasteCode A pasted snippet: only its code is matched.
   */
  public async routeFiles(files: RoutingFile[], isPasteCode: boolean = false): Promise<RoutingDecision> {
    if (files.length === 0) {
      if (isPasteCode) {
        return {
          selectedCheckpointIds: [],
          skippedCheckpointIds: [...this.allCheckpointIds],
          isFallback: true,
          explanation: ["No code provided. Selected 0 checkpoints."],
          filesByCheckpoint: {},
        };
      }
      return this.buildFallbackDecision("No changed files detected. Executing all checkpoints (fail-open).");
    }

    const prepared = files.map((file) => ({
      path: file.path,
      words: pathWords(file.path),
      lowerPath: file.path.toLowerCase(),
      code: file.content ? stripComments(file.content, isPasteCode ? "" : file.path) : "",
    }));

    const matches: RuleMatch[] = [];
    for (const rule of this.rules) {
      const paths = prepared
        .filter((file) => this.fileMatchesRule(rule, file, isPasteCode))
        .map((file) => file.path);
      if (paths.length > 0) matches.push({ rule, paths });
    }

    const filesByCheckpoint: Record<string, string[]> = {};
    const explanation: string[] = [];
    for (const { rule, paths } of matches) {
      for (const cpId of rule.checkpointIds) {
        if (!this.allCheckpointIds.includes(cpId)) continue;
        const list = filesByCheckpoint[cpId] ?? (filesByCheckpoint[cpId] = []);
        for (const path of paths) if (!list.includes(path)) list.push(path);
      }
      const shown = isPasteCode ? "snippet code" : paths.slice(0, 3).join(", ");
      const more = !isPasteCode && paths.length > 3 ? ` (+${paths.length - 3} more)` : "";
      explanation.push(
        `Rule "${rule.name}" matched ${isPasteCode ? "code content" : `${paths.length} file(s)`}: ${shown}${more} → ${rule.checkpointIds.join(", ")}`
      );
    }

    if (Object.keys(filesByCheckpoint).length === 0) {
      if (!isPasteCode) {
        const names = prepared.map((file) => file.lowerPath);
        return this.buildFallbackDecision(
          `No routing rules matched for files: ${names.slice(0, 5).join(", ")}${names.length > 5 ? " ..." : ""}. Executing all checkpoints (fail-open).`
        );
      }
      // Pasted code: only comments or blank lines means there is nothing to review.
      if (prepared.every((file) => !file.code.trim())) {
        return {
          selectedCheckpointIds: [],
          skippedCheckpointIds: [...this.allCheckpointIds],
          isFallback: true,
          explanation: ["The pasted text holds no code, only comments or blank lines. Selected 0 checkpoints."],
          filesByCheckpoint: {},
          noCode: true,
        };
      }
      // Code that matches no rule is still reviewed by every check (fail-open).
      return this.buildFallbackDecision("No routing rules matched the pasted code. Executing all checkpoints (fail-open).");
    }

    // Registry order, so the output is deterministic
    const selected = this.allCheckpointIds.filter((id) => id in filesByCheckpoint);
    const skipped = this.allCheckpointIds.filter((id) => !(id in filesByCheckpoint));
    explanation.push(`Selected ${selected.length} checkpoint(s), skipped ${skipped.length}.`);

    return {
      selectedCheckpointIds: selected,
      skippedCheckpointIds: skipped,
      isFallback: false,
      explanation,
      filesByCheckpoint,
    };
  }

  // ─── Private Helpers ────────────────────────────────────────────

  private fileMatchesRule(
    rule: RoutingRule,
    file: { words: string[]; lowerPath: string; code: string },
    isPasteCode: boolean,
  ): boolean {
    if (isPasteCode && rule.repoOnly) return false;
    if (!isPasteCode) {
      if (rule.pathTerms && pathMatchesTerms(file.words, rule.pathTerms)) return true;
      if (rule.pathPatterns?.some((pattern) => pattern.test(file.lowerPath))) return true;
      if (rule.fileMatchPatterns?.some((pattern) => file.lowerPath.includes(pattern.toLowerCase()))) return true;
    }
    if (!file.code) return false;
    if (rule.contentPatterns?.some((pattern) => pattern.test(file.code))) return true;
    if (rule.contentMatchPatterns?.length) {
      const lowerCode = file.code.toLowerCase();
      if (rule.contentMatchPatterns.some((pattern) => lowerCode.includes(pattern.toLowerCase()))) return true;
    }
    return false;
  }

  private buildFallbackDecision(reason: string): RoutingDecision {
    return {
      selectedCheckpointIds: [...this.allCheckpointIds],
      skippedCheckpointIds: [],
      isFallback: true,
      explanation: [reason],
      filesByCheckpoint: {},
    };
  }
}
