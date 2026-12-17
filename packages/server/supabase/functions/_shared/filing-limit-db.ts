/**
 * FILE: packages/server/supabase/functions/_shared/filing-limit-db.ts
 * PURPOSE: The reads and the claim behind filing-limit.ts (ADR 0145, Proposed).
 *
 *   claimFiling      one of the app's places for today, claimed atomically (scoped_rate_limit_claim, so
 *                    two filings at once never both take the last one). Unreadable: refused.
 *   detectorsFor     each detector's record over every app of the owner: one app alone has too few.
 *   foundNotFiled    an audit run's findings that no report was filed from.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { allowedPerDay, AUDIT_FILE_RATE_SCOPE, DETECTOR_WINDOW_DAYS, detectorRecords, FILING_WINDOW_DAYS, type DetectorRecord, type DetectorRow } from './filing-limit.ts'
import { auditFindingCount } from './skill-audit-steps.ts'

type Db = Pick<SupabaseClient, 'from' | 'rpc'>
const PAGE = 1000

/** Reports the app verifiably closed in the window: a fix shipped and did not come back, or someone verified it. Null: not read. */
async function closedInWindow(db: Db, projectId: string, now: Date): Promise<number | null> {
  const since = new Date(now.getTime() - FILING_WINDOW_DAYS * 86_400_000).toISOString()
  const [shipped, verified] = await Promise.all([
    db.from('fix_attempts').select('report_id').eq('project_id', projectId).gte('shipped_at', since).is('regressed_at', null).limit(PAGE),
    db.from('reports').select('id').eq('project_id', projectId).eq('status', 'verified').or(`closed_at.gte.${since},verified_at.gte.${since}`).limit(PAGE),
  ])
  if (shipped.error || verified.error) return null
  return new Set([
    ...((shipped.data ?? []) as Array<{ report_id: string | null }>).map((r) => r.report_id),
    ...((verified.data ?? []) as Array<{ id: string }>).map((r) => r.id),
  ].filter(Boolean)).size
}

export type FilingOutcome = { ok: true } | { ok: false; code: 'FILING_LIMIT'; allowedToday: number; closedPerDay: number } | { ok: false; code: 'UNAVAILABLE' }

export async function claimFiling(db: Db, projectId: string, now = new Date()): Promise<FilingOutcome> {
  const closed = await closedInWindow(db, projectId, now)
  if (closed === null) return { ok: false, code: 'UNAVAILABLE' }
  const allowedToday = allowedPerDay(closed)
  const { error } = await db.rpc('scoped_rate_limit_claim', { p_user_id: projectId, p_scope: AUDIT_FILE_RATE_SCOPE, p_max_per_window: allowedToday, p_window: '24 hours' })
  if (!error) return { ok: true }
  if (!(error.message ?? '').includes('rate_limit_exceeded')) return { ok: false, code: 'UNAVAILABLE' }
  return { ok: false, code: 'FILING_LIMIT', allowedToday, closedPerDay: Math.round((closed / FILING_WINDOW_DAYS) * 10) / 10 }
}

/** Every detector's record across the apps of this app's owner; null when it could not be read. */
export async function detectorsFor(db: Db, projectId: string, opts: { detector?: string; now?: Date } = {}): Promise<DetectorRecord[] | null> {
  const now = opts.now ?? new Date()
  const { data: app, error: appError } = await db.from('projects').select('owner_id').eq('id', projectId).maybeSingle()
  if (appError) return null
  const owner = (app as { owner_id?: string | null } | null)?.owner_id
  let ids = [projectId]
  if (owner) {
    const { data, error } = await db.from('projects').select('id').eq('owner_id', owner).limit(200)
    if (error) return null
    ids = ((data ?? []) as Array<{ id: string }>).map((p) => p.id)
  }
  const rows: DetectorRow[] = []
  for (let from = 0; ; from += PAGE) {
    let q = db
      .from('reports')
      .select('id, detector, status, closed_reason, created_at')
      .in('project_id', ids)
      .not('detector', 'is', null)
      .gte('created_at', new Date(now.getTime() - DETECTOR_WINDOW_DAYS * 86_400_000).toISOString())
    if (opts.detector) q = q.eq('detector', opts.detector)
    const { data, error } = await q.order('id', { ascending: true }).range(from, from + PAGE - 1)
    if (error) return null
    const page = (data ?? []) as DetectorRow[]
    rows.push(...page)
    if (page.length < PAGE) return detectorRecords(rows, now)
  }
}

/** Of what an audit run found, how many have no report; null when it was not an audit or could not be read. */
export async function foundNotFiled(db: Db, run: { id: string; project_id: string }, answers: ReadonlyArray<string | null | undefined>): Promise<number | null> {
  const counts = answers.map((a) => (a ? auditFindingCount(a) : null)).filter((n): n is number => n !== null)
  if (counts.length === 0) return null
  const { count, error } = await db.from('reports').select('id', { count: 'exact', head: true }).eq('project_id', run.project_id).eq('custom_metadata->evidence->>run_id', run.id)
  return error ? null : Math.max(0, counts.reduce((a, b) => a + b, 0) - (count ?? 0))
}
