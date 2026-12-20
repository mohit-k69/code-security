import { assert, assertEquals } from "jsr:@std/assert@1";
import { PipelineRunner } from "../../orchestrator/PipelineRunner.ts";
import { ContextManager } from "../ContextManager.ts";
import { DependencyResolver } from "../DependencyResolver.ts";
import { PatternRegistry } from "../PatternRegistry.ts";
import { SensitiveDataDetector } from "../SensitiveDataDetector.ts";
import { PlaceholderRegistry } from "../PlaceholderRegistry.ts";
import { SensitiveDataSanitizer } from "../SensitiveDataSanitizer.ts";
import { SanitizationValidator } from "../SanitizationValidator.ts";

/** A fake GitHub: a PR that changes these files. Any call for the whole repo is recorded. */
function fakeGithub(files: Record<string, string>) {
  const calls = { repositoryFiles: 0 };
  const provider: any = {
    getChangedFiles: async () => Object.keys(files).map((filename) => ({ filename, status: "added" })),
    getFileContent: async (_o: string, _r: string, path: string) => files[path],
    getRepositoryFiles: async () => { calls.repositoryFiles++; return []; },
  };
  return { provider, calls };
}

async function runPr(files: Record<string, string>) {
  const { provider } = fakeGithub(files);
  // No AI call may happen: fetch to the AI provider fails the test
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("an AI check ran"); };
  try {
    return await new PipelineRunner().run({
      owner: "o", repo: "r", supabaseAdmin: null as any, providerService: provider,
      prNumber: 3, commitSha: "sha", openRouterKey: "k", standardModel: "m", majorModel: "m",
    });
  } finally {
    globalThis.fetch = realFetch;
  }
}

Deno.test("env-only PR - the PR's .env files go to the secret detector, nothing else is fetched", async () => {
  const { provider, calls } = fakeGithub({ ".env": "OPENAI_API_KEY=sk-proj-Abc123Def456Ghi789", "README.md": "# hi" });
  const ctx: any = await new ContextManager(provider, new DependencyResolver()).buildContext("o", "r", 3, "sha");
  assertEquals(ctx.metadata.secretsOnly, true);
  assertEquals(ctx.changedFiles, []);
  assertEquals(ctx.fullRepositoryFiles.map((f: any) => f.path), [".env"]);
  assertEquals(calls.repositoryFiles, 0);
});

Deno.test("env-only PR - a committed secret is reported, with no AI check", async () => {
  const result: any = await runPr({ ".env.local": "STRIPE_SECRET=rk_live_Zz9Yy8Xx7Ww6\nNEXT_PUBLIC_URL=https://example.com" });
  assertEquals(result.type, "success");
  const report = result.data.report;
  assertEquals(report.verdict, "FAIL");
  assertEquals(report.totalFindings, 1);
  const finding = report.findings.critical[0];
  assert(finding.title.includes(".env.local"), finding.title);
  assert(!JSON.stringify(report).includes("rk_live_Zz9Yy8Xx7Ww6"), "the secret value never appears in the report");
});

Deno.test("env-only PR - no real secret: still 'no code to check'", async () => {
  const result: any = await runPr({ ".env.example": "OPENAI_API_KEY=your-api-key-here\nJWT_SECRET=" });
  assertEquals(result.type, "empty");
});

Deno.test("PR with no code and no .env: unchanged", async () => {
  const result: any = await runPr({ "README.md": "# hi", "docs/guide.md": "text" });
  assertEquals(result.type, "empty");
});

