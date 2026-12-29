// ─── Review Orchestrator ────────────────────────────────────────
// The single public entry point for repository security analysis.
//
// Coordinates the complete review pipeline:
//   SanitizedContextPackage
//     → Router (which checkpoints?)
//     → Registry (resolve implementations)
//     → CheckpointRunner (parallel execution via Promise.allSettled)
//     → FindingAggregator (deterministic dedup)
//     → ReportGenerator (final SecurityReport)
//
// Design invariants:
//   - No provider-specific logic (Gemini, OpenRouter, etc.)
//   - No security-analysis logic (XSS, Auth, etc.)
//   - Tolerates partial failures
//   - Individual checkpoint timeouts never cancel others

import type { SanitizedContextPackage } from "../services/types.ts";
import type { ILLMProvider, TokenUsage } from "./providers/ILLMProvider.ts";
import { writeImpactSummary } from "../services/ImpactSummary.ts";
import { secretFindingText, capFirst } from "../services/SecretReportText.ts";
import type { SecretIdentity } from "../services/SecretNames.ts";
import type { CheckpointResult } from "../services/CheckpointRunner.ts";
import type { RegisteredCheckpoint } from "./registry/types.ts";
import type { SecurityReport, RepositoryContext, ScanScope } from "./report/types.ts";
import type { RoutingRule, RoutingDecision } from "./router/types.ts";

import { CheckpointRunner } from "../services/CheckpointRunner.ts";
import { CheckpointRouter } from "./router/CheckpointRouter.ts";
import { FindingAggregator } from "./aggregator/FindingAggregator.ts";
import { ReportGenerator } from "./report/ReportGenerator.ts";
import { mergeProjectReports, sameFindings } from "./report/ProjectBatches.ts";
import { SECURITY_REVIEW_FRAMEWORK } from "../prompts/SecurityReviewFramework.ts";
import { getEnabledCheckpoints } from "./registry/CheckpointRegistry.ts";
import { VulnerabilityClass } from "./types/VulnerabilityClass.ts";
import { codeLanguages, isEnvFile } from "../services/ReviewFiles.ts";

export interface OrchestratorConfig {
  /** The LLM provider to use for all checkpoint executions */
  provider: ILLMProvider;

  /** Optional custom routing rules (defaults to the standard routing table) */
  routingRules?: RoutingRule[];

  /** Model overrides mapping for standard vs major checkpoints */
  models?: {
    standard: string;
    major: string;
  };
}

export interface PipelineMetrics {
  totalExecutionTimeMs: number;
  routerDecisions: {
    selectedCheckpoints: number;
    skippedCheckpoints: number;
  };
  totalTokenUsage: TokenUsage;
  rawFindingsCount: number;
  aggregatedFindingsCount: number;
  providerDurationMs: number;
}

export interface ReviewOptions {
  /**
   * Run no AI checkpoint: only the deterministic secret detector's findings are
   * reported. Used when a PR changed .env files and no code.
   */
  deterministicOnly?: boolean;
  /** What the scan left out (unreadable or over-limit code, nothing to check), for the report */
  scope?: ScanScope;
  /**
   * "Scan Pending": the report of the parts of this whole-project scan already done.
   * The new report covers them all: their issues plus this part's, one verdict.
   */
  earlierReport?: SecurityReport;
}

export interface ReviewExecutionResult {
  report: SecurityReport;
  metrics?: PipelineMetrics;
}

export class ReviewOrchestrator {
  private provider: ILLMProvider;
  private aggregator: FindingAggregator;
  private reportGenerator: ReportGenerator;
  private routingRules?: RoutingRule[];
  private models?: { standard: string; major: string };

  constructor(config: OrchestratorConfig) {
    this.provider = config.provider;
    this.routingRules = config.routingRules;
    this.models = config.models;
    this.aggregator = new FindingAggregator();
    this.reportGenerator = new ReportGenerator();
  }

