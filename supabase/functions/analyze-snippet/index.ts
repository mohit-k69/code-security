import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.111.0";
import { PatternRegistry } from "../analyze-repository/services/PatternRegistry.ts";
import { SensitiveDataDetector } from "../analyze-repository/services/SensitiveDataDetector.ts";
import { PlaceholderRegistry } from "../analyze-repository/services/PlaceholderRegistry.ts";
import { SensitiveDataSanitizer } from "../analyze-repository/services/SensitiveDataSanitizer.ts";
import { OpenRouterProvider } from "../analyze-repository/orchestrator/providers/OpenRouterProvider.ts";
import { ReviewOrchestrator, type ReviewExecutionResult } from "../analyze-repository/orchestrator/ReviewOrchestrator.ts";
import { reserveScan, finalizeScan, releaseScan, startHeartbeat, countFindings } from "../analyze-repository/services/ScanQuota.ts";
import { checkAccountLimit, EDGE_LIMITS, networkKey, tooManyRequestsBody } from "../analyze-repository/services/RequestLimits.ts";
import { ContextPackage, ContextFile } from "../analyze-repository/services/types.ts";
import { isConfigFile, isEnvFile, isSupportedCode, UnreadCodeCounter, withinConfigSizeLimit } from "../analyze-repository/services/ReviewFiles.ts";
import { ReportGenerator } from "../analyze-repository/orchestrator/report/ReportGenerator.ts";
import type { ScanScope } from "../analyze-repository/orchestrator/report/types.ts";
import { getEnabledCheckpoints } from "../analyze-repository/orchestrator/registry/CheckpointRegistry.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    status,
  });
}

/**
 * Pasted and uploaded files follow the repository scans' rules: code and config files
 * go to the checks, .env-style files only to the secret detector, and code in a
 * language the checks can't read yet is counted so the report can say so.
 */
function sortFiles(files: { name: string; content: string }[]) {
  const forChecks: ContextFile[] = [];
  const envFiles: ContextFile[] = [];
  const unread = new UnreadCodeCounter();
  for (const file of files) {
    const name = typeof file.name === 'string' && file.name ? file.name : 'snippet.js';
    const content = typeof file.content === 'string' ? file.content : '';
    if (isEnvFile(name)) {
      envFiles.push({ path: name, content, deleted: false });
    } else if (isSupportedCode(name) || (isConfigFile(name) && withinConfigSizeLimit(name, content))) {
      forChecks.push({ path: name, content, deleted: false });
    } else {
      unread.note(name);
    }
  }
  const unreadFiles = unread.summary();
  const scope: ScanScope = unreadFiles ? { unreadFiles } : {};
  return { forChecks, envFiles, scope };
}

