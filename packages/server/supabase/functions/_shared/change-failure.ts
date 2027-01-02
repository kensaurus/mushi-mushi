/**
 * FILE: packages/server/supabase/functions/_shared/change-failure.ts
 * PURPOSE: Change failure rate per model and report source (ADR 0122; DORA's
 *          change failure rate): of the fixes that shipped in the last 30
 *          days, how many led to a regression within 7 days of shipping.
 *
 *          shipped   fix_attempts.shipped_at in the window (ADR 0119)
 *          failed    a fix_regressions row for the attempt, created within
 *                    7 days of shipped_at (CI red on the merge, the report
 *                    reopened, or a new report in a file the fix changed)
 *          watching  shipped less than 7 days ago with no regression yet;
 *                    left out of the rate until its watch ends
 *
 *          A fix counts for its model only when its own diff shipped: its own
 *          merge, or a batch that carried it unchanged (ADR 0119). A fix a
 *          batch changed counts under "changed in a batch".
 *
 *          Read-only and shown on Health > Safety. It does not demote a model
 *          (ADR 0102's model record does that from holds and reverts).
 *          Not covered yet: a new Sentry issue on a file the fix touched.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { isBugFix } from './upkeep-link.ts'
import { readRows } from './paged-read.ts'

const CFR_WINDOW_DAYS = 30
const CFR_WATCH_DAYS = 7
const DAY_MS = 24 * 3600_000

interface ShippedFix {
  id: string
  model: string | null
  /** The diff that shipped is the attempt's own (own merge, or a batch that carried it as is). */
  ownDiff: boolean
  shippedAt: string
  /** reports.source; null = the widget (the column's default). */
  source: string | null
}

interface CfrRow {
  model: string
  source: string
  shipped: number
  failed: number
  watching: number
  /** failed / (shipped - watching); null while nothing has finished its watch. */
  rate: number | null
}

const BATCH_CHANGED = 'changed in a batch'
const UNKNOWN_MODEL = 'unknown'

/**
 * Pure: one row per model and source, worst rate first.
 * @internal Exported for tests.
 */
export function changeFailureRows(fixes: readonly ShippedFix[], regressions: ReadonlyArray<{ fix_attempt_id: string; created_at: string }>, now: Date): CfrRow[] {
  const firstRegression = new Map<string, number>()
  for (const r of regressions) {
    const t = Date.parse(r.created_at)
    const prev = firstRegression.get(r.fix_attempt_id)
    if (Number.isFinite(t) && (prev == null || t < prev)) firstRegression.set(r.fix_attempt_id, t)
  }
  const rows = new Map<string, CfrRow>()
  for (const f of fixes) {
    const shipped = Date.parse(f.shippedAt)
    if (!Number.isFinite(shipped)) continue
    const model = !f.ownDiff ? BATCH_CHANGED : f.model?.trim() || UNKNOWN_MODEL
    const source = f.source ?? 'widget'
    const key = `${model}\u0000${source}`
    const row = rows.get(key) ?? { model, source, shipped: 0, failed: 0, watching: 0, rate: null }
    row.shipped++
    const reg = firstRegression.get(f.id)
    if (reg != null && reg >= shipped && reg - shipped <= CFR_WATCH_DAYS * DAY_MS) row.failed++
    else if (now.getTime() - shipped < CFR_WATCH_DAYS * DAY_MS) row.watching++
    rows.set(key, row)
  }
  for (const row of rows.values()) {
    const settled = row.shipped - row.watching
    row.rate = settled > 0 ? row.failed / settled : null
  }
  return [...rows.values()].sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1) || b.shipped - a.shipped || a.model.localeCompare(b.model))
}

/** The app's rows, or null when a read failed (never a rate of 0 from an unread table). */
export async function changeFailureFor(db: SupabaseClient, projectId: string, now: Date): Promise<{ windowDays: number; watchDays: number; rows: CfrRow[] } | null> {
  const since = new Date(now.getTime() - CFR_WINDOW_DAYS * DAY_MS).toISOString()
  const { data: atts, error } = await readRows('fix_attempts', (count) => db
    .from('fix_attempts')
    .select('id, agent, llm_model, shipped_at, merged_at, shipped_as_is, report_id', { count })
    .eq('project_id', projectId)
    .gte('shipped_at', since))
  if (error) return null
  const attempts = ((atts ?? []) as Array<{ id: string; agent?: string | null; llm_model: string | null; shipped_at: string; merged_at: string | null; shipped_as_is: boolean | null; report_id: string | null }>).filter(isBugFix)
  const reportIds = [...new Set(attempts.map((a) => a.report_id).filter((id): id is string => Boolean(id)))]
  const sources = new Map<string, string | null>()
  for (let i = 0; i < reportIds.length; i += 200) {
    const { data, error: repErr } = await db.from('reports').select('id, source').in('id', reportIds.slice(i, i + 200))
    if (repErr) return null
    for (const r of (data ?? []) as Array<{ id: string; source: string | null }>) sources.set(r.id, r.source)
  }
  const { data: regs, error: regErr } = await readRows('fix_regressions', (count) => db.from('fix_regressions').select('fix_attempt_id, created_at', { count }).eq('project_id', projectId).gte('created_at', since))
  if (regErr) return null
  const fixes: ShippedFix[] = attempts.map((a) => ({
    id: a.id,
    model: a.llm_model,
    ownDiff: a.merged_at != null || a.shipped_as_is === true,
    shippedAt: a.shipped_at,
    source: a.report_id ? sources.get(a.report_id) ?? null : null,
  }))
  return { windowDays: CFR_WINDOW_DAYS, watchDays: CFR_WATCH_DAYS, rows: changeFailureRows(fixes, (regs ?? []) as Array<{ fix_attempt_id: string; created_at: string }>, now) }
}
