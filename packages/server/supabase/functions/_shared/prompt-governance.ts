/**
 * FILE: packages/server/supabase/functions/_shared/prompt-governance.ts
 * PURPOSE: The pure rules of prompt governance (ADR 0089), shared by
 *          getPromptForStage, judge-batch, the Prompt Lab routes and their
 *          tests:
 *          - which candidate may be served (approved, live, never the judge);
 *          - the lift rule, which now files a "ready to promote" proposal and
 *            never promotes;
 *          - whether a Prompt Lab change raises exposure (needs approval) or
 *            lowers it (allowed, audited);
 *          - weekly drift per (stage, prompt version, model), in plain words.
 *
 * No imports, no Deno or Node globals: vitest and Deno load it as is. The
 * database enforces the same rules (migration 20261202210000); this file
 * keeps the edge code from ever asking for something the database refuses.
 */

export interface PromptRowLike {
  id?: string
  project_id?: string | null
  stage?: string
  version: string
  is_active: boolean | null
  is_candidate: boolean | null
  traffic_percentage: number | null
  rollout_paused?: boolean | null
  rollout_canary_pct?: number | null
  rollout_approved_at?: string | null
  archived_at?: string | null
  created_at?: string | null
}

/** Stages whose prompts the judge grades. The judge never grades itself. */
export const JUDGED_STAGES = ['stage1', 'stage2'] as const
export type JudgedStage = (typeof JUDGED_STAGES)[number]

export const MIN_EVALUATIONS_FOR_PROPOSAL = 30
export const MIN_SCORE_LIFT_PERCENT = 5

/** Traffic share a candidate would get: the canary when set, else traffic_percentage. */
export function candidateShare(row: PromptRowLike): number {
  const pct = (row.rollout_canary_pct || row.traffic_percentage || 0)
  return Math.max(0, Math.min(100, pct))
}

/**
 * A candidate is served only when a person approved it (approve_prompt_rollout
 * sets rollout_approved_at), it has a share above 0, it is not paused or
 * archived, and it is not a judge prompt. Rows that were given traffic before
 * ADR 0089 have no approval, so they stop being served without any data
 * change.
 */
export function isServableCandidate(row: PromptRowLike, stage: string): boolean {
  return Boolean(row.is_candidate)
    && !row.is_active
    && !row.rollout_paused
    && !row.archived_at
    && Boolean(row.rollout_approved_at)
    && stage !== 'judge'
    && candidateShare(row) > 0
}

export function isBaselineRow(row: PromptRowLike): boolean {
  return Boolean(row.is_active) && !row.is_candidate && !row.archived_at
}

/** Newest first, then id: never the database's row order. */
function byNewest<T extends PromptRowLike>(a: T, b: T): number {
  const t = String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''))
  return t !== 0 ? t : String(a.id ?? a.version).localeCompare(String(b.id ?? b.version))
}

export interface PromptPlan<T extends PromptRowLike> {
  baseline: T | null
  candidate: T | null
  /** Share of calls the candidate gets, 0–100. */
  share: number
}

/**
 * Decide baseline and candidate for one project + stage.
 *
 * - Baseline: the project's active row, else the global active row.
 * - Candidate: the project's servable candidate; when the baseline is the
 *   global one, a servable global candidate applies too (a platform A/B arm).
 *   Before ADR 0089 a project that had any row of its own never saw a global
 *   candidate, and the first candidate in row order won even at 0%: the
 *   global stage2 arm set to 50% served nobody for months.
 */
export function planPromptSelection<T extends PromptRowLike>(
  projectRows: readonly T[],
  globalRows: readonly T[],
  stage: string,
): PromptPlan<T> {
  const projectBaseline = projectRows.filter(isBaselineRow).sort(byNewest)[0] ?? null
  const globalBaseline = globalRows.filter(isBaselineRow).sort(byNewest)[0] ?? null
  const baseline = projectBaseline ?? globalBaseline

  const projectCandidate = projectRows.filter((r) => isServableCandidate(r, stage)).sort(byNewest)[0] ?? null
  const globalCandidate = projectBaseline
    ? null
    : globalRows.filter((r) => isServableCandidate(r, stage)).sort(byNewest)[0] ?? null
  const candidate = projectCandidate ?? globalCandidate

  if (!baseline) {
    // Nothing to compare against: an approved candidate may serve alone at its
    // share; otherwise the caller keeps its built-in default.
    return { baseline: null, candidate, share: candidate ? candidateShare(candidate) : 0 }
  }
  return { baseline, candidate, share: candidate ? candidateShare(candidate) : 0 }
}

export interface ProposalInput {
  active: { avg_judge_score: number | null; total_evaluations: number | null } | null
  candidate: { avg_judge_score: number | null; total_evaluations: number | null } | null
}

export interface ProposalVerdict {
  propose: boolean
  candidateScore: number
  activeScore: number | null
  liftPct: number | null
  reason: string
}

/**
 * The old auto-promotion rule (≥ 30 judge grades and > 5% lift), now only
 * deciding whether to file a "ready to promote" proposal for a person. An
 * active prompt with no score data no longer counts as beaten by any
 * positive score.
 */