  /**
   * Execute a complete security review against a sanitized PR context.
   * This is the single public entry point for repository analysis.
   *
   * @param sanitizedPackage The sanitized context from the upstream pipeline.
   * @returns A complete ReviewExecutionResult containing the report and optional metrics.
   */
  public async review(sanitizedPackage: SanitizedContextPackage, options: ReviewOptions = {}): Promise<ReviewExecutionResult> {
    const pipelineStartTime = performance.now();
    // 1. Resolve all enabled checkpoints from the registry
    const allCheckpoints = getEnabledCheckpoints();
    const allCheckpointIds = allCheckpoints.map((cp) => cp.id);

    // 2. Route: determine which checkpoints to run, and for which files (the same
    //    rules for synced, uploaded and pasted code).
    // Deleted files have no code to read, but their names still say what the PR touched.
    // Their code is unknown, not empty: a PR that only deletes files is never "nothing to check".
    const routingFiles = sanitizedPackage.changedFiles
      .map((f) => ({ path: f.path, content: f.deleted ? undefined : f.content || "" }));

    const router = new CheckpointRouter(allCheckpointIds, this.routingRules);
    const routingDecision = await router.routeFiles(routingFiles);

    // 3. Resolve selected checkpoint implementations
    const selectedCheckpointIds = new Set(routingDecision.selectedCheckpointIds);
    // Made-up values (examples, fixtures) are redacted but neither reported nor a reason to run checks
    // A private key's body lines are hidden with its first line and reported once, with it.
    const secretFindings = (sanitizedPackage.metadata.secretFindings ?? []).filter((f: any) => !f.notReported && !f.partOf);
    if (secretFindings.length > 0) {
      selectedCheckpointIds.add("SEC-SECRET-001");
    }

    let selectedCheckpoints = allCheckpoints.filter((cp) =>
      selectedCheckpointIds.has(cp.id)
    );

    // 3.5 On a large scan each checkpoint reviews only the files that made it run
    const packages = focusPackagesByCheckpoint(
      sanitizedPackage,
      selectedCheckpoints.map((cp) => cp.id),
      routingDecision,
      secretFindings.map((f: any) => String(f.file ?? "")),
    );
    selectedCheckpoints = options.deterministicOnly
      ? []
      : selectedCheckpoints.filter((cp) => packages.has(cp.id));

    // 4. Execute selected checkpoints in parallel (tolerating failures)
    const results = await this.executeCheckpoints(
      selectedCheckpoints,
      (id) => packages.get(id) ?? sanitizedPackage
    );

    // 4.5 Inject deterministic secret findings if any were detected by the sanitizer
    if (secretFindings.length > 0) {

      // Report secrets only in the files this scan is about: the PR's changes (or the
      // project's files). Files that code merely imports are still checked, so their
      // secrets are hidden from the AI, but they are not part of this scan's report.
      const scannedFiles = new Set<string>([
        ...sanitizedPackage.changedFiles.filter((f) => !f.deleted).map((f) => f.path),
        ...(sanitizedPackage.fullRepositoryFiles ?? []).map((f) => f.path),
      ]);
      const realSecretFindings = secretFindings.filter((f: any) => scannedFiles.has(String(f.file ?? "")));

      if (realSecretFindings.length > 0) {
        // The redacted copy of each file, to show the flagged line with the secret hidden.
        const redactedText = new Map<string, string>();
        for (const file of [...sanitizedPackage.changedFiles, ...(sanitizedPackage.fullRepositoryFiles ?? []), ...sanitizedPackage.dependencies]) {
          if (file.content && !redactedText.has(file.path)) redactedText.set(file.path, file.content);
        }
        const syntheticFindings: import("../services/CheckpointRunner.ts").CheckpointFinding[] = realSecretFindings.map((f: any) => {
          const file = String(f.file ?? "");
          const line = Number(f.line) || 1;
          const identity: SecretIdentity = f.identity ?? { name: "secret", rotate: "unknown" };
          const text = secretFindingText(identity, file, line, isEnvFile(file));
          const redactedLine = (redactedText.get(file) ?? "").split("\n")[line - 1];
          const shownLine = redactedLine === undefined ? undefined
            : redactedLine.length > 200 ? redactedLine.slice(0, 200) + " …" : redactedLine;
          return {
          findingId: f.id,
          criterionId: "SECRET-C1",
          vulnerabilityClass: VulnerabilityClass.SECRET_EXPOSURE,
          cwes: ["CWE-798"],
          primaryLocation: { file, line },
          title: text.title,
          severity: "critical",
          description: text.description,
          suggestion: text.suggestion,
          secret: identity,
          ...(shownLine !== undefined && shownLine.trim() ? { codeExcerpt: `${line}| ${shownLine}` } : {}),
          evidence: [
            {
              file,
              line,
              snippet: shownLine?.trim() ? shownLine.trim() : "***REDACTED***",
              explanation: `${capFirst(identity.name)} is written on this line.`,
            }
          ]
          };
        });

        results.push({
        checkpointId: "SEC-SECRET-001",
        checkpointName: "Secrets Management Review",
        verdict: "FAIL",
        applicability: "APPLICABLE",
        confidence: 1.0,
        summary: "Deterministic secret scanning detected hardcoded credentials.",
        findings: syntheticFindings,
        status: "completed",
        execution: {
          executionTimeMs: 0,
          llmDurationMs: 0,
          model: "deterministic-heuristic",
          timestamp: new Date().toISOString()
        }
      });
      }
    }
    // 5. Aggregate findings (deterministic dedup)
    const aggregatedFindings = this.aggregator.aggregate(results);

    // 6. Build repository context for the report
    const repositoryContext: RepositoryContext = {
      owner: this.extractOwner(sanitizedPackage.repository),
      name: this.extractRepoName(sanitizedPackage.repository),
      prNumber: sanitizedPackage.prNumber,
      commitSha: sanitizedPackage.commitSha,
    };

    // 7. Generate the final report
    let report = this.reportGenerator.generate(
      results,
      aggregatedFindings,
      allCheckpoints.length,
      repositoryContext,
      // Nothing to review: the caller's reason (e.g. only .env files without secrets) wins.
      routingDecision.noCode
        ? { ...options.scope, nothingToCheck: options.scope?.nothingToCheck ?? "no_code" }
        : (options.scope ?? {}),
    );

    const languages = codeLanguages(sanitizedPackage.changedFiles);
    if (languages.length) report.languages = languages;

    // 7a. A next part of a whole-project scan: one report for every part so far.
    const earlier = options.earlierReport;
    if (earlier) report = mergeProjectReports(earlier, report);

    // 7b. "What this means for you": one short call that only reads the findings.
    const reported = [...report.findings.critical, ...report.findings.warning, ...report.findings.info];
    if (reported.length > 0) {
      const impactSummary = await writeImpactSummary(this.provider, this.models?.standard, reported);
      if (impactSummary) report.impactSummary = impactSummary;
      // The earlier parts' summary still fits if this part found nothing new.
      else if (earlier?.impactSummary && sameFindings(earlier, report)) report.impactSummary = earlier.impactSummary;
    }

    const pipelineEndTime = performance.now();

    // 8. Compute Debug Metrics
    let rawFindingsCount = 0;
    let providerDurationMs = 0;
    const totalTokenUsage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    for (const res of results) {
      rawFindingsCount += res.findings.length;
      if (res.execution) {
        providerDurationMs += res.execution.llmDurationMs || 0;
        if (res.execution.tokenUsage) {
          totalTokenUsage.promptTokens += res.execution.tokenUsage.promptTokens;
          totalTokenUsage.completionTokens += res.execution.tokenUsage.completionTokens;
          totalTokenUsage.totalTokens += res.execution.tokenUsage.totalTokens;
        }
      }
    }

    const metrics: PipelineMetrics = {
      totalExecutionTimeMs: Math.round(pipelineEndTime - pipelineStartTime),
      routerDecisions: {
        selectedCheckpoints: selectedCheckpoints.length,
        skippedCheckpoints: allCheckpoints.length - selectedCheckpoints.length,
      },
      totalTokenUsage,
      rawFindingsCount,
      aggregatedFindingsCount: aggregatedFindings.length,
      providerDurationMs: Math.round(providerDurationMs),
    };

    return {
      report,
      metrics
    };
  }

