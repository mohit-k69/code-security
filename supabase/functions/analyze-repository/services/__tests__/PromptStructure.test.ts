// Locks in the prompt layout: shared rules live once in the framework, each check
// adds only its criteria, rules and hand-offs, and the scan type is always stated.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { CheckpointRunner, describeScan, scanKind } from "../CheckpointRunner.ts";
import type { ILLMProvider } from "../../orchestrator/providers/ILLMProvider.ts";
import type { SanitizedContextPackage } from "../types.ts";
import { SECURITY_REVIEW_FRAMEWORK } from "../../prompts/SecurityReviewFramework.ts";
import { CHECKPOINT_REGISTRY } from "../../orchestrator/registry/CheckpointRegistry.ts";

const SPECS = CHECKPOINT_REGISTRY.map((c) => c.spec);
const IDS = new Set(SPECS.map((s) => s.id));

function pkg(repository: string, prNumber: number): SanitizedContextPackage {
  return {
    repository, prNumber, commitSha: "abc123",
    changedFiles: [{ path: "src/a.ts", content: "const a = 1;", deleted: false }],
    fullRepositoryFiles: [], dependencies: [],
    metadata: { totalSecretsReplaced: 0, replacementTypes: {}, ignoredReplacements: 0, processingTimeMs: 0 },
  };
}

class CapturingProvider implements ILLMProvider {
  name = "capture";
  system = "";
  user = "";
  constructor(private reply: string) {}
  async generateContent(systemPrompt: string, userPrompt: string): Promise<any> {
    this.system = systemPrompt;
    this.user = userPrompt;
    return { text: this.reply };
  }
}

const PASS_REPLY = JSON.stringify({ verdict: "PASS", applicability: "APPLICABLE", confidence: 0.9, summary: "ok", findings: [] });

Deno.test("prompts - the framework holds the verdict table, finding fields and shared rules once", () => {
  for (const needle of ["| Situation | verdict | applicability |", "**criterionId**", "**suggestion**", "Visible controls count", "Unseen implementations", "Never reveal secret values", "Not in scope"]) {
    assert(SECURITY_REVIEW_FRAMEWORK.includes(needle), `framework is missing: ${needle}`);
  }
  assert(!SECURITY_REVIEW_FRAMEWORK.includes("Pull Request for security"), "the framework must not assume every scan is a PR");
});

Deno.test("prompts - check prompts carry no patches, shared boilerplate or wrong field names", () => {
  for (const spec of SPECS) {
    const text = spec.promptInstruction + spec.criteria.map((c) => c.description).join("\n");
    assert(spec.promptInstruction.startsWith("### Rules"), `${spec.id}: instructions start with its rules`);
    for (const banned of ["CRITICAL", "**risk**", "**remediation**", "Finding Requirements", "Focus your analysis on the changed files", "### C1: JWT"]) {
      assert(!text.includes(banned), `${spec.id} still contains "${banned}"`);
    }
    // Severities the schema accepts: critical, warning, info
    assert(!/\*\*(high|moderate|medium|low)\*\*|\b(high|moderate) severity\b/i.test(spec.promptInstruction), `${spec.id}: uses a severity the schema rejects`);
  }
});

Deno.test("prompts - every hand-off names a check that exists", () => {
  for (const spec of SPECS) {
    const scope = spec.promptInstruction.split("### Not in scope")[1]?.split("###")[0] ?? "";
    for (const owner of scope.match(/SEC-[A-Z]+-\d{3}/g) ?? []) {
      assert(IDS.has(owner), `${spec.id} hands a topic to unknown check ${owner}`);
      assert(owner !== spec.id, `${spec.id} hands a topic to itself`);
    }
  }
});

Deno.test("prompts - the scan type is stated for PRs, whole-project scans, pasted code and uploads", () => {
  assertEquals(scanKind(pkg("o/r", 12)), "pr");
  assertEquals(scanKind(pkg("o/r", 0)), "project");
  assertEquals(scanKind(pkg("user/paste_snippet", 0)), "paste");
  assertEquals(scanKind({ ...pkg("user/paste_snippet", 0), source: "paste" }), "paste");
  assertEquals(scanKind({ ...pkg("user/paste_snippet", 0), source: "upload" }), "upload");
  assert(describeScan(pkg("o/r", 12)).includes("Pull request #12 in o/r"));
  const project = describeScan(pkg("o/r", 0));
  assert(project.includes("Whole project") && !project.includes("#0"), "project scans are not 'Pull Request #0'");
  assert(describeScan(pkg("user/paste_snippet", 0)).includes("pasted into the app"));
  assert(describeScan({ ...pkg("user/paste_snippet", 0), source: "upload" }).includes("uploaded from their project"));
});

Deno.test("prompts - pasted and uploaded code are judged by the same rules as synced code", () => {
  // The Scan section only says what the code is: no extra rules for one kind of scan.
  for (const p of [pkg("o/r", 12), pkg("o/r", 0), { ...pkg("u/paste_snippet", 0), source: "paste" as const }, { ...pkg("u/paste_snippet", 0), source: "upload" as const }]) {
    const section = describeScan(p);
    assert(!/^- /m.test(section), `no bullet rules in the ${scanKind(p)} description`);
    assert(!/NOT_VERIFIED|PASS|FAIL|authorization/i.test(section), `no verdict rules in the ${scanKind(p)} description`);
  }
  assert(!SECURITY_REVIEW_FRAMEWORK.includes("pasted snippet: PASS"), "no paste-only verdict in the framework");
});

Deno.test("prompts - the runner sends the framework as system prompt and states each rule once", async () => {
  for (const [p, heading] of [[pkg("o/r", 5), "### Changed Files"], [pkg("o/r", 0), "### Files Under Review"], [pkg("user/paste_snippet", 0), "### Files Under Review"], [{ ...pkg("user/paste_snippet", 0), source: "upload" as const }, "### Files Under Review"]] as const) {
    const provider = new CapturingProvider(PASS_REPLY);
    const result = await new CheckpointRunner(provider).run(p, SECURITY_REVIEW_FRAMEWORK, SPECS[0]);
    assertEquals(result.status, "completed");
    assertEquals(provider.system, SECURITY_REVIEW_FRAMEWORK);
    assert(provider.user.includes(heading));
    assert(provider.user.includes("### Check-Specific Rules"));
    assert(!provider.user.includes("Pull Request #0"));
    // Verdict rules live in the framework only
    assert(!provider.user.includes("| Situation | verdict | applicability |"));
    assert(!provider.user.includes("Paste Code Specific Verdict Rules"));
  }
});

Deno.test("prompts - an answer wrapped in a ```json fence is still read", async () => {
  for (const reply of ["```json\n" + PASS_REPLY + "\n```", "  ```\n" + PASS_REPLY + "\n```  ", PASS_REPLY]) {
    const result = await new CheckpointRunner(new CapturingProvider(reply)).run(pkg("o/r", 1), SECURITY_REVIEW_FRAMEWORK, SPECS[0]);
    assertEquals(result.status, "completed", `could not read: ${JSON.stringify(reply.slice(0, 12))}`);
    assertEquals(result.verdict, "PASS");
  }
});
