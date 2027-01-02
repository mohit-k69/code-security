import { createClient } from "https://esm.sh/@supabase/supabase-js@2.111.0";
import { PipelineRunner, type PipelineResult } from "./orchestrator/PipelineRunner.ts";
import { reserveScan, finalizeScan, releaseScan, startHeartbeat, countFindings } from "./services/ScanQuota.ts";
import { checkAccountLimit, EDGE_LIMITS, networkKey, tooManyRequestsBody } from "./services/RequestLimits.ts";
import { GithubService } from "./services/GithubService.ts";
import { GitlabService } from "./services/GitlabService.ts";
import { BitbucketService } from "./services/BitbucketService.ts";
import { PRSelector } from "./services/PRSelector.ts";
import { listPullRequests, recordNoCodeScan } from "./services/PRStatus.ts";
import { loadPendingProjectScan } from "./services/PendingProjectScan.ts";
import type { ProviderService, PullRequest } from "./services/ProviderService.ts";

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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return jsonResponse({ error: 'No authorization header' }, 401);
    }

    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } }
    );

    const token = authHeader.replace('Bearer ', '');
    const { data: { user }, error: userError } = await supabaseClient.auth.getUser(token);
    
    if (userError || !user) {
      return jsonResponse({ error: 'Unauthorized' }, 401);
    }

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    // Request floods: each account gets a short burst, then a steady pace.
    const limit = await checkAccountLimit(supabaseAdmin, EDGE_LIMITS.scanCallsPerAccount, user.id);
    if (!limit.allowed) {
      return jsonResponse(tooManyRequestsBody(limit), 429);
    }

    const reqBody = await req.json();
    const provider = reqBody.provider || 'github';
    const owner = reqBody.owner || '';
    const repo = reqBody.repo || (reqBody.projectId ? String(reqBody.projectId) : '') || '';
    const prNumber = reqBody.prNumber || reqBody.mrIid;

    if (!repo) {
      return jsonResponse({ error: 'Missing repository/project parameters.' }, 400);
    }

    const { data: connection, error: dbError } = await supabaseAdmin
      .from('oauth_connections')
      .select('provider, access_token')
      .eq('user_id', user.id)
      .eq('provider', provider)
      .single();

    if (dbError || !connection || !connection.access_token) {
      const providerLabels: Record<string, string> = {
        github: 'GitHub',
        gitlab: 'GitLab',
        bitbucket: 'Bitbucket',
      };
      const label = providerLabels[provider] || provider;
      return jsonResponse({ error: `${label} is not connected. Please connect your account.` }, 404);
    }

    let providerService: ProviderService;
    if (provider === 'gitlab') {
      providerService = new GitlabService(connection.access_token);
    } else if (provider === 'bitbucket') {
      providerService = new BitbucketService(connection.access_token);
    } else {
      providerService = new GithubService(connection.access_token);
    }

    // List open PRs with this user's scan status (Needs review / Scanned). Uses no scan.
    if (reqBody.action === 'list_prs') {
      try {
        const [prs, head] = await Promise.all([
          providerService.getOpenPullRequests(owner, repo),
          // The live code on the default branch, for the "Whole project" card. An empty
          // repository, or a provider without it, simply shows no card.
          providerService.getDefaultBranchHead
            ? providerService.getDefaultBranchHead(owner, repo).catch(() => null)
            : Promise.resolve(null),
        ]);
        const list = await listPullRequests(supabaseAdmin, prs, { userId: user.id, provider, owner, repo }, head);
        return jsonResponse({ status: 'pr_list', ...list });
      } catch (err: any) {
        return jsonResponse({ error: `Could not load pull requests: ${err.message}` }, 502);
      }
    }

    const openRouterKey = Deno.env.get('OPENROUTER_API_KEY');
    if (!openRouterKey) {
      return jsonResponse({ error: 'Internal error: OPENROUTER_API_KEY not configured.' }, 500);
    }

    const llmModel = Deno.env.get('LLM_MODEL');
    const standardModel = Deno.env.get('STANDARD_MODEL') || llmModel;
    const majorModel = Deno.env.get('MAJOR_MODEL') || standardModel;
    
    if (!standardModel || !majorModel) {
      return jsonResponse({ error: 'Internal error: LLM_MODEL or STANDARD_MODEL not configured.' }, 500);
    }

    // "project": scan the code that is live on the default branch, not one PR.
    const scope: 'pr' | 'project' = reqBody.scope === 'project' ? 'project' : 'pr';
    let prNumberToReview = scope === 'pr' && typeof prNumber === 'number' ? prNumber : null;
    let commitShaToReview = null;
    let pullRequest: PullRequest | null = null;
    let projectBranch: string | null = null;
    let projectUrl: string | null = null;
    // "Scan Pending": the next files of a whole-project scan, at the commit its report is for.
    const pendingCommit = scope === 'project' && typeof reqBody.pendingCommit === 'string' && reqBody.pendingCommit
      ? reqBody.pendingCommit
      : null;
    let earlierReport: any = null;

    if (pendingCommit) {
      const earlier = await loadPendingProjectScan(supabaseAdmin, { userId: user.id, provider, owner, repo }, pendingCommit);
      if (!earlier.ok) {
        return jsonResponse({ error: earlier.message }, earlier.status);
      }
      earlierReport = earlier.report;
      commitShaToReview = pendingCommit;
      projectBranch = earlier.branch;
      projectUrl = earlier.url;
    } else if (scope === 'project') {
      if (!providerService.getDefaultBranchHead) {
        return jsonResponse({ error: 'Whole-project scans are not available for this provider.' }, 400);
      }
      try {
        const head = await providerService.getDefaultBranchHead(owner, repo);
        commitShaToReview = head.sha;
        projectBranch = head.branch;
        projectUrl = head.url;
      } catch (err: any) {
        return jsonResponse({ error: `Could not read the project's main branch: ${err.message}` }, 400);
      }
    } else if (prNumberToReview) {
      try {
        const prDetails = await providerService.getPullRequestDetails(owner, repo, prNumberToReview);
        commitShaToReview = prDetails.head.sha;
        pullRequest = prDetails;
      } catch (err: any) {
        return jsonResponse({ error: `Failed to fetch PR details: ${err.message}` }, 400);
      }
    } else {
      const selector = new PRSelector(supabaseAdmin, providerService, provider, user.id);
      const sel = await selector.selectNextReview(owner, repo);
      if (sel.status !== 'pr_selected') {
        if (sel.status === 'no_prs' || sel.status === 'all_reviewed') {
          return jsonResponse({ status: 'no_prs', message: sel.message });
        }
        return jsonResponse({ error: sel.message || 'No open Pull Requests available.' }, 400);
      }
      prNumberToReview = sel.prNumber!;
      commitShaToReview = sel.commitSha!;
      pullRequest = sel.pullRequest ?? null;
    }

    // What this scan covered, as shown in history and in the report: one PR, or
    // "Whole project" on the default branch.
    const prInfo = scope === 'project'
      ? { number: null, title: 'Whole project', branch: projectBranch, url: projectUrl, commitSha: commitShaToReview, scope }
      : {
          number: prNumberToReview,
          title: pullRequest?.title || null,
          branch: pullRequest?.head?.ref || null,
          url: pullRequest?.html_url && /^https:\/\//.test(pullRequest.html_url) ? pullRequest.html_url : null,
          commitSha: commitShaToReview,
          scope,
        };

    // Reserve a scan against the daily limit (also blocks re-scanning the same commit).
    // When too many scans are running, this answers with a place in the waiting line instead.
    const scanInput = {
      userId: user.id,
      name: `${owner}/${repo}`,
      reviewType: provider,
      repositoryOwner: owner,
      repositoryName: repo,
      prNumber: prNumberToReview,
      commitSha: commitShaToReview,
      prTitle: prInfo.title,
      prBranch: prInfo.branch,
      prUrl: prInfo.url,
    };
    const reservation = await reserveScan(supabaseAdmin, scanInput, { network: await networkKey(req) });
    if (!reservation.ok) {
      return jsonResponse(reservation.body, reservation.status);
    }
    const reservationId = reservation.reservationId;

    let pipelineResult: PipelineResult;
    const stopHeartbeat = startHeartbeat(supabaseAdmin, reservationId, user.id);

    try {
      const runner = new PipelineRunner();
      pipelineResult = await runner.run({
        owner,
        repo,
        supabaseAdmin,
        providerService,
        prNumber: prNumberToReview ?? 0,
        commitSha: commitShaToReview,
        scope,
        ...(earlierReport ? { earlierReport } : {}),
        openRouterKey,
        standardModel,
        majorModel
      });
    } catch (e: any) {
      pipelineResult = { type: 'error', message: e.message, status: 500 };
    } finally {
      stopHeartbeat();
    }

    const isDebug = Deno.env.get('DEBUG_INSTRUMENTATION') === 'true';

    if (pipelineResult.type === 'success') {
      const reportData: any = pipelineResult.data;
      if (reportData.report) {
        reportData.report.pullRequest = prInfo;
        if (scope === 'project') {
          reportData.report.scope = 'project';
          if (reportData.report.repository) reportData.report.repository.prNumber = null;
        }
      }
      const verdict = reportData.report?.verdict || 'NOT_VERIFIED';
      const totalFindings = countFindings(reportData.report);

      const reviewId = await finalizeScan(supabaseAdmin, reservationId, scanInput, verdict, totalFindings, reportData.report || reportData);

      return isDebug
        ? jsonResponse({ ...reportData, reviewId, pullRequest: prInfo })
        : jsonResponse({ report: reportData.report, reviewId, pullRequest: prInfo });
    }

    // Empty or failed scans do not count toward the daily limit.
    await releaseScan(supabaseAdmin, reservationId, user.id);

    if (pipelineResult.type === 'empty') {
      await recordNoCodeScan(supabaseAdmin, {
        userId: user.id, provider, owner, repo, prNumber: prNumberToReview, commitSha: commitShaToReview,
      });
      const emptyData: any = { ...pipelineResult.data, pullRequest: prInfo, ...(scope === 'project' ? { scope } : {}) };
      if (scope === 'project' && emptyData.repository) emptyData.repository.prNumber = null;
      return isDebug
        ? jsonResponse({ report: emptyData, message: pipelineResult.message, pullRequest: prInfo })
        : jsonResponse({ report: emptyData, pullRequest: prInfo });
    }
    return jsonResponse({ error: pipelineResult.message }, pipelineResult.status || 500);

  } catch (error: any) {
    console.error('analyze-repository error:', error.message);
    return jsonResponse({ error: 'Internal server error during analysis orchestration.' }, 500);
  }
});
