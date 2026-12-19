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
