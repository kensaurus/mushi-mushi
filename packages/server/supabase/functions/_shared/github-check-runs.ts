/** Which check runs of a commit still count: older workflow runs and replaced checks are left out. Pure, no GitHub calls. */

export interface CheckRunLike {
  name?: string | null
  status: string | null
  conclusion: string | null
  started_at?: string | null
  completed_at?: string | null
  /** For Actions jobs: .../actions/runs/<run id>/job/<job id>. */
  details_url?: string | null
  app?: { id?: number | null; slug?: string | null } | null
  check_suite?: { id?: number | null } | null
}

/** One Actions workflow run on a commit, as `actions/runs?head_sha=` returns it. */
export interface WorkflowRunOnHead {
  id: number
  workflow_id: number | null
  /** Latest check suite of this run. Older attempts keep their own suite id. */
  check_suite_id: number | null
  created_at: string | null
}

function actionsRunId(r: CheckRunLike): string | null {
  return r.details_url?.match(/\/actions\/runs\/(\d+)/)?.[1] ?? null
}

function actionsRunNumericId(r: CheckRunLike): number | null {
  const s = actionsRunId(r)
  if (!s) return null
  const n = Number(s)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/**
 * Workflow run ids that are not the newest run of their workflow on this
 * commit. GitHub's merge box scores only that newest run. An older run
 * (a cancelled duplicate, a failed run replaced by a re-run that started
 * before the failure was recorded) stays on the check-run list forever.
 */
export function supersededWorkflowRunIds(runs: readonly WorkflowRunOnHead[]): Set<number> {
  const newest = new Map<number, WorkflowRunOnHead>()
  const dead = new Set<number>()
  for (const run of runs) {
    if (!Number.isSafeInteger(run.id) || run.id <= 0) continue
    const wf = run.workflow_id
    if (wf == null || !Number.isSafeInteger(wf) || wf <= 0) continue
    const prev = newest.get(wf)
    if (!prev) {
      newest.set(wf, run)
      continue
    }
    if (prev.id === run.id) continue
    if (workflowRunIsNewer(run, prev)) {
      dead.add(prev.id)
      newest.set(wf, run)
    } else {
      dead.add(run.id)
    }
  }
  return dead
}

function workflowRunIsNewer(a: WorkflowRunOnHead, b: WorkflowRunOnHead): boolean {
  const ta = Date.parse(a.created_at ?? '')
  const tb = Date.parse(b.created_at ?? '')
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta > tb
  return a.id > b.id
}

/**
 * Drop check runs that belong to an older Actions run of the same workflow.
 * A check with no Actions run id is kept (another app, or a run we could
 * not place). Two different workflows that share a job name both stay.
 */
export function withoutSupersededWorkflowRuns<T extends CheckRunLike>(
  checks: readonly T[],
  runs: readonly WorkflowRunOnHead[],
): T[] {
  const deadRuns = supersededWorkflowRunIds(runs)
  if (deadRuns.size === 0) return [...checks]
  const deadSuites = new Set<number>()
  for (const run of runs) {
    if (deadRuns.has(run.id) && run.check_suite_id != null && run.check_suite_id > 0) deadSuites.add(run.check_suite_id)
  }
  return checks.filter((c) => {
    const runId = actionsRunNumericId(c)
    if (runId != null && deadRuns.has(runId)) return false
    const suite = c.check_suite?.id
    if (typeof suite === 'number' && deadSuites.has(suite)) return false
    return true
  })
}

/**
 * Whether `later` re-ran the check `earlier` stands for: the same name from
 * the same app, and either the same Actions run (a re-run attempt) or started
 * after `earlier` finished. Two workflows with a job of the same name run side
 * by side on one push, so neither supersedes the other and a red one stays red.
 */
function supersedes(later: CheckRunLike, earlier: CheckRunLike): boolean {
  if ((later.name ?? '') !== (earlier.name ?? '') || !later.name) return false
  if ((later.app?.id ?? later.app?.slug ?? null) !== (earlier.app?.id ?? earlier.app?.slug ?? null)) return false
  const t = (s: string | null | undefined) => (s ? Date.parse(s) : NaN)
  const laterStart = t(later.started_at)
  if (!Number.isFinite(laterStart)) return false
  const runA = actionsRunId(later)
  const runB = actionsRunId(earlier)
  if (runA && runB && runA === runB) return laterStart > t(earlier.started_at) || !Number.isFinite(t(earlier.started_at))
  const earlierDone = t(earlier.completed_at)
  return Number.isFinite(earlierDone) && laterStart >= earlierDone
}

/**
 * Drop check runs a later run of the same check replaced. GitHub lists every
 * run of a head, so a failed run and its green re-run both come back, even
 * with `filter=latest` when they sit in different check suites (report
 * 9e2ec6f0: yen-yen#364 read "CI failed" while GitHub said CLEAN).
 */
export function currentCheckRuns<T extends CheckRunLike>(all: T[]): T[] {
  return all.filter((r) => !all.some((other) => other !== r && supersedes(other, r)))
}
