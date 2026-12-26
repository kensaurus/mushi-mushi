/**
 * FILE: packages/server/supabase/functions/_shared/credit-bought-db.ts
 * PURPOSE: The reads behind "What the credit bought" (credit-bought.ts). Only the apps the caller can
 *          see are counted: runs and fixes of other apps stay in the meter's unclaimed part. Any read
 *          that fails throws, so the page says it could not be read instead of showing smaller numbers.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { creditBought, periodOf, type AttemptRow, type CreditBought, type DecisionRow, type KeyRow, type ReviewRow } from './credit-bought.ts'
import { isBugFix } from './upkeep-link.ts'

type Db = Pick<SupabaseClient, 'from'>
const CHUNK = 100
const PAGE = 1000
/** Past this many routed runs in one period the numbers would be a floor: refused instead. */
const MAX_DECISIONS = 20_000

const chunks = <T>(list: readonly T[]): T[][] => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, (i + 1) * CHUNK))

function fail(what: string, error: { message?: string } | null): never {
  throw new Error(`credit bought: ${what} read failed: ${error?.message ?? 'no answer'}`)
}

async function inChunks<T>(ids: readonly string[], read: (part: string[]) => PromiseLike<{ data: unknown; error: { message?: string } | null }>, what: string): Promise<T[]> {
  const out: T[] = []
  for (const part of chunks([...new Set(ids)])) {
    const { data, error } = await read(part)
    if (error) fail(what, error)
    out.push(...((data ?? []) as T[]))
  }
  return out
}

/** `keys`: the Cursor keys the caller's apps use. `projectIds`: the apps the caller can see. */
export async function loadCreditBought(db: Db, keys: readonly KeyRow[], projectIds: readonly string[], now = new Date()): Promise<CreditBought> {
  const froms = keys.map((k) => periodOf(k.usage?.resetAt ?? null)?.from).filter((f): f is string => !!f)
  if (keys.length === 0 || projectIds.length === 0 || froms.length === 0) return creditBought({ keys, decisions: [], attempts: [], reviews: [], verifiedAt: new Map(), personDecided: new Set() })
  const since = froms.sort()[0]!

  const decisions: DecisionRow[] = []
  // measure_note comes with the meter repair (20261218270000_run_meter_ends). Read without it where the
  // column is not live yet, as model-router-db.ts loadMeasuredCosts does: a run with no stored end is
  // still not measured then.
  let cols = 'key_id, role, pool, fix_attempt_id, measured_pct, created_at, run_finished_at, measure_note'
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('model_router_decisions')
      .select(cols)
      .in('key_id', keys.map((k) => k.id))
      .in('project_id', projectIds)
      .gte('created_at', since)
      .lte('created_at', now.toISOString())
      .order('created_at', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error && cols.includes('measure_note') && /measure_note/.test(error.message ?? '')) {
      cols = cols.replace(', measure_note', '')
      from -= PAGE
      continue
    }
    if (error) fail('routed runs', error)
    const page = (data ?? []) as unknown as DecisionRow[]
    decisions.push(...page)
    if (page.length < PAGE) break
    if (decisions.length >= MAX_DECISIONS) throw new Error('credit bought: too many routed runs to count in one period')
  }

  const attemptCols = 'id, agent, report_id, pr_url, pr_state, merged_at, shipped_at, merged_via_pr_number, created_at'
  const routedIds = decisions.map((d) => d.fix_attempt_id).filter((id): id is string => !!id)
  const routed = await inChunks<AttemptRow>(routedIds, (part) => db.from('fix_attempts').select(attemptCols).in('id', part), 'fixes')
  // The period's other attempts, for the "not routed" group.
  const loose: AttemptRow[] = []
  for (const part of chunks(projectIds)) {
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await db.from('fix_attempts').select(attemptCols).in('project_id', part).gte('created_at', since).order('id').range(from, from + PAGE - 1)
      if (error) fail('fixes of the period', error)
      const page = (data ?? []) as Array<AttemptRow & { agent?: string | null }>
      loose.push(...page.filter(isBugFix))
      if (page.length < PAGE) break
    }
  }
  const attempts = [...new Map([...loose, ...routed].map((a) => [a.id, a])).values()]

  const routedSet = [...new Set(routedIds)]
  const [reviews, decided, verified] = await Promise.all([
    inChunks<ReviewRow>(routedSet, (part) => db.from('fix_reviews').select('fix_attempt_id, verdict, completed_at').in('fix_attempt_id', part).eq('status', 'completed'), 'reviews'),
    inChunks<{ fix_attempt_id: string }>(routedSet, (part) => db.from('fix_hold_decisions').select('fix_attempt_id').in('fix_attempt_id', part).eq('evidence', 'person_verified'), 'hold decisions'),
    inChunks<{ id: string; verified_at: string | null }>(
      routed.map((a) => a.report_id),
      (part) => db.from('reports').select('id, verified_at').in('id', part).eq('status', 'verified'),
      'verified reports',
    ),
  ])
  return creditBought({
    keys,
    decisions,
    attempts,
    reviews,
    verifiedAt: new Map(verified.map((r) => [r.id, r.verified_at ?? ''])),
    personDecided: new Set(decided.map((d) => d.fix_attempt_id)),
  })
}
