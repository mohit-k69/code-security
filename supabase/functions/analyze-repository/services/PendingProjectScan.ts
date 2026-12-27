// ─── "Scan Pending" ─────────────────────────────────────────────
// A whole-project scan checks up to 100 files / 200,000 characters, most
// security-relevant first. "Scan Pending" checks the next files at the same
// commit. It always continues the user's latest whole-project report for the
// repository, so two parts never check the same files.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.111.0";
import type { SecurityReport } from "../orchestrator/report/types.ts";

export interface ProjectScanTarget {
  userId: string;
  provider: string;
  owner: string;
  repo: string;
}

export type PendingLookup =
  | { ok: true; report: SecurityReport; branch: string | null; url: string | null }
  | { ok: false; status: number; message: string };

/** A scan that stopped sending heartbeats this long ago has ended without finishing. */
const LIVE_SCAN_MS = 15 * 60 * 1000;
/** Far more paths than any project the scan reads; a bigger list is not a report we wrote. */
const MAX_CHECKED_PATHS = 50_000;

/** The progress a report holds, if it is one this server wrote. */
export function readProgress(report: any): SecurityReport["projectScan"] | null {
  const p = report?.projectScan;
  const whole = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0;
  if (!p || typeof p !== "object") return null;
  if (!whole(p.batch) || p.batch < 1 || !whole(p.totalFiles) || !whole(p.checkedFiles) || !whole(p.pendingFiles)) return null;
  if (!Array.isArray(p.checkedPaths) || p.checkedPaths.length > MAX_CHECKED_PATHS) return null;
  if (!p.checkedPaths.every((path: unknown) => typeof path === "string")) return null;
  return p;
}

/**
 * The report to continue: the user's latest finished whole-project scan of this
 * repository, at `commitSha`, with files still waiting. Refused when a scan of the
 * project is running, when the project was scanned again since, or when nothing is left.
 */
export async function loadPendingProjectScan(
  admin: SupabaseClient,
  target: ProjectScanTarget,
  commitSha: string,
  now: Date = new Date(),
): Promise<PendingLookup> {
  const projectScans = () => admin
    .from("reviews")
    .select("id, commit_sha, verdict, report, created_at, last_heartbeat_at")
    .eq("user_id", target.userId)
    .eq("review_type", target.provider)
    .eq("repository_owner", target.owner)
    .eq("repository_name", target.repo)
    .is("pr_number", null);

  const [finished, running] = await Promise.all([
    projectScans().neq("verdict", "IN_PROGRESS").order("created_at", { ascending: false }).limit(1),
    projectScans().eq("verdict", "IN_PROGRESS")
      .gt("last_heartbeat_at", new Date(now.getTime() - LIVE_SCAN_MS).toISOString())
      .limit(1),
  ]);
  if (finished.error || running.error) {
    console.error("[PendingProjectScan] lookup failed:", (finished.error || running.error)?.message);
    return { ok: false, status: 500, message: "Could not load your last scan of this project. Please try again." };
  }
  if ((running.data ?? []).length > 0) {
    return { ok: false, status: 409, message: "This project is being scanned right now. Wait for that scan to finish." };
  }

  const latest: any = (finished.data ?? [])[0];
  if (!latest) {
    return { ok: false, status: 409, message: "Scan the whole project first." };
  }
  if (latest.commit_sha !== commitSha) {
    return { ok: false, status: 409, message: "This project was scanned again since this report. Open the latest report to scan what's left." };
  }
  const progress = latest.report?.scope === "project" ? readProgress(latest.report) : null;
  if (!progress) {
    return { ok: false, status: 409, message: "This report can't be continued. Scan the whole project again." };
  }
  if (progress.pendingFiles <= 0) {
    return { ok: false, status: 409, message: "Every file this scan can check is already checked." };
  }
  const pr = latest.report?.pullRequest;
  return {
    ok: true,
    report: latest.report as SecurityReport,
    branch: typeof pr?.branch === "string" ? pr.branch : null,
    url: typeof pr?.url === "string" && /^https:\/\//.test(pr.url) ? pr.url : null,
  };
}
