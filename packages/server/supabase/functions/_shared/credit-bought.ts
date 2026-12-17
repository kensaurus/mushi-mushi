/**
 * FILE: packages/server/supabase/functions/_shared/credit-bought.ts
 * PURPOSE: What each Cursor account's credit bought this period (owner's request, 2026-12-17): the
 *          credit used, then the fixes written, approved, shipped and confirmed, counted as pull
 *          requests (one PR can take several attempts), and what is stuck and why. Pure; the reads are
 *          credit-bought-db.ts.
 *
 *          Credit is a percent of a pool's meter (cursor-usage.ts: `first` and `other`, each its own
 *          cap). Two pools are never added together. A routed run's share is `measured_pct`
 *          (model-router-meter.ts): the pool's rise while it ran, split by run time, so other use of
 *          the account in that time lands on it too. It is an upper bound. A run counts as measured only
 *          when its end was stored and the meter repair left no `measure_note` on it (end_unknown,
 *          shared_window); every other run is "not measured", never 0. A pool whose untrusted points
 *          outweigh its trusted ones has no split at all (runs with no stored end took most of two pools). The part of the rise not linked to a run (audits, which are not
 *          recorded per run, and other use of the account) is its own number, never called waste.
 *
 *          The rules are the ones other pages use: shipped is fix-report-truth.ts isAttemptMerged,
 *          whatever route merged it; confirmed is N4's (promise-health.ts confirmed_after_ship: the
 *          report reads verified, not before the fix shipped); approved is the AI review's `merge`
 *          verdict; held is fold-holds.ts isHeldVerdict.
 */

import { isAttemptMerged } from './fix-report-truth.ts'
import { isHeldVerdict } from './fold-holds.ts'

export type CreditPool = 'first' | 'other'
export const CREDIT_ROLES = ['write', 'review', 'plan'] as const
export type CreditRole = (typeof CREDIT_ROLES)[number]

export interface KeyRow {
  id: string
  label: string | null
  /** byok_keys.usage_reading, as stored; null: never read. */
  usage: { first: number | null; other: number | null; resetAt: string | null } | null
}

export interface DecisionRow {
  key_id: string | null
  role: string
  pool: string | null
  fix_attempt_id: string | null
  measured_pct: number | string | null
  created_at: string
  run_finished_at?: string | null
  /** The meter repair's mark: the share is not to be trusted. */
  measure_note?: string | null
}

export interface AttemptRow {
  id: string
  report_id: string
  pr_url: string | null
  pr_state: string | null
  merged_at: string | null
  shipped_at: string | null
  merged_via_pr_number: number | null
  created_at: string
}

export interface ReviewRow {
  fix_attempt_id: string
  verdict: string | null
  completed_at: string | null
}

export interface PoolSpend {
  /** The pool's meter now, percent of its plan; null: not read. */
  meter: number | null
  /** Measured shares by role, percent points of the same pool. */
  byRole: Record<CreditRole, number>
  measured: number
  /** The rise not linked to a run (audits, other use); null when the meter was not read. */
  unclaimed: number | null
  /** Runs in this pool with a trusted share, and without one. */
  runs: { measured: number; notMeasured: number }
  /** Points on runs whose share is not trusted (no stored end, or a repair mark). */
  untrusted: number
  /** The untrusted points outweigh the trusted ones: no split is shown. */
  notMeasured: boolean
  /** Measured points of this pool per shipped fix; null with nothing shipped. */
  perShipped: number | null
}

export interface AccountBought {
  keyId: string
  label: string | null
  /** The period this account is in: from a month before its reset to the reset. Null: no reading. */
  period: { from: string; to: string } | null
  pools: Record<CreditPool, PoolSpend> | null
  /** Routed runs by role, and how many of them have a measured share. */
  runs: Record<CreditRole, { routed: number; measured: number; endUnknown: number; tooLow: number }>
  funnel: { attempts: number; noPr: number; written: number; approved: number; shipped: number; confirmed: number }
  stuck: { approvedNotMerged: number; waitingForOwner: number; closedUnmerged: number }
}

export interface CreditBought {
  accounts: AccountBought[]
  /** Fix attempts in the widest period with no routing row: their credit is not known. */
  notRouted: { attempts: number; prs: number }
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN
  return Number.isFinite(n) ? n : null
}

/** A month before the reset, in UTC: the meter's cycle. */
export function periodOf(resetAt: string | null): { from: string; to: string } | null {
  const to = resetAt ? new Date(resetAt) : null
  if (!to || !Number.isFinite(to.getTime())) return null
  const from = new Date(to)
  from.setUTCMonth(from.getUTCMonth() - 1)
  return { from: from.toISOString(), to: to.toISOString() }
}

const inPeriod = (at: string, p: { from: string; to: string }) => {
  const t = Date.parse(at)
  return t >= Date.parse(p.from) && t < Date.parse(p.to)
}

const emptyRoles = (): Record<CreditRole, number> => ({ write: 0, review: 0, plan: 0 })
const isRole = (r: string): r is CreditRole => (CREDIT_ROLES as readonly string[]).includes(r)
const isPool = (p: string | null): p is CreditPool => p === 'first' || p === 'other'
const round = (n: number) => Math.round(n * 10) / 10

