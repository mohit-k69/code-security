import { assertEquals } from "jsr:@std/assert@1";
import { classifyPullRequests } from "../PRStatus.ts";
import type { PullRequest } from "../ProviderService.ts";

function pr(number: number, sha: string, updated: string, extra: Partial<PullRequest> = {}): PullRequest {
  return {
    id: number, number, title: `PR ${number}`, state: "open", draft: false,
    created_at: updated, updated_at: updated, html_url: `https://github.com/o/r/pull/${number}`,
    user: { login: "me", avatar_url: "https://avatars.example/me" },
    head: { ref: `branch-${number}`, sha }, base: { ref: "main" },
    ...extra,
  };
}

Deno.test("classify - new, updated, scanned and no-code PRs", () => {
  const list = classifyPullRequests(
    [
      pr(1, "a1", "2026-12-19T10:00:00Z"),
      pr(2, "b2", "2026-12-19T11:00:00Z"),
      pr(3, "c1", "2026-12-19T12:00:00Z"),
      pr(4, "d1", "2026-12-19T09:00:00Z"),
    ],
    [
      { id: "r2-old", pr_number: 2, commit_sha: "b1", verdict: "FAIL", created_at: "2026-12-18T10:00:00Z" },
      { id: "r3", pr_number: 3, commit_sha: "c1", verdict: "PASS", created_at: "2026-12-19T12:30:00Z" },
    ],
    [{ pr_number: 4, commit_sha: "d1" }],
  );
  const byNumber = Object.fromEntries(list.pullRequests.map((p) => [p.number, p]));
  assertEquals(byNumber[1].status, "new");
  assertEquals(byNumber[2].status, "updated");
  assertEquals(byNumber[2].lastReviewId, "r2-old");
  assertEquals(byNumber[3].status, "scanned");
  assertEquals(byNumber[3].lastReviewId, "r3");
  assertEquals(byNumber[4].status, "no_code");
  // Newest first; the recommended PR is the newest one that needs review.
  assertEquals(list.pullRequests.map((p) => p.number), [3, 2, 1, 4]);
  assertEquals(list.recommended, 2);
});

Deno.test("classify - the latest own scan decides, and a no-code record for an old commit does not count", () => {
  const list = classifyPullRequests(
    [pr(5, "e3", "2026-12-19T10:00:00Z")],
    [
      { id: "old", pr_number: 5, commit_sha: "e3", verdict: "PASS", created_at: "2026-12-17T10:00:00Z" },
      { id: "new", pr_number: 5, commit_sha: "e2", verdict: "FAIL", created_at: "2026-12-18T10:00:00Z" },
    ],
    [{ pr_number: 5, commit_sha: "e1" }],
  );
  assertEquals(list.pullRequests[0].status, "updated");
  assertEquals(list.pullRequests[0].lastReviewId, "new");
});

Deno.test("classify - drafts are listed but never recommended", () => {
  const list = classifyPullRequests(
    [pr(6, "f1", "2026-12-19T12:00:00Z", { draft: true }), pr(7, "g1", "2026-12-19T08:00:00Z")],
    [],
    [],
  );
  assertEquals(list.pullRequests.map((p) => [p.number, p.draft, p.status]), [[6, true, "new"], [7, false, "new"]]);
  assertEquals(list.recommended, 7);
});

Deno.test("classify - nothing to recommend when every PR is scanned; unsafe links are dropped", () => {
  const list = classifyPullRequests(
    [pr(8, "h1", "2026-12-19T12:00:00Z", { html_url: "javascript:alert(1)" })],
    [{ id: "r8", pr_number: 8, commit_sha: "h1", verdict: "PASS", created_at: "2026-12-19T13:00:00Z" }],
    [],
  );
  assertEquals(list.recommended, null);
  assertEquals(list.pullRequests[0].url, null);
  assertEquals(classifyPullRequests([], [], []), { pullRequests: [], recommended: null });
});
