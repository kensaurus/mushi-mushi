/**
 * FILE: apps/admin/src/components/prompt-lab/promptDrift.ts
 * PURPOSE: Weekly judge score per (stage, prompt version, model) as one row
 *          each, newest week against the week before (ADR 0089). The server
 *          sends the weeks and the plain-words alerts
 *          (GET /v1/admin/prompt-lab/drift); this only shapes the table.
 */

export interface WeeklyPromptScore {
  stage: string
  prompt_version_id: string | null
  prompt_version: string | null
  model: string | null
  week_start: string
  avg_score: number
  eval_count: number
}

export interface PromptDriftAlert {
  stage: string
  promptVersion: string
  model: string
  previousScore: number
  currentScore: number
  dropPct: number
  message: string
}

export interface PromptDriftData {
  projectId: string | null
  weeks: WeeklyPromptScore[]
  alerts: PromptDriftAlert[]
}

export interface PromptDriftRow {
  key: string
  stage: string
  version: string
  model: string
  latestWeek: string
  latestScore: number
  latestGrades: number
  previousScore: number | null
  /** Signed change in score points, newest minus previous. */
  change: number | null
}

export function promptDriftRows(weeks: readonly WeeklyPromptScore[] | null | undefined): PromptDriftRow[] {
  const groups = new Map<string, WeeklyPromptScore[]>()
  for (const w of weeks ?? []) {
    const key = `${w.stage}|${w.prompt_version_id ?? w.prompt_version ?? '?'}|${w.model ?? '?'}`
    ;(groups.get(key) ?? groups.set(key, []).get(key)!).push(w)
  }
  const rows: PromptDriftRow[] = []
  for (const [key, list] of groups) {
    const sorted = [...list].sort((a, b) => b.week_start.localeCompare(a.week_start))
    const [latest, previous] = sorted
    rows.push({
      key,
      stage: latest.stage,
      version: latest.prompt_version ?? 'unknown version',
      model: latest.model ?? 'unknown model',
      latestWeek: latest.week_start,
      latestScore: latest.avg_score,
      latestGrades: latest.eval_count,
      previousScore: previous ? previous.avg_score : null,
      change: previous ? Math.round((latest.avg_score - previous.avg_score) * 1000) / 1000 : null,
    })
  }
  return rows.sort((a, b) => a.stage.localeCompare(b.stage) || b.latestWeek.localeCompare(a.latestWeek) || a.version.localeCompare(b.version))
}

/** "up 0.04", "down 0.10", "no change", or "first week". */
export function changeWords(change: number | null): string {
  if (change == null) return 'first week'
  if (Math.abs(change) < 0.005) return 'no change'
  return `${change > 0 ? 'up' : 'down'} ${Math.abs(change).toFixed(2)}`
}
