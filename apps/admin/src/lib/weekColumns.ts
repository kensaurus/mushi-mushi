/**
 * FILE: apps/admin/src/lib/weekColumns.ts
 * PURPOSE: The weeks of the triage grading as columns. The server sends only weeks that have grades, so a
 *          month without any would stand as no gap at all; here every week between the first and the last
 *          one has its place, empty when nothing was graded.
 */

import { formatChartDayLabel } from '../components/charts/chartAxis'
import type { PartColumn } from '../components/charts/PartColumns'

const WEEK_MS = 7 * 86_400_000

export interface GradedWeek {
  /** The first day of the week, "2026-12-21". */
  weekStart: string
  graded: number
  agreed: number
}

export function weekColumns(weeks: readonly GradedWeek[]): PartColumn[] {
  const by = new Map<number, GradedWeek>()
  for (const w of weeks) {
    const t = Date.parse(w.weekStart)
    if (Number.isFinite(t)) by.set(t, w)
  }
  if (by.size === 0) return []
  const last = Math.max(...by.keys())
  const out: PartColumn[] = []
  for (let t = Math.min(...by.keys()); t <= last; t += WEEK_MS) {
    const day = new Date(t).toISOString().slice(0, 10)
    out.push({ id: day, label: formatChartDayLabel(day), whole: by.get(t)?.graded ?? 0, part: by.get(t)?.agreed ?? 0 })
  }
  return out
}
