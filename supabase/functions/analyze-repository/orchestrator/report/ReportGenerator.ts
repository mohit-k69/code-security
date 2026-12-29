// ─── Report Generator ───────────────────────────────────────────
// Pure formatting component. No AI logic, no security analysis,
// no routing, no provider awareness.
//
// Accepts already-produced CheckpointResults and AggregatedFindings.
// Produces one deterministic SecurityReport.

import type { CheckpointResult } from "../../services/CheckpointRunner.ts";
import type { AggregatedFinding } from "../aggregator/types.ts";
import type {
  SecurityReport,
  RepositoryVerdict,
  RepositoryContext,
  CheckpointSummary,
  ReportFinding,
  FindingsBySeverity,
  CoverageSummary,
  ReportLimits,
  ScanScope,
} from "./types.ts";

/** Text that names the review itself (checks, ids, the model): never shown to the user. */
const REVEALS_REVIEW = /\b(?:checkpoints?|checkers?|criteri(?:on|a)|scanners?|SEC-[A-Z]+-\d+|[A-Z]{2,}-C\d+|CWE-?\d+|OWASP|prompt|LLM|(?:this|the|a|another) (?:security )?(?:check|review))\b/i;
/** A review's own name, such as "Session & JWT Review". */
const REVIEW_NAME = /\b[A-Z][a-zA-Z]+(?: (?:&|and) [A-Z][a-zA-Z]+)? Review\b/;

/** The model's notes on unseen code, cleaned for the screen: short, plain, never naming a check. */
export function cleanMissingContext(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const text = raw.replace(/\s+/g, " ").trim().replace(/[.;,]$/, "");
    if (text.length < 4 || text.length > 160 || REVEALS_REVIEW.test(text) || REVIEW_NAME.test(text)) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out.slice(0, 4);
}

/** What the verdict needs from each check: a full result or a saved report's summary of one. */
export interface VerdictInput {
  verdict: string;
  status: string;
  applicability?: string;
}

/**
 * The overall verdict. One rule for every kind of scan (pull request, whole
 * project, pasted code, uploaded files), and for a whole project scanned in parts:
 *  1. Any finding, or a check that answered FAIL: FAIL.
 *  2. Nothing for the checks to read (no code, or .env changes without
 *     secrets), as the scan reported it: PASS, marked "nothing to check".
 *  3. NOT_VERIFIED when part of the review is missing: no check ran, a check
 *     errored, a check that applies to this code could not decide, or code
 *     files were skipped (a language we can't read, or past the size limit).
 *  4. Otherwise PASS. A check that does not apply to this code (nothing in it
 *     concerns that check) never holds the verdict back.
 */
export function overallVerdict(
  checks: VerdictInput[],
  findingCount: number,
  limits: ReportLimits | undefined,
): RepositoryVerdict {
  if (findingCount > 0 || checks.some((r) => r.verdict === "FAIL")) return "FAIL";
  if (limits?.nothingToCheck) return "PASS";
  if (checks.length === 0) return "NOT_VERIFIED";

  const incomplete = checks.some((r) => r.status === "error");
  const undecided = checks.some((r) => r.verdict === "NOT_VERIFIED" && r.applicability !== "NOT_APPLICABLE");
  const skippedCode = Boolean(limits?.unreadFiles?.count || limits?.notCheckedFiles?.count);
  return incomplete || undecided || skippedCode ? "NOT_VERIFIED" : "PASS";
}

export class ReportGenerator {

  /**
   * Generate the final SecurityReport from checkpoint results
   * and aggregated findings.
   *
   * @param results   All CheckpointResults (including errors).
   * @param findings  The deduplicated, aggregated findings.
   * @param totalRegisteredCheckpoints  Total checkpoints in the registry
   *   (used to compute skipped count).
   */
  public generate(
    results: CheckpointResult[],
    findings: AggregatedFinding[],
    totalRegisteredCheckpoints: number,
    repositoryContext: RepositoryContext,
    scope: ScanScope = {},
  ): SecurityReport {
    const checkpoints = this.buildCheckpointSummaries(results);
    const groupedFindings = this.groupFindingsBySeverity(findings);
    const coverage = this.buildCoverageSummary(results, totalRegisteredCheckpoints);
    const limits = this.buildLimits(results, findings, scope);
    const verdict = overallVerdict(results, findings.length, limits);
    const scanId = this.generateScanId(repositoryContext);

    return {
      scanId,
      repository: repositoryContext,
      verdict,
      checkpoints,
      findings: groupedFindings,
      coverage,
      totalFindings: findings.length,
      generatedAt: new Date().toISOString(),
      ...(limits ? { limits } : {}),
      ...(scope.project ? { projectScan: scope.project } : {}),
    };
  }

  // ─── Private Helpers ────────────────────────────────────────────

