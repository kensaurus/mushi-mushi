/**
 * FILE: packages/server/supabase/functions/api/routes/prompt-lab-governance.ts
 * PURPOSE: Prompt governance endpoints (ADR 0089), registered by
 *          registerPromptLabRoutes:
 *          - POST /v1/admin/prompt-lab/prompts/:id/eval   run the golden set
 *          - POST /v1/admin/prompt-lab/prompts/:id/approve  traffic or activate
 *          - GET  /v1/admin/prompt-lab/governance          runs + proposals
 *          - POST /v1/admin/prompt-lab/proposals/:id/dismiss
 *          - GET  /v1/admin/prompt-lab/drift              weekly score per version + model
 *
 * Every write is owner/admin (projectConfigDenied). Approval itself runs in
 * the database (approve_prompt_rollout), which checks the role again, ties
 * the golden-set result to the exact content hash, and writes the audit row.
 */
import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { logAudit } from '../../_shared/audit.ts';
import { callerProjectIds } from '../shared.ts';
import { projectConfigDenied } from '../helpers.ts';
import { withAnthropicOrOpenAi } from '../../_shared/llm-failover.ts';
import { withLlmUsage } from '../../_shared/llm-usage.ts';
import { claudeGenerateObject } from '../../_shared/claude-messages.ts';
import { resolveClaudeModel } from '../../_shared/claude-request.ts';
import { resolveStage1Model } from '../../_shared/project-models.ts';
import { STAGE1_FALLBACK, STAGE2_FALLBACK, JUDGE_FALLBACK } from '../../_shared/models.ts';
import { GOLDEN_STAGES, type GoldenStage } from '../../_shared/prompt-golden.ts';
import { EVAL_DEFAULTS, goldenSetSha256, runGoldenEval, type EvalCaller, type GoldenEvalResult } from '../../_shared/prompt-eval.ts';
import { promptDriftAlerts, type WeeklyPromptScore } from '../../_shared/prompt-governance.ts';

type Db = ReturnType<typeof getServiceClient>;

const FALLBACK: Record<GoldenStage, string> = {
  stage1: STAGE1_FALLBACK,
  stage2: STAGE2_FALLBACK,
  judge: JUDGE_FALLBACK,
};

/** A baseline result is reused for this long before the baseline is run again. */
const BASELINE_REUSE_DAYS = 14;

function isGoldenStage(stage: unknown): stage is GoldenStage {
  return typeof stage === 'string' && (GOLDEN_STAGES as readonly string[]).includes(stage);
}

/** The model a project's calls use for this stage (its setting, else the platform default). */
async function stageModel(db: Db, projectId: string, stage: GoldenStage): Promise<string> {
  const { data } = await db
    .from('project_settings')
    .select('stage1_model, stage2_model, judge_model')
    .eq('project_id', projectId)
    .maybeSingle();
  const s = (data ?? {}) as { stage1_model?: string | null; stage2_model?: string | null; judge_model?: string | null };
  if (stage === 'stage1') return resolveStage1Model(s.stage1_model).model;
  if (stage === 'stage2') return resolveClaudeModel(s.stage2_model, EVAL_DEFAULTS.stage2.model);
  return resolveClaudeModel(s.judge_model, EVAL_DEFAULTS.judge.model);
}

/** The project's keys first, then the platform's, as production routes them. */
function edgeCaller(db: Db, projectId: string, stage: GoldenStage, model: string): EvalCaller {
  return async ({ system, user, schema }) => {
    const usage = (m: string, keySource: 'byok' | 'env') => ({
      functionName: 'prompt-eval',
      stage,
      projectId,
      model: m,
      keySource,
    });
    const routed = await withAnthropicOrOpenAi(
      db,
      projectId,
      (key) => {
        const m = key.model ?? model;
        return withLlmUsage(db, usage(m, key.source), () => claudeGenerateObject({
          apiKey: key.key,
          model: m,
          schema,
          effort: EVAL_DEFAULTS[stage].effort,
          system,
          prompt: user,
        })).then((r) => ({ object: r.object as unknown, model: m }));
      },
      async (key) => {
        const m = key.model ?? FALLBACK[stage];
        const { openAiProvider } = await import('../../_shared/openai-compat.ts');
        const { generateObject } = await import('../../_shared/ai-sdk.ts');
        return withLlmUsage(db, usage(m, key.source), () => generateObject({
          model: openAiProvider({ apiKey: key.key, ...(key.baseUrl ? { baseURL: key.baseUrl } : {}) })(m, { structuredOutputs: false }),
          schema,
          system,
          prompt: user,
        })).then((r) => ({ object: r.object as unknown, model: m }));
      },
      { feature: 'prompt-eval', tier: stage === 'stage1' ? 'fast' : 'standard' },
    );
    return routed.result;
  };
}

