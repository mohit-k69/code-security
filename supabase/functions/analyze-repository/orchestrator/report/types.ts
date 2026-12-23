import type { ImpactSummary } from "../../services/ImpactSummary.ts";
// ─── Report Generator Types ─────────────────────────────────────
// Output schema for the final security review report.
// The Report Generator is a pure formatting component.
// It contains no AI logic, no security analysis, and no routing.

import type { VulnerabilityClass } from "../types/VulnerabilityClass.ts";
import type { Location, CheckpointEvidence, CheckpointVerdict } from "../../services/CheckpointRunner.ts";

// ─── Report-Level Types ─────────────────────────────────────────

export type RepositoryVerdict = "PASS" | "FAIL" | "NOT_VERIFIED";

export interface CheckpointSummary {
  checkpointId: string;
  checkpointName: string;
  verdict: CheckpointVerdict;
  applicability: "APPLICABLE" | "NOT_APPLICABLE" | "UNKNOWN";
  confidence: number;
  executionTimeMs: number;
  findingCount: number;
  status: "completed" | "error";
  error?: string;
  /** For a "can't tell" answer: the code it depends on that the scan was not given */
  missingContext?: string[];
  /** The model reported problems, but the guardrail set every one aside, so none is confirmed */
  unconfirmed?: boolean;
}

/**
 * What a scan could not cover, and why a verdict is NOT_VERIFIED. Read by the
 * results screen; it never names a check. Absent when the scan covered everything.
 */
export interface ReportLimits {
  /** Code the verdict depends on that the scan was not given, as the model named it */
  unseen?: string[];
  /** A possible problem was flagged, but it could not be confirmed from this code */
  unconfirmed?: boolean;
  /** Each such problem: its kind and place (never which check raised it). Up to 3. */
  unconfirmedItems?: { vulnerabilityClass: string; cwes: string[]; file: string | null; line: number | null }[];
  /** Code files in languages the scan cannot review yet */
  unreadFiles?: { count: number; types: string[]; examples: string[] };
  /** Code files left out because the scan hit its size limit */
  notCheckedFiles?: { count: number; checked: number };
  /** Nothing in the scan was code for the checks: why */
  nothingToCheck?: "no_code" | "env_no_secrets";
}

/** What the scan was given beyond its code: files it skipped. Built by the context step. */
export interface ScanScope {
  unreadFiles?: { count: number; types: string[]; examples: string[] };
  notCheckedFiles?: { count: number; checked: number };
  nothingToCheck?: "no_code" | "env_no_secrets";
}

export interface ReportFinding {
  findingId: string;
  title: string;
  description: string;
  severity: "critical" | "warning" | "info";
  vulnerabilityClass: VulnerabilityClass;
  primaryLocation: Location;
  evidence: CheckpointEvidence[];
  /** What could happen if exploited, written for this code; absent for older scans and the secret detector */
  impact?: string;
  /** Real file lines around the finding, numbered ("12| code"), taken from the file by the app */
  codeExcerpt?: string;
  /** True when the scanner's quoted code was not found in the file */
  quoteNotFound?: boolean;
  suggestion: string;
  cwes: string[];
  contributingCheckpoints: string[];
}

export interface FindingsBySeverity {
  critical: ReportFinding[];
  warning: ReportFinding[];
  info: ReportFinding[];
}

export interface CoverageSummary {
  totalCheckpoints: number;
  executedCheckpoints: number;
  skippedCheckpoints: number;
  notVerifiedCheckpoints: number;
}

export interface RepositoryContext {
  /** The repository owner (e.g., "acme-corp") */
  owner: string;

  /** The repository name (e.g., "web-app") */
  name: string;

  /** The PR number this report covers */
  prNumber: number;

  /** The commit SHA that was reviewed */
  commitSha: string;
}

export interface SecurityReport {
  /** Backend-generated unique identifier for this scan */
  scanId: string;

  /** Repository and PR metadata */
  repository: RepositoryContext;

  /** The overall repository-level verdict */
  verdict: RepositoryVerdict;

  /** Summary of each checkpoint execution */
  checkpoints: CheckpointSummary[];

  /** Aggregated findings grouped by severity */
  findings: FindingsBySeverity;

  /** Coverage metrics */
  coverage: CoverageSummary;

  /** Total unique findings across all checkpoints */
  totalFindings: number;

  /** ISO 8601 timestamp of report generation */
  generatedAt: string;

  /** "What this means for you", written by the model from the findings; absent when none or it failed */
  impactSummary?: ImpactSummary;

  /** What the scan could not cover; absent when it covered everything */
  limits?: ReportLimits;

  /** Languages of the code the scan read, most code first (e.g. ["TypeScript", "Python"]) */
  languages?: string[];
}