export async function handleRequest(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return jsonResponse({ error: 'No authorization header' }, 401);
    }

    // Unit tests run without a database: no sign-in check, no daily limit, no history.
    // A deployed function always has SUPABASE_URL, so test mode can never switch on there.
    const isTest = (Deno.env.get('NODE_ENV') === 'test' || Deno.env.get('DENO_ENV') === 'test')
      && !Deno.env.get('SUPABASE_URL');

    let owner = 'local_user';
    let userId: string | null = null;
    let admin: SupabaseClient | null = null;

    if (!isTest) {
      const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
      const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
      const supabase = createClient(supabaseUrl, supabaseAnonKey, {
        global: { headers: { Authorization: authHeader } }
      });

      const { data: { user }, error: userError } = await supabase.auth.getUser();
      if (userError || !user) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }
      owner = user.email ? user.email.split('@')[0] : 'local_user';
      userId = user.id;
      admin = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '');

      // Request floods: each account gets a short burst, then a steady pace.
      const limit = await checkAccountLimit(admin, EDGE_LIMITS.scanCallsPerAccount, user.id);
      if (!limit.allowed) {
        return jsonResponse(tooManyRequestsBody(limit), 429);
      }
    }

    const body = await req.json();
    // A malformed entry (null, a string) is skipped instead of failing the whole scan.
    const files: { name: string; content: string }[] = Array.isArray(body?.files)
      ? body.files.filter((f: unknown) => f !== null && typeof f === 'object')
      : [];
    const reviewType: 'paste' | 'upload' = body?.reviewType === 'upload' ? 'upload' : 'paste';
    const displayName = typeof body?.name === 'string' && body.name.trim()
      ? body.name.trim().slice(0, 120)
      : (reviewType === 'upload' ? 'Uploaded Files' : 'Pasted Code');

    const { forChecks: changedFiles, envFiles, scope } = sortFiles(files);
    const totalChars = changedFiles.reduce((sum, f) => sum + (f.content?.length ?? 0), 0);
    const repo = 'paste_snippet';

    // Nothing the checks or the secret detector can read: no AI runs. It is "nothing to
    // check" when there was no code, and "can't fully check" when the code was in a
    // language the checks can't read yet. Saved to history without counting toward the limit.
    if (changedFiles.length === 0 && envFiles.length === 0) {
      const emptyReport = {
        ...new ReportGenerator().generate(
          [],
          [],
          getEnabledCheckpoints().length,
          { owner, name: repo, prNumber: 0, commitSha: 'local' },
          scope.unreadFiles ? scope : { nothingToCheck: 'no_code' },
        ),
        reviewType,
      };
      let reviewId: string | null = null;
      if (admin && userId) {
        const { data: saved, error: saveError } = await admin
          .from('reviews')
          .insert({ user_id: userId, name: displayName, review_type: reviewType, verdict: emptyReport.verdict, total_findings: 0, report: emptyReport })
          .select('id')
          .single();
        if (saveError) console.error('Failed to save empty review:', saveError);
        reviewId = saved?.id ?? null;
      }
      return jsonResponse({ report: emptyReport, reviewId });
    }

    const contextPackage: ContextPackage = {
      repository: `${owner}/${repo}`,
      prNumber: 0,
      commitSha: 'local',
      // Routed and judged like a connected repository; only the AI's one-line description differs.
      source: reviewType,
      changedFiles,
      // .env-style files: the secret detector reads them, the checks never do
      fullRepositoryFiles: envFiles,
      dependencies: [],
      missingDependencies: [],
      metadata: {
        totalFiles: changedFiles.length,
        totalChars,
        truncated: false,
        scope,
      }
    };

    const patternRegistry = new PatternRegistry();
    const detector = new SensitiveDataDetector(patternRegistry);
    const detectionResult = detector.detect(contextPackage);

    const placeholderRegistry = new PlaceholderRegistry();
    const sanitizer = new SensitiveDataSanitizer(placeholderRegistry);
    const sanitizedPackage = sanitizer.sanitize(detectionResult);

    const apiKey = Deno.env.get('OPENROUTER_API_KEY');
    if (!apiKey) {
      return jsonResponse({ error: 'Missing OPENROUTER_API_KEY' }, 500);
    }
    const llmModel = Deno.env.get('LLM_MODEL');
    const standardModel = Deno.env.get('STANDARD_MODEL') || llmModel;
    const majorModel = Deno.env.get('MAJOR_MODEL') || standardModel;
    
    if (!standardModel || !majorModel) {
      return jsonResponse({ error: 'Missing LLM_MODEL or STANDARD_MODEL configuration' }, 500);
    }
    
    // OpenRouterProvider can take no argument if a specific model is always passed per execution,
    // but we can pass standardModel as the default fallback for the provider itself.
    const llmProvider = new OpenRouterProvider(standardModel);
    
    const orchestrator = new ReviewOrchestrator({ 
      provider: llmProvider,
      models: {
        standard: standardModel,
        major: majorModel
      }
    });

    // Reserve a scan against the daily limit before any AI call. When too many scans are
    // running, this answers with a place in the waiting line instead (nothing is charged).
    const scanInput = userId ? { userId, name: displayName, reviewType } : null;
    let reservationId: string | null = null;
    if (admin && userId) {
      const reservation = await reserveScan(admin, scanInput!, { network: await networkKey(req) });
      if (!reservation.ok) {
        return jsonResponse(reservation.body, reservation.status);
      }
      reservationId = reservation.reservationId;
    }

    let executionResult: ReviewExecutionResult;
    const stopHeartbeat = admin && userId && reservationId
      ? startHeartbeat(admin, reservationId, userId)
      : () => {};
    try {
      // Only .env-style files: the secret detector alone, no AI check.
      const secretsOnly = changedFiles.length === 0;
      executionResult = await orchestrator.review(sanitizedPackage, {
        deterministicOnly: secretsOnly,
        scope: secretsOnly && !scope.unreadFiles ? { ...scope, nothingToCheck: 'env_no_secrets' } : scope,
      });
    } catch (reviewError) {
      // A failed scan does not count toward the daily limit.
      if (admin && userId && reservationId) await releaseScan(admin, reservationId, userId);
      throw reviewError;
    } finally {
      stopHeartbeat();
    }

    // The verdict comes from the shared rule in ReportGenerator, the same for every kind of scan.
    const report: any = { ...executionResult.report, reviewType };

    let reviewId: string | null = null;
    if (admin && scanInput && reservationId) {
      reviewId = await finalizeScan(admin, reservationId, scanInput, report?.verdict || 'NOT_VERIFIED', countFindings(report), report);
    }

    return jsonResponse({ ...executionResult, report, reviewId } as unknown as Record<string, unknown>);

  } catch (error: any) {
    console.error("Analysis failed:", error);
    return jsonResponse({ error: error.message || 'Internal Server Error' }, 500);
  }
}

// Only serve if not running in tests
if (import.meta.main) {
  Deno.serve(handleRequest);
}
