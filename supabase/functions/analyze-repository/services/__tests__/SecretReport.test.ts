import { assert, assertEquals } from "https://deno.land/std@0.200.0/testing/asserts.ts";
import { PatternRegistry } from "../PatternRegistry.ts";
import { PlaceholderRegistry } from "../PlaceholderRegistry.ts";
import { SensitiveDataDetector } from "../SensitiveDataDetector.ts";
import { SensitiveDataSanitizer } from "../SensitiveDataSanitizer.ts";
import { ReviewOrchestrator } from "../../orchestrator/ReviewOrchestrator.ts";
import { FindingAggregator } from "../../orchestrator/aggregator/FindingAggregator.ts";
import { secretFindingText, withArticle } from "../SecretReportText.ts";
import { ContextPackage } from "../types.ts";

// Real-looking keys are built from parts so this file holds no key-shaped literal.
const OPENAI = "sk-" + "proj-" + "Qx7Lm2Vt9Rk4Wp8Zs3Hn6Jd1Fb5Gc0Ay-Ue_Ti7Or2Ep9Iw4Mq8Nv3Kx6Lz1Cy5Bh0Dj";
const STRIPE = "sk_" + "live_" + "Q7hT2mXp9LkR4vB8nW3cJ6dZ";
const GITHUB = "ghp" + "_" + "Rk3Vq8XwT1mZp6LsN9bH2cY4dF7gJ0aQe5Ui";
const DB = "postgres://app:" + "Vt8kQ2xPz7mR" + "@db.qwhkzpbrtlmvxnyd.supabase.co:5432/postgres";

function context(files: { path: string; content: string }[]): ContextPackage {
  return {
    repository: "owner/repo",
    prNumber: 1,
    commitSha: "abc1234",
    changedFiles: files.map((f) => ({ ...f, deleted: false })),
    fullRepositoryFiles: [],
    dependencies: [],
    missingDependencies: [],
    metadata: { totalFiles: files.length, totalChars: 0, truncated: false, secretsOnly: true },
  };
}

async function report(files: { path: string; content: string }[]) {
  const detection = new SensitiveDataDetector(new PatternRegistry()).detect(context(files));
  const sanitized = new SensitiveDataSanitizer(new PlaceholderRegistry()).sanitize(detection);
  const result: any = await new ReviewOrchestrator({ provider: {} as any, models: { standard: "m", major: "m" } })
    .review(sanitized, { deterministicOnly: true });
  return [...result.report.findings.critical, ...result.report.findings.warning, ...result.report.findings.info];
}

Deno.test("Secret report - each secret is its own finding, saying which and whose, never the value", async () => {
  const findings = await report([
    { path: ".env", content: `OPENAI_API_KEY=${OPENAI}\nSTRIPE_SECRET_KEY=${STRIPE}\nGITHUB_TOKEN=${GITHUB}` },
    { path: "src/db.ts", content: `export const url = "${DB}";` },
  ]);
  assertEquals(findings.length, 4, "three secrets on neighbouring lines stay three findings");
  const byName = new Map(findings.map((f: any) => [f.secret?.name, f]));
  for (const name of ["OpenAI API key", "Stripe live secret key", "GitHub personal access token", "PostgreSQL database password"]) {
    assert(byName.has(name), `finding for ${name}`);
  }
  const openai: any = byName.get("OpenAI API key");
  assertEquals(openai.secret.owner, "OpenAI");
  assertEquals(openai.secret.variable, "OPENAI_API_KEY");
  assertEquals(openai.secret.ending, OPENAI.slice(-4));
  assert(openai.description.startsWith("An OpenAI API key (ends in …" + OPENAI.slice(-4) + ") is saved in .env on line 1, in OPENAI_API_KEY"));
  assertEquals(openai.codeExcerpt, "1| OPENAI_API_KEY=<REDACTED_API_KEY>");
  const db: any = byName.get("PostgreSQL database password");
  assertEquals(db.secret.owner, "Supabase");
  assert(db.description.includes("your Supabase database"));
  const text = JSON.stringify(findings);
  for (const value of [OPENAI, STRIPE, GITHUB, "Vt8kQ2xPz7mR"]) assert(!text.includes(value), "no secret value in the report");
});

Deno.test("Secret report - the AI's finding on the same line merges into the detector's, which names it", () => {
  const secret = { name: "OpenAI API key", owner: "OpenAI", rotate: "service" as const };
  const location = { file: "src/ai.ts", line: 3 };
  const detector = {
    findingId: "d1", criterionId: "SECRET-C1", vulnerabilityClass: "SECRET_EXPOSURE" as any, cwes: ["CWE-798"],
    primaryLocation: location, title: "t", severity: "critical" as const, description: "An OpenAI API key is written in src/ai.ts.",
    suggestion: "s", secret, evidence: [{ file: "src/ai.ts", line: 3, snippet: 'apiKey: "<REDACTED_API_KEY>"', explanation: "e" }],
  };
  const ai = {
    ...detector, findingId: "a1", secret: undefined, description: "Hardcoded API key passed to the OpenAI client.",
    evidence: [{ file: "src/ai.ts", line: 3, snippet: 'apiKey: "<REDACTED_API_KEY>"', explanation: "e" }],
  };
  const result = (id: string, findings: any[], confidence: number) => ({
    checkpointId: id, checkpointName: id, verdict: "FAIL" as const, applicability: "APPLICABLE" as const,
    confidence, summary: "", findings, status: "completed" as const,
    execution: { executionTimeMs: 0, llmDurationMs: 0, model: "m", timestamp: "" },
  });
  const merged = new FindingAggregator().aggregate([result("SEC-SECRET-001", [ai], 1), result("SEC-SECRET-001", [detector], 1)]);
  assertEquals(merged.length, 1);
  assertEquals(merged[0].secret?.name, "OpenAI API key");
  assertEquals(merged[0].description, detector.description);
});

Deno.test("Secret report - plain words: articles, .env wording, fix text for the coding tool", () => {
  assertEquals(withArticle("OpenAI API key"), "an OpenAI API key");
  assertEquals(withArticle("RSA private key"), "an RSA private key");
  assertEquals(withArticle("SSH private key"), "an SSH private key");
  assertEquals(withArticle("PGP private key"), "a PGP private key");
  assertEquals(withArticle("Stripe live secret key"), "a Stripe live secret key");
  assertEquals(withArticle("npm token"), "an npm token");
  assertEquals(withArticle("JWT signing secret"), "a JWT signing secret");
  assertEquals(withArticle("MongoDB database password"), "a MongoDB database password");
  const env = secretFindingText({ name: "NextAuth (Auth.js) secret", variable: "NEXTAUTH_SECRET", rotate: "own" }, "app/.env.local", 4, true);
  assertEquals(env.title, "NextAuth (Auth.js) secret found in .env.local");
  assert(env.description.startsWith("A NextAuth (Auth.js) secret is saved in app/.env.local on line 4, in NEXTAUTH_SECRET, a settings file committed to the repository."));
  assert(env.description.includes("sign in as any user"));
  assertEquals(env.suggestion, "Delete .env.local from the repository and add it to .gitignore, so the file is no longer committed.");
  const code = secretFindingText({ name: "password", rotate: "password" }, "src/config.ts", 2, false);
  assertEquals(code.title, "Password found in src/config.ts");
  assert(code.suggestion.startsWith("Move the password out of the code"));
});