  // ─── Private Methods ────────────────────────────────────────────

  /**
   * Execute all selected checkpoints in parallel using Promise.allSettled.
   * One failed checkpoint never cancels the others.
   */
  private async executeCheckpoints(
    checkpoints: RegisteredCheckpoint[],
    packageFor: (checkpointId: string) => SanitizedContextPackage
  ): Promise<CheckpointResult[]> {
    const MAJOR_CHECKPOINTS = new Set([
      "SEC-AUTH-001",
      "SEC-AUTHZ-001",
      "SEC-SESSION-001",
      "SEC-CRYPTO-001"
    ]);

    const promises = checkpoints.map((cp) => {
      let targetModel: string | undefined = undefined;
      if (this.models) {
        targetModel = MAJOR_CHECKPOINTS.has(cp.id) 
          ? this.models.major 
          : this.models.standard;
      }
      
      const runner = new CheckpointRunner(this.provider, targetModel);
      return runner.run(packageFor(cp.id), SECURITY_REVIEW_FRAMEWORK, cp.spec);
    });

    const settled = await Promise.allSettled(promises);
    const results: CheckpointResult[] = [];

    for (let i = 0; i < settled.length; i++) {
      const outcome = settled[i];
      const cp = checkpoints[i];

      if (outcome.status === "fulfilled") {
        results.push(outcome.value);
      } else {
        // Build an error result so partial failures are visible in the report
        results.push({
          checkpointId: cp.id,
          checkpointName: cp.name,
          verdict: "NOT_VERIFIED",
          applicability: "UNKNOWN",
          confidence: 0,
          summary: `Checkpoint failed: ${outcome.reason?.message || "Unknown error"}`,
          findings: [],
          status: "error",
          error: outcome.reason?.message || "Unknown error",
          execution: {
            executionTimeMs: 0,
            llmDurationMs: 0,
            model: this.provider.name,
            timestamp: new Date().toISOString(),
          },
        });
      }
    }

    return results;
  }