export function promotionProposalVerdict(input: ProposalInput): ProposalVerdict {
  const { active, candidate } = input
  if (!candidate) return { propose: false, candidateScore: 0, activeScore: null, liftPct: null, reason: 'No candidate prompt' }
  const candidateScore = candidate.avg_judge_score ?? 0
  const evals = candidate.total_evaluations ?? 0
  if (evals < MIN_EVALUATIONS_FOR_PROPOSAL) {
    return { propose: false, candidateScore, activeScore: active?.avg_judge_score ?? null, liftPct: null, reason: `Candidate has ${evals}/${MIN_EVALUATIONS_FOR_PROPOSAL} judge grades` }
  }
  const activeScore = active?.avg_judge_score ?? null
  if (activeScore == null || activeScore <= 0 || (active?.total_evaluations ?? 0) < MIN_EVALUATIONS_FOR_PROPOSAL) {
    return { propose: false, candidateScore, activeScore, liftPct: null, reason: 'The active prompt has too few judge grades to compare against' }
  }
  const liftPct = ((candidateScore - activeScore) / activeScore) * 100
  if (liftPct > MIN_SCORE_LIFT_PERCENT) {
    return {
      propose: true,
      candidateScore,
      activeScore,
      liftPct,
      reason: `Scores ${candidateScore.toFixed(2)} against ${activeScore.toFixed(2)} for the active prompt (${liftPct.toFixed(1)}% better over ${evals} grades). Ready for a person to review.`,
    }
  }
  return { propose: false, candidateScore, activeScore, liftPct, reason: `Lift ${liftPct.toFixed(1)}% is below ${MIN_SCORE_LIFT_PERCENT}%` }
}

export interface RolloutPatch {
  trafficPercentage?: number
  isActive?: boolean
  isCandidate?: boolean
}

/**
 * Whether a Prompt Lab change raises exposure (needs approve_prompt_rollout)
 * or only lowers it (allowed directly, still audited).
 */
export function rolloutChange(
  existing: PromptRowLike,
  patch: RolloutPatch,
): { raises: boolean; lowers: boolean } {
  let raises = false
  let lowers = false
  const current = existing.traffic_percentage ?? 0
  if (typeof patch.trafficPercentage === 'number') {
    const next = Math.max(0, Math.min(100, Math.round(patch.trafficPercentage)))
    if (next > current) raises = true
    if (next < current) lowers = true
  }
  if (patch.isActive === true && !existing.is_active) raises = true
  if (patch.isActive === false && existing.is_active) lowers = true
  if (patch.isCandidate === true && !existing.is_candidate && current > 0) raises = true
  if (patch.isCandidate === false && existing.is_candidate) lowers = true
  return { raises, lowers }
}

export interface WeeklyPromptScore {
  stage: string
  prompt_version_id: string | null
  prompt_version: string
  model: string
  week_start: string
  avg_score: number
  eval_count: number
}

export interface PromptDriftAlert {
  stage: string
  promptVersion: string
  promptVersionId: string | null
  model: string
  previousScore: number
  currentScore: number
  dropPct: number
  currentWeek: string
  evalCount: number
  message: string
}

export const DRIFT_DROP_PCT = 10
export const DRIFT_MIN_EVALS = 5

const STAGE_NAME: Record<string, string> = { stage1: 'Quick sort (stage 1)', stage2: 'Deep analysis (stage 2)' }

/**
 * Drift per (stage, prompt version, model): the latest week against the week
 * before, both with at least DRIFT_MIN_EVALS grades. A drop over
 * DRIFT_DROP_PCT is an alert, worded for the console and Slack.
 */
export function promptDriftAlerts(
  rows: readonly WeeklyPromptScore[],
  opts: { dropPct?: number; minEvals?: number } = {},
): PromptDriftAlert[] {
  const dropLimit = opts.dropPct ?? DRIFT_DROP_PCT
  const minEvals = opts.minEvals ?? DRIFT_MIN_EVALS
  const groups = new Map<string, WeeklyPromptScore[]>()
  for (const r of rows) {
    const key = `${r.stage}\u0000${r.prompt_version_id ?? r.prompt_version}\u0000${r.model}`
    const list = groups.get(key) ?? []
    list.push(r)
    groups.set(key, list)
  }
  const out: PromptDriftAlert[] = []
  for (const list of groups.values()) {
    const weeks = [...list].sort((a, b) => String(b.week_start).localeCompare(String(a.week_start)))
    const [current, previous] = weeks
    if (!current || !previous) continue
    if (Number(current.eval_count) < minEvals || Number(previous.eval_count) < minEvals) continue
    if (!(previous.avg_score > 0)) continue
    const dropPct = ((previous.avg_score - current.avg_score) / previous.avg_score) * 100
    if (dropPct <= dropLimit) continue
    const stageName = STAGE_NAME[current.stage] ?? current.stage
    out.push({
      stage: current.stage,
      promptVersion: current.prompt_version,
      promptVersionId: current.prompt_version_id,
      model: current.model,
      previousScore: previous.avg_score,
      currentScore: current.avg_score,
      dropPct,
      currentWeek: current.week_start,
      evalCount: Number(current.eval_count),
      message: `${stageName} prompt ${current.prompt_version} on ${current.model}: judge score fell ${dropPct.toFixed(0)}% this week (${previous.avg_score.toFixed(2)} to ${current.avg_score.toFixed(2)}, ${current.eval_count} grades).`,
    })
  }
  return out.sort((a, b) => b.dropPct - a.dropPct)
}
