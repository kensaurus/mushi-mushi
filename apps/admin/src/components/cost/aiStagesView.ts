/**
 * FILE: apps/admin/src/components/cost/aiStagesView.ts
 * PURPOSE: Pure rules behind the Costs page's AI stages tab: one row per
 *          task, costliest first. Facts only: no model writes these words. The
 *          names are in lib/llmOperations.ts. Tests: aiStagesView.test.ts.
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

export interface AiStagesData {
  stages: StageRow[]
}

/** The task key the server uses: `function:stage`. */
function taskKey(row: Pick<StageRow, 'function_name' | 'stage'>): string {
  return `${row.function_name}:${row.stage}`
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

/** Rows for the table: every stage with calls, costliest first. */
export function stageTableRows(data: AiStagesData): Array<{ key: string; stage: StageRow }> {
  return data.stages
    .map((stage) => ({ key: taskKey(stage), stage }))
    .sort((a, b) => b.stage.cost_usd - a.stage.cost_usd || b.stage.calls - a.stage.calls || a.key.localeCompare(b.key))
}
