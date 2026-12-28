// ─── Review Orchestrator Integration Tests ─────────────────────
// Validates the complete pipeline using a mock LLM provider.
// No real API calls. Deterministic. Fast.

import { ReviewOrchestrator } from "../ReviewOrchestrator.ts";
import type { ILLMProvider } from "../providers/ILLMProvider.ts";
import { ProviderError } from "../providers/ProviderError.ts";
import type { SanitizedContextPackage } from "../../services/types.ts";
import type { RoutingRule } from "../router/types.ts";

// ─── Test Helpers ───────────────────────────────────────────────

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`  ❌ FAIL: ${message}`);
    failed++;
  } else {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  }
}

function makeSanitizedPackage(files: string[]): SanitizedContextPackage {
  return {
    repository: "acme-corp/web-app",
    prNumber: 42,
    commitSha: "abc123",
    fullRepositoryFiles: [], changedFiles: files.map((f) => ({
      path: f,
      content: "export const mock = true;",
      deleted: false,
    })),
    dependencies: [],
    metadata: {
      totalSecretsReplaced: 0,
      replacementTypes: {},
      ignoredReplacements: 0,
      processingTimeMs: 0,
    },
  };
}

/**
 * A mock LLM provider that returns a valid checkpoint JSON response.
 * Simulates a real provider without making any API calls.
 */
class MockProvider implements ILLMProvider {
  public readonly name = "mock";
  public callCount = 0;

  public async generateContent(systemPrompt: string, userPrompt: string, model?: string): Promise<any> {
    this.callCount++;
    return {
      text: JSON.stringify({
        verdict: "PASS",
        confidence: 0.95,
        summary: "No vulnerabilities found.",
        findings: []
      }),
      usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 }
    };
  }
}

/**
 * A mock provider that returns findings for testing aggregation.
 */
class MockProviderWithFindings implements ILLMProvider {
  public readonly name = "mock-findings";

  public async generateContent(systemPrompt: string, userPrompt: string, model?: string): Promise<any> {
    return {
      text: JSON.stringify({
        verdict: "FAIL",
        confidence: 0.88,
        summary: "Found duplicate issues.",
        findings: [
          {
            // A finding the guardrail keeps (an unsupported auth-bypass claim would be set
            // aside before it reached the aggregator, and this test is about deduplication)
            criterionId: "MOCK-C1",
            vulnerabilityClass: "XSS",
            primaryLocation: { file: "src/app.ts", line: 1 },
            title: "Mock finding",
            severity: "critical",
            description: "Mock duplicate finding.",
            suggestion: "Fix it.",
            evidence: [{ file: "src/app.ts", line: 1, snippet: "export const mock = true;", explanation: "Mock." }]
          }
        ]
      }),
      usage: { promptTokens: 120, completionTokens: 60, totalTokens: 180 }
    };
  }
}

/**
 * A mock provider that always throws (simulates timeout/failure).
 */
class FailingProvider implements ILLMProvider {
  public readonly name = "failing";

  public async generateContent(systemPrompt: string, userPrompt: string, model?: string): Promise<any> {
    throw new ProviderError("TIMEOUT", this.name, "Mock timeout error");
  }
}

/**
 * A mock LLM provider that tracks which model was requested.
 */
class ModelTrackingProvider implements ILLMProvider {
  public readonly name = "tracker";
  public requestedModels: string[] = [];

  public async generateContent(systemPrompt: string, userPrompt: string, model?: string): Promise<any> {
    this.requestedModels.push(model || "none");
    return {
      text: JSON.stringify({
        verdict: "PASS",
        confidence: 0.95,
        summary: "Tracked.",
        findings: []
      }),
      usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 }
    };
  }
}

/**
 * A mock provider that fails on the Nth call.
 */
class PartiallyFailingProvider implements ILLMProvider {
  public readonly name = "partial-fail";
  private callCount = 0;
  private failOnCall: number;

  constructor(failOnCall: number) {
    this.failOnCall = failOnCall;
  }

  private failingCheckpoint: string | null = null;

  // The check that receives the Nth call keeps failing, including the runner's one retry.
  public async generateContent(systemPrompt: string, userPrompt: string, model?: string): Promise<any> {
    this.callCount++;
    const checkpointId = userPrompt.match(/\*\*Checkpoint ID:\*\* (\S+)/)?.[1] ?? "";
    if (this.callCount === this.failOnCall) this.failingCheckpoint = checkpointId;
    if (checkpointId === this.failingCheckpoint) {
      throw new ProviderError("UNAVAILABLE", this.name, "Mock random failure");
    }
    return {
      text: JSON.stringify({
        verdict: "PASS",
        confidence: 0.99,
        summary: "Success",
        findings: []
      }),
      usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70 }
    };
  }
}

