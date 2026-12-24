/**
 * `ci-step` (ADR 0157): the real handler refuses everyone but the internal caller, takes nothing but a
 * step's name and an id, and the steps take one item after a cut and leave it after a second one.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createFakeDb, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'
import { fakeStepMarks } from './__stubs__/fake-step-marks.ts'

const h = vi.hoisted(() => ({
  handler: null as null | ((req: Request) => Promise<Response>),
  db: null as unknown,
  env: {} as Record<string, string | undefined>,
  synced: [] as string[],
  sync: null as null | ((id: string) => Promise<unknown>),
  ships: [] as Array<Record<string, unknown>>,
  shipResult: {} as Record<string, unknown>,
  reverts: [] as Array<Record<string, unknown>>,
  expectations: 0,
}))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => h.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), withSentry: (_n: string, fn: unknown) => fn }))
vi.mock('../../supabase/functions/_shared/ci-attempt-sync.ts', () => ({
  ATTEMPT_COLUMNS: 'id',
  SWEEP_REVISIT_MS: 900_000,
  sweepDueFilter: () => 'due',
  shipToken: () => async () => 't',
  syncOne: async (_db: unknown, a: { id: string }) => { h.synced.push(a.id); await h.sync?.(a.id); return { ok: true, stamped: true } },
}))
vi.mock('../../supabase/functions/_shared/fix-release-ship.ts', () => ({ reconcileReleaseShips: async (_db: unknown, d: Record<string, unknown>) => { h.ships.push(d); return { scanned: 1, shipped: [], skipped: 0, dryRun: false, ...h.shipResult } } }))
vi.mock('../../supabase/functions/_shared/fix-merge.ts', () => ({ reconcileStuckFixingReports: async () => ({ scanned: 4 }) }))
vi.mock('../../supabase/functions/_shared/revert-prs.ts', () => ({ syncRevertPrs: async (_db: unknown, _gh: unknown, o: Record<string, unknown>) => { h.reverts.push(o); return { read: 1, merged: 0, closed: 0, open: 1, unread: 0 } } }))
vi.mock('../../supabase/functions/_shared/revert-prs-github.ts', () => ({ liveRevertGithub: () => ({}) }))
vi.mock('../../supabase/functions/_shared/pr-check-db.ts', () => ({ sweepPrChecks: async (_db: unknown, _d: unknown, o: { run: string }) => ({ finished: 0, parts: 1, more: true, run: o.run }) }))
vi.mock('../../supabase/functions/_shared/pr-check-github.ts', () => ({ liveGithub: () => ({}), liveDetailsUrl: () => '' }))
vi.mock('../../supabase/functions/_shared/screen-pairwise-db.ts', () => ({ liveJudge: () => ({}), pairwiseSweep: async (_a: unknown, _b: unknown, _c: unknown, n: number) => ({ runs: 0, compared: 0, failed: 0, n }) }))
vi.mock('../../supabase/functions/_shared/expectation-fill.ts', () => ({ fillMissingExpectations: async () => { h.expectations++; return { scanned: 0 } } }))

const SECRET = 'internal-caller-secret-for-tests'
const RUN = '11111111-2222-4333-8444-555555555555'
let marks = fakeStepMarks()
let queries: FakeQuery[] = []
let due: Array<{ id: string }> = []

beforeAll(async () => {
  vi.stubGlobal('Deno', { serve: (fn: typeof h.handler) => { h.handler = fn }, env: { get: (k: string) => h.env[k] } })
  await import('../../supabase/functions/ci-step/index.ts')
})
beforeEach(() => {
  h.env = { MUSHI_INTERNAL_CALLER_SECRET: SECRET, SUPABASE_SERVICE_ROLE_KEY: 'service-role-for-tests' }
  Object.assign(h, { synced: [], sync: null, ships: [], shipResult: {}, reverts: [], expectations: 0 })
  marks = fakeStepMarks()
  due = Array.from({ length: 12 }, (_, i) => ({ id: `a${i + 1}` }))
  const fake = createFakeDb((q) => marks.answer(q) ?? (q.table === 'fix_attempts' && q.op === 'select' ? { data: due.slice(0, Number(q.filters.find((f) => f.method === 'limit')!.args[0])) } : { data: null }))
  h.db = fake.db
  queries = fake.queries
})

const post = async (body: unknown, auth: string | null = `Bearer ${SECRET}`) => {
  const res = await h.handler!(new Request('https://x.test/ci-step', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) }, body: typeof body === 'string' ? body : JSON.stringify(body) }))
  return { status: res.status, body: (await res.json()) as { ok: boolean; data?: Record<string, unknown>; error?: { code: string } } }
}
const step = async (name: string) => (await post({ step: name, run: RUN })).body.data!
/** A step of this kind was cut `n` times in a row before now. */
const cutBefore = (key: string, n: number) => {
  marks.hold(key, null, true)
  Object.assign(marks.get(key)!, { cuts: n - 1 })
  marks.cut(key)
}

