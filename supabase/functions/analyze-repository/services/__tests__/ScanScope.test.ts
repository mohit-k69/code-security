import { assert, assertEquals } from "jsr:@std/assert@1";
import { PipelineRunner } from "../../orchestrator/PipelineRunner.ts";
import { ContextManager } from "../ContextManager.ts";
import { DependencyResolver } from "../DependencyResolver.ts";
import { isSupportedCode, isUnreadCode, UnreadCodeCounter } from "../ReviewFiles.ts";

/**
 * What a scan could not cover, and "nothing to check": every file the scan leaves out is
 * counted for the report, and a scan with no code in it is not called safe or unsafe.
 */

/** A fake provider: a PR that changes these files, or a project holding them. */
function fakeProvider(files: Record<string, string>) {
  return {
    getChangedFiles: async () => Object.keys(files).map((filename) => ({ filename, status: "added" })),
    getFileContent: async (_o: string, _r: string, path: string) => files[path],
    getRepositoryFiles: async (_o: string, _r: string, _sha: string, keep: (path: string) => boolean) =>
      Object.keys(files).filter((path) => keep(path)).map((path) => ({ path, content: files[path] })),
  } as any;
}

const context = (files: Record<string, string>) => new ContextManager(fakeProvider(files), new DependencyResolver());

/** Runs a PR scan that must make no AI call. */
async function runPr(files: Record<string, string>) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("an AI check ran"); };
  try {
    return await new PipelineRunner().run({
      owner: "o", repo: "r", supabaseAdmin: null as any, providerService: fakeProvider(files),
      prNumber: 3, commitSha: "sha", openRouterKey: "k", standardModel: "m", majorModel: "m",
    }) as any;
  } finally {
    globalThis.fetch = realFetch;
  }
}

Deno.test("file types - JS modules and component files are read; other languages are counted, not dropped", () => {
  for (const path of ["a.mjs", "a.cjs", "a.mts", "App.vue", "Card.svelte", "index.astro", "index.html", "src/app.ts"]) {
    assert(isSupportedCode(path), `${path} is read`);
  }
  for (const path of ["app/Main.kt", "Sources/App.swift", "src/main.rs", "lib/main.dart", "db/schema.sql", "deploy.sh"]) {
    assert(!isSupportedCode(path) && isUnreadCode(path), `${path} is code we can't read yet`);
  }
  // Config, .env, docs and images are not "unread code": they are handled, or hold no code
  for (const path of ["supabase/migrations/001.sql", ".env", "README.md", "logo.png", "package.json"]) {
    assert(!isUnreadCode(path), `${path} is not unread code`);
  }
  const counter = new UnreadCodeCounter();
  ["a.kt", "b.kt", "c.swift", "a.kt", "notes.md"].forEach((p) => counter.note(p));
  assertEquals(counter.summary(), { count: 3, types: [".kt", ".swift"], examples: ["a.kt", "b.kt", "c.swift"] });
  assertEquals(new UnreadCodeCounter().summary(), undefined);
});

Deno.test("PR scan - files the scan skips are counted for the report", async () => {
  const ctx: any = await context({ "src/api.mjs": "export const x = 1;", "src/App.vue": "<template/>", "ios/App.swift": "let x = 1" })
    .buildContext("o", "r", 3, "sha");
  assertEquals(ctx.changedFiles.map((f: any) => f.path).sort(), ["src/App.vue", "src/api.mjs"]);
  assertEquals(ctx.metadata.scope.unreadFiles.count, 1);
  assertEquals(ctx.metadata.scope.unreadFiles.types, [".swift"]);
  assertEquals(ctx.metadata.scope.notCheckedFiles, undefined);

  const big = "x".repeat(150_000);
  const capped: any = await context({ "src/a.ts": big, "src/b.ts": big, "src/c.ts": big }).buildContext("o", "r", 3, "sha");
  assertEquals(capped.changedFiles.length, 1);
  assertEquals(capped.metadata.scope.notCheckedFiles, { count: 2, checked: 1 });
});

Deno.test("PR scan - docs only: nothing to check, no AI call", async () => {
  const result = await runPr({ "README.md": "# hi", "docs/logo.png": "png" });
  assertEquals(result.type, "empty");
  assertEquals(result.data.verdict, "PASS");
  assertEquals(result.data.limits.nothingToCheck, "no_code");
});

Deno.test("PR scan - .env changes without a secret: nothing to check, no AI call", async () => {
  const result = await runPr({ ".env.example": "OPENAI_API_KEY=your-api-key-here\nJWT_SECRET=" });
  assertEquals(result.type, "empty");
  assertEquals(result.data.verdict, "PASS");
  assertEquals(result.data.limits.nothingToCheck, "env_no_secrets");
});

Deno.test("PR scan - only code we can't read: not verified, and the report says which", async () => {
  const result = await runPr({ "app/Main.kt": "fun main() {}", "README.md": "# hi" });
  assertEquals(result.type, "empty");
  assertEquals(result.data.verdict, "NOT_VERIFIED");
  assertEquals(result.data.limits.unreadFiles.count, 1);
  assertEquals(result.data.limits.nothingToCheck, undefined);
});

Deno.test("project scan - unread code and files past the limit are counted", async () => {
  const files: Record<string, string> = { "android/Main.kt": "fun main() {}", "README.md": "# hi" };
  for (let i = 0; i < 105; i++) files[`src/f${i}.ts`] = `export const v${i} = ${i};`;
  const ctx: any = await context(files).buildProjectContext("o", "r", "sha");
  assertEquals(ctx.changedFiles.length, 100);
  assertEquals(ctx.metadata.scope.unreadFiles.count, 1);
  assertEquals(ctx.metadata.scope.notCheckedFiles, { count: 5, checked: 100 });

  const empty: any = await context({ "README.md": "# hi" }).buildProjectContext("o", "r", "sha");
  assertEquals(empty.scope, { nothingToCheck: "no_code" });
});
