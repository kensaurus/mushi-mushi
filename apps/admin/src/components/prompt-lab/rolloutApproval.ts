/**
 * FILE: apps/admin/src/components/prompt-lab/rolloutApproval.ts
 * PURPOSE: What the approval dialog says and allows for one prompt version
 *          (ADR 0089). Giving a version traffic or making it active needs a
 *          golden-set check of this exact text that scores at or above the
 *          prompt in use; without one, only an owner can approve, with a
 *          written reason. The server enforces the same rule
 *          (approve_prompt_rollout); this keeps the console from offering a
 *          button the server will refuse.
 */

export interface PromptEvalRun {
  id: string
  prompt_version_id: string | null
  content_hash: string
  stage: string
  version: string
  model: string
  case_count: number
  passed_count: number
  score: number
  min_score: number
  baseline_version: string | null
  baseline_score: number | null
  passed: boolean
  created_at: string
}

export interface PromptProposal {
  id: string
  project_id: string
  stage: string
  candidate_version_id: string
  active_version_id: string | null
  candidate_score: number
  active_score: number | null
  candidate_evals: number
  lift_pct: number | null
  reason: string
  status: string
  created_at: string
}

export interface PromptGovernanceData {
  evalRuns: PromptEvalRun[]
  proposals: PromptProposal[]
}

type RolloutCheckStatus = 'none' | 'stale' | 'passed' | 'failed'

export interface RolloutApprovalState {
  status: RolloutCheckStatus
  /** One plain sentence for the dialog's status line. */
  line: string
  /** True when approving needs an owner's written reason. */
  needsReason: boolean
  /** The run to cite when approving (also for an override, as evidence). */
  evalRunId: string | null
}

/** A golden-set check older than this must be run again before approval. @internal Exported for tests. */
export const CHECK_MAX_AGE_DAYS = 30
export const MIN_REASON_CHARS = 10

const pct = (n: number) => n.toFixed(2)

export function rolloutApprovalState(
  prompt: { id: string; content_hash?: string | null },
  run: PromptEvalRun | null | undefined,
  now: number = Date.now(),
): RolloutApprovalState {
  if (!run || run.prompt_version_id !== prompt.id || (prompt.content_hash && run.content_hash !== prompt.content_hash)) {
    return {
      status: 'none',
      line: 'This version has no golden-set check yet. Run the check before you approve.',
      needsReason: true,
      evalRunId: null,
    }
  }
  const ageDays = (now - new Date(run.created_at).getTime()) / 86_400_000
  if (ageDays > CHECK_MAX_AGE_DAYS) {
    return {
      status: 'stale',
      line: `The last check is older than ${CHECK_MAX_AGE_DAYS} days. Run it again before you approve.`,
      needsReason: true,
      evalRunId: null,
    }
  }
  const against = run.baseline_score != null
    ? `the prompt in use scored ${pct(run.baseline_score)}`
    : 'there is no prompt in use to compare with'
  if (run.passed) {
    return {
      status: 'passed',
      line: `Check passed: ${pct(run.score)} on ${run.passed_count} of ${run.case_count} cases; ${against}.`,
      needsReason: false,
      evalRunId: run.id,
    }
  }
  const why = run.score < run.min_score
    ? `below the floor of ${pct(run.min_score)}`
    : `below the prompt in use (${pct(run.baseline_score ?? 0)})`
  return {
    status: 'failed',
    line: `Check did not pass: ${pct(run.score)}, ${why}. Fix the prompt, or an owner can approve with a written reason.`,
    needsReason: true,
    evalRunId: run.id,
  }
}

/** The newest run for each version id. */
export function latestRunByVersion(runs: readonly PromptEvalRun[] | null | undefined): Map<string, PromptEvalRun> {
  const out = new Map<string, PromptEvalRun>()
  for (const r of runs ?? []) {
    if (!r.prompt_version_id) continue
    const cur = out.get(r.prompt_version_id)
    if (!cur || cur.created_at < r.created_at) out.set(r.prompt_version_id, r)
  }
  return out
}

/** Whether a traffic change raises exposure (needs approval) or lowers it (saved directly). */
export function trafficNeedsApproval(current: number, next: number): boolean {
  return Math.round(next) > Math.round(current)
}