Deno.test("redaction - .env and .npmrc secrets are replaced and the re-check finds nothing left", () => {
  const detector = new SensitiveDataDetector(new PatternRegistry());
  const pkg: any = {
    repository: "o/r", prNumber: 1, commitSha: "s", changedFiles: [], dependencies: [], missingDependencies: [],
    fullRepositoryFiles: [
      { path: ".env", content: "OPENAI_API_KEY=sk-proj-Abc123Def456Ghi789\nDATABASE_URL=postgres://app:Sup3rPass@db.example.com/prod", deleted: false },
      { path: ".npmrc", content: "//registry.npmjs.org/:_authToken=npm_AbCdEf1234567890", deleted: false },
    ],
    metadata: { totalFiles: 0, totalChars: 0, truncated: false },
  };
  const sanitized = new SensitiveDataSanitizer(new PlaceholderRegistry()).sanitize(detector.detect(pkg));
  new SanitizationValidator(detector).validate(pkg, sanitized); // throws if a secret survived
  const text = sanitized.fullRepositoryFiles.map((f) => f.content).join("\n");
  assert(!text.includes("sk-proj-Abc123") && !text.includes("Sup3rPass") && !text.includes("npm_AbCdEf"), text);
  assert(text.includes("<REDACTED_"));
});

// ---------------------------------------------------------------- PR scope

Deno.test("PR with code - only the PR's files are read; the rest of the repository is not", async () => {
  const { provider, calls } = fakeGithub({
    "src/login.ts": "export const login = () => fetch('/api/login');",
    ".env": "OPENAI_API_KEY=sk-proj-Abc123Def456Ghi789",
  });
  const ctx: any = await new ContextManager(provider, new DependencyResolver()).buildContext("o", "r", 3, "sha");
  assertEquals(calls.repositoryFiles, 0, "no whole-repository read in a PR scan");
  assertEquals(ctx.changedFiles.map((f: any) => f.path), ["src/login.ts"]);
  assertEquals(ctx.fullRepositoryFiles.map((f: any) => f.path), [".env"], "the PR's .env goes to the secret detector");
  assert(!ctx.metadata.secretsOnly);
});

Deno.test("PR scope - secrets are reported for the PR's files, not for files its code imports", async () => {
  const { ReviewOrchestrator } = await import("../../orchestrator/ReviewOrchestrator.ts");
  const detector = new SensitiveDataDetector(new PatternRegistry());
  const pkg: any = {
    repository: "o/r", prNumber: 3, commitSha: "s", missingDependencies: [],
    changedFiles: [{ path: "src/pay.ts", content: 'const key = "ghp_Q7wE9rT2yU4iO6pA8sD1fG3hJ5kL7zX9cV2b";', deleted: false }],
    dependencies: [{ path: "src/lib/old.ts", content: 'export const other = "ghp_M3nB5vC7xZ9aS2dF4gH6jK8lQ1wE3rT5yU7i";' }],
    fullRepositoryFiles: [],
    metadata: { totalFiles: 2, totalChars: 100, truncated: false },
  };
  const sanitized = new SensitiveDataSanitizer(new PlaceholderRegistry()).sanitize(detector.detect(pkg));
  // The imported file's secret is still hidden from the AI...
  assert(!sanitized.dependencies[0].content.includes("ghp_M3nB5"), "imported file is redacted");
  assert(!sanitized.changedFiles[0].content!.includes("ghp_Q7wE9"), "PR file is redacted");
  // ...but only the PR's own file is reported.
  const result: any = await new ReviewOrchestrator({ provider: {} as any, models: { standard: "m", major: "m" } })
    .review(sanitized, { deterministicOnly: true });
  const files = Object.values(result.report.findings).flat().map((f: any) => f.primaryLocation?.file ?? f.file);
  assertEquals(files, ["src/pay.ts"]);
});

Deno.test("PR scope - files past the AI size budget still get the secret check", async () => {
  const big = "// " + "x".repeat(210_000);
  const { provider, calls } = fakeGithub({ "src/big.ts": big, "src/after.ts": 'const t = "ghp_Q7wE9rT2yU4iO6pA8sD1fG3hJ5kL7zX9cV2b";' });
  const ctx: any = await new ContextManager(provider, new DependencyResolver()).buildContext("o", "r", 3, "sha");
  assertEquals(calls.repositoryFiles, 0);
  assert(ctx.fullRepositoryFiles.some((f: any) => f.path === "src/after.ts"), "a skipped PR file goes to the secret detector");
});