describe('who may call it', () => {
  it.each([
    ['no key', null],
    ["a project's key", `Bearer mushi_${'0123456789abcdef'.repeat(2)}`],
    ['a signed-in user', 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.c2ln'],
    ['a wrong secret', 'Bearer internal-caller-secret-for-testz'],
  ])('%s: 401, and nothing is read', async (_who, auth) => {
    expect((await post({ step: 'attempts', run: RUN }, auth)).status).toBe(401)
    expect(queries).toEqual([])
  })

  it('the internal caller and the service role may', async () => {
    expect((await post({ step: 'fixing', run: RUN })).body).toMatchObject({ ok: true, data: { scanned: 4, more: false } })
    expect((await post({ step: 'fixing', run: RUN }, 'Bearer service-role-for-tests')).status).toBe(200)
  })

  it('takes a known step and a UUID, nothing else', async () => {
    for (const body of [{}, { step: 'drop', run: RUN }, { step: '__proto__', run: RUN }, { step: 'ships', run: 'x' }, { step: 'ships' }, 'no json', []]) {
      expect(await post(body)).toMatchObject({ status: 400, body: { ok: false, error: { code: 'BAD_STEP' } } })
    }
    expect(queries).toEqual([])
  })
})

describe('the steps', () => {
  it('attempts: ten, then says more is due; the note is gone at the end', async () => {
    expect(await step('attempts')).toMatchObject({ processed: 10, more: true })
    expect(marks.get('attempts')).toMatchObject({ run: null, cuts: 0 })
    due = due.slice(0, 3)
    expect(await step('attempts')).toMatchObject({ processed: 3, more: false })
  })

  it('attempts: one after a cut; after a second cut that one is stamped to the back, unread', async () => {
    cutBefore('attempts', 1)
    expect(await step('attempts')).toMatchObject({ processed: 1, more: true })
    expect(h.synced).toEqual(['a1'])
    cutBefore('attempts', 2)
    h.synced = []
    expect(await step('attempts')).toMatchObject({ processed: 1, succeeded: 0, more: true })
    expect(h.synced).toEqual([])
    expect(findQueries(queries, 'fix_attempts', 'update').at(-1)!.filters).toContainEqual({ method: 'eq', args: ['id', 'a1'] })
  })

  it('an error ends the note too: it is reported and never counted as a cut', async () => {
    h.sync = async () => { throw new Error('GitHub answered 503') }
    expect(await post({ step: 'attempts', run: RUN })).toMatchObject({ status: 500, body: { ok: false, error: { code: 'STEP_FAILED' } } })
    h.sync = null
    expect(await step('attempts')).toMatchObject({ processed: 10 })
  })

  it('a step another worker holds does nothing', async () => {
    marks.hold('ships')
    expect(await step('ships')).toEqual({ held: true, more: false })
    expect(h.ships).toEqual([])
  })

  it('ships: a fix that needs a step of its own gets it next, then the others go on', async () => {
    h.shipResult = { alone: 'fa-9', more: true }
    expect(await step('ships')).toMatchObject({ more: true })
    expect(h.ships[0]).toMatchObject({ budget: 45, step: { visits: 3, only: undefined, passOver: false } })
    h.shipResult = {}
    expect(await step('ships')).toMatchObject({ more: true })
    expect(h.ships[1]).toMatchObject({ budget: 90, step: { only: 'fa-9' } })
    expect(await step('ships')).toMatchObject({ more: false })
    expect(h.ships[2]).toMatchObject({ budget: 45, step: { only: undefined } })
    cutBefore('ships', 2)
    await step('ships')
    expect(h.ships[3]).toMatchObject({ step: { visits: 1, passOver: true } })
  })

  it('reverts: one after a cut, passed over after two; fixing gives up for this pass', async () => {
    await step('reverts')
    cutBefore('reverts', 1)
    expect(await step('reverts')).toMatchObject({ more: true })
    cutBefore('reverts', 2)
    await step('reverts')
    expect(h.reverts.map((r) => [r.limit, r.passOver])).toEqual([[5, false], [1, false], [1, true]])
    cutBefore('fixing', 2)
    expect(await step('fixing')).toEqual({ more: false, givenUp: true })
    expect(await step('fixing')).toMatchObject({ scanned: 4 })
  })

  it('checks: the id of the call goes along, so a cut finds the check it hit', async () => {
    expect(await step('checks')).toMatchObject({ run: RUN, more: true })
  })

  it('the off switches hold their step here', async () => {
    h.env.MUSHI_RELEASE_SHIP_SWEEP = 'off'
    h.env.MUSHI_EXPECTATION_FILL = 'off'
    expect(await step('ships')).toEqual({ more: false })
    expect(await step('expectations')).toEqual({ more: false })
    expect([h.ships.length, h.expectations]).toEqual([0, 0])
  })
})
