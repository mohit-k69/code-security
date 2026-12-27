import { assert, assertEquals } from "jsr:@std/assert@1";
import { selectProjectFiles } from "../ProjectFiles.ts";
import { ContextManager } from "../ContextManager.ts";
import { DependencyResolver } from "../DependencyResolver.ts";
import { loadPendingProjectScan, readProgress } from "../PendingProjectScan.ts";
import { classifyProject } from "../PRStatus.ts";
import { PipelineRunner } from "../../orchestrator/PipelineRunner.ts";
import { mergeProjectReports, sameFindings } from "../../orchestrator/report/ProjectBatches.ts";

/**
 * Whole-project scans in parts ("Scan Pending"): each part checks up to 100 files /
 * 200,000 characters, the next most security-relevant files first, and its report
 * covers every part so far.
 */

const f = (path: string, size = 10) => ({ path, content: "x".repeat(size) });

/** A project holding these files; remembers which ones the scan downloaded. */
function fakeProject(files: Record<string, string>) {
  const downloaded: string[] = [];
  const provider = {
    getChangedFiles: async () => [],
    getFileContent: async (_o: string, _r: string, path: string) => files[path],
    getRepositoryFiles: async (_o: string, _r: string, _sha: string, keep: (path: string) => boolean) => {
      const kept = Object.keys(files).filter((path) => keep(path));
      downloaded.push(...kept);
      return kept.map((path) => ({ path, content: files[path] }));
    },
  } as any;
  return { provider, downloaded };
}

/** 60 security-relevant files, 60 app files and 30 test files: 150 code files. */
function bigProject(): Record<string, string> {
  const files: Record<string, string> = {};
  for (let i = 0; i < 60; i++) files[`api/route${String(i).padStart(2, "0")}.ts`] = `export const a${i} = ${i};`;
  for (let i = 0; i < 60; i++) files[`src/components/C${String(i).padStart(2, "0")}.tsx`] = `export const c${i} = ${i};`;
  for (let i = 0; i < 30; i++) files[`tests/t${String(i).padStart(2, "0")}.test.ts`] = `export const t${i} = ${i};`;
  return files;
}

Deno.test("scan pending - the next part picks the next most security-relevant files, in the same order", () => {
  const files = [f("src/components/Card.tsx"), f("api/payments.ts"), f("src/util.test.ts"), f("server/db.ts"), f("src/lib/x.ts")];
  const first = selectProjectFiles(files, { maxFiles: 2, maxChars: 1000 });
  assertEquals(first.selected.map((x) => x.path), ["api/payments.ts", "server/db.ts"]);
  const next = selectProjectFiles(files, { maxFiles: 2, maxChars: 1000 }, new Set(first.selected.map((x) => x.path)));
  assertEquals(next.selected.map((x) => x.path), ["src/components/Card.tsx", "src/lib/x.ts"]);
});

Deno.test("scan pending - each part counts the whole project and skips files already checked", async () => {
  const files = { ...bigProject(), "src/empty.ts": "  \n", ".env": "API_URL=https://example.com" };
  const one = fakeProject(files);
  const first: any = await new ContextManager(one.provider, new DependencyResolver()).buildProjectContext("o", "r", "sha");
  assertEquals(first.changedFiles.length, 100);
  // The security-relevant files go first.
  assert(first.changedFiles.slice(0, 60).every((x: any) => x.path.startsWith("api/")));
  const p1 = first.metadata.scope.project;
  assertEquals([p1.batch, p1.totalFiles, p1.checkedFiles, p1.pendingFiles], [1, 150, 100, 50]);
  assertEquals(first.metadata.scope.notCheckedFiles, { count: 50, checked: 100 });

  const two = fakeProject(files);
  const second: any = await new ContextManager(two.provider, new DependencyResolver())
    .buildProjectContext("o", "r", "sha", { checkedPaths: p1.checkedPaths, batch: 1 });
  // Files the first part checked are not downloaded again (.env still goes to the secret detector).
  assertEquals(two.downloaded.filter((path) => p1.checkedPaths.includes(path)), []);
  assert(two.downloaded.includes(".env"));
  assertEquals(second.changedFiles.length, 50);
  assert(second.changedFiles.slice(0, 20).every((x: any) => x.path.startsWith("src/components/")));
  const p2 = second.metadata.scope.project;
  assertEquals([p2.batch, p2.totalFiles, p2.checkedFiles, p2.pendingFiles], [2, 150, 150, 0]);
  assertEquals(p2.checkedPaths.length, 150);
  assertEquals(second.metadata.scope.notCheckedFiles, undefined);
});

Deno.test("scan pending - a file too big for one part is not checked, and not waiting either", async () => {
  const files = { "api/a.ts": "export const a = 1;", "src/huge.ts": "x".repeat(200_001) };
  const ctx: any = await new ContextManager(fakeProject(files).provider, new DependencyResolver()).buildProjectContext("o", "r", "sha");
  assertEquals(ctx.metadata.scope.notCheckedFiles, { count: 1, checked: 1 });
  assertEquals(ctx.metadata.scope.project.pendingFiles, 0);
});

