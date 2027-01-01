/**
 * FILE: prompt-ab.ts
 * PURPOSE: Prompt A/B testing infrastructure for staged classification pipeline.
 *
 * OVERVIEW (ADR 0089):
 * - A/B tests custom prompt templates per project and stage.
 * - A candidate is served only after a named owner/admin approved its
 *   traffic (approve_prompt_rollout, backed by a golden-set result).
 * - Judge scores feed a running average per immutable prompt_versions row.
 * - The lift rule files a "ready to promote" proposal; it never promotes.
 *
 * USAGE:
 *   import { getPromptForStage, recordPromptResult, fileProposalIfReady } from '../_shared/prompt-ab.ts'
 *
 *   const sel = await getPromptForStage(db, projectId, 'stage1')
 *   await recordPromptResult(db, reportId, sel.promptVersion, 0.87, { projectId, stage: 'stage1', promptVersionId: sel.promptVersionId })
 *   await fileProposalIfReady(db, projectId, 'stage1')
 *
 * NOTES:
 * - Returns null promptTemplate when no prompt_versions row applies (the
 *   caller keeps its built-in default).
 * - project_id NULL rows are the global defaults and the platform A/B arm.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'
import {
  DEFAULT_JUDGE_RUBRIC as PURE_DEFAULT_JUDGE_RUBRIC,
  resolveJudgeWeights as pureResolveJudgeWeights,
  type JudgeRubric as PureJudgeRubric,
} from './judge-rubric.ts'
import {
  JUDGED_STAGES,
  planPromptSelection,
  promotionProposalVerdict,
  type PromptRowLike,
} from './prompt-governance.ts'

// Re-export the pure helpers so existing call-sites keep importing from
// prompt-ab.ts while the vitest (Node) test suite can pull them from the
// dedicated file that has zero Deno-only imports.
export const DEFAULT_JUDGE_RUBRIC = PURE_DEFAULT_JUDGE_RUBRIC
export const resolveJudgeWeights = pureResolveJudgeWeights
export type JudgeRubric = PureJudgeRubric

const log = rootLog.child('prompt-ab')

// ── Types ────────────────────────────────────────────────────────────────────

export interface PromptSelection {
  promptTemplate: string | null
  promptVersion: string | null
  /** The immutable prompt_versions row that was served (ADR 0089). */
  promptVersionId: string | null
  /** sha256 of the served content; equal ids always mean equal hashes. */
  contentHash: string | null
  isCandidate: boolean
  judgeRubric: PureJudgeRubric | null
}

interface PromptVersionRow extends PromptRowLike {
  id: string
  version: string
  prompt_template: string
  content_hash: string | null
  judge_rubric?: PureJudgeRubric | null
}

const SELECT_COLUMNS =
  'id, project_id, version, prompt_template, content_hash, is_active, is_candidate, traffic_percentage, rollout_paused, rollout_canary_pct, rollout_approved_at, archived_at, created_at, judge_rubric'

const NONE: PromptSelection = {
  promptTemplate: null,
  promptVersion: null,
  promptVersionId: null,
  contentHash: null,
  isCandidate: false,
  judgeRubric: null,
}