// ─── Tests ──────────────────────────────────────────────────────

console.log("\n═══════════════════════════════════════════════════");
console.log("  Review Orchestrator Integration Tests");
console.log("═══════════════════════════════════════════════════\n");

// ── Test 1: All checkpoints succeed ─────────────────────────────
console.log("── Test 1: All checkpoints succeed ──");
{
  const provider = new MockProvider();
  const orchestrator = new ReviewOrchestrator({ provider });
  // Unknown files → fail open → all checkpoints run
  const pkg = makeSanitizedPackage(["README.md"]);
  const result = await orchestrator.review(pkg); const report = result.report;

  assert(report.verdict === "PASS", "Overall verdict is PASS");
  assert(report.checkpoints.length > 0, "Checkpoint summaries present");
  assert(report.checkpoints.every((c) => c.verdict === "PASS"), "All checkpoints passed");
  assert(report.totalFindings === 0, "No findings");
  assert(report.scanId.startsWith("scan_"), "scanId is generated");
  assert(report.repository.owner === "acme-corp", "Owner extracted");
  assert(report.repository.name === "web-app", "Repo name extracted");
  assert(report.repository.prNumber === 42, "PR number preserved");
  assert(provider.callCount > 0, "Provider was actually called");
}

// ── Test 2: One checkpoint fails (partial failure) ──────────────
console.log("\n── Test 2: One checkpoint fails (partial failure) ──");
{
  const provider = new PartiallyFailingProvider(2); // 2nd checkpoint fails
  const orchestrator = new ReviewOrchestrator({ provider });
  const pkg = makeSanitizedPackage(["README.md"]); // fail open → all run
  const result = await orchestrator.review(pkg); const report = result.report;

  assert(report.checkpoints.some((c) => c.status === "error"), "Error checkpoint is included");
  assert(report.checkpoints.some((c) => c.status === "completed"), "Successful checkpoints are included");
  assert(report.coverage.notVerifiedCheckpoints >= 1, "At least 1 not verified");
  assert(typeof report.generatedAt === "string", "Report generated despite failure");
}

// ── Test 3: Router selects subset ───────────────────────────────
console.log("\n── Test 3: Router selects subset ──");
{
  const provider = new MockProvider();
  const orchestrator = new ReviewOrchestrator({ provider });
  const pkg = makeSanitizedPackage(["package.json"]); // Only supply chain
  const result = await orchestrator.review(pkg); const report = result.report;

  assert(report.coverage.executedCheckpoints < report.coverage.totalCheckpoints, "Only a subset executed");
  assert(report.coverage.skippedCheckpoints > 0, "Some checkpoints were skipped");
}

// ── Test 4: Router selects all (fail open) ──────────────────────
console.log("\n── Test 4: Router selects all (fail open) ──");
{
  const provider = new MockProvider();
  const orchestrator = new ReviewOrchestrator({ provider });
  const pkg = makeSanitizedPackage(["unknown-asset.xyz"]);
  const result = await orchestrator.review(pkg); const report = result.report;

  assert(report.coverage.executedCheckpoints === report.coverage.totalCheckpoints, "All checkpoints executed");
  assert(report.coverage.skippedCheckpoints === 0, "None skipped");
}

// ── Test 5: Duplicate findings across checkpoints ───────────────
console.log("\n── Test 5: Duplicate findings across checkpoints ──");
{
  const provider = new MockProviderWithFindings();
  // Use custom routing to trigger 2+ checkpoints that will both return
  // findings with the same vulnerabilityClass + file + line
  const customRules: RoutingRule[] = [
    { name: "A", fileMatchPatterns: ["app"], checkpointIds: ["SEC-AUTH-001", "SEC-XSS-001"], contentMatchPatterns: [] },
  ];
  const orchestrator = new ReviewOrchestrator({ provider, routingRules: customRules });
  const pkg = makeSanitizedPackage(["src/app.ts"]);
  const result = await orchestrator.review(pkg); const report = result.report;

  // Both checkpoints return the same finding (same file, line, vulnClass)
  // The aggregator should merge them
  assert(report.totalFindings === 1, "Duplicate findings deduplicated into 1");
}