/** The newest completed review's verdict per attempt. */
function latestVerdicts(reviews: readonly ReviewRow[]): Map<string, string> {
  const best = new Map<string, ReviewRow>()
  for (const r of reviews) {
    if (!r.completed_at || !r.verdict) continue
    const had = best.get(r.fix_attempt_id)
    if (!had || Date.parse(r.completed_at) > Date.parse(had.completed_at!)) best.set(r.fix_attempt_id, r)
  }
  return new Map([...best].map(([id, r]) => [id, r.verdict!]))
}

export function creditBought(input: {
  keys: readonly KeyRow[]
  decisions: readonly DecisionRow[]
  attempts: readonly AttemptRow[]
  reviews: readonly ReviewRow[]
  /** Report id → when it was verified ('' when the time was not written); only reports that read verified. */
  verifiedAt: ReadonlyMap<string, string>
  /** Held attempts a verified person decided (fix_hold_decisions). */
  personDecided: ReadonlySet<string>
}): CreditBought {
  const attempts = new Map(input.attempts.map((a) => [a.id, a]))
  const verdicts = latestVerdicts(input.reviews)
  const routed = new Set(input.decisions.map((d) => d.fix_attempt_id).filter((id): id is string => !!id))

  const accounts = input.keys.map((k): AccountBought => {
    const period = periodOf(k.usage?.resetAt ?? null)
    const mine = period ? input.decisions.filter((d) => d.key_id === k.id && inPeriod(d.created_at, period)) : []
    const runs = Object.fromEntries(CREDIT_ROLES.map((r) => [r, { routed: 0, measured: 0, endUnknown: 0, tooLow: 0 }])) as AccountBought['runs']
    const spend = { first: emptyRoles(), other: emptyRoles() }
    const poolRuns = { first: { measured: 0, notMeasured: 0 }, other: { measured: 0, notMeasured: 0 } }
    const untrusted = { first: 0, other: 0 }
    for (const d of mine) {
      if (!isRole(d.role)) continue
      runs[d.role].routed++
      if (d.measure_note === 'end_unknown') runs[d.role].endUnknown++
      if (d.measure_note === 'shared_window') runs[d.role].tooLow++
      const pct = d.measure_note || d.run_finished_at === null ? null : num(d.measured_pct)
      if (isPool(d.pool)) poolRuns[d.pool][pct === null ? 'notMeasured' : 'measured']++
      if (pct === null && isPool(d.pool)) untrusted[d.pool] += num(d.measured_pct) ?? 0
      if (pct === null) continue
      runs[d.role].measured++
      if (isPool(d.pool)) spend[d.pool][d.role] += pct
    }

    // The fixes this account wrote: its write runs' attempts, one per pull request.
    const written = [...new Set(mine.filter((d) => d.role === 'write' && d.fix_attempt_id).map((d) => d.fix_attempt_id!))]
      .map((id) => attempts.get(id))
      .filter((a): a is AttemptRow => !!a)
    const byPr = new Map<string, AttemptRow[]>()
    for (const a of written) if (a.pr_url) byPr.set(a.pr_url, [...(byPr.get(a.pr_url) ?? []), a])
    const funnel = { attempts: written.length, noPr: written.filter((a) => !a.pr_url).length, written: byPr.size, approved: 0, shipped: 0, confirmed: 0 }
    const stuck = { approvedNotMerged: 0, waitingForOwner: 0, closedUnmerged: 0 }
    for (const group of byPr.values()) {
      const latest = [...group].sort((x, y) => Date.parse(y.created_at) - Date.parse(x.created_at))[0]!
      const merged = group.find((a) => isAttemptMerged(a))
      const verdict = verdicts.get(latest.id) ?? null
      if (verdict === 'merge') funnel.approved++
      if (merged) {
        funnel.shipped++
        const at = input.verifiedAt.get(merged.report_id)
        const shippedAt = merged.shipped_at ?? merged.merged_at
        if (at !== undefined && (at === '' || !shippedAt || Date.parse(at) >= Date.parse(shippedAt))) funnel.confirmed++
        continue
      }
      if (latest.pr_state === 'closed') stuck.closedUnmerged++
      else if (verdict === 'merge') stuck.approvedNotMerged++
      else if (isHeldVerdict(verdict) && !input.personDecided.has(latest.id)) stuck.waitingForOwner++
    }

    const pool = (p: CreditPool): PoolSpend => {
      const byRole = Object.fromEntries(CREDIT_ROLES.map((r) => [r, round(spend[p][r])])) as Record<CreditRole, number>
      const measured = round(CREDIT_ROLES.reduce((s, r) => s + spend[p][r], 0))
      const meter = num(k.usage?.[p])
      return {
        meter: meter === null ? null : round(meter),
        byRole,
        measured,
        unclaimed: meter === null ? null : round(Math.max(0, meter - measured)),
        runs: poolRuns[p],
        untrusted: round(untrusted[p]),
        notMeasured: untrusted[p] > measured,
        perShipped: funnel.shipped > 0 ? round(measured / funnel.shipped) : null,
      }
    }
    return { keyId: k.id, label: k.label, period, pools: period ? { first: pool('first'), other: pool('other') } : null, runs, funnel, stuck }
  })

  const froms = accounts.map((a) => a.period?.from).filter((f): f is string => !!f).map(Date.parse)
  const since = froms.length ? Math.min(...froms) : Infinity
  const loose = input.attempts.filter((a) => !routed.has(a.id) && Date.parse(a.created_at) >= since)
  return { accounts, notRouted: { attempts: loose.length, prs: new Set(loose.map((a) => a.pr_url).filter(Boolean)).size } }
}
