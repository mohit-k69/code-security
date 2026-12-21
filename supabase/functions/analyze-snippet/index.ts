import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.111.0";
import { PatternRegistry } from "../analyze-repository/services/PatternRegistry.ts";
import { SensitiveDataDetector } from "../analyze-repository/services/SensitiveDataDetector.ts";
import { PlaceholderRegistry } from "../analyze-repository/services/PlaceholderRegistry.ts";
import { SensitiveDataSanitizer } from "../analyze-repository/services/SensitiveDataSanitizer.ts";
import { OpenRouterProvider } from "../analyze-repository/orchestrator/providers/OpenRouterProvider.ts";
import { ReviewOrchestrator, type ReviewExecutionResult } from "../analyze-repository/orchestrator/ReviewOrchestrator.ts";
import { reserveScan, finalizeScan, releaseScan, startHeartbeat, countFindings } from "../analyze-repository/services/ScanQuota.ts";
import { ContextPackage, ContextFile } from "../analyze-repository/services/types.ts";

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

const EXCLUDED_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.webp',
  '.pdf', '.doc', '.docx',
  '.md',
  '.json', '.yaml', '.yml', '.toml',
  '.lock', '.sum',
  '.woff', '.woff2', '.ttf', '.eot',
  '.mp3', '.mp4', '.wav', '.avi',
  '.zip', '.tar', '.gz',
]);

const SUPPORTED_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx',
  '.py',
  '.go',
  '.java',
  '.c', '.cpp', '.h', '.hpp',
  '.cs',
  '.rb',
  '.php',
]);

function isSupportedFile(filename: string): boolean {
  const lastDot = filename.lastIndexOf('.');
  if (lastDot === -1) {
    // If no extension, return false to trigger NOT_VERIFIED
    return false;
  }

  const ext = filename.substring(lastDot).toLowerCase();
  if (EXCLUDED_EXTS.has(ext)) return false;
  return SUPPORTED_EXTS.has(ext);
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
    }

    const body = await req.json();
    const files: { name: string; content: string }[] = body.files || [];
    const reviewType: 'paste' | 'upload' = body.reviewType === 'upload' ? 'upload' : 'paste';
    const displayName = typeof body.name === 'string' && body.name.trim()
      ? body.name.trim().slice(0, 120)
      : (reviewType === 'upload' ? 'Uploaded Files' : 'Pasted Code');

    const changedFiles: ContextFile[] = [];
    let totalChars = 0;

    for (const file of files) {
      // Fallback name if missing
      const name = file.name || 'snippet.js';
      
      if (isSupportedFile(name)) {
        changedFiles.push({ path: name, content: file.content, deleted: false });
        totalChars += file.content.length;
      }
    }

    const repo = 'paste_snippet';

    if (changedFiles.length === 0) {
      const emptyReport = {
        scanId: `scan_${Date.now()}_empty`,
        repository: {
          owner,
          name: repo,
          prNumber: 0,
          commitSha: 'local'
        },
        verdict: 'NOT_VERIFIED',
        checkpoints: [],
        findings: { critical: [], warning: [], info: [] },
        coverage: {
          totalCheckpoints: 0,
          executedCheckpoints: 0,
          skippedCheckpoints: 0,
          notVerifiedCheckpoints: 0
        },
        totalFindings: 0,
        generatedAt: new Date().toISOString()
      };
      // No AI runs for an empty scan, so it is saved to history without counting toward the daily limit.
      let reviewId: string | null = null;
      if (admin && userId) {
        const { data: saved, error: saveError } = await admin
          .from('reviews')
          .insert({ user_id: userId, name: displayName, review_type: reviewType, verdict: 'NOT_VERIFIED', total_findings: 0, report: emptyReport })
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
      changedFiles,
      fullRepositoryFiles: [],
      dependencies: [],
      missingDependencies: [],
      metadata: {
        totalFiles: changedFiles.length,
        totalChars,
        truncated: false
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

    // Reserve a scan against the daily limit before any AI call.
    const scanInput = userId ? { userId, name: displayName, reviewType } : null;
    let reservationId: string | null = null;
    if (admin && userId) {
      const reservation = await reserveScan(admin, scanInput!);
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
      executionResult = await orchestrator.review(sanitizedPackage);
    } catch (reviewError) {
      // A failed scan does not count toward the daily limit.
      if (admin && userId && reservationId) await releaseScan(admin, reservationId, userId);
      throw reviewError;
    } finally {
      stopHeartbeat();
    }

    let report: any = executionResult.report;
    if (reviewType === 'paste') {
      // FAIL if anything was found; PASS only if every check finished (a check that errored
      // leaves part of the code unreviewed, so "nothing found" is not a pass).
      const checkFailed = (report?.checkpoints ?? []).some((c: any) => c?.status === 'error');
      const verdict = countFindings(report) > 0 ? 'FAIL' : checkFailed ? 'NOT_VERIFIED' : 'PASS';
      report = { ...report, reviewType: 'paste', verdict };
    }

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