// ── Test 5b: Pasted text with no code: nothing to check, no AI call ──
console.log("\n── Test 5b: Pasted comments only ──");
{
  const provider = new MockProviderWithFindings();
  const orchestrator = new ReviewOrchestrator({ provider });
  const pkg = { ...makeSanitizedPackage(["snippet.js"]), repository: "local_user/paste_snippet", commitSha: "local" };
  pkg.changedFiles[0].content = "// TODO: add the login route\n/* later */\n";
  const report = (await orchestrator.review(pkg)).report;
  assert(report.coverage.executedCheckpoints === 0, "No check runs on comments");
  assert(report.verdict === "PASS" && report.limits?.nothingToCheck === "no_code", "Comments only: nothing to check");

  // Real code that matches no routing rule is never passed unreviewed: every check runs
  const code = { ...makeSanitizedPackage(["snippet.js"]), repository: "local_user/paste_snippet", commitSha: "local" };
  code.changedFiles[0].content = "const total = items.reduce((a, b) => a + b, 0);";
  const reviewed = (await new ReviewOrchestrator({ provider: new MockProvider() }).review(code)).report;
  assert(reviewed.coverage.executedCheckpoints === reviewed.coverage.totalCheckpoints, "Pasted code with no rule match runs every check");
  assert(reviewed.limits?.nothingToCheck === undefined, "Real code is never nothing to check");
}

// ── Test 6: Empty repository (no files) ─────────────────────────
console.log("\n── Test 6: Empty repository (no files) ──");
{
  const provider = new MockProvider();
  const orchestrator = new ReviewOrchestrator({ provider });
  const pkg = makeSanitizedPackage([]);
  const result = await orchestrator.review(pkg); const report = result.report;

  // No files: nothing to check, the same for every kind of scan
  assert(report.coverage.executedCheckpoints === 0, "No check runs without files");
  assert(report.verdict === "PASS" && report.limits?.nothingToCheck === "no_code", "Nothing to check on an empty scan");

  // A synced file holding only comments is nothing to check too, like a pasted one
  const comments = makeSanitizedPackage(["src/app.ts"]);
  comments.changedFiles[0].content = "// TODO: add the login route\n";
  const synced = (await new ReviewOrchestrator({ provider: new MockProvider() }).review(comments)).report;
  assert(synced.coverage.executedCheckpoints === 0 && synced.limits?.nothingToCheck === "no_code", "Synced comments-only file: nothing to check");

  // A PR that only deletes files: their code is unknown, not empty, so it is never nothing to check
  const deletion = makeSanitizedPackage(["src/util/limits.ts"]);
  deletion.changedFiles[0] = { path: "src/util/limits.ts", deleted: true } as any;
  const removed = (await new ReviewOrchestrator({ provider: new MockProvider() }).review(deletion)).report;
  assert(removed.limits?.nothingToCheck === undefined, "Deleted files are not nothing to check");
  assert(removed.coverage.executedCheckpoints === removed.coverage.totalCheckpoints, "A deletion that matches no rule runs every check, as before");
}

// ── Test 7: Provider timeout (all checkpoints fail) ─────────────
console.log("\n── Test 7: Provider timeout (all checkpoints fail) ──");
{
  const provider = new FailingProvider();
  const orchestrator = new ReviewOrchestrator({ provider });
  const pkg = makeSanitizedPackage(["README.md"]);
  const result = await orchestrator.review(pkg); const report = result.report;

  assert(report.verdict === "NOT_VERIFIED", "Verdict is NOT_VERIFIED when all fail");
  assert(report.checkpoints.every((c) => c.status === "error"), "All checkpoints are errors");
  assert(report.totalFindings === 0, "No findings on total failure");
  assert(typeof report.scanId === "string", "Report still has a scanId");
}

// ── Test 8: Report structure is always valid ────────────────────
console.log("\n── Test 8: Report structure is always valid ──");
{
  const provider = new MockProvider();
  const orchestrator = new ReviewOrchestrator({ provider });
  const pkg = makeSanitizedPackage(["src/auth/login.tsx"]);
  const result = await orchestrator.review(pkg); const report = result.report;

  assert("verdict" in report, "Has verdict");
  assert("checkpoints" in report, "Has checkpoints");
  assert("findings" in report, "Has findings");
  assert("coverage" in report, "Has coverage");
  assert("totalFindings" in report, "Has totalFindings");
  assert("generatedAt" in report, "Has generatedAt");
  assert("scanId" in report, "Has scanId");
  assert("repository" in report, "Has repository");
  assert(Array.isArray(report.findings.critical), "findings.critical is array");
  assert(Array.isArray(report.findings.warning), "findings.warning is array");
  assert(Array.isArray(report.findings.info), "findings.info is array");
}