interface VersionRow {
  id: string;
  project_id: string | null;
  stage: string;
  version: string;
  prompt_template: string;
  content_hash: string;
  is_active: boolean | null;
  archived_at: string | null;
}

async function activeBaseline(db: Db, projectId: string, stage: string): Promise<VersionRow | null> {
  const cols = 'id, project_id, stage, version, prompt_template, content_hash, is_active, archived_at';
  const { data: own } = await db
    .from('prompt_versions')
    .select(cols)
    .eq('project_id', projectId)
    .eq('stage', stage)
    .eq('is_active', true)
    .maybeSingle();
  if (own) return own as VersionRow;
  const { data: global } = await db
    .from('prompt_versions')
    .select(cols)
    .is('project_id', null)
    .eq('stage', stage)
    .eq('is_active', true)
    .maybeSingle();
  return (global as VersionRow | null) ?? null;
}

function runRow(
  r: GoldenEvalResult,
  v: VersionRow,
  projectId: string,
  userId: string,
  baseline: VersionRow | null,
): Record<string, unknown> {
  return {
    project_id: projectId,
    prompt_version_id: v.id,
    stage: r.stage,
    version: v.version,
    content_hash: v.content_hash,
    model: r.model,
    dataset_id: r.datasetId,
    dataset_sha256: r.datasetSha256,
    case_count: r.caseCount,
    passed_count: r.passedCount,
    score: r.score,
    min_score: r.minScore,
    baseline_version_id: baseline?.id ?? null,
    baseline_version: baseline?.version ?? null,
    baseline_content_hash: baseline?.content_hash ?? null,
    baseline_score: r.baselineScore,
    passed: r.passed,
    results: r.results,
    created_by: userId,
  };
}

/** Postgres error from approve_prompt_rollout → an HTTP answer in its own words. */
function rpcErrorStatus(code: string | undefined): 400 | 403 | 404 | 409 {
  if (code === '42501') return 403;
  if (code === 'P0002') return 404;
  if (code === '22023') return 409;
  return 400;
}

export async function approveRollout(
  c: Context,
  db: Db,
  args: {
    promptVersionId: string;
    actorId: string;
    action: 'traffic' | 'activate';
    trafficPct: number | null;
    evalRunId: string | null;
    overrideReason: string | null;
    proposalId: string | null;
  },
): Promise<Response> {
  const { data, error } = await db.rpc('approve_prompt_rollout', {
    p_prompt_version_id: args.promptVersionId,
    p_actor_id: args.actorId,
    p_action: args.action,
    p_traffic_pct: args.trafficPct,
    p_eval_run_id: args.evalRunId,
    p_override_reason: args.overrideReason,
    p_proposal_id: args.proposalId,
  });
  if (error) {
    return c.json(
      { ok: false, error: { code: error.code === '42501' ? 'NEEDS_APPROVAL' : 'ROLLOUT_REFUSED', message: error.message } },
      rpcErrorStatus(error.code),
    );
  }
  return c.json({ ok: true, data });
}

