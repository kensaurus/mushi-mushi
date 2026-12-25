/**
 * FILE: packages/server/src/__tests__/report-points-once.test.ts
 * PURPOSE: The three awards a report gives once go through one database call that knows the report.
 *          What the call decides is tested on a real Postgres in report-point-awards.runtime.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const logged = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const log = { info: () => {}, warn: logged.warn, error: logged.error, debug: () => {}, child: () => log }
  return { log }
})
;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
const { awardPoints, awardReportPointsOnce } = await import('../../supabase/functions/_shared/reputation.ts')

let answer: { data: unknown; error: { message: string; code?: string } | null }
let calls: Array<[string, unknown]>
const dbWith = (project: string, rules: Array<Record<string, unknown>> = []) => {
  const db = makeFakeDb({
    projects: [{ id: project, organization_id: 'team-1' }],
    reward_rules: rules.map((r) => ({ organization_id: 'team-1', project_id: project, enabled: true, ...r })),
    reporter_reputation: [],
  })
  return Object.assign(db, { rpc: async (name: string, args: unknown) => { calls.push([name, args]); return answer } })
}
beforeEach(() => {
  answer = { data: { awarded: true, points: 25 }, error: null }
  calls = []
  logged.warn.mockClear()
  logged.error.mockClear()
})

describe('awardReportPointsOnce', () => {
  it('asks with the report and the built-in points, and returns what was given', async () => {
    expect(await awardReportPointsOnce(dbWith('p-1') as never, 'p-1', 'r-1', 'fixed')).toBe(25)
    expect(calls).toEqual([['award_report_points_once', { p_project_id: 'p-1', p_report_id: 'r-1', p_action: 'fixed', p_base: 25, p_use_reputation: false }]])
  })

  it('uses the rule of the project when it has one', async () => {
    await awardReportPointsOnce(dbWith('p-2', [{ id: 'x', action: 'confirmed', base_points: 80, multiplier_eligible: true }]) as never, 'p-2', 'r-1', 'confirmed')
    expect(calls[0]![1]).toMatchObject({ p_base: 80, p_use_reputation: true })
  })

  it('still counts the report when the rule is off, with 0 points', async () => {
    await awardReportPointsOnce(dbWith('p-7', [{ id: 'x', action: 'confirmed', base_points: 80, enabled: false }]) as never, 'p-7', 'r-1', 'confirmed')
    expect(calls[0]![1]).toMatchObject({ p_action: 'confirmed', p_base: 0 })
  })

  it('returns null when the report paid before', async () => {
    answer = { data: { awarded: false, points: 0, reason: 'already_awarded' }, error: null }
    expect(await awardReportPointsOnce(dbWith('p-3') as never, 'p-3', 'r-1', 'dismissed')).toBeNull()
    expect(logged.error).not.toHaveBeenCalled()
  })

  it('without the function in the database it gives nothing, says so, and pays no other way', async () => {
    answer = { data: null, error: { message: 'Could not find the function public.award_report_points_once', code: 'PGRST202' } }
    const db = dbWith('p-4')
    expect(await awardReportPointsOnce(db as never, 'p-4', 'r-1', 'fixed')).toBeNull()
    expect(db.tables.reporter_reputation).toEqual([])
    expect(logged.error.mock.calls.length + logged.warn.mock.calls.length).toBeGreaterThan(0)
  })

  it('never throws', async () => {
    const db = Object.assign(dbWith('p-5'), { rpc: async () => { throw new Error('gone') } })
    expect(await awardReportPointsOnce(db as never, 'p-5', 'r-1', 'fixed')).toBeNull()
  })
})

it('the way without a report refuses these three and still pays the others', async () => {
  const db = dbWith('p-6')
  for (const action of ['confirmed', 'fixed', 'dismissed']) expect(await awardPoints(db as never, 'p-6', 'rk1_a', { action })).toMatchObject({ points: 0 })
  expect(db.tables.reporter_reputation).toEqual([])
  expect(await awardPoints(db as never, 'p-6', 'rk1_a', { action: 'submit' })).toMatchObject({ points: 10 })
})

it('the way without a report gives nothing for a rule that is off, and still counts the report', async () => {
  const db = dbWith('p-8', [{ id: 'x', action: 'submit', base_points: 10, enabled: false }])
  expect(await awardPoints(db as never, 'p-8', 'rk1_a', { action: 'submit' })).toMatchObject({ points: 0 })
  expect(db.tables.reporter_reputation).toMatchObject([{ total_points: 0, total_reports: 1 }])
})

describe('awards written at the same moment', () => {
  const three = ['submit', 'screenshot', 'element_select']
  const start = (rows: Array<Record<string, unknown>>) => makeFakeDb(
    { projects: [{ id: 'p-9', organization_id: 'team-1' }], reward_rules: [], reporter_reputation: rows },
    { uniques: { reporter_reputation: ['project_id', 'reporter_token_hash'] } },
  )
  const pay = (db: unknown) => Promise.all(three.map((action) => awardPoints(db as never, 'p-9', 'rk1_a', { action })))
  const alone = async () => {
    const db = start([])
    for (const action of three) await awardPoints(db as never, 'p-9', 'rk1_a', { action })
    return db.table('reporter_reputation')[0]!.total_points as number
  }

  it('all count for a new reporter, in one row', async () => {
    const db = start([])
    await pay(db)
    expect(db.table('reporter_reputation')).toHaveLength(1)
    expect(db.table('reporter_reputation')[0]).toMatchObject({ total_points: await alone(), total_reports: 1 })
  })

  it('all count for a known reporter, also over two reports', async () => {
    const db = start([{ id: 'row', project_id: 'p-9', reporter_token_hash: 'rk1_a', reputation_score: 1, total_points: 100, confirmed_bugs: 0, dismissed_reports: 0, total_reports: 4 }])
    await Promise.all([pay(db), pay(db)])
    expect(db.table('reporter_reputation')).toMatchObject([{ total_points: 100 + 2 * (await alone()), total_reports: 6 }])
  })
})
