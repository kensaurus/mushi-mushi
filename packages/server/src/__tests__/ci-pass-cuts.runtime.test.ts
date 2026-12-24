/**
 * A forced cut in each kind of step (ADR 0157): the real pass, the real steps and the marks on real
 * Postgres (PGlite). The work of one step never comes back, as when the platform ends its worker; the
 * pass gets the platform's 546. Every other step still runs, the cut one is called again with one item,
 * and after a second cut in a row that item is left while the pass goes on.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createFakeDb } from './__stubs__/fake-query-recorder.ts'

const work = vi.hoisted(() => ({
  log: [] as string[],
  hang: null as null | { step: string; times: number },
  reached: () => {},
  run: async <T>(_step: string, _note: string, out: T): Promise<T> => out,
}))
vi.mock('../../supabase/functions/_shared/ci-attempt-sync.ts', () => ({
  ATTEMPT_COLUMNS: 'id',
  SWEEP_REVISIT_MS: 1,
  sweepDueFilter: () => 'due',
  shipToken: () => async () => 't',
  syncOne: (_db: unknown, a: { id: string }) => work.run('attempts', a.id, { ok: true, stamped: true }),
}))
vi.mock('../../supabase/functions/_shared/fix-merge.ts', () => ({ reconcileStuckFixingReports: () => work.run('fixing', 'all', { scanned: 1 }) }))
vi.mock('../../supabase/functions/_shared/fix-release-ship.ts', () => ({
  reconcileReleaseShips: async (_db: unknown, d: { step: { visits: number; passOver: boolean } }) => {
    const out = { scanned: 1, shipped: [], skipped: 0 }
    return d.step.passOver ? out : await work.run('ships', `up to ${d.step.visits}`, out)
  },
}))
vi.mock('../../supabase/functions/_shared/revert-prs.ts', () => ({
  syncRevertPrs: async (_db: unknown, _gh: unknown, o: { limit: number; passOver: boolean }) => (o.passOver ? { read: 0, unread: 0 } : await work.run('reverts', `up to ${o.limit}`, { read: 0, unread: 0 })),
}))
vi.mock('../../supabase/functions/_shared/revert-prs-github.ts', () => ({ liveRevertGithub: () => ({}) }))
vi.mock('../../supabase/functions/_shared/pr-check-github.ts', () => ({ liveGithub: () => ({}), liveDetailsUrl: () => '' }))
vi.mock('../../supabase/functions/_shared/screen-pairwise-db.ts', () => ({ liveJudge: () => ({}), pairwiseSweep: () => work.run('pairwise', 'one page', { runs: 0, compared: 0, failed: 0 }) }))
vi.mock('../../supabase/functions/_shared/expectation-fill.ts', () => ({ fillMissingExpectations: (_db: unknown, o: { limit?: number }) => work.run('expectations', `up to ${o.limit ?? 50}`, { scanned: 0 }) }))
// A check has a mark of its own (pr-check-db.test.ts has its parts and its cuts); here only that a cut finds it.
vi.mock('../../supabase/functions/_shared/pr-check-db.ts', async () => {
  const { claimMark, endMark } = await import('../../supabase/functions/_shared/ci-step-marks.ts')
  return {
    sweepPrChecks: async (db: never, _deps: unknown, o: { run: string }) => {
      const mark = await claimMark(db, 'pr-check:c1', { step: true, run: o.run, prCheckId: '00000000-0000-4000-8000-000000000001' })
      if (!mark) return { more: false }
      if (mark.cuts < 2) await work.run('checks', `cuts ${mark.cuts}`, null)
      await endMark(db, mark)
      return { more: false }
    },
  }
})

const { CI_STEPS, runCiPass } = await import('../../supabase/functions/_shared/ci-pass.ts')
const { runCiStep } = await import('../../supabase/functions/_shared/ci-steps.ts')
type CallStep = import('../../supabase/functions/_shared/ci-pass.ts').CallStep
type Pass = Awaited<ReturnType<typeof runCiPass>>

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261224210000_ci_step_marks.sql'), 'utf8')
let pg: PGlite
const { db } = createFakeDb(async (q) => {
  if (q.op !== 'rpc') return { data: q.table === 'fix_attempts' && q.op === 'select' ? [{ id: 'a1' }] : null }
  const args = Object.entries(q.payload as Record<string, unknown>)
  const list = args.map(([k], i) => `${k} => $${i + 1}${k === 'p_payload' ? '::jsonb' : ''}`).join(', ')
  const values = args.map(([k, v]) => (k === 'p_payload' && v !== null ? JSON.stringify(v) : v))
  const { rows } = await pg.query<Record<string, unknown>>(`select * from public.${q.table}(${list})`, values)
  return { data: q.table === 'claim_ci_step' ? rows : Object.values(rows[0]!)[0] }
})

beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: () => undefined } })
  work.run = async (step, note, out) => {
    work.log.push(`${step}: ${note}`)
    if (work.hang?.step === step && work.hang.times-- > 0) {
      work.reached()
      return await new Promise(() => {})
    }
    return out
  }
  pg = new PGlite()
  await pg.exec("create role anon nologin; create role authenticated nologin; create role service_role nologin; create table public.pr_checks (id uuid primary key); insert into public.pr_checks values ('00000000-0000-4000-8000-000000000001');")
  await pg.exec('create function public.require_second_step(regclass) returns void language sql as $$ select $$;')
  await pg.exec(`begin; ${MIGRATION} commit;`)
}, 60_000)
afterAll(async () => {
  vi.unstubAllGlobals()
  await pg.close()
})

/** `ci-step` in a worker of its own; ended by the platform when its work hangs. */
const call: CallStep = async (step, run) => {
  const cut = new Promise<{ is: 'cut' }>((r) => { work.reached = () => r({ is: 'cut' }) })
  const done = runCiStep(db, step, run).then((data) => (data.held ? { is: 'held' as const } : { is: 'done' as const, more: data.more, data }))
  return await Promise.race([cut, done])
}
const said = (r: Pass, step: string) => r.steps.filter((s) => s.step === step).map((s) => s.is)

/** Three passes: a step called once a pass is called again in the next one. */
async function threePasses(step: string, times: number) {
  work.log = []
  work.hang = { step, times }
  const all: Pass[] = []
  for (let i = 0; i < 3; i++) all.push(await runCiPass(db, call))
  const { rows } = await pg.query<{ key: string }>('select key from public.ci_step_marks where run is not null or cuts > 0')
  return { all, is: all.flatMap((r) => said(r, step)), notes: rows, touched: work.log.filter((l) => l.startsWith(`${step}:`)) }
}
const othersRan = (all: Pass[], step: string) => all.every((r) => CI_STEPS.every((other) => other === step || said(r, other).includes('done')))

describe.each([...CI_STEPS])('a cut in "%s"', (step) => {
  it('once: it is called again and ends, and every other step of the pass still runs', async () => {
    const r = await threePasses(step, 1)
    expect(r.is[0]).toBe('cut')
    expect(r.is.slice(1).every((x) => x === 'done')).toBe(true)
    expect(othersRan(r.all, step)).toBe(true)
    expect(r.notes).toEqual([])
  })

  it('twice in a row: what it was cut on is left, and the pass goes on', async () => {
    const r = await threePasses(step, 2)
    expect(r.is.slice(0, 3)).toEqual(['cut', 'cut', 'done'])
    // The third call did not touch the work that was cut; the calls after it do again.
    expect(r.touched.length).toBe(r.is.length - 1)
    expect(othersRan(r.all, step)).toBe(true)
    expect(r.notes).toEqual([])
  })
})
