import { assertEquals, assert } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { describeWait, dailyLimitMessage, reserveScan, finalizeScan, countFindings } from "../ScanQuota.ts";

function fakeAdmin(responses: Record<string, { data?: unknown; error?: { message: string } | null }>) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const admin = {
    rpc(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      const r = responses[fn] ?? { data: null, error: null };
      return Promise.resolve({ data: r.data ?? null, error: r.error ?? null });
    },
  };
  // deno-lint-ignore no-explicit-any
  return { admin: admin as any, calls };
}

Deno.test("describeWait - rounds to minutes or hours", () => {
  const now = new Date("2026-01-01T10:00:00Z");
  assertEquals(describeWait(null, now), "later today");
  assertEquals(describeWait("2026-01-01T10:00:30Z", now), "a minute");
  assertEquals(describeWait("2026-01-01T10:20:00Z", now), "about 20 minutes");
  assertEquals(describeWait("2026-01-01T13:10:00Z", now), "about 3 hours");
  assertEquals(describeWait("2026-01-01T11:00:00Z", now), "about 1 hour");
});

Deno.test("dailyLimitMessage - uses the limit from the quota", () => {
  const msg = dailyLimitMessage({ limit: 10, used: 10, remaining: 0, resetsAt: null });
  assert(msg.includes("all 10 scans"));
});

Deno.test("reserveScan - returns the reservation id and passes PR details", async () => {
  const { admin, calls } = fakeAdmin({ reserve_review_slot: { data: "res-1" } });
  const result = await reserveScan(admin, {
    userId: "u1", name: "o/r", reviewType: "github",
    repositoryOwner: "o", repositoryName: "r", prNumber: 7, commitSha: "abc",
  });
  assertEquals(result, { ok: true, reservationId: "res-1" });
  assertEquals(calls[0].fn, "reserve_review_slot");
  assertEquals(calls[0].args.p_pr_number, 7);
  assertEquals(calls[0].args.p_commit_sha, "abc");
  assertEquals(calls[0].args.p_limit, 10, "sent only for the previous database function; the current one ignores it");
});

Deno.test("reserveScan - snippet scans send null PR fields", async () => {
  const { admin, calls } = fakeAdmin({ reserve_review_slot: { data: "res-2" } });
  await reserveScan(admin, { userId: "u1", name: "Pasted Code", reviewType: "paste" });
  assertEquals(calls[0].args.p_pr_number, null);
  assertEquals(calls[0].args.p_commit_sha, null);
});

Deno.test("reserveScan - daily limit maps to 429 with quota details", async () => {
  const { admin } = fakeAdmin({
    reserve_review_slot: { error: { message: "Daily scan limit exceeded" } },
    scan_quota_for: { data: { limit: 10, used: 10, remaining: 0, resets_at: new Date(Date.now() + 2 * 3600_000).toISOString() } },
  });
  const result = await reserveScan(admin, { userId: "u1", name: "x", reviewType: "paste" });
  assert(!result.ok);
  if (!result.ok) {
    assertEquals(result.status, 429);
    assertEquals(result.body.code, "DAILY_LIMIT_REACHED");
    assert(String(result.body.error).includes("about 2 hours"));
  }
});

Deno.test("reserveScan - duplicate commit maps to 409", async () => {
  const { admin } = fakeAdmin({ reserve_review_slot: { error: { message: "Idempotency conflict: review for this commit already exists" } } });
  const result = await reserveScan(admin, { userId: "u1", name: "x", reviewType: "github", prNumber: 1, commitSha: "a" });
  assert(!result.ok);
  if (!result.ok) assertEquals(result.status, 409);
});

Deno.test("reserveScan - unknown database error maps to 500", async () => {
  const { admin } = fakeAdmin({ reserve_review_slot: { error: { message: "boom" } } });
  const result = await reserveScan(admin, { userId: "u1", name: "x", reviewType: "paste" });
  assert(!result.ok);
  if (!result.ok) assertEquals(result.status, 500);
});

Deno.test("countFindings - array and grouped shapes", () => {
  assertEquals(countFindings({ findings: [1, 2] }), 2);
  assertEquals(countFindings({ findings: { critical: [1], warning: [1, 2], info: [] } }), 3);
  assertEquals(countFindings(null), 0);
});

Deno.test("finalizeScan - returns the reservation id on success", async () => {
  const { admin } = fakeAdmin({ finalize_review: { data: null } });
  const id = await finalizeScan(admin, "res-1", { userId: "u1", name: "x", reviewType: "paste" }, "PASS", 0, {});
  assertEquals(id, "res-1");
});

Deno.test("finalizeScan - saves the report as a new row when finalize fails", async () => {
  let inserted: Record<string, unknown> | null = null;
  const admin = {
    rpc: () => Promise.resolve({ data: null, error: { message: "Reservation not found or unauthorized" } }),
    from: (_table: string) => ({
      insert: (row: Record<string, unknown>) => {
        inserted = row;
        return { select: () => ({ single: () => Promise.resolve({ data: { id: "new-row" }, error: null }) }) };
      },
    }),
  };
  // deno-lint-ignore no-explicit-any
  const id = await finalizeScan(admin as any, "res-1", { userId: "u1", name: "o/r", reviewType: "github", prNumber: 4, commitSha: "s" }, "FAIL", 2, { a: 1 });
  assertEquals(id, "new-row");
  assertEquals(inserted!.pr_number, 4);
  assertEquals(inserted!.verdict, "FAIL");
});

Deno.test("reserveScan - sends PR details, and retries without them on an older database", async () => {
  const calls: Record<string, unknown>[] = [];
  const admin = {
    rpc(_fn: string, args: Record<string, unknown>) {
      calls.push(args);
      if ("p_pr_title" in args) return Promise.resolve({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
      return Promise.resolve({ data: "res-9", error: null });
    },
  };
  // deno-lint-ignore no-explicit-any
  const result = await reserveScan(admin as any, { userId: "u", name: "o/r", reviewType: "github", prNumber: 1, commitSha: "s", prTitle: "T", prBranch: "b", prUrl: "https://x" });
  assertEquals(result, { ok: true, reservationId: "res-9" });
  assertEquals(calls.length, 2);
  assertEquals(calls[0].p_pr_title, "T");
  assert(!("p_pr_title" in calls[1]));
});
