// ─── AI Eval Runner Script ─────────────────────────────────────────
// Runs the eval datasets against the real model and prints a score per check,
// so a prompt change can be compared with the version before it.
//
// Uses the same provider and model as production (OpenRouter + STANDARD_MODEL)
// unless told otherwise. Every scenario is one AI call, so a full run costs
// about 275 calls.
//
//   OPENROUTER_API_KEY=... EVAL_MODEL=<model> \
//     deno run -A evals/run_eval.ts [--only SEC-AUTH-001,SEC-XSS-001] [--out report.json] [--concurrency 4]
//
// Model: EVAL_MODEL, else STANDARD_MODEL, else LLM_MODEL (the production names).
// Provider: EVAL_PROVIDER=gemini uses GeminiProvider with GEMINI_API_KEY instead.
//
// To compare with an earlier prompt version, check that version out in a git
// worktree, copy this file and EvalRunner.ts into it, and run both with the
// same model.

import { EvalRunner } from "./EvalRunner.ts";
import type { EvalReport } from "./types.ts";
import { SECURITY_REVIEW_FRAMEWORK, FRAMEWORK_VERSION } from "../prompts/SecurityReviewFramework.ts";
import { CHECKPOINT_REGISTRY } from "../orchestrator/registry/CheckpointRegistry.ts";
import { OpenRouterProvider } from "../orchestrator/providers/OpenRouterProvider.ts";
import { GeminiProvider } from "../orchestrator/providers/GeminiProvider.ts";
import { ROUTING_DATASETS } from "./routing_benchmark.ts";

function flag(name: string): string | undefined {
  const i = Deno.args.indexOf(`--${name}`);
  return i >= 0 ? Deno.args[i + 1] : undefined;
}

async function main() {
  const providerName = (Deno.env.get("EVAL_PROVIDER") || "openrouter").toLowerCase();
  const model = Deno.env.get("EVAL_MODEL") || Deno.env.get("STANDARD_MODEL") || Deno.env.get("LLM_MODEL")
    || (providerName === "gemini" ? "gemini-2.0-flash" : undefined);
  if (!model) {
    console.error("❌ Set EVAL_MODEL (or STANDARD_MODEL) to the model production uses.");
    Deno.exit(1);
  }
  const keyName = providerName === "gemini" ? "GEMINI_API_KEY" : "OPENROUTER_API_KEY";
  if (!Deno.env.get(keyName)) {
    console.error(`❌ ${keyName} is not set. Cannot run evaluation.`);
    Deno.exit(1);
  }

  const only = flag("only")?.split(",").map((s) => s.trim()).filter(Boolean);
  const out = flag("out");
  const concurrency = Number(flag("concurrency") ?? 4);

  const specs = new Map(CHECKPOINT_REGISTRY.map((c) => [c.spec.id, c.spec]));
  const datasets = ROUTING_DATASETS.filter((d) => !only || only.includes(d.checkpointId));
  if (datasets.length === 0) {
    console.error(`❌ No dataset matches --only ${only?.join(",")}`);
    Deno.exit(1);
  }

  console.log(`🔧 Provider: ${providerName}  Model: ${model}  Framework: v${FRAMEWORK_VERSION}  Concurrency: ${concurrency}`);
  console.log(`📊 Datasets: ${datasets.map((d) => `${d.checkpointId} (${d.scenarios.length})`).join(", ")}\n`);

  const provider = providerName === "gemini" ? new GeminiProvider(model) : new OpenRouterProvider(model);
  const runner = new EvalRunner(provider);
  const reports: EvalReport[] = [];
  for (const dataset of datasets) {
    const spec = specs.get(dataset.checkpointId);
    if (!spec) {
      console.error(`⚠️  No check registered for ${dataset.checkpointId}; skipped.`);
      continue;
    }
    const report = await runner.runEvaluation(dataset, SECURITY_REVIEW_FRAMEWORK, spec, { concurrency, model });
    (report as any).specVersion = spec.version;
    reports.push(report);
  }

  console.log("\n─── Scenario misses ────────────────────────────────\n");
  for (const r of reports) {
    for (const s of r.scenarioResults.filter((x) => !x.success)) {
      console.log(`  ${s.scenarioId.padEnd(16)} verdict ${s.actualVerdict} (expected ${s.expectedVerdict})  FP ${s.falsePositives}  FN ${s.falseNegatives}${s.error ? `  ERROR: ${s.error.slice(0, 120)}` : ""}`);
    }
  }

  // Report wording: not part of "passed", so scores stay comparable with earlier runs.
  const textLines = reports.flatMap((r) => r.scenarioResults.flatMap((s) => (s.textIssues ?? []).map((t) => `  ${s.scenarioId.padEnd(16)} ${t}`)));
  if (textLines.length > 0) {
    console.log("\n─── Report wording issues ──────────────────────────\n");
    textLines.forEach((l) => console.log(l));
  }

  console.log("\n─── Score per check ────────────────────────────────\n");
  console.log("  check            spec  scenarios  passed  verdict%  FP  FN  errors  text");
  let total = 0, passed = 0, verdicts = 0, fp = 0, fn = 0, errors = 0, text = 0;
  for (const r of reports) {
    const m = r.metrics;
    const errs = r.scenarioResults.filter((s) => s.error).length;
    total += m.totalScenarios; passed += m.passedScenarios; fp += m.totalFalsePositives; fn += m.totalFalseNegatives; errors += errs;
    text += m.totalTextIssues ?? 0;
    verdicts += r.scenarioResults.filter((s) => s.verdictMatch).length;
    console.log(`  ${r.datasetId.padEnd(16)} ${String((r as any).specVersion).padEnd(5)} ${String(m.totalScenarios).padStart(9)}  ${String(m.passedScenarios).padStart(6)}  ${m.verdictAccuracy.toFixed(0).padStart(7)}%  ${String(m.totalFalsePositives).padStart(2)}  ${String(m.totalFalseNegatives).padStart(2)}  ${String(errs).padStart(6)}  ${String(m.totalTextIssues ?? 0).padStart(4)}`);
  }
  console.log(`  ${"TOTAL".padEnd(22)} ${String(total).padStart(9)}  ${String(passed).padStart(6)}  ${(total ? (verdicts / total) * 100 : 0).toFixed(0).padStart(7)}%  ${String(fp).padStart(2)}  ${String(fn).padStart(2)}  ${String(errors).padStart(6)}  ${String(text).padStart(4)}`);

  if (out) {
    await Deno.writeTextFile(out, JSON.stringify({ model, provider: providerName, framework: FRAMEWORK_VERSION, reports }, null, 2));
    console.log(`\n📝 Full report: ${out}`);
  }
}

main();
