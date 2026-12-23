import { assert, assertEquals } from "jsr:@std/assert@1";
import { codeLanguages, isConfigFile, isEnvFile, withinConfigSizeLimit, MAX_CONFIG_FILE_CHARS } from "../ReviewFiles.ts";
import { PatternRegistry } from "../PatternRegistry.ts";
import { SensitiveDataDetector } from "../SensitiveDataDetector.ts";
import { focusPackagesByCheckpoint, FOCUS_THRESHOLD_CHARS } from "../../orchestrator/ReviewOrchestrator.ts";
import type { SanitizedContextPackage } from "../types.ts";
import type { RoutingDecision } from "../../orchestrator/router/types.ts";

Deno.test("review files - .env and registry login files are for the secret detector only", () => {
  for (const p of [".env", ".env.local", "apps/web/.env.production", ".env.example", "config/prod.env", ".npmrc", ".netrc"]) {
    assert(isEnvFile(p), p);
    assert(!isConfigFile(p), `${p} must never be sent to the AI as config`);
  }
  for (const p of ["src/env.ts", "lib/environment.js", "process.env.d.ts"]) assert(!isEnvFile(p), p);
});

Deno.test("review files - config and dependency files reach the AI checks, lock files do not", () => {
  for (const p of ["package.json", "apps/api/Dockerfile", "docker-compose.yml", ".github/workflows/ci.yml", "vercel.json",
    "firestore.rules", "supabase/config.toml", "supabase/migrations/001_init.sql", "requirements.txt", ".github/dependabot.yml"]) {
    assert(isConfigFile(p), p);
  }
  for (const p of ["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "tsconfig.json", "README.md", "db/seed.sql"]) assert(!isConfigFile(p), p);
  assert(withinConfigSizeLimit("package.json", "x".repeat(MAX_CONFIG_FILE_CHARS)));
  assert(!withinConfigSizeLimit("package.json", "x".repeat(MAX_CONFIG_FILE_CHARS + 1)));
  assert(withinConfigSizeLimit("src/big.ts", "x".repeat(MAX_CONFIG_FILE_CHARS + 1)), "code files are not capped here");
});

function scan(path: string, content: string) {
  const pkg: any = { repository: "o/r", prNumber: 1, commitSha: "s", changedFiles: [], dependencies: [], missingDependencies: [], fullRepositoryFiles: [{ path, content }], metadata: {} };
  return new SensitiveDataDetector(new PatternRegistry()).detect(pkg).secretDetectionReport.findings;
}

Deno.test("secret detector - finds secrets written in .env files", () => {
  const env = [
    "OPENAI_API_KEY=sk-proj-Abc123Def456Ghi789",
    "export STRIPE_SECRET=rk_live_Zz9Yy8Xx7Ww6",
    'SUPABASE_SERVICE_ROLE_KEY="eyJhbGciOiJIUzI1NiJ9.payload"',
    "NEXT_PUBLIC_SITE_URL=https://example.com",
    "NEXTAUTH_URL=http://localhost:3000",
    "DATABASE_URL=postgresql://postgres:postgres@localhost:54322/postgres",
    "API_KEY=your-api-key-here",
    "JWT_SECRET=",
    "# AWS_SECRET=commentedOutValue123",
  ].join("\n");
  const findings = scan(".env", env).filter((f) => f.pattern === "Secret in .env File");
  assertEquals(findings.map((f) => f.line), [1, 2, 3]);
});

Deno.test("secret detector - the .env pattern never fires in code", () => {
  const findings = scan("src/config.ts", "const API_KEY = process.env.OPENAI_API_KEY;\nexport const SECRET_NAME = 'stripe-secret-name';");
  assertEquals(findings.filter((f) => f.pattern === "Secret in .env File").length, 0);
});

Deno.test("secret detector - finds npm registry tokens", () => {
  const findings = scan(".npmrc", "//registry.npmjs.org/:_authToken=npm_AbCdEf1234567890\n//other/:_authToken=${NPM_TOKEN}");
  assertEquals(findings.filter((f) => f.pattern === "npm Registry Token").map((f) => f.line), [1]);
});

function pkgWith(files: { path: string; content: string }[]): SanitizedContextPackage {
  return { repository: "o/r", prNumber: 0, commitSha: "s", changedFiles: files.map((f) => ({ ...f, deleted: false })), fullRepositoryFiles: [], dependencies: [], metadata: {} as any };
}
const decision = (filesByCheckpoint: Record<string, string[]>, isFallback = false): RoutingDecision =>
  ({ selectedCheckpointIds: Object.keys(filesByCheckpoint), skippedCheckpointIds: [], isFallback, explanation: [], filesByCheckpoint });

Deno.test("focus - small scans give every check all files", () => {
  const pkg = pkgWith([{ path: "a.ts", content: "x" }, { path: "b.ts", content: "y" }]);
  const out = focusPackagesByCheckpoint(pkg, ["SEC-XSS-001"], decision({ "SEC-XSS-001": ["a.ts"] }));
  assertEquals(out.get("SEC-XSS-001")!.changedFiles.length, 2);
});

Deno.test("focus - large scans give each check only its files", () => {
  const big = "x".repeat(FOCUS_THRESHOLD_CHARS);
  const pkg = pkgWith([{ path: "a.ts", content: big }, { path: "b.ts", content: big }, { path: "c.ts", content: "z" }]);
  const out = focusPackagesByCheckpoint(
    pkg, ["SEC-XSS-001", "SEC-AUTHZ-001", "SEC-SECRET-001"],
    decision({ "SEC-XSS-001": ["a.ts"], "SEC-AUTHZ-001": ["b.ts", "c.ts"] }),
    ["c.ts"],
  );
  assertEquals(out.get("SEC-XSS-001")!.changedFiles.map((f) => f.path), ["a.ts"]);
  assertEquals(out.get("SEC-AUTHZ-001")!.changedFiles.map((f) => f.path), ["b.ts", "c.ts"]);
  assertEquals(out.get("SEC-SECRET-001")!.changedFiles.map((f) => f.path), ["c.ts"], "the detector's files go to the secrets check");
  assertEquals(pkg.changedFiles.length, 3, "the original package is untouched");

  // A secret found only in a .env file: no AI call, the detector's finding stands
  const envOnly = focusPackagesByCheckpoint(pkg, ["SEC-SECRET-001"], decision({}), [".env"]);
  assertEquals(envOnly.has("SEC-SECRET-001"), false);

  // On a fallback every check reads everything
  const fallback = focusPackagesByCheckpoint(pkg, ["SEC-XSS-001"], decision({}, true));
  assertEquals(fallback.get("SEC-XSS-001")!.changedFiles.length, 3);
});

Deno.test("context - a PR's .env file is never sent to the AI; config files are", async () => {
  const { ContextManager } = await import("../ContextManager.ts");
  const { DependencyResolver } = await import("../DependencyResolver.ts");
  const files: Record<string, string> = {
    ".env": "OPENAI_API_KEY=sk-proj-Abc123Def456Ghi789",
    "package.json": '{ "dependencies": { "left-pad": "*" } }',
    "src/app.ts": "export const x = 1;",
    "package-lock.json": "{}",
  };
  let askedForFullRepo: string[] = [];
  const provider: any = {
    getChangedFiles: async () => Object.keys(files).map((filename) => ({ filename, status: "modified" })),
    getFileContent: async (_o: string, _r: string, path: string) => files[path],
    getRepositoryFiles: async (_o: string, _r: string, _sha: string, keep: (p: string) => boolean) => {
      askedForFullRepo = Object.keys(files).filter(keep);
      return askedForFullRepo.map((path) => ({ path, content: files[path] }));
    },
  };
  const ctx: any = await new ContextManager(provider, new DependencyResolver()).buildContext("o", "r", 7, "sha");
  assertEquals(ctx.changedFiles.map((f: any) => f.path), ["package.json", "src/app.ts"]);
  assertEquals(ctx.fullRepositoryFiles.map((f: any) => f.path), [".env"], "the secret detector reads the PR's .env file");
  assertEquals(askedForFullRepo, [], "a PR scan never reads the rest of the repository");
});

Deno.test("context - whole-project scans keep .env for the detector and put config first", async () => {
  const { ContextManager } = await import("../ContextManager.ts");
  const { DependencyResolver } = await import("../DependencyResolver.ts");
  const tree: Record<string, string> = {
    ".env.local": "STRIPE_SECRET=rk_live_Zz9Yy8Xx7Ww6",
    "package.json": '{ "dependencies": {} }',
    "src/pages/Home.tsx": "export default () => null;",
    "supabase/migrations/001.sql": "create policy p on t using (true);",
  };
  const provider: any = {
    getRepositoryFiles: async (_o: string, _r: string, _sha: string, keep: (p: string) => boolean) =>
      Object.keys(tree).filter(keep).map((path) => ({ path, content: tree[path] })),
  };
  const ctx: any = await new ContextManager(provider, new DependencyResolver()).buildProjectContext("o", "r", "sha");
  assertEquals(ctx.fullRepositoryFiles.map((f: any) => f.path).sort(), Object.keys(tree).sort());
  assertEquals(ctx.changedFiles.map((f: any) => f.path), ["package.json", "src/pages/Home.tsx", "supabase/migrations/001.sql"]);
});

Deno.test("codeLanguages: names the languages of the code read, most code first", () => {
  assertEquals(codeLanguages([{ path: "snippet.js", content: "x" }]), ["JavaScript"]);
  assertEquals(codeLanguages([
    { path: "api/app.py", content: "x".repeat(500) },
    { path: "web/src/App.tsx", content: "x".repeat(2000) },
    { path: "web/src/main.ts", content: "x".repeat(100) },
    { path: "package.json", content: "{}" },
    { path: ".env", content: "A=1" },
  ]), ["TypeScript", "Python"]);
  assertEquals(codeLanguages([{ path: "README.md", content: "x" }, { path: "config.yml", content: "x" }]), []);
  assertEquals(codeLanguages([{ path: "old.rb", content: "x", deleted: true }]), []);
});
