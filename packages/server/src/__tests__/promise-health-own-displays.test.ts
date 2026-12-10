/**
 * FILE: packages/server/src/__tests__/promise-health-own-displays.test.ts
 * PURPOSE: The reads behind review r7 in promise health (promise-health-db.ts):
 *          - S1, N4 "Mushi Mushi's own displays": read only when asked; the newest signed-in
 *            Screens check in 14 days whose causes were grouped is the one counted (a check that
 *            stopped before grouping, a check without an account, an older one or a failed one is
 *            not); its findings are matched to their reports by pattern_key, and only open ones
 *            whose breakdown is "numbers don't agree" count, split into first reads and checked;
 *          - S2: the week's reports and the graded reports carry their stored reporter_kind, so
 *            Your users and Everyone are counted from the same read.
 *          Made-up rows only.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { buildPromiseHealth } from '../../supabase/functions/_shared/promise-health.ts'

let healthDb: typeof import('../../supabase/functions/_shared/promise-health-db.ts')
beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: () => undefined } })
  healthDb = await import('../../supabase/functions/_shared/promise-health-db.ts')
})

const P = '4000000d-0000-4000-8000-000000000000'
const NOW = new Date('2026-12-11T12:00:00Z')
const at = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString()

const finding = (patternKey: string) => ({ patternKey, title: patternKey, pages: [] })
const run = (over: Row): Row => ({
  id: `run-${String(over.local_run_id)}`,
  project_id: P,
  kind: 'scorecard',
  status: 'done',
  has_account: true,
  started_at: at(2),
  counts: { causes_found: 3 },
  findings: [finding('ux:a'), finding('ux:b'), finding('ux:c')],
  ...over,
})
const report = (over: Row): Row => ({
  id: `r-${String(over.pattern_key ?? over.id)}`,
  project_id: P,
  lane: 'bug',
  status: 'new',
  created_at: at(1),
  custom_metadata: {},
  reporter_kind: 'machine',
  eb_primary: null,
  ...over,
})

function db(runs: Row[], reports: Row[], failRead?: (t: string) => string | null) {
  return makeFakeDb({ ux_runs: runs, reports }, failRead ? { failRead } : {})
}

const ownDisplays = async (d: ReturnType<typeof db>) => (await healthDb.loadPromiseHealthInputs(d as never, P, NOW, { ownDisplays: true })).ownDisplays

describe("N4: Mushi Mushi's own displays (review r7 S1)", () => {
  it('is not read unless asked', async () => {
    const inputs = await healthDb.loadPromiseHealthInputs(db([run({ local_run_id: 'x' })], []) as never, P, NOW)
    expect('ownDisplays' in inputs).toBe(false)
  })

  it('counts open "numbers don\'t agree" reports among the newest grouped signed-in check\'s findings', async () => {
    const runs = [
      run({ local_run_id: 'newest', started_at: at(1) }),
      run({ local_run_id: 'older', started_at: at(5), findings: [finding('ux:z')] }),
    ]
    // The fake returns whole rows and ignores select aliases: `eb_source` is what the read aliases.
    const reports = [
      report({ pattern_key: 'ux:a', eb_primary: 'mis', eb_source: 'stage2' }),
      report({ pattern_key: 'ux:b', eb_primary: 'mis', eb_source: 'stage1', status: 'fixing' }),
      report({ pattern_key: 'ux:c', eb_primary: 'mis', status: 'fixed' }), // closed: no longer shows
      report({ pattern_key: 'ux:z', eb_primary: 'mis' }), // the older check's
      report({ id: 'other', pattern_key: 'ux:a', eb_primary: 'body' }),
    ]
    expect(await ownDisplays(db(runs, reports))).toEqual({ run: { localRunId: 'newest', at: at(1), findings: 3 }, openMismatch: 2, split: { first_read: 1, checked: 1 } })
  })

  it('skips a signed-in check that stopped before grouping its causes, and checks without an account', async () => {
    const runs = [
      run({ local_run_id: 'ungrouped', started_at: at(1), counts: { causes: 0 }, findings: null }),
      run({ local_run_id: 'anonymous', started_at: at(1), has_account: null }),
      run({ local_run_id: 'grouped', started_at: at(3), findings: [finding('ux:a')] }),
    ]
    const got = await ownDisplays(db(runs, [report({ pattern_key: 'ux:a', eb_primary: 'mis', eb_source: 'stage2' })]))
    expect(got).toEqual({ run: { localRunId: 'grouped', at: at(3), findings: 1 }, openMismatch: 1, split: { first_read: 0, checked: 1 } })
  })

  it('a grouped check that found nothing is a measured 0', async () => {
    const got = await ownDisplays(db([run({ local_run_id: 'clean', counts: { causes_found: 0 }, findings: [] })], []))
    expect(got).toEqual({ run: { localRunId: 'clean', at: at(2), findings: 0 }, openMismatch: 0, split: { first_read: 0, checked: 0 } })
    const m = buildPromiseHealth({ ...(await healthDb.loadPromiseHealthInputs(db([run({ local_run_id: 'clean', counts: { causes_found: 0 }, findings: [] })], []) as never, P, NOW, { ownDisplays: true })) }, NOW)
      .promises.find((p) => p.promise === 'N4')!.metrics.find((x) => x.id === 'mushi_own_displays')!
    expect(m).toMatchObject({ value: 0, of: 0, state: 'ok' })
  })

  it('no signed-in check in 14 days, or only unfinished ones: nothing measured', async () => {
    const runs = [run({ local_run_id: 'old', started_at: at(20) }), run({ local_run_id: 'running', status: 'running' })]
    expect(await ownDisplays(db(runs, []))).toEqual({ run: null, openMismatch: 0, split: { first_read: 0, checked: 0 } })
  })

  it('a failed read is null (Not checked), never "nothing found"', async () => {
    expect(await ownDisplays(db([run({ local_run_id: 'x' })], [], (t) => (t === 'ux_runs' ? 'boom' : null)))).toBeNull()
  })
})

describe('whose reports (review r7 S2): the reads carry the stored reporter_kind', () => {
  it("counts Your users and Everyone from one read of the week's reports", async () => {
    const reports = [
      report({ id: 'u', reporter_kind: 'end_user', eb_primary: 'mis' }),
      report({ id: 'o', reporter_kind: 'operator', eb_primary: 'dead' }),
      report({ id: 'm', reporter_kind: 'machine' }),
    ]
    const inputs = await healthDb.loadPromiseHealthInputs(db([], reports) as never, P, NOW)
    expect(inputs.reports?.map((r) => r.reporter_kind).sort()).toEqual(['end_user', 'machine', 'operator'])
    const cov = (audience: 'users' | 'everyone') =>
      buildPromiseHealth(inputs, NOW, audience).promises.find((p) => p.promise === 'N7')!.metrics.find((m) => m.id === 'breakdown_coverage')!
    expect(cov('users')).toMatchObject({ value: 1, of: 1, reports: 1, audience: 'users' })
    expect(cov('everyone')).toMatchObject({ value: 0.667, of: 3, reports: 3, audience: 'everyone' })
  })
})
