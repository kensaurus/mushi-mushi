/**
 * The side-by-side sweep (ADR 0122 decision 7): for an app in ring 0, a
 * capture's confirmed drop past the hold line gets 3 judge rounds with the
 * order swapped, stored on the head page row; an app in ring 1 gets none; a
 * missing screenshot or a judge error is stored as failed and not asked again.
 */
import { describe, expect, it, vi } from 'vitest'

// The flag is ownerOnly: the app in these tests is the owner's own (rollout-owner-only.test.ts has the rest).
vi.mock('../../supabase/functions/_shared/operator-gate.ts', async (original) => ({ ...(await original<Record<string, unknown>>()), isOperatorProject: async () => true }))

import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { comparePage, pairwiseSweep, type PairJudge } from '../../supabase/functions/_shared/screen-pairwise-db.ts'
import { resetRolloutCache } from '../../supabase/functions/_shared/rollout.ts'
import { screenPairOfRun, type RunRow } from '../../supabase/functions/_shared/screen-pair-db.ts'
import { pairVerdict } from '../../supabase/functions/_shared/screen-pair.ts'

const P = '00000000-0000-4000-8000-0000000000a1'
const RUN = 'run-1'
const NOW = new Date('2026-12-06T00:00:00Z')

function world(ring: 0 | 1, over: { headShot?: boolean } = {}) {
  const surface = (side: 'base' | 'head', score: number, shot: boolean) => ({
    id: `${side}-1`,
    run_id: RUN,
    project_id: P,
    path: `/__${side}__/settings`,
    score,
    score_confirm: score,
    capture_hash: side,
    // A page that loaded (facts: null reads as "did not load", which is never compared).
    facts: { path: '/settings', title: 'Settings', headings: ['Settings'], text: 'Your account, notifications and billing.', controls: ['Save'] },
    // Upload names as the scorecard stores them (<page>/settled.png); the side is in the folder.
    thumbs: shot ? { scorecard: [`${side}-settings/settled.png`] } : null,
    pairwise: null,
    updated_at: '2026-12-05T23:00:00Z',
  })
  const db = makeFakeDb({
    ux_runs: [
      {
        id: RUN,
        project_id: P,
        kind: 'scorecard',
        status: 'done',
        started_at: '2026-12-05T22:00:00Z',
        current_progress: { kind: 'branch_capture', fix_attempt_id: 'fix-1', head_sha: 'h'.repeat(40), pages: [{ path: '/settings' }] },
      },
    ],
    ux_surfaces: [surface('base', 7, true), surface('head', 4, over.headShot !== false)],
    project_settings: [{ project_id: P, release_ring: ring, quality_gate_mode: 'block' }],
    // No override: the flag's shipped stage decides.
    release_flags: [],
  } as never)
  const signed: string[][] = []
  Object.assign(db, {
    storage: {
      from: () => ({
        createSignedUrls: async (paths: string[]) => {
          signed.push(paths)
          return { data: paths.map((p) => ({ signedUrl: `https://store.example/${p}` })), error: null }
        },
      }),
    },
  })
  return { db, signed }
}

/** A judge that always prefers the base screenshot, wherever it is shown. */
function preferBase(): { judge: PairJudge; seen: Array<[string, string]> } {
  const seen: Array<[string, string]> = []
  return {
    seen,
    judge: async ({ images }) => {
      seen.push(images)
      return { text: `{"better":"${images[0].includes('/base-') ? 'A' : 'B'}"}`, model: 'judge-1' }
    },
  }
}

const head = (db: ReturnType<typeof makeFakeDb>) => (db.tables.ux_surfaces as Array<{ path: string; pairwise: unknown }>).find((r) => r.path === '/__head__/settings')!

describe('pairwiseSweep', () => {
  it('ring 0: asks 3 rounds with the order swapped and stores base 3 of 3 on the head row', async () => {
    resetRolloutCache()
    const { db } = world(0)
    const { judge, seen } = preferBase()
    expect(await pairwiseSweep(db as never, judge, NOW)).toEqual({ runs: 1, compared: 1, failed: 0 })
    expect(seen.map(([a]) => (a.includes('/base-') ? 'base' : 'head'))).toEqual(['base', 'head', 'base'])
    expect(head(db).pairwise).toEqual({ votes: ['base', 'base', 'base'], model: 'judge-1', at: NOW.toISOString() })
    // Asked once: the next tick finds nothing left to compare.
    expect(await pairwiseSweep(db as never, judge, NOW)).toEqual({ runs: 0, compared: 0, failed: 0 })
    expect(seen).toHaveLength(3)
  })

  it('the stored look changes what the gate reads: waits for it before, holds after', async () => {
    resetRolloutCache()
    const { db } = world(0)
    const run = (db.tables.ux_runs as RunRow[])[0]!
    const read = async () => pairVerdict((await screenPairOfRun(db as never, P, run))!, { scoreDrop: 2, pairwise: true })
    const before = await read()
    expect(before).toMatchObject({ verdict: 'needs_you', needsPairwise: ['/settings'] })
    await pairwiseSweep(db as never, preferBase().judge, NOW)
    const after = await read()
    expect(after).toMatchObject({ verdict: 'hold', needsPairwise: [] })
  })

  it('a capture whose scores did not fall is not loaded; one that cannot be judged by its scores is', async () => {
    resetRolloutCache()
    const { db } = world(0)
    const rows = db.tables.ux_surfaces as Array<{ path: string; score: number; score_confirm: number }>
    const from = db.from.bind(db)
    let reads: string[] = []
    Object.assign(db, { from: (table: string) => {
      const q = from(table) as unknown as Record<string, (...a: unknown[]) => unknown>
      if (table !== 'ux_surfaces') return q
      const select = q.select!.bind(q)
      q.select = (...a: unknown[]) => { reads.push(String(a[0])); return select(...a) }
      return q
    } })
    for (const r of rows) r.score = r.score_confirm = 7
    const { judge, seen } = preferBase()
    expect(await pairwiseSweep(db as never, judge, NOW)).toEqual({ runs: 0, compared: 0, failed: 0 })
    expect(reads).toEqual(['run_id, path, score, score_confirm, pairwise'])
    reads = []
    rows.find((r) => r.path.startsWith('/__head__'))!.score = rows.find((r) => r.path.startsWith('/__head__'))!.score_confirm = 4
    expect(await pairwiseSweep(db as never, judge, NOW)).toEqual({ runs: 1, compared: 1, failed: 0 })
    expect(reads.length).toBeGreaterThan(1)
    expect(seen).toHaveLength(3)
  })

  it('ring 1: asks nothing', async () => {
    resetRolloutCache()
    const { db } = world(1)
    const { judge, seen } = preferBase()
    expect(await pairwiseSweep(db as never, judge, NOW)).toEqual({ runs: 0, compared: 0, failed: 0 })
    expect(seen).toEqual([])
  })
})

describe('comparePage', () => {
  it('a missing screenshot or a judge error is stored as failed, so it is not asked again', async () => {
    const missing = world(0, { headShot: false })
    const { judge, seen } = preferBase()
    expect(await comparePage(missing.db as never, judge, { id: RUN, project_id: P }, '/settings', NOW)).toMatchObject({ votes: [], failed: 'A screenshot of one side is missing.' })
    expect(seen).toEqual([])
    const broken = world(0)
    const rec = await comparePage(broken.db as never, async () => { throw new Error('over budget') }, { id: RUN, project_id: P }, '/settings', NOW)
    expect(rec).toMatchObject({ votes: [], failed: 'The judge could not be asked (AI key or budget).' })
    expect(head(broken.db).pairwise).toEqual(rec)
  })
})
