// ─── Scan Quota ─────────────────────────────────────────────────
// Server-side daily scan limit shared by analyze-repository and
// analyze-snippet. The limit itself lives in the database
// (public.daily_scan_limit()); this module reserves, finalizes and
// releases scans and turns database errors into user-facing responses.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.111.0";

export interface ScanQuota {
  limit: number;
  used: number;
  remaining: number;
  resetsAt: string | null;
}

export interface ReserveScanInput {
  userId: string;
  name: string;
  reviewType: string;
  repositoryOwner?: string | null;
  repositoryName?: string | null;
  prNumber?: number | null;
  commitSha?: string | null;
  prTitle?: string | null;
  prBranch?: string | null;
  prUrl?: string | null;
}

export type ReserveScanResult =
  | { ok: true; reservationId: string }
  | { ok: false; status: number; body: Record<string, unknown> };

const LEGACY_LIMIT_HINT = 10;

export async function getScanQuota(admin: SupabaseClient, userId: string): Promise<ScanQuota | null> {
  const { data, error } = await admin.rpc("scan_quota_for", { p_user_id: userId });
  if (error || !data) return null;
  return {
    limit: Number(data.limit),
    used: Number(data.used),
    remaining: Number(data.remaining),
    resetsAt: data.resets_at ?? null,
  };
}

/** "about 3 hours", "about 20 minutes": how long until the next scan frees up. */
export function describeWait(resetsAt: string | null, now: Date = new Date()): string {
  if (!resetsAt) return "later today";
  const ms = new Date(resetsAt).getTime() - now.getTime();
  if (!Number.isFinite(ms) || ms <= 60_000) return "a minute";
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `about ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  return `about ${hours} hour${hours === 1 ? "" : "s"}`;
}

export function dailyLimitMessage(quota: ScanQuota | null): string {
  const limit = quota?.limit ?? 10;
  return `You've used all ${limit} scans for the last 24 hours. Your next scan is available in ${describeWait(quota?.resetsAt ?? null)}.`;
}

export interface ReserveScanOptions {
  /** A hash of the caller's network (RequestLimits.networkKey), for the per-network scan cap. */
  network?: string | null;
}

/** How long a person in the waiting line waits before asking again: longer further back. */
export function lineRetryAfterSeconds(position: number): number {
  return Math.min(10, 4 + Math.floor(Math.max(0, position - 1) / 2));
}

export async function reserveScan(
  admin: SupabaseClient,
  input: ReserveScanInput,
  options: ReserveScanOptions = {},
): Promise<ReserveScanResult> {
  // The waiting line (migration 20270102100000): at most a set number of scans run at once
  // across all accounts; past that, the caller gets a place in line and asks again.
  const lineArgs = {
    p_user_id: input.userId,
    p_name: input.name,
    p_review_type: input.reviewType,
    p_repository_owner: input.repositoryOwner ?? null,
    p_repository_name: input.repositoryName ?? null,
    p_pr_number: input.prNumber ?? null,
    p_commit_sha: input.commitSha ?? null,
    p_pr_title: input.prTitle ?? null,
    p_pr_branch: input.prBranch ?? null,
    p_pr_url: input.prUrl ?? null,
    p_network: options.network ?? null,
  };
  let { data, error } = await admin.rpc("reserve_review_slot_in_line", lineArgs);

  if (!error && data && typeof data === "object") {
    const answer = data as { reservation_id?: string; queued?: boolean; position?: number; limited?: string; retry_after_ms?: number };
    if (answer.reservation_id) return { ok: true, reservationId: answer.reservation_id };
    if (answer.queued) {
      const position = Number(answer.position) || 1;
      // 202: not an error. The app waits and asks again; nothing was charged.
      return {
        ok: false,
        status: 202,
        body: {
          status: "queued",
          queued: true,
          position,
          retryAfterSeconds: lineRetryAfterSeconds(position),
          message: `Lots of people are scanning right now. You're number ${position} in line, and your scan will start by itself.`,
        },
      };
    }
    if (answer.limited) {
      const seconds = Math.max(1, Math.ceil((Number(answer.retry_after_ms) || 60_000) / 1000));
      return {
        ok: false,
        status: 429,
        body: {
          error: `Too many scans have been started from your network. Please try again in ${describeWait(new Date(Date.now() + seconds * 1000).toISOString())}.`,
          code: "RATE_LIMITED",
          retryAfterSeconds: seconds,
        },
      };
    }
  }

  // PGRST202: no such function, i.e. the waiting-line migration is not applied yet.
  // Reserve the way it worked before (no line) rather than failing the scan.
  if (error && (error as { code?: string }).code === "PGRST202") {
    ({ data, error } = await reserveWithoutLine(admin, input));
    if (!error && data) return { ok: true, reservationId: data as string };
  }

  const message = error?.message || "";
  if (message.includes("Daily scan limit exceeded")) {
    const quota = await getScanQuota(admin, input.userId);
    return {
      ok: false,
      status: 429,
      body: {
        error: dailyLimitMessage(quota),
        code: "DAILY_LIMIT_REACHED",
        quota,
      },
    };
  }
  if (message.includes("Idempotency conflict")) {
    return {
      ok: false,
      status: 409,
      body: { error: "This specific commit is already being scanned or was already scanned." },
    };
  }
  console.error("Reservation error:", error);
  return { ok: false, status: 500, body: { error: "Failed to reserve scan slot." } };
}

