/**
 * Checks on the words of each finding, not only on whether the flaw was found:
 * the report must describe the code it was given, without guessing.
 *
 * Kept apart from the pass/fail score so scores stay comparable with earlier runs;
 * run_eval.ts prints the count as its own "text" column.
 */
import type { CheckpointResult } from "../services/CheckpointRunner.ts";
import type { EvalScenario } from "./types.ts";

export function checkReportText(scenario: Pick<EvalScenario, "reportMustNotMatch">, result: CheckpointResult): string[] {
  const issues: string[] = [];
  (result.findings ?? []).forEach((f, i) => {
    const tag = `finding ${i + 1} (${f.criterionId})`;
    // Every finding explains what could happen, in its own words.
    if (!f.impact || f.impact.trim().length < 20) issues.push(`${tag}: no impact text`);
    // The quoted code must be in the file.
    if (f.quoteNotFound) issues.push(`${tag}: quoted code not found in the file`);
    // Words that would mean the report is wrong for this code (a different attack, a fix step the code already has).
    for (const rule of scenario.reportMustNotMatch ?? []) {
      const text = String((f as any)[rule.field] ?? "");
      const hit = text.match(new RegExp(rule.pattern, "i"));
      if (hit) issues.push(`${tag}: ${rule.field} says "${hit[0]}" (${rule.why})`);
    }
  });
  return issues;
}