function selectionOf(row: PromptVersionRow, isCandidate: boolean): PromptSelection {
  return {
    promptTemplate: row.prompt_template,
    promptVersion: row.version,
    promptVersionId: row.id,
    contentHash: row.content_hash ?? null,
    isCandidate,
    judgeRubric: row.judge_rubric ?? null,
  }
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Resolve which prompt template to use for a given project + stage.
 *
 * ADR 0089: the baseline is the project's active row, else the global active
 * row. A candidate is served only when a person approved its traffic
 * (rollout_approved_at) and it is live; the pure rules live in
 * prompt-governance.ts. Returns null fields when nothing applies (the caller
 * keeps its built-in default).
 */
export async function getPromptForStage(
  db: SupabaseClient,
  projectId: string,
  stage: string,
): Promise<PromptSelection> {
  const [{ data: projectRows }, { data: globalRows }] = await Promise.all([
    db
      .from('prompt_versions')
      .select(SELECT_COLUMNS)
      .eq('project_id', projectId)
      .eq('stage', stage)
      .or('is_active.eq.true,is_candidate.eq.true'),
    db
      .from('prompt_versions')
      .select(SELECT_COLUMNS)
      .is('project_id', null)
      .eq('stage', stage)
      .or('is_active.eq.true,is_candidate.eq.true'),
  ])

  const plan = planPromptSelection(
    (projectRows ?? []) as unknown as PromptVersionRow[],
    (globalRows ?? []) as unknown as PromptVersionRow[],
    stage,
  )

  if (plan.candidate && Math.random() * 100 < plan.share) {
    log.info('Routing to candidate prompt', { stage, version: plan.candidate.version, share: plan.share })
    return selectionOf(plan.candidate, true)
  }
  return plan.baseline ? selectionOf(plan.baseline, false) : NONE
}


/**
 * Record a judge score against a prompt version using an incremental running average.
 * Formula: new_avg = ((old_avg * old_count) + new_score) / (old_count + 1)
 *
 * V5.3 §2.7 fix (M-cross-cutting): MUST filter by project_id and stage as well
 * as version. Prior to this, two projects sharing a version string like "v1"
 * would write to the wrong row, corrupting both projects' running averages.
 * If projectId is omitted, we restrict to global rows (project_id IS NULL).
 *
 * The update runs in one statement (record_prompt_judge_score, migration
 * 20261010180200): judge-batch fires this without awaiting, and a JS
 * read-then-write let concurrent scores for one version lose increments.
 */
export async function recordPromptResult(
  db: SupabaseClient,
  _reportId: string,
  promptVersion: string,
  judgeScore: number,
  scope?: { projectId?: string | null; stage?: string; promptVersionId?: string | null },
): Promise<void> {
  if (!promptVersion) return
  // The judge never scores its own stage (ADR 0089).
  if (scope?.stage === 'judge') return

  // Reports classified since ADR 0089 carry the immutable row id: score that
  // row (project or global) instead of matching a version string.
  if (scope?.promptVersionId && scope.projectId) {
    const { data: hit, error: idError } = await db.rpc('record_prompt_judge_score_by_id', {
      p_prompt_version_id: scope.promptVersionId,
      p_project_id: scope.projectId,
      p_score: judgeScore,
    })
    if (idError) log.error('Failed to update prompt version score by id', { promptVersionId: scope.promptVersionId, error: errorForLog(idError) })
    else if (hit === 0) log.warn('prompt_versions row not found for id', { promptVersionId: scope.promptVersionId })
    return
  }

  const { data: matched, error } = await db.rpc('record_prompt_judge_score', {
    p_version: promptVersion,
    p_score: judgeScore,
    p_project_id: scope?.projectId ?? null,
    p_stage: scope?.stage ?? null,
  })
  if (error) {
    log.error('Failed to update prompt version score', { promptVersion, error: errorForLog(error) })
    return
  }
  if (matched === 0) {
    log.warn('prompt_versions row not found for scope', { promptVersion, projectId: scope?.projectId, stage: scope?.stage })
  } else if (typeof matched === 'number' && matched > 1) {
    // Defensive: the (project_id, stage, version) unique constraint should make
    // this impossible after migration 20260418000700; the RPC refuses to write
    // so older databases don't silently corrupt the running average.
    log.error('Multiple prompt_versions rows match scope; refusing to update to avoid corruption', {
      promptVersion, projectId: scope?.projectId, stage: scope?.stage, count: matched,
    })
  }
}

/**
 * ADR 0089: the lift rule (>= 30 judge grades, > 5% better than the active
 * prompt) no longer promotes. It files one open "ready to promote" proposal
 * per candidate; a named owner or admin promotes through
 * approve_prompt_rollout, which also needs a golden-set result. Only stage1
 * and stage2: the judge never grades or promotes its own stage.
 */
export async function fileProposalIfReady(
  db: SupabaseClient,
  projectId: string,
  stage: string,
): Promise<{ filed: boolean; reason: string }> {
  if (!(JUDGED_STAGES as readonly string[]).includes(stage)) {
    return { filed: false, reason: 'The judge never grades its own stage' }
  }
  const { data: rows } = await db
    .from('prompt_versions')
    .select('id, project_id, version, content_hash, is_active, is_candidate, traffic_percentage, rollout_paused, rollout_canary_pct, rollout_approved_at, archived_at, created_at, avg_judge_score, total_evaluations')
    .eq('project_id', projectId)
    .eq('stage', stage)
    .or('is_active.eq.true,is_candidate.eq.true')
  const list = (rows ?? []) as unknown as Array<PromptVersionRow & { avg_judge_score: number | null; total_evaluations: number | null }>
  const plan = planPromptSelection(list, [], stage)
  const candidate = plan.candidate
  if (!candidate) return { filed: false, reason: 'No live candidate' }
  const verdict = promotionProposalVerdict({ active: plan.baseline, candidate })
  if (!verdict.propose) return { filed: false, reason: verdict.reason }

  const { error } = await db.from('prompt_promotion_proposals').insert({
    project_id: projectId,
    stage,
    candidate_version_id: candidate.id,
    candidate_content_hash: candidate.content_hash,
    active_version_id: plan.baseline?.id ?? null,
    candidate_score: verdict.candidateScore,
    active_score: verdict.activeScore,
    candidate_evals: candidate.total_evaluations ?? 0,
    lift_pct: verdict.liftPct,
    reason: verdict.reason,
  })
  // 23505: an open proposal for this candidate already exists.
  if (error && error.code !== '23505') {
    log.error('Failed to file promotion proposal', { projectId, stage, error: error.message })
    return { filed: false, reason: error.message }
  }
  if (!error) log.info('Filed prompt promotion proposal', { projectId, stage, version: candidate.version })
  return { filed: !error, reason: verdict.reason }
}
