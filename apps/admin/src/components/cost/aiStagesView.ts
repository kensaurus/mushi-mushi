/**
 * FILE: apps/admin/src/components/cost/aiStagesView.ts
 * PURPOSE: Pure rules behind the Costs page's AI stages tab (local models P0,
 *          release 9): plain names for each AI task, one row per task with
 *          its shadow evidence beside it, and the sentence that says how far
 *          a local model is from being worth asking about. Facts only: no
 *          model writes these words. Tests: aiStagesView.test.ts.
 */

/** @internal Exported for tests. */
export interface StageRow {
  function_name: string
  stage: string
  calls: number
  failed: number
  cost_usd: number
  unpriced: number
  p50_ms: number | null
  p95_ms: number | null
  models: string[] | null
  local_calls: number
}

/** @internal Exported for tests. */
export interface ShadowRow {
  task: string
  model: string
  runs: number
  valid_runs: number
  compared: number
  agreed: number
  p50_ms: number | null
  p95_ms: number | null
  last_at: string | null
  lowerBound: number | null
  enough: boolean
  floor: number | null
}

export interface TaskPolicy {
  mode: 'cloud' | 'shadow'
  model: string
}

export interface AiStagesData {
  stages: StageRow[]
  shadow: ShadowRow[]
  queued: number
  policies: Record<string, TaskPolicy>
  localTasks: string[]
  neverLocal: string[]
  minEvidence: number
  flagOn: boolean
  canEdit: boolean
}

const TASK_NAMES: Record<string, string> = {
  'fast-filter:stage1': 'Quick check',
  'classify-report:stage2': 'Classify',
  'classify-report:vision': 'Screenshot read',
  'judge-batch:judge': 'Judge',
  'agent-pr-review:pr_review': 'PR review',
  'fix-worker:fix': 'Fix',
  'mistake-clusterer:cluster-coherence': 'Cluster check',
  'intelligence-report:digest': 'Weekly digest',
  'api:ux-scorecard': 'Screen scores',
  'api:ux-scorecard-group': 'Screen scores (groups)',
}

/** The task key the server uses: `function:stage`. */
function taskKey(row: Pick<StageRow, 'function_name' | 'stage'>): string {
  return `${row.function_name}:${row.stage}`
}

/** A person's name for a task; embeddings say whose they are. */
export function taskLabel(key: string): string {
  const named = TASK_NAMES[key]
  if (named) return named
  const [fn, stage] = key.split(':')
  if (stage === 'embedding') return `Embeddings (${fn})`
  return key
}

/** Milliseconds as a short duration: 840 ms, 4.1 s, 2 min. */
export function formatMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '–'
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
  return `${Math.round(ms / 60_000)} min`
}

/** Where a task's calls ran, in words. */
export function whereLabel(row: StageRow): string {
  if (!row.calls) return '–'
  if (row.local_calls === 0) return 'Cloud'
  if (row.local_calls === row.calls) return 'Local'
  return `Cloud and local (${row.local_calls} local)`
}

/**
 * How far a local model's shadow runs are from a decision, in one sentence.
 * Agreement with the current model is called agreement, never accuracy.
 */
export function shadowVerdict(row: ShadowRow, minEvidence: number): string {
  if (row.compared === 0) {
    return row.runs > 0 ? `${row.runs} run(s), none with a usable answer yet` : 'No shadow runs yet'
  }
  const agree = `Agrees on ${row.agreed} of ${row.compared}`
  const bound = row.lowerBound != null ? ` (at least ${Math.round(row.lowerBound * 100)}%, 90% sure)` : ''
  if (!row.enough) return `${agree}${bound}. ${minEvidence - row.compared} more needed before Mushi Mushi suggests anything.`
  if (row.floor != null && row.lowerBound != null && row.lowerBound >= row.floor) {
    return `${agree}${bound}: clears the ${Math.round(row.floor * 100)}% bar. Switching stays your decision.`
  }
  return `${agree}${bound}: under the ${row.floor != null ? `${Math.round(row.floor * 100)}% ` : ''}bar. Keep the cloud model.`
}

/** Rows for the table: every stage with calls, plus local tasks that only have shadow runs, costliest first. */
export function stageTableRows(data: Pick<AiStagesData, 'stages' | 'shadow'>): Array<{ key: string; stage: StageRow | null; shadow: ShadowRow[] }> {
  const byKey = new Map<string, { key: string; stage: StageRow | null; shadow: ShadowRow[] }>()
  for (const s of data.stages) byKey.set(taskKey(s), { key: taskKey(s), stage: s, shadow: [] })
  for (const h of data.shadow) {
    const entry = byKey.get(h.task) ?? { key: h.task, stage: null, shadow: [] }
    entry.shadow.push(h)
    byKey.set(h.task, entry)
  }
  return [...byKey.values()].sort((a, b) => (b.stage?.cost_usd ?? 0) - (a.stage?.cost_usd ?? 0) || (b.stage?.calls ?? 0) - (a.stage?.calls ?? 0) || a.key.localeCompare(b.key))
}

/** A local model tag as the server accepts it (ai-task-policy.ts LOCAL_MODEL_TAG_RE). */
export const LOCAL_MODEL_TAG_RE = /^(?!.*\.\.)(?!.*:\/\/)[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/