export function registerPromptGovernanceRoutes(app: Hono<{ Variables: Variables }>): void {
  // Run the version's golden set (and the active version's, unless a fresh
  // result for the same text, set and model exists) and record the result.
  app.post('/v1/admin/prompt-lab/prompts/:id/eval', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const id = c.req.param('id')!;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    const { data: row } = await db
      .from('prompt_versions')
      .select('id, project_id, stage, version, prompt_template, content_hash, is_active, archived_at')
      .eq('id', id)
      .maybeSingle();
    const v = row as VersionRow | null;
    if (!v || !v.project_id || !projectIds.includes(v.project_id)) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Prompt version not found. Global defaults are checked in CI.' } }, 404);
    }
    const denied = await projectConfigDenied(c, db, v.project_id, userId, 'run prompt checks');
    if (denied) return denied;
    if (!isGoldenStage(v.stage)) {
      return c.json({ ok: false, error: { code: 'NO_GOLDEN_SET', message: `There is no golden set for the ${v.stage} stage yet, so it cannot be approved by score. An owner can approve it with a written reason.` } }, 409);
    }
    const stage = v.stage;
    const projectId = v.project_id;
    const model = await stageModel(db, projectId, stage);
    const call = edgeCaller(db, projectId, stage, model);
    const datasetSha = await goldenSetSha256(stage);

    const baseline = await activeBaseline(db, projectId, stage);
    let baselineScore: number | null = null;
    let baselineRun: GoldenEvalResult | null = null;
    if (baseline && baseline.id !== v.id) {
      const since = new Date(Date.now() - BASELINE_REUSE_DAYS * 86_400_000).toISOString();
      const { data: prior } = await db
        .from('prompt_eval_runs')
        .select('score, model')
        .eq('prompt_version_id', baseline.id)
        .eq('content_hash', baseline.content_hash)
        .eq('dataset_sha256', datasetSha)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(5);
      // Same text, same set, same model: the score still stands.
      const reuse = (prior ?? []).find((p: { model: string }) => p.model === model);
      if (reuse) {
        baselineScore = (reuse as { score: number }).score;
      } else {
        baselineRun = await runGoldenEval({ stage, template: baseline.prompt_template, call, baselineScore: null });
        if (baselineRun.results.every((r) => r.error)) {
          return c.json({ ok: false, error: { code: 'MODEL_UNREACHABLE', message: 'The model did not answer any case. Check this project\'s AI keys and try again.' } }, 502);
        }
        baselineScore = baselineRun.score;
      }
    }

    const result = await runGoldenEval({ stage, template: v.prompt_template, call, baselineScore });
    if (result.results.every((r) => r.error)) {
      return c.json({ ok: false, error: { code: 'MODEL_UNREACHABLE', message: 'The model did not answer any case. Check this project\'s AI keys and try again.' } }, 502);
    }

    if (baselineRun && baseline) {
      await db.from('prompt_eval_runs').insert(runRow(baselineRun, baseline, projectId, userId, null));
    }
    const { data: inserted, error } = await db
      .from('prompt_eval_runs')
      .insert(runRow(result, v, projectId, userId, baseline && baseline.id !== v.id ? baseline : null))
      .select('id')
      .single();
    if (error) return c.json({ ok: false, error: { code: 'DB_ERROR', message: error.message } }, 400);

    await logAudit(db, projectId, userId, 'prompt.eval_run', 'prompt_version', v.id, {
      stage,
      version: v.version,
      content_hash: v.content_hash,
      eval_run_id: inserted!.id,
      model: result.model,
      dataset_id: result.datasetId,
      dataset_sha256: result.datasetSha256,
      score: result.score,
      baseline_version: baseline?.version ?? null,
      baseline_score: result.baselineScore,
      passed: result.passed,
    });

    return c.json({
      ok: true,
      data: {
        runId: inserted!.id,
        stage,
        version: v.version,
        model: result.model,
        score: result.score,
        minScore: result.minScore,
        baselineVersion: baseline && baseline.id !== v.id ? baseline.version : null,
        baselineScore: result.baselineScore,
        passed: result.passed,
        caseCount: result.caseCount,
        passedCount: result.passedCount,
        misses: result.results.filter((r) => !r.passed).map((r) => ({ id: r.id, got: r.got, error: r.error ?? null })),
      },
    });
  });

  // Explicit approval (also reachable through PATCH with a higher traffic or isActive).
  app.post('/v1/admin/prompt-lab/prompts/:id/approve', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const id = c.req.param('id')!;
    const body = await c.req.json().catch(() => ({}));
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    const { data: row } = await db.from('prompt_versions').select('id, project_id').eq('id', id).maybeSingle();
    if (!row || !row.project_id || !projectIds.includes(row.project_id)) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);
    }
    const denied = await projectConfigDenied(c, db, row.project_id, userId, 'approve prompts');
    if (denied) return denied;
    const action = body.action === 'activate' ? 'activate' : body.action === 'traffic' ? 'traffic' : null;
    if (!action) return c.json({ ok: false, error: { code: 'BAD_INPUT', message: 'action must be traffic or activate' } }, 400);
    return approveRollout(c, db, {
      promptVersionId: id,
      actorId: userId,
      action,
      trafficPct: typeof body.trafficPercentage === 'number' ? Math.round(body.trafficPercentage) : null,
      evalRunId: typeof body.evalRunId === 'string' ? body.evalRunId : null,
      overrideReason: typeof body.overrideReason === 'string' ? body.overrideReason : null,
      proposalId: typeof body.proposalId === 'string' ? body.proposalId : null,
    });
  });

  // Golden-set results and open proposals for the caller's projects.
  app.get('/v1/admin/prompt-lab/governance', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { evalRuns: [], proposals: [] } });
    const [runs, proposals] = await Promise.all([
      db
        .from('prompt_eval_runs')
        .select('id, project_id, prompt_version_id, stage, version, content_hash, model, dataset_id, case_count, passed_count, score, min_score, baseline_version, baseline_score, passed, created_at')
        .in('project_id', projectIds)
        .order('created_at', { ascending: false })
        .limit(200),
      db
        .from('prompt_promotion_proposals')
        .select('id, project_id, stage, candidate_version_id, active_version_id, candidate_score, active_score, candidate_evals, lift_pct, reason, status, created_at')
        .in('project_id', projectIds)
        .eq('status', 'open')
        .order('created_at', { ascending: false })
        .limit(50),
    ]);
    // Latest result per version only: older ones stay in the table as the record.
    const latest = new Map<string, unknown>();
    for (const r of (runs.data ?? []) as Array<{ prompt_version_id: string | null }>) {
      if (r.prompt_version_id && !latest.has(r.prompt_version_id)) latest.set(r.prompt_version_id, r);
    }
    return c.json({ ok: true, data: { evalRuns: [...latest.values()], proposals: proposals.data ?? [] } });
  });

  app.post('/v1/admin/prompt-lab/proposals/:id/dismiss', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const id = c.req.param('id')!;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    const { data: p } = await db
      .from('prompt_promotion_proposals')
      .select('id, project_id, stage, candidate_version_id, status')
      .eq('id', id)
      .maybeSingle();
    if (!p || !projectIds.includes(p.project_id)) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);
    const denied = await projectConfigDenied(c, db, p.project_id, userId, 'dismiss prompt proposals');
    if (denied) return denied;
    if (p.status !== 'open') return c.json({ ok: true });
    const { error } = await db
      .from('prompt_promotion_proposals')
      .update({ status: 'dismissed', decided_by: userId, decided_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('status', 'open');
    if (error) return c.json({ ok: false, error: { code: 'DB_ERROR', message: error.message } }, 400);
    await logAudit(db, p.project_id, userId, 'prompt.proposal_dismissed', 'prompt_promotion_proposal', id, {
      stage: p.stage,
      candidate_version_id: p.candidate_version_id,
    });
    return c.json({ ok: true });
  });

  // Weekly judge score per (stage, prompt version, model), with drops named.
  app.get('/v1/admin/prompt-lab/drift', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    const requested = c.req.query('project')?.trim() ?? '';
    const projectId = requested && projectIds.includes(requested) ? requested : projectIds[0];
    if (!projectId) return c.json({ ok: true, data: { projectId: null, weeks: [], alerts: [] } });
    const { data, error } = await db.rpc('weekly_prompt_scores', { p_project_id: projectId, p_weeks: 6 });
    if (error) return c.json({ ok: false, error: { code: 'DB_ERROR', message: error.message } }, 400);
    const weeks = (data ?? []) as WeeklyPromptScore[];
    return c.json({ ok: true, data: { projectId, weeks, alerts: promptDriftAlerts(weeks) } });
  });
}
