// ─── Whole-project scans in parts ───────────────────────────────
// A whole-project scan checks up to 100 files / 200,000 characters at a time,
// most security-relevant first. "Scan Pending" checks the next files at the same
// commit, and its report covers every part so far: one list of issues, one verdict.

import type { SecurityReport, ReportFinding, FindingsBySeverity, ReportLimits, CheckpointSummary } from "./types.ts";
import { overallVerdict } from "./ReportGenerator.ts";

const SEVERITIES = ["critical", "warning", "info"] as const;

/**
 * The same problem at the same place. Each part reads new files, but the secret
 * detector reads every .env file in each part, so its findings come back.
 */
function findingKey(f: ReportFinding): string {
  // Two secrets on one line are two findings.
  const secret = f.secret ? `|${f.secret.name}|${f.secret.ending ?? ""}` : "";
  return `${f.vulnerabilityClass}|${f.primaryLocation?.file ?? ""}|${f.primaryLocation?.line ?? ""}${secret}`;
}

function byFileThenLine(a: ReportFinding, b: ReportFinding): number {
  const fileCmp = (a.primaryLocation?.file ?? "").localeCompare(b.primaryLocation?.file ?? "");
  return fileCmp !== 0 ? fileCmp : (a.primaryLocation?.line ?? 0) - (b.primaryLocation?.line ?? 0);
}

function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function mergeFindings(earlier: FindingsBySeverity, next: FindingsBySeverity): FindingsBySeverity {
  const seen = new Set<string>();
  const merged: FindingsBySeverity = { critical: [], warning: [], info: [] };
  for (const source of [earlier, next]) {
    for (const severity of SEVERITIES) {
      for (const finding of source?.[severity] ?? []) {
        const key = findingKey(finding);
        if (seen.has(key)) continue;
        seen.add(key);
        merged[severity].push(finding);
      }
    }
  }
  for (const severity of SEVERITIES) merged[severity].sort(byFileThenLine);
  return merged;
}

/**
 * What the scan could not cover, over every part. File counts come from the newest
 * part, which counts the whole project; notes about code a part couldn't see or
 * problems it couldn't confirm are kept from every part.
 */
function mergeLimits(earlier: ReportLimits | undefined, next: ReportLimits | undefined): ReportLimits | undefined {
  const limits: ReportLimits = {};
  const unseen = uniqueBy([...(earlier?.unseen ?? []), ...(next?.unseen ?? [])], (t) => t.toLowerCase());
  if (unseen.length) limits.unseen = unseen.slice(0, 4);
  if (earlier?.unconfirmed || next?.unconfirmed) {
    limits.unconfirmed = true;
    const items = uniqueBy(
      [...(earlier?.unconfirmedItems ?? []), ...(next?.unconfirmedItems ?? [])],
      (u) => `${u.file}|${u.line}|${u.vulnerabilityClass}`,
    );
    if (items.length) limits.unconfirmedItems = items.slice(0, 3);
  }
  if (next?.unreadFiles?.count) limits.unreadFiles = next.unreadFiles;
  if (next?.notCheckedFiles?.count) limits.notCheckedFiles = next.notCheckedFiles;
  return Object.keys(limits).length ? limits : undefined;
}

/**
 * The report for every part of a whole-project scan so far: the earlier parts'
 * report plus the part just scanned. The verdict follows the same rule as a single
 * scan, over all parts: a check that errored or couldn't decide in any part still
 * holds it back. "What this means for you" is written again from all the issues by
 * the caller, so it is left out here.
 */
export function mergeProjectReports(earlier: SecurityReport, next: SecurityReport): SecurityReport {
  const findings = mergeFindings(earlier.findings, next.findings);
  const totalFindings = SEVERITIES.reduce((n, s) => n + findings[s].length, 0);
  const checkpoints: CheckpointSummary[] = [...(earlier.checkpoints ?? []), ...(next.checkpoints ?? [])];
  const limits = mergeLimits(earlier.limits, next.limits);
  const ran = new Set(checkpoints.map((c) => c.checkpointId));
  const totalCheckpoints = next.coverage?.totalCheckpoints ?? earlier.coverage?.totalCheckpoints ?? ran.size;
  const languages = uniqueBy([...(earlier.languages ?? []), ...(next.languages ?? [])], (l) => l);

  const { impactSummary: _rewritten, limits: _counted, ...rest } = next;
  return {
    ...rest,
    verdict: overallVerdict(checkpoints, totalFindings, limits),
    checkpoints,
    findings,
    totalFindings,
    coverage: {
      totalCheckpoints,
      executedCheckpoints: ran.size,
      skippedCheckpoints: Math.max(0, totalCheckpoints - ran.size),
      notVerifiedCheckpoints: checkpoints.filter((c) => c.verdict === "NOT_VERIFIED").length,
    },
    ...(limits ? { limits } : {}),
    ...(languages.length ? { languages } : {}),
  };
}

/** The same issues, in any order: then the earlier "What this means for you" still fits. */
export function sameFindings(a: SecurityReport, b: SecurityReport): boolean {
  const keys = (r: SecurityReport) => SEVERITIES.flatMap((s) => (r.findings?.[s] ?? []).map(findingKey)).sort().join("\n");
  return keys(a) === keys(b);
}