// ─── One report for every part ─────────────────────────────────

const finding = (file: string, line: number, cls = "XSS") => ({
  findingId: `${cls}-${file}-${line}`,
  title: `${cls}: ${file}:${line}`,
  description: "d",
  severity: "critical",
  vulnerabilityClass: cls,
  primaryLocation: { file, line },
  evidence: [],
  suggestion: "s",
  cwes: [],
  contributingCheckpoints: [],
});

const check = (id: string, verdict = "PASS", status = "completed") => ({
  checkpointId: id, checkpointName: id, verdict, applicability: "APPLICABLE", confidence: 0.9,
  executionTimeMs: 1, findingCount: 0, status,
});

function report(over: Record<string, unknown> = {}): any {
  return {
    scanId: "s", repository: { owner: "o", name: "r", prNumber: 0, commitSha: "sha" }, verdict: "PASS",
    checkpoints: [check("A")], findings: { critical: [], warning: [], info: [] },
    coverage: { totalCheckpoints: 10, executedCheckpoints: 1, skippedCheckpoints: 9, notVerifiedCheckpoints: 0 },
    totalFindings: 0, generatedAt: "t", ...over,
  };
}

Deno.test("scan pending - issues from every part, each once", () => {
  const secret = finding(".env", 1, "SECRET_EXPOSURE");
  const earlier = report({
    findings: { critical: [secret, finding("api/a.ts", 4)], warning: [], info: [] }, totalFindings: 2, verdict: "FAIL",
    limits: { notCheckedFiles: { count: 50, checked: 100 } }, impactSummary: { paragraphs: [] }, languages: ["TypeScript"],
  });
  // The secret detector reads .env again in the next part.
  const next = report({ findings: { critical: [secret], warning: [finding("src/b.tsx", 9)], info: [] }, totalFindings: 2, languages: ["JavaScript", "TypeScript"] });
  const merged = mergeProjectReports(earlier, next);
  assertEquals(merged.totalFindings, 3);
  assertEquals(merged.findings.critical.map((x: any) => x.primaryLocation.file), [".env", "api/a.ts"]);
  assertEquals(merged.verdict, "FAIL");
  assertEquals(merged.limits, undefined); // the newest part counted no file left
  assertEquals(merged.impactSummary, undefined); // written again from all the issues
  assertEquals(merged.languages, ["TypeScript", "JavaScript"]);
  assertEquals(merged.checkpoints.length, 2);
  assert(!sameFindings(earlier, merged));
});

Deno.test("scan pending - the verdict covers every part", () => {
  const earlier = report({ verdict: "NOT_VERIFIED", limits: { notCheckedFiles: { count: 50, checked: 100 } } });
  // Files still waiting: not verified yet.
  assertEquals(mergeProjectReports(earlier, report({ limits: { notCheckedFiles: { count: 10, checked: 140 } } })).verdict, "NOT_VERIFIED");
  // Every file checked and every check passed: safe.
  assertEquals(mergeProjectReports(earlier, report()).verdict, "PASS");
  // A check that didn't finish in an earlier part still holds the verdict back.
  const broken = report({ checkpoints: [check("A", "NOT_VERIFIED", "error")], verdict: "NOT_VERIFIED" });
  assertEquals(mergeProjectReports(broken, report()).verdict, "NOT_VERIFIED");
  // Notes on code a part couldn't see are kept.
  const unseen = mergeProjectReports(report({ limits: { unseen: ["the login helper"] } }), report({ limits: { unseen: ["The login helper", "db setup"] } }));
  assertEquals(unseen.limits?.unseen, ["the login helper", "db setup"]);
});

// ─── End to end, with the AI answering "no problem found" ──────

async function withQuietAi<T>(run: () => Promise<T>): Promise<{ result: T; calls: number }> {
  const realFetch = globalThis.fetch;
  const realKey = Deno.env.get("OPENROUTER_API_KEY");
  Deno.env.set("OPENROUTER_API_KEY", "test-key-not-real");
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ verdict: "PASS", confidence: 0.95, summary: "No problems.", findings: [] }) } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    return { result: await run(), calls };
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) Deno.env.delete("OPENROUTER_API_KEY");
    else Deno.env.set("OPENROUTER_API_KEY", realKey);
  }
}

