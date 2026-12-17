/**
 * What the credit bought (owner's request, 2026-12-17): pools never added, pull requests not attempts,
 * shipped by any route, confirmed by N4's rule, unmeasured runs never 0.
 */
import { describe, expect, it } from 'vitest'
import { creditBought, periodOf, type AttemptRow, type DecisionRow } from '../../supabase/functions/_shared/credit-bought'

const K = 'k1'
const key = { id: K, label: 'main', usage: { first: 60, other: 80, resetAt: '2026-12-21T00:00:00Z' } }
const at = '2026-12-16T00:00:00Z'
const dec = (over: Partial<DecisionRow>): DecisionRow => ({ key_id: K, role: 'write', pool: 'first', fix_attempt_id: null, measured_pct: null, created_at: at, run_finished_at: at, measure_note: null, ...over })
const att = (id: string, over: Partial<AttemptRow> = {}): AttemptRow => ({ id, report_id: `r-${id}`, pr_url: `https://github.com/a/b/pull/${id}`, pr_state: 'open', merged_at: null, shipped_at: null, merged_via_pr_number: null, created_at: at, ...over })
const run = (over: Partial<Parameters<typeof creditBought>[0]>) =>
  creditBought({ keys: [key], decisions: [], attempts: [], reviews: [], verifiedAt: new Map(), personDecided: new Set(), ...over }).accounts[0]!

describe('credit bought', () => {
  it('the period is the month before the reset', () => {
    expect(periodOf('2026-12-21T00:00:00Z')).toEqual({ from: '2026-11-21T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' })
    expect(periodOf(null)).toBeNull()
  })

  it('keeps the two pools apart, and counts runs with no share as not measured', () => {
    const a = run({
      decisions: [
        dec({ role: 'write', pool: 'first', measured_pct: 30 }),
        dec({ role: 'review', pool: 'other', measured_pct: '50' }),
        dec({ role: 'plan', pool: 'other', measured_pct: null }),
        dec({ role: 'write', created_at: '2026-11-01T00:00:00Z', measured_pct: 99 }),
      ],
    })
    expect(a.pools!.first).toMatchObject({ meter: 60, measured: 30, unclaimed: 30, byRole: { write: 30, review: 0, plan: 0 } })
    expect(a.pools!.other).toMatchObject({ meter: 80, measured: 50, unclaimed: 30, byRole: { review: 50 } })
    expect(a.runs).toEqual({ write: { routed: 1, measured: 1, endUnknown: 0, tooLow: 0 }, review: { routed: 1, measured: 1, endUnknown: 0, tooLow: 0 }, plan: { routed: 1, measured: 0, endUnknown: 0, tooLow: 0 } })
  })

  it('a run the meter repair marked, or with no end, is not measured; a pool whose untrusted points outweigh the rest has no split', () => {
    const a = run({
      decisions: [
        dec({ pool: 'first', measured_pct: 5 }),
        dec({ pool: 'other', role: 'review', measured_pct: 40, measure_note: 'end_unknown' }),
        dec({ pool: 'other', role: 'review', measured_pct: 2, measure_note: 'shared_window' }),
        dec({ pool: 'other', role: 'review', measured_pct: 9, run_finished_at: null }),
        dec({ pool: 'other', role: 'review', measured_pct: 3 }),
      ],
    })
    expect(a.runs.review).toEqual({ routed: 4, measured: 1, endUnknown: 1, tooLow: 1 })
    expect(a.pools!.other).toMatchObject({ measured: 3, untrusted: 51, runs: { measured: 1, notMeasured: 3 }, notMeasured: true })
    expect(a.pools!.first).toMatchObject({ measured: 5, notMeasured: false })
  })

  it('counts pull requests, not attempts; shipped by any route; confirmed only after it shipped', () => {
    const attempts = [
      att('1'),
      att('1b', { pr_url: 'https://github.com/a/b/pull/1', merged_at: '2026-12-16T05:00:00Z', created_at: '2026-12-16T01:00:00Z' }),
      att('2', { shipped_at: '2026-12-16T06:00:00Z' }),
      att('3', { pr_state: 'closed' }),
      att('4'),
      att('5', { pr_url: null }),
    ]
    const a = run({
      attempts,
      decisions: attempts.map((x) => dec({ fix_attempt_id: x.id, measured_pct: 10 })),
      reviews: [{ fix_attempt_id: '4', verdict: 'merge', completed_at: at }, { fix_attempt_id: '1b', verdict: 'merge', completed_at: at }],
      verifiedAt: new Map([['r-1b', '2026-12-17T00:00:00Z'], ['r-2', '2026-12-01T00:00:00Z']]),
    })
    expect(a.funnel).toEqual({ attempts: 6, noPr: 1, written: 4, approved: 2, shipped: 2, confirmed: 1 })
    expect(a.stuck).toEqual({ approvedNotMerged: 1, waitingForOwner: 0, closedUnmerged: 1 })
    expect(a.pools!.first.perShipped).toBe(30)
  })

  it('a held fix waits for the owner until a verified person decides', () => {
    const attempts = [att('h1'), att('h2')]
    const a = run({
      attempts,
      decisions: attempts.map((x) => dec({ fix_attempt_id: x.id })),
      reviews: attempts.map((x) => ({ fix_attempt_id: x.id, verdict: 'hold', completed_at: at })),
      personDecided: new Set(['h2']),
    })
    expect(a.stuck.waitingForOwner).toBe(1)
  })

  it('an account never read has no period and no pools; attempts with no routing row are their own group', () => {
    const out = creditBought({
      keys: [{ id: 'k2', label: null, usage: null }, key],
      decisions: [dec({ fix_attempt_id: '1' })],
      attempts: [att('1'), att('9'), att('10', { pr_url: null })],
      reviews: [],
      verifiedAt: new Map(),
      personDecided: new Set(),
    })
    expect(out.accounts[0]).toMatchObject({ period: null, pools: null })
    expect(out.notRouted).toEqual({ attempts: 2, prs: 1 })
  })
})

describe('loadCreditBought', () => {
  it('reads without measure_note while the meter repair is not live, and still treats a run with no end as not measured', async () => {
    const { loadCreditBought } = await import('../../supabase/functions/_shared/credit-bought-db')
    const selects: string[] = []
    const rows: Record<string, unknown[]> = {
      model_router_decisions: [
        { key_id: K, role: 'write', pool: 'other', fix_attempt_id: null, measured_pct: 40, created_at: at, run_finished_at: null },
        { key_id: K, role: 'write', pool: 'other', fix_attempt_id: null, measured_pct: 5, created_at: at, run_finished_at: at },
      ],
    }
    const db = {
      from(table: string) {
        let cols = ''
        const q = {
          select(c: string) { cols = c; selects.push(`${table}:${c}`); return q },
          in: () => q, eq: () => q, gte: () => q, lte: () => q, order: () => q,
          range: () => q,
          then(res: (v: unknown) => unknown) {
            if (table === 'model_router_decisions' && cols.includes('measure_note')) return Promise.resolve({ data: null, error: { message: 'column model_router_decisions.measure_note does not exist' } }).then(res)
            return Promise.resolve({ data: rows[table] ?? [], error: null }).then(res)
          },
        }
        return q
      },
    }
    const out = await loadCreditBought(db as never, [key], ['p1'], new Date('2026-12-17T00:00:00Z'))
    expect(selects.filter((s) => s.startsWith('model_router_decisions')).map((s) => s.includes('measure_note'))).toEqual([true, false])
    expect(out.accounts[0]!.pools!.other).toMatchObject({ measured: 5, untrusted: 40, notMeasured: true })
  })
})