  /** What the scan could not cover. Undefined when it covered everything. */
  private buildLimits(results: CheckpointResult[], findings: AggregatedFinding[], scope: ScanScope): ReportLimits | undefined {
    const limits: ReportLimits = {};
    const undecided = results.filter((r) => r.status === "completed" && r.verdict === "NOT_VERIFIED" && r.applicability !== "NOT_APPLICABLE");
    const unseen = cleanMissingContext(undecided.flatMap((r) => r.missingContext ?? []));
    if (unseen.length) limits.unseen = unseen;
    if (undecided.some((r) => r.unconfirmed)) {
      // A set-aside problem at the same place as a reported issue is already covered by it.
      const items = undecided.flatMap((r) => r.unconfirmedFindings ?? []);
      const covered = (u: { file: string | null; line: number | null }) =>
        u.line !== null && findings.some((f) =>
          f.primaryLocation?.file === u.file && Math.abs((f.primaryLocation?.line ?? -99) - (u.line as number)) <= 2);
      const open = items.filter((u) => !covered(u));
      const unique = open.filter((u, i) => open.findIndex((o) => o.file === u.file && o.line === u.line) === i);
      // Older results carry no details: keep the general note for them.
      if (!items.length || unique.length) {
        limits.unconfirmed = true;
        if (unique.length) limits.unconfirmedItems = unique.slice(0, 3);
      }
    }
    if (scope.unreadFiles?.count) limits.unreadFiles = scope.unreadFiles;
    if (scope.notCheckedFiles?.count) limits.notCheckedFiles = scope.notCheckedFiles;
    // "Nothing to check", as the scan reported it, holds only if no AI check ran, nothing
    // was found and no code was skipped.
    const ranNoCheck = results.every((r) => r.execution?.model === "deterministic-heuristic");
    if (scope.nothingToCheck && ranNoCheck && findings.length === 0 && !limits.unreadFiles) {
      limits.nothingToCheck = scope.nothingToCheck;
    }
    return Object.keys(limits).length ? limits : undefined;
  }

  /**
   * Build the per-checkpoint summary array from raw results.
   */
  private buildCheckpointSummaries(results: CheckpointResult[]): CheckpointSummary[] {
    return results.map((r) => ({
      checkpointId: r.checkpointId,
      checkpointName: r.checkpointName,
      verdict: r.verdict,
      applicability: r.applicability,
      confidence: r.confidence,
      findingCount: r.findings.length,
      status: r.status,
      ...(r.error ? { error: r.error } : {}),
      ...(r.missingContext?.length ? { missingContext: r.missingContext } : {}),
      ...(r.unconfirmed ? { unconfirmed: true } : {}),
      executionTimeMs: r.execution.executionTimeMs,
    }));
  }

  /**
   * Group aggregated findings into severity buckets.
   * Within each bucket, findings are sorted by file path then line number
   * for deterministic ordering.
   */
  private groupFindingsBySeverity(findings: AggregatedFinding[]): FindingsBySeverity {
    const groups: FindingsBySeverity = {
      critical: [],
      warning: [],
      info: [],
    };

    for (const f of findings) {
      const reportFinding: ReportFinding = {
        findingId: f.findingId,
        title: `${f.vulnerabilityClass}: ${f.primaryLocation.file}:${f.primaryLocation.line}`,
        description: f.description,
        severity: f.severity,
        vulnerabilityClass: f.vulnerabilityClass,
        primaryLocation: f.primaryLocation,
        evidence: f.evidence,
        ...(f.impact ? { impact: f.impact } : {}),
        ...(f.codeExcerpt ? { codeExcerpt: f.codeExcerpt } : {}),
        ...(f.quoteNotFound ? { quoteNotFound: true } : {}),
        ...(f.secret ? { secret: f.secret } : {}),
        suggestion: f.suggestion,
        cwes: f.cwes,
        contributingCheckpoints: f.contributingCheckpoints,
      };

      groups[f.severity].push(reportFinding);
    }

    // Sort each bucket by file path, then line number for determinism
    const sortFn = (a: ReportFinding, b: ReportFinding): number => {
      const fileCmp = a.primaryLocation.file.localeCompare(b.primaryLocation.file);
      if (fileCmp !== 0) return fileCmp;
      return a.primaryLocation.line - b.primaryLocation.line;
    };

    groups.critical.sort(sortFn);
    groups.warning.sort(sortFn);
    groups.info.sort(sortFn);

    return groups;
  }

  /**
   * Build coverage metrics.
   */
  private buildCoverageSummary(
    results: CheckpointResult[],
    totalRegisteredCheckpoints: number,
  ): CoverageSummary {
    const executedCheckpoints = results.length;
    const skippedCheckpoints = totalRegisteredCheckpoints - executedCheckpoints;
    const notVerifiedCheckpoints = results.filter(
      (r) => r.verdict === "NOT_VERIFIED",
    ).length;

    return {
      totalCheckpoints: totalRegisteredCheckpoints,
      executedCheckpoints,
      skippedCheckpoints,
      notVerifiedCheckpoints,
    };
  }

  /**
   * Generate a deterministic scan ID from repository context + current timestamp.
   * Format: scan_{owner}_{repo}_pr{prNumber}_{timestamp}
   */
  private generateScanId(ctx: RepositoryContext): string {
    const ts = Date.now();
    return `scan_${ctx.owner}_${ctx.name}_pr${ctx.prNumber}_${ts}`;
  }
}
