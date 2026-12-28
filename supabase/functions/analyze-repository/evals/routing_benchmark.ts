// ─── Routing Benchmark ──────────────────────────────────────────
// Deterministic, no AI calls. For every eval scenario that should FAIL,
// checks that the router sends the scenario's files to the checkpoint the
// dataset is about (recall). Also reports how many checkpoints run on
// average, the cost side of the trade.
//
//   deno run -A evals/routing_benchmark.ts          (summary)
//   deno run -A evals/routing_benchmark.ts --misses (also list misses)
//
// "repo" routes like a GitHub scan (path + code); "paste" routes like Paste
// Code (code only; code that matches no rule is sent to every check).

import { CheckpointRouter } from "../orchestrator/router/CheckpointRouter.ts";
import type { EvalDataset } from "./types.ts";
import { AuthenticationEvalDataset } from "./datasets/AuthenticationEvalDataset.ts";
import { AuthorizationEvalDataset } from "./datasets/AuthorizationEvalDataset.ts";
import { CryptographyEvalDataset } from "./datasets/CryptographyEvalDataset.ts";
import { DependencySupplyChainEvalDataset } from "./datasets/DependencySupplyChainEvalDataset.ts";
import { FilePathSecurityEvalDataset } from "./datasets/FilePathSecurityEvalDataset.ts";
import { InputValidationEvalDataset } from "./datasets/InputValidationEvalDataset.ts";
import { SecretsManagementEvalDataset } from "./datasets/SecretsManagementEvalDataset.ts";
import { SecurityConfigurationEvalDataset } from "./datasets/SecurityConfigurationEvalDataset.ts";
import { SessionJwtEvalDataset } from "./datasets/SessionJwtEvalDataset.ts";
import { XssEvalDataset } from "./datasets/XssEvalDataset.ts";

export const ROUTING_DATASETS: EvalDataset[] = [
  AuthenticationEvalDataset, AuthorizationEvalDataset, CryptographyEvalDataset,
  DependencySupplyChainEvalDataset, FilePathSecurityEvalDataset, InputValidationEvalDataset,
  SecretsManagementEvalDataset, SecurityConfigurationEvalDataset, SessionJwtEvalDataset, XssEvalDataset,
];

export interface RoutingScore {
  checkpointId: string;
  failScenarios: number;
  repoHits: number;
  repoFallbacks: number;
  pasteHits: number;
  avgRepoChecks: number;
  avgPasteChecks: number;
  misses: string[];
}

export async function scoreRouting(datasets: EvalDataset[] = ROUTING_DATASETS): Promise<RoutingScore[]> {
  const allIds = datasets.map((d) => d.checkpointId);
  const router = new CheckpointRouter(allIds);
  const scores: RoutingScore[] = [];
  for (const dataset of datasets) {
    const score: RoutingScore = {
      checkpointId: dataset.checkpointId, failScenarios: 0, repoHits: 0, repoFallbacks: 0,
      pasteHits: 0, avgRepoChecks: 0, avgPasteChecks: 0, misses: [],
    };
    let repoChecks = 0;
    let pasteChecks = 0;
    for (const scenario of dataset.scenarios) {
      const files = scenario.changedFiles.filter((f) => !f.deleted);
      const repo = await router.routeFiles(files.map((f) => ({ path: f.path, content: f.content })));
      // Pasted code is named after its language, as the app does (snippet.py, snippet.ts, ...)
      const paste = await router.routeFiles(files.map((f, i) => ({ path: `snippet-${i}${f.path.match(/\.[^./]+$/)?.[0] ?? ""}`, content: f.content })));
      repoChecks += repo.selectedCheckpointIds.length;
      pasteChecks += paste.selectedCheckpointIds.length;
      if (scenario.expectedVerdict !== "FAIL") continue;
      score.failScenarios++;
      if (repo.selectedCheckpointIds.includes(dataset.checkpointId)) {
        score.repoHits++;
        if (repo.isFallback) score.repoFallbacks++;
      } else score.misses.push(`repo:${scenario.id}`);
      if (paste.selectedCheckpointIds.includes(dataset.checkpointId)) score.pasteHits++;
      else score.misses.push(`paste:${scenario.id}`);
    }
    score.avgRepoChecks = repoChecks / dataset.scenarios.length;
    score.avgPasteChecks = pasteChecks / dataset.scenarios.length;
    scores.push(score);
  }
  return scores;
}

if (import.meta.main) {
  const showMisses = Deno.args.includes("--misses");
  const scores = await scoreRouting();
  let fail = 0, repo = 0, fallback = 0, paste = 0;
  for (const s of scores) {
    fail += s.failScenarios; repo += s.repoHits; fallback += s.repoFallbacks; paste += s.pasteHits;
    console.log(
      `${s.checkpointId.padEnd(16)} repo ${s.repoHits}/${s.failScenarios} (fallback ${s.repoFallbacks})  ` +
      `paste ${s.pasteHits}/${s.failScenarios}  avg checks repo ${s.avgRepoChecks.toFixed(1)} paste ${s.avgPasteChecks.toFixed(1)}`
    );
    if (showMisses && s.misses.length) console.log(`   missed: ${s.misses.join(" ")}`);
  }
  console.log(`TOTAL repo ${repo}/${fail} (fallback ${fallback})  paste ${paste}/${fail}`);
}