// ── Test 9: Partial failures preserve successful results ────────
console.log("\n── Test 9: Partial failures preserve successful results ──");
{
  const provider = new PartiallyFailingProvider(1); // 1st call fails
  const orchestrator = new ReviewOrchestrator({ provider });
  const pkg = makeSanitizedPackage(["README.md"]); // fail open → all
  const result = await orchestrator.review(pkg); const report = result.report;

  const completed = report.checkpoints.filter((c) => c.status === "completed");
  const errors = report.checkpoints.filter((c) => c.status === "error");
  assert(completed.length > 0, "Some checkpoints completed successfully");
  assert(errors.length > 0, "Some checkpoints errored");
  assert(completed.length + errors.length === report.checkpoints.length, "Total = completed + errors");
}

// ── Test 10: Per-checkpoint model selection ───────────────────────
console.log("\n── Test 10: Per-checkpoint model selection ──");
{
  const provider = new ModelTrackingProvider();
  
  // Custom router to run one major and one standard checkpoint
  const customRules: RoutingRule[] = [
    { name: "Major", fileMatchPatterns: ["auth.js"], contentMatchPatterns: [], checkpointIds: ["SEC-AUTH-001"] },
    { name: "Standard", fileMatchPatterns: ["utils.js"], contentMatchPatterns: [], checkpointIds: ["SEC-XSS-001"] },
  ];
  
  const orchestrator = new ReviewOrchestrator({ 
    provider, 
    routingRules: customRules,
    models: {
      standard: "google/gemini-3.1-flash-lite",
      major: "openai/gpt-5.6-luna"
    }
  });
  
  const pkg = makeSanitizedPackage(["src/auth.js", "src/utils.js"]);
  const result = await orchestrator.review(pkg);
  
  assert(provider.requestedModels.length === 2, "Both checkpoints executed");
  assert(provider.requestedModels.includes("openai/gpt-5.6-luna"), "Major checkpoint used openai/gpt-5.6-luna");
  assert(provider.requestedModels.includes("google/gemini-3.1-flash-lite"), "Standard checkpoint used google/gemini-3.1-flash-lite");
}

// ── Test 11: Secret inside a normally named source file in GitHub PR mode ──
console.log("\n── Test 11: Secret inside a normally named source file in GitHub PR mode ──");
{
  const provider = new MockProvider();
  const orchestrator = new ReviewOrchestrator({ provider });
  
  // A normally named source file like "test-vulnerabilities.js" with a hardcoded API key
  const pkg: SanitizedContextPackage = {
    repository: "owner/repo",
    prNumber: 123,
    commitSha: "sha123",
    fullRepositoryFiles: [], changedFiles: [{
      path: "test-vulnerabilities.js",
      content: 'const API_KEY = "<REDACTED_API_KEY>";',
      deleted: false,
    }],
    dependencies: [],
    metadata: {
      totalSecretsReplaced: 1,
      replacementTypes: { "API Keys": 1 },
      ignoredReplacements: 0,
      processingTimeMs: 5,
      secretFindings: [
        {
          id: "secret-1",
          file: "test-vulnerabilities.js",
          line: 1,
          category: "API Keys",
          pattern: "Stripe Secret Key",
          matchedValue: "sk_live_TEST_SECRET_123456789",
          startColumn: 18,
          endColumn: 47,
        }
      ]
    }
  };

  const result = await orchestrator.review(pkg);
  const report = result.report;

  const secretFindings = report.findings.critical.filter(f => f.vulnerabilityClass === "SECRET_EXPOSURE");
  assert(secretFindings.length === 1, "SECRET_EXPOSURE finding is present in report for normal file");
  assert(secretFindings[0].primaryLocation.file === "test-vulnerabilities.js", "Primary location points to test-vulnerabilities.js");
  assert(report.checkpoints.some(c => c.checkpointId === "SEC-SECRET-001"), "SEC-SECRET-001 executed or completed");
}

// ─── Summary ────────────────────────────────────────────────────

console.log("\n═══════════════════════════════════════════════════");
console.log(`  Results: ${passed} passed, ${failed} failed`);
console.log("═══════════════════════════════════════════════════\n");

if (failed > 0) {
  process.exit(1);
}