Deno.test("scan pending - two parts give one report for the whole project", async () => {
  const files = bigProject();
  const run = (earlierReport?: any) => new PipelineRunner().run({
    owner: "o", repo: "r", supabaseAdmin: null as any, providerService: fakeProject(files).provider,
    prNumber: 0, commitSha: "sha", scope: "project", openRouterKey: "k", standardModel: "m", majorModel: "m",
    ...(earlierReport ? { earlierReport } : {}),
  }) as Promise<any>;

  const { result: first } = await withQuietAi(() => run());
  assertEquals(first.type, "success");
  const r1 = first.data.report;
  assertEquals(r1.verdict, "NOT_VERIFIED");
  assertEquals([r1.projectScan.batch, r1.projectScan.checkedFiles, r1.projectScan.pendingFiles], [1, 100, 50]);
  assertEquals(r1.limits.notCheckedFiles, { count: 50, checked: 100 });

  const { result: second } = await withQuietAi(() => run({ ...r1, scope: "project" }));
  assertEquals(second.type, "success");
  const r2 = second.data.report;
  assertEquals([r2.projectScan.batch, r2.projectScan.checkedFiles, r2.projectScan.pendingFiles], [2, 150, 0]);
  assertEquals(r2.limits?.notCheckedFiles, undefined);
  assertEquals(r2.verdict, "PASS");
  assert(r2.checkpoints.length > r1.checkpoints.length);

  // Nothing left: a third part is refused instead of reporting "nothing to check".
  const { result: third, calls } = await withQuietAi(() => run({ ...r2, scope: "project" }));
  assertEquals([third.type, third.status], ["error", 409]);
  assertEquals(calls, 0);
});

// ─── Which report "Scan Pending" continues ─────────────────────

/** A stand-in for the two reviews lookups loadPendingProjectScan makes. */
function fakeAdmin(rows: any[]) {
  return {
    from: () => {
      const filters: ((row: any) => boolean)[] = [];
      const q: any = {
        select: () => q,
        eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), q),
        neq: (col: string, v: unknown) => (filters.push((r) => r[col] !== v), q),
        is: (col: string, v: unknown) => (filters.push((r) => (r[col] ?? null) === v), q),
        gt: (col: string, v: string) => (filters.push((r) => String(r[col]) > v), q),
        order: () => q,
        limit: (n: number) => {
          const data = rows.filter((r) => filters.every((keep) => keep(r)))
            .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, n);
          return Promise.resolve({ data, error: null });
        },
      };
      return q;
    },
  } as any;
}

const target = { userId: "u", provider: "github", owner: "o", repo: "r" };
const progress = { batch: 1, totalFiles: 150, checkedFiles: 100, pendingFiles: 50, checkedPaths: ["api/a.ts"] };
const row = (over: Record<string, unknown> = {}) => ({
  id: "r1", user_id: "u", review_type: "github", repository_owner: "o", repository_name: "r", pr_number: null,
  commit_sha: "sha", verdict: "NOT_VERIFIED", created_at: "2026-12-27T10:00:00Z", last_heartbeat_at: "2026-12-27T10:00:00Z",
  report: { scope: "project", projectScan: progress, pullRequest: { branch: "main", url: "https://github.com/o/r" } },
  ...over,
});
const now = new Date("2026-12-27T10:30:00Z");

Deno.test("scan pending - continues the latest whole-project report at that commit", async () => {
  const ok: any = await loadPendingProjectScan(fakeAdmin([row()]), target, "sha", now);
  assertEquals([ok.ok, ok.branch, ok.url, ok.report.projectScan.pendingFiles], [true, "main", "https://github.com/o/r", 50]);

  const refused = async (rows: any[], sha = "sha") => {
    const r: any = await loadPendingProjectScan(fakeAdmin(rows), target, sha, now);
    return r.ok ? "ok" : r.status;
  };
  // Scanned again since (newer commit), never scanned, or another user's/repository's scan.
  assertEquals(await refused([row(), row({ id: "r2", commit_sha: "new", created_at: "2026-12-27T10:20:00Z" })]), 409);
  assertEquals(await refused([]), 409);
  assertEquals(await refused([row({ user_id: "someone-else" })]), 409);
  assertEquals(await refused([row({ repository_name: "other" })]), 409);
  // A scan of the project is running now; one that stopped long ago doesn't block.
  assertEquals(await refused([row(), row({ id: "r2", verdict: "IN_PROGRESS", last_heartbeat_at: "2026-12-27T10:25:00Z" })]), 409);
  assertEquals(await refused([row(), row({ id: "r2", verdict: "IN_PROGRESS", last_heartbeat_at: "2026-12-27T09:00:00Z" })]), "ok");
  // Nothing left, or a report from before scans in parts.
  assertEquals(await refused([row({ report: { scope: "project", projectScan: { ...progress, pendingFiles: 0 } } })]), 409);
  assertEquals(await refused([row({ report: { scope: "project" } })]), 409);
  assertEquals(readProgress({ projectScan: { ...progress, checkedPaths: [1] } }), null);
});

Deno.test("scan pending - the Whole project card shows how far the latest scan got", () => {
  const head = { branch: "main", sha: "sha", url: "https://github.com/o/r" };
  const status = classifyProject(head, [
    { id: "r1", pr_number: null, commit_sha: "sha", verdict: "NOT_VERIFIED", created_at: "2026-12-27T10:00:00Z", batch: 1, total_files: 150, checked_files: 100, pending_files: 50 },
  ]);
  assertEquals(status.progress, { batch: 1, totalFiles: 150, checkedFiles: 100, pendingFiles: 50 });
  assertEquals(classifyProject(head, [{ id: "r1", pr_number: null, commit_sha: "sha", verdict: "PASS", created_at: "t" }]).progress, null);
});