/** The reservation before the waiting line existed (reserve_review_slot). */
async function reserveWithoutLine(admin: SupabaseClient, input: ReserveScanInput) {
  const baseArgs = {
    p_user_id: input.userId,
    p_name: input.name,
    p_review_type: input.reviewType,
    p_repository_owner: input.repositoryOwner ?? null,
    p_repository_name: input.repositoryName ?? null,
    p_pr_number: input.prNumber ?? null,
    p_commit_sha: input.commitSha ?? null,
    // Ignored by the current database function (the limit lives in daily_scan_limit()).
    // Sent so this code still works against the previous function, which requires it.
    p_limit: LEGACY_LIMIT_HINT,
  };
  let result = await admin.rpc("reserve_review_slot", {
    ...baseArgs,
    p_pr_title: input.prTitle ?? null,
    p_pr_branch: input.prBranch ?? null,
    p_pr_url: input.prUrl ?? null,
  });
  // PGRST202 again: the PR-details migration is not applied either.
  if (result.error && (result.error as { code?: string }).code === "PGRST202") {
    result = await admin.rpc("reserve_review_slot", baseArgs);
  }
  return result;
}

/**
 * Stores the finished report. Usage was charged when the scan was reserved, so a
 * failure here never makes a scan free; if the reservation row cannot be updated,
 * the report is saved as a new history row so the user does not lose it.
 * Returns the id of the saved review, or null if nothing could be saved.
 */
export async function finalizeScan(
  admin: SupabaseClient,
  reservationId: string,
  input: ReserveScanInput,
  verdict: string,
  totalFindings: number,
  report: unknown,
): Promise<string | null> {
  const { error } = await admin.rpc("finalize_review", {
    p_reservation_id: reservationId,
    p_user_id: input.userId,
    p_verdict: verdict,
    p_total_findings: totalFindings,
    p_report: report,
  });
  if (!error) return reservationId;

  console.error("finalize_review failed, saving the report as a new history row:", error);
  const { data, error: insertError } = await admin
    .from("reviews")
    .insert({
      user_id: input.userId,
      name: input.name,
      review_type: input.reviewType,
      repository_owner: input.repositoryOwner ?? null,
      repository_name: input.repositoryName ?? null,
      pr_number: input.prNumber ?? null,
      commit_sha: input.commitSha ?? null,
      pr_title: input.prTitle ?? null,
      pr_branch: input.prBranch ?? null,
      pr_url: input.prUrl ?? null,
      verdict,
      total_findings: totalFindings,
      report,
    })
    .select("id")
    .single();
  if (insertError) {
    console.error("Saving the report failed:", insertError);
    return null;
  }
  return (data as { id?: string } | null)?.id ?? null;
}

export async function releaseScan(admin: SupabaseClient, reservationId: string, userId: string): Promise<void> {
  const { error } = await admin.rpc("release_review_reservation", {
    p_reservation_id: reservationId,
    p_user_id: userId,
  });
  if (error) console.error("release_review_reservation failed:", error);
}

/** Keeps a long-running reservation alive so it is not cleaned up as stale. */
export function startHeartbeat(admin: SupabaseClient, reservationId: string, userId: string): () => void {
  const timer = setInterval(async () => {
    try {
      await admin.rpc("heartbeat_review_reservation", {
        p_reservation_id: reservationId,
        p_user_id: userId,
      });
    } catch (e) {
      console.error("Heartbeat failed:", e);
    }
  }, 5 * 60 * 1000);
  return () => clearInterval(timer);
}

export function countFindings(report: any): number {
  if (!report) return 0;
  if (Array.isArray(report.findings)) return report.findings.length;
  if (report.findings && typeof report.findings === "object") {
    const f = report.findings;
    return (f.critical?.length || 0) + (f.warning?.length || 0) + (f.info?.length || 0);
  }
  return typeof report.totalFindings === "number" ? report.totalFindings : 0;
}
