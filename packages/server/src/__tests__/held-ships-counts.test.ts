/**
 * FILE: packages/server/src/__tests__/held-ships-counts.test.ts
 * PURPOSE: Home's "shipped past a hold" gate (review r7 S5) reads the counts Fixes › Shipped past a
 *          hold shows, from the same loop (loadHeldShips `countsOnly`), without the reads only the
 *          rows need. A failed review read throws instead of counting nothing held (review r7 S1:
 *          "0 shipped past a hold" for a list nobody could read was a false status).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

let loadHeldShips: typeof import('../../supabase/functions/_shared/hold-decisions-db.ts').loadHeldShips
beforeAll(async () => {
  // As held-fixes-routes.test.ts: the shared modules read Deno.env.
  ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: (k: string) => process.env[k] } }
  ;({ loadHeldShips } = await import('../../supabase/functions/_shared/hold-decisions-db.ts'))
})

const P = '3000000e-0000-4000-8000-000000000000'
const HIGH = '6000000e-0000-4000-8000-000000000001'
const LOW = '6000000e-0000-4000-8000-000000000002'
const MERGED = '6000000e-0000-4000-8000-000000000003'
const OWN = '6000000e-0000-4000-8000-000000000004'
const R1 = '4000000e-0000-4000-8000-000000000001'
const NOW = new Date('2026-12-11T00:00:00Z')
const shipped = new Date(NOW.getTime() - 3 * 86_400_000).toISOString()
const attempt = (id: string, over: Record<string, unknown> = {}) => ({
  id, project_id: P, report_id: R1, pr_number: 1414, pr_url: 'https://github.com/acme/app/pull/1414', merged_via_pr_number: 1418,
  merged_via_pr_url: 'https://github.com/acme/app/pull/1418', shipped_at: shipped, commit_sha: `head-${id.slice(-1)}`, files_changed: ['src/components/Button.tsx'], regressed_at: null, ...over,
})
const review = (fix_attempt_id: string, verdict: string) => ({ id: `rv-${fix_attempt_id}`, fix_attempt_id, project_id: P, status: 'completed', verdict, summary: 'x', completed_at: shipped })

function seed() {
  return {
    fix_attempts: [
      attempt(LOW),
      attempt(HIGH, { files_changed: ['src/lib/auth/session.ts', 'src/a.ts'] }),
      attempt(MERGED),
      // Merged on its own (not inside a batch): not a held batch ship.
      attempt(OWN, { merged_via_pr_number: 1414 }),
    ],
    fix_reviews: [review(LOW, 'hold'), review(HIGH, 'fix_first'), review(MERGED, 'merge'), review(OWN, 'hold')],
    fix_hold_decisions: [],
    fix_regressions: [],
    reports: [{ id: R1, project_id: P, summary: 'Sign-in loops', description: null, reopened_at: null, regressed_at: null }],
  }
}

describe('loadHeldShips countsOnly (Home, review r7 S5)', () => {
  it('gives the page\'s counts, with no rows and without reading reports or regressions', async () => {
    const full = await loadHeldShips(makeFakeDb(seed()) as never, P, { now: NOW })
    const db = makeFakeDb(seed())
    const from = vi.spyOn(db, 'from')
    const counts = await loadHeldShips(db as never, P, { now: NOW, countsOnly: true })
    expect(counts.counts).toEqual(full.counts)
    expect(counts.counts).toEqual({ shipped: 2, unreviewed: 2, high: 1, highUnreviewed: 1 })
    expect(counts.rows).toEqual([])
    expect(full.rows).toHaveLength(2)
    const tables = from.mock.calls.map((c) => c[0])
    expect(tables).not.toContain('reports')
    expect(tables).not.toContain('fix_regressions')
  })

  it('a review read that fails throws: never "0 shipped past a hold" for a list it could not read', async () => {
    const db = makeFakeDb(seed(), { failRead: (t) => (t === 'fix_reviews' ? 'timeout' : null) })
    await expect(loadHeldShips(db as never, P, { now: NOW, countsOnly: true })).rejects.toThrow(/fix reviews read failed/)
    await expect(loadHeldShips(makeFakeDb(seed(), { failRead: (t) => (t === 'fix_reviews' ? 'timeout' : null) }) as never, P, { now: NOW })).rejects.toThrow(/fix reviews read failed/)
  })
})
