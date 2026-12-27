import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.111.0";
import { ProviderService } from "../services/ProviderService.ts";
import { GithubService } from "../services/GithubService.ts";
import { DependencyResolver } from "../services/DependencyResolver.ts";
import { ContextManager } from "../services/ContextManager.ts";
import { PatternRegistry } from "../services/PatternRegistry.ts";
import { SensitiveDataDetector } from "../services/SensitiveDataDetector.ts";
import { PlaceholderRegistry } from "../services/PlaceholderRegistry.ts";
import { SensitiveDataSanitizer } from "../services/SensitiveDataSanitizer.ts";
import { SanitizationValidator } from "../services/SanitizationValidator.ts";
import { OpenRouterProvider } from "./providers/OpenRouterProvider.ts";
import { ReviewOrchestrator, ReviewExecutionResult } from "./ReviewOrchestrator.ts";
import { ReportGenerator } from "./report/ReportGenerator.ts";
import type { ScanScope, SecurityReport } from "./report/types.ts";
import { getEnabledCheckpoints } from "./registry/CheckpointRegistry.ts";

export interface PipelineConfig {
  owner: string;
  repo: string;
  supabaseAdmin: SupabaseClient;
  githubToken?: string;
  providerService?: ProviderService;
  prNumber: number;
  commitSha: string;
  /** "project": review the code on the default branch instead of one PR's changes. */
  scope?: 'pr' | 'project';
  /**
   * "Scan Pending" on a whole-project scan: the report of the parts already done at
   * this commit. Its files are skipped, and the new report covers every part.
   */
  earlierReport?: SecurityReport;
  openRouterKey: string;
  standardModel: string;
  majorModel: string;
}

export type PipelineResult = 
  | { type: 'success'; data: ReviewExecutionResult }
  | { type: 'empty'; data: any; message?: string }
  | { type: 'error'; message: string; status: number };

export class PipelineRunner {
  public async run(config: PipelineConfig): Promise<PipelineResult> {
    const { owner, repo, supabaseAdmin, standardModel, majorModel } = config;

    // 1. Instantiate Provider Service
    const providerService = config.providerService || new GithubService(config.githubToken || '');

    // 2. Select PR (Done externally now)
    const selectionResult = { prNumber: config.prNumber, commitSha: config.commitSha };

    // 3. Build Context
    const resolver = new DependencyResolver();
    const contextManager = new ContextManager(providerService, resolver);
    
    const earlier = config.scope === 'project' ? config.earlierReport?.projectScan : undefined;
    const contextPackage = config.scope === 'project'
      ? await contextManager.buildProjectContext(owner, repo, selectionResult.commitSha!, earlier)
      : await contextManager.buildContext(
          owner, 
          repo, 
          selectionResult.prNumber!, 
          selectionResult.commitSha!
        );

    if ('stage' in contextPackage) {
      // A next part that finds no file left to check: the earlier report stays the latest.
      if (earlier && contextPackage.message.includes('No supported source files')) {
        return { type: 'error', message: 'There are no files left that this scan can check.', status: 409 };
      }
      if (
        contextPackage.message.includes('No supported source files') ||
        contextPackage.message.includes('No changed files')
      ) {
        return { type: 'empty', data: emptyReport(owner, repo, selectionResult.prNumber!, selectionResult.commitSha!, contextPackage.scope), message: contextPackage.message };
      }
      return { type: 'error', message: contextPackage.message, status: 400 };
    }

    // 4. Detect Sensitive Data
    const patternRegistry = new PatternRegistry();
    const detector = new SensitiveDataDetector(patternRegistry);
    const detectionResult = detector.detect(contextPackage);

    // 5. Sanitize Data
    const placeholderRegistry = new PlaceholderRegistry();
    const sanitizer = new SensitiveDataSanitizer(placeholderRegistry);
    const sanitizedPackage = sanitizer.sanitize(detectionResult);

    // 6. Validate Sanitization
    const validator = new SanitizationValidator(detector);
    try {
      validator.validate(contextPackage, sanitizedPackage);
    } catch (valErr: any) {
      console.error('Validation failed:', valErr.message);
      return { type: 'error', message: 'Internal error: Context sanitization validation failed.', status: 500 };
    }

    // 7. Orchestrate Review
    const provider = new OpenRouterProvider(standardModel);
    const orchestrator = new ReviewOrchestrator({ 
      provider,
      models: {
        standard: standardModel,
        major: majorModel
      }
    });

    // A PR that changed only .env files: the secret detector decides, no AI check runs
    const secretsOnly = contextPackage.metadata.secretsOnly === true;
    const executionResult = await orchestrator.review(sanitizedPackage, {
      deterministicOnly: secretsOnly,
      scope: contextPackage.metadata.scope,
      ...(earlier ? { earlierReport: config.earlierReport } : {}),
    });

    // .env changes with no secret in them: no AI ran, so it is saved as a scan with no code.
    if (secretsOnly && executionResult.report.totalFindings === 0) {
      return {
        type: 'empty',
        data: executionResult.report,
        message: 'Only .env files changed, and no secret was found in them.',
      };
    }

    return { type: 'success', data: executionResult };
  }
}

/**
 * The report for a scan whose files hold nothing the checks can read. No check
 * ran: "nothing to check" when there was no code, NOT_VERIFIED when there was
 * code in a language the checks can't read yet.
 */
function emptyReport(owner: string, repo: string, prNumber: number, commitSha: string, scope?: ScanScope) {
  return new ReportGenerator().generate(
    [],
    [],
    getEnabledCheckpoints().length,
    { owner, name: repo, prNumber, commitSha },
    scope ?? { nothingToCheck: 'no_code' },
  );
}
