import { assertEquals } from "https://deno.land/std@0.220.0/assert/mod.ts";
import { CheckpointRunner } from "../CheckpointRunner.ts";
import { ProviderError } from "../../orchestrator/providers/ProviderError.ts";

const spec: any = { id: "SEC-AUTH-001", name: "Authentication", version: "1", category: "security", description: "d", criteria: [{ id: "C1", name: "n", description: "d" }], promptInstruction: "" };
const pkg: any = { repository: "u/paste_snippet", prNumber: 0, commitSha: "local", changedFiles: [{ path: "a.js", content: "const a = 1;", deleted: false }], dependencies: [], metadata: {} };
const passReply = JSON.stringify({ verdict: "PASS", applicability: "APPLICABLE", confidence: 0.9, summary: "ok", findings: [] });

function runnerWith(replies: Array<() => Promise<{ text: string }>>) {
  let calls = 0;
  const provider: any = { name: "fake", generateContent: () => replies[Math.min(calls++, replies.length - 1)]() };
  const runner = new CheckpointRunner(provider);
  runner.retryDelayMs = 0;
  return { runner, calls: () => calls };
}

Deno.test("A check that hits a rate limit is tried once more and completes", async () => {
  const { runner, calls } = runnerWith([
    () => Promise.reject(new ProviderError("RATE_LIMIT", "fake", "busy", 429)),
    () => Promise.resolve({ text: passReply }),
  ]);
  const result = await runner.run(pkg, "fw", spec);
  assertEquals(calls(), 2);
  assertEquals(result.status, "completed");
});

Deno.test("A malformed answer is tried once more", async () => {
  const { runner, calls } = runnerWith([
    () => Promise.resolve({ text: "not json" }),
    () => Promise.resolve({ text: passReply }),
  ]);
  assertEquals((await runner.run(pkg, "fw", spec)).status, "completed");
  assertEquals(calls(), 2);
});

Deno.test("A check that fails twice is reported as an error, not retried again", async () => {
  const { runner, calls } = runnerWith([() => Promise.reject(new ProviderError("UNAVAILABLE", "fake", "down", 503))]);
  const result = await runner.run(pkg, "fw", spec);
  assertEquals(calls(), 2);
  assertEquals(result.status, "error");
  assertEquals(result.verdict, "NOT_VERIFIED");
});

Deno.test("A bad key or a timeout is not retried", async () => {
  for (const type of ["AUTH_FAILURE", "TIMEOUT"] as const) {
    const { runner, calls } = runnerWith([() => Promise.reject(new ProviderError(type, "fake", "x"))]);
    assertEquals((await runner.run(pkg, "fw", spec)).status, "error");
    assertEquals(calls(), 1, type);
  }
});
