import { assert, assertEquals } from "jsr:@std/assert@1";
import { isIgnoredProjectPath, projectFilePriority, selectProjectFiles, capFilesToRead } from "../ProjectFiles.ts";
import { classifyProject } from "../PRStatus.ts";

const f = (path: string, size = 10) => ({ path, content: "x".repeat(size) });

Deno.test("project files - build output, dependencies and minified files are skipped", () => {
  for (const p of ["node_modules/a/index.js", "dist/app.js", ".next/server/page.js", "vendor/lib.php", "web/build/main.js", "src/jquery.min.js"]) {
    assert(isIgnoredProjectPath(p), p);
  }
  for (const p of ["src/app.ts", "api/login.ts", "builder.ts", "distance.py"]) {
    assert(!isIgnoredProjectPath(p), p);
  }
});

Deno.test("project files - security-relevant code first, tests last", () => {
  assertEquals(projectFilePriority("app/api/users/route.ts"), 0);
  assertEquals(projectFilePriority("supabase/functions/pay/index.ts"), 0);
  assertEquals(projectFilePriority("src/lib/auth.ts"), 0);
  assertEquals(projectFilePriority("src/components/Button.tsx"), 1);
  assertEquals(projectFilePriority("scripts/seed.js"), 2);
  assertEquals(projectFilePriority("src/__tests__/auth.test.ts"), 3);
});

Deno.test("project files - selection keeps to the file and size limits", () => {
  const files = [f("src/components/Card.tsx"), f("api/payments.ts"), f("src/util.test.ts"), f("dist/x.js"), f("server/db.ts", 500), f("src/empty.ts", 0)];
  const pick = selectProjectFiles(files, { maxFiles: 3, maxChars: 100 });
  // server/db.ts is too big for the space left and is skipped; smaller files still fit.
  assertEquals(pick.selected.map((x) => x.path), ["api/payments.ts", "src/components/Card.tsx", "src/util.test.ts"]);
  assert(pick.truncated);
  assertEquals(selectProjectFiles([f("a.ts")]).truncated, false);
});

Deno.test("project status - new, up to date, or changed since the last whole-project scan", () => {
  const head = { branch: "main", sha: "h2", url: "https://github.com/o/r" };
  assertEquals(classifyProject(head, []).status, "new");
  const up = classifyProject(head, [
    { id: "old", pr_number: null, commit_sha: "h1", verdict: "FAIL", created_at: "2026-12-18T10:00:00Z" },
    { id: "new", pr_number: null, commit_sha: "h2", verdict: "PASS", created_at: "2026-12-19T10:00:00Z" },
  ]);
  assertEquals([up.status, up.lastReviewId, up.lastVerdict], ["scanned", "new", "PASS"]);
  const changed = classifyProject(head, [{ id: "a", pr_number: null, commit_sha: null, verdict: "PASS", created_at: "2026-09-07T10:00:00Z" }]);
  assertEquals([changed.status, changed.lastReviewId], ["updated", "a"]);
  assertEquals(classifyProject({ ...head, url: "http://x" }, []).url, null);
});

Deno.test("project context - every code file goes to the secret detector, a capped set to the AI checks", async () => {
  const { ContextManager } = await import("../ContextManager.ts");
  const { DependencyResolver } = await import("../DependencyResolver.ts");
  const tree = ["api/login.ts", "src/App.tsx", "node_modules/x/index.js", "README.md", "dist/bundle.js", "src/util.ts"];
  let askedPaths: string[] = [];
  const provider: any = {
    getRepositoryFiles: async (_o: string, _r: string, _sha: string, keep: (p: string) => boolean) => {
      askedPaths = tree.filter(keep);
      return askedPaths.map((path) => ({ path, content: `// ${path}\nconst key = "sk_live_${"a".repeat(24)}";` }));
    },
  };
  const ctx: any = await new ContextManager(provider, new DependencyResolver()).buildProjectContext("o", "r", "sha1");
  assertEquals(askedPaths, ["api/login.ts", "src/App.tsx", "src/util.ts"]);
  assertEquals(ctx.commitSha, "sha1");
  assertEquals(ctx.fullRepositoryFiles.length, 3);
  assertEquals(ctx.changedFiles[0].path, "api/login.ts");

  const empty: any = await new ContextManager({ getRepositoryFiles: async () => [] } as any, new DependencyResolver()).buildProjectContext("o", "r", "s");
  assertEquals(empty.stage, "context_manager");
  assert(empty.message.includes("No supported source files"));

  // A listing the provider could not give is a failed scan, never "Nothing to check".
  const failing = { getRepositoryFiles: async () => { throw new Error("GitHub API failure: Forbidden"); } };
  const failed: any = await new ContextManager(failing as any, new DependencyResolver()).buildProjectContext("o", "r", "s");
  assertEquals(failed.fatal, true);
  assertEquals(failed.scope, undefined);
  assert(!failed.message.includes("No supported source files"));
});

Deno.test("capFilesToRead keeps .env and security-relevant files first", () => {
  const paths = ["README.md", "src/components/Button.tsx", "api/login.ts", ".env.production", "tests/a.test.ts"];
  assertEquals(capFilesToRead(paths, 10), paths, "under the cap nothing changes");
  assertEquals(capFilesToRead(paths, 2), [".env.production", "api/login.ts"]);
});