  /**
   * Extract the owner from a "owner/repo" string.
   * Falls back to the full string if no slash is present.
   */
  private extractOwner(repository: string): string {
    const parts = repository.split("/");
    return parts.length >= 2 ? parts[0] : repository;
  }

  /**
   * Extract the repo name from a "owner/repo" string.
   * Falls back to the full string if no slash is present.
   */
  private extractRepoName(repository: string): string {
    const parts = repository.split("/");
    return parts.length >= 2 ? parts[1] : repository;
  }
}

/**
 * Below this much code, every selected checkpoint reads all files under review:
 * small scans stay cheap, and a check keeps the context of neighbouring files.
 */
export const FOCUS_THRESHOLD_CHARS = 30_000;

/**
 * The context each selected checkpoint receives. On a large scan (a whole
 * project, a big PR) a checkpoint gets only the files the router matched for
 * it, which cuts the code sent to the AI several times over. A checkpoint
 * added only because the secret detector found something reads the files
 * holding those findings; if none of them is under review (a committed .env
 * file, say), the detector's own findings stand and no AI call is made.
 */
export function focusPackagesByCheckpoint(
  pkg: SanitizedContextPackage,
  checkpointIds: string[],
  decision: RoutingDecision,
  secretFindingFiles: string[] = [],
  thresholdChars: number = FOCUS_THRESHOLD_CHARS,
): Map<string, SanitizedContextPackage> {
  const packages = new Map<string, SanitizedContextPackage>();
  const totalChars = pkg.changedFiles.reduce((sum, f) => sum + (f.content?.length ?? 0), 0);
  const focus = !decision.isFallback && totalChars > thresholdChars;

  for (const id of checkpointIds) {
    if (!focus) {
      packages.set(id, pkg);
      continue;
    }
    const wanted = new Set(decision.filesByCheckpoint[id] ?? []);
    if (id === "SEC-SECRET-001") secretFindingFiles.forEach((file) => wanted.add(file));
    const changedFiles = pkg.changedFiles.filter((f) => !f.deleted && wanted.has(f.path));
    if (changedFiles.length === 0) continue;
    packages.set(id, { ...pkg, changedFiles });
  }
  return packages;
}
