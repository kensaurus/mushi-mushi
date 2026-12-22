/**
 * FILE: ux-upload-review.drive.test.ts
 * PURPOSE: A folder of screenshots is reviewed by the server once its
 *          pictures are stored, so it finishes with the tab closed (report
 *          7e8b054a: the review ran in the tab, 2 of 70 after 3 minutes, and
 *          stopped on close). Covers what the held first attempt (#1464) got
 *          wrong: every stored screen is reviewed once, the lease is taken
 *          before any score call, a failed call is retried and then recorded,
 *          a screen with no picture is never counted as scored, only the
 *          uploader's own folder can be started, and Cancel really stops it.
 *          The group route's write of updated_at does not drop the close
 *          claim, and a PostgREST +00:00 timestamp is the same claim as Z.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import {
  newUploadReviewProgress,
  nextUploadReviewStep,
  readUploadReviewProgress,
  reconcileUploadReview,
  recordScoreFailure,
  uploadReviewCloseError,
  uploadReviewStatus,
  UPLOAD_REVIEW_BATCH,
  UPLOAD_REVIEW_MAX_TRIES,
  UPLOAD_REVIEW_CLOSE_MAX_TRIES,
  type UploadReviewPage,
  type UploadReviewProgress,
} from '../../supabase/functions/_shared/upload-review.ts'
import { UX_DIMENSIONS, UX_SCORECARD_PROMPT_VERSION } from '../../supabase/functions/_shared/ux-scorecard.ts'

const P = '1a000000-0000-4000-8000-000000000000'
const RUN = '20261213-100000-abcd'

const state = vi.hoisted(() => ({ db: null as unknown, role: 'admin' as string }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(), requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) => c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  jsonError: (c: { json: (b: unknown, s: number) => unknown }, code: string, message: string, status = 400) => c.json({ ok: false, error: { code, message } }, status),
  callerCanAccessProject: async () => ({ allowed: true, role: state.role }),
}))

let routes: typeof import('../../supabase/functions/api/routes/ux-upload-review.ts')
let drive: typeof import('../../supabase/functions/_shared/upload-review-drive.ts')
beforeAll(async () => {
  routes = await import('../../supabase/functions/api/routes/ux-upload-review.ts')
  drive = await import('../../supabase/functions/_shared/upload-review-drive.ts')
})

type Res = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } }
type Call = { actor: string; path: string; body: Record<string, unknown>; method: string }

const page = (i: number, over: Record<string, unknown> = {}) => ({
  run_id: 'run1',
  project_id: P,
  path: `/p${String(i).padStart(2, '0')}`,
  label: `Page ${i}`,
  status: 'pending',
  score: null,
  facts: { key: `/p${i}`, label: `Page ${i}`, viewport: { width: 390, height: 844 } },
  thumbs: { scorecard: [`p${i}/settled.png`] },
  ...over,
})
const run = (over: Record<string, unknown> = {}) => ({
  id: 'run1',
  project_id: P,
  local_run_id: RUN,
  kind: 'scorecard',
  status: 'running',
  start_url: null,
  started_at: new Date().toISOString(),
  updated_at: '2026-12-13T10:00:00Z',
  created_by: 'u1',
  current_progress: null,
  detail: 'Shop · Android · viewport 390x844',
  ...over,
})

const storedScore = (key: string, label: string) => ({
  key,
  page: label,
  scores: Object.fromEntries(UX_DIMENSIONS.map((d) => [d, 7])),
  why: {},
  capped: {},
  overall: 7,
  issues: [],
  claims: [],
  promptVersion: UX_SCORECARD_PROMPT_VERSION,
})

/** The scorecard routes as a stub: /score answers per `score`, /group gives one cause, the PUT closes the run as the sync does. */
function setup(opts: {
  runs?: Array<Record<string, unknown>>
  pages?: Array<Record<string, unknown>>
  score?: (key: string, n: number) => { ok: boolean; code?: string; message?: string }
  onGroup?: () => Promise<void>
  /** Call the scorecard's own /group route, which writes findings and bumps updated_at. */
  realGroup?: boolean
  onPut?: (body: Record<string, unknown>) => Promise<void>
  beforeWrite?: (table: string, op: string, payload: Record<string, unknown> | Record<string, unknown>[] | null) => void
  rpcError?: (fn: string) => { code: string; message: string } | null
  /** False once the tab has closed: another review request is the browser, and it must not run. */
  browserOpen?: () => boolean
} = {}) {
  const db = makeFakeDb(
    { ux_runs: opts.runs ?? [run()], ux_surfaces: opts.pages ?? [] },
    {
      rpc: (fn) => (fn === 'release_llm_run_reservation' ? 0 : null),
      rpcError: opts.rpcError,
      beforeWrite: opts.beforeWrite as never,
    },
  ) as FakeDb
  state.db = db
  const calls: Call[] = []
  const tries = new Map<string, number>()
  const ownAs = (actor: string) => async (path: string, body: unknown, method = 'POST') => {
    const b = (body ?? {}) as Record<string, unknown>
    calls.push({ actor, path: path.replace(/^.*\/ux-scorecard\/[^/]+/, '') || '/', body: b, method })
    if (path.endsWith('/score')) {
      const key = (b.facts as { key: string }).key
      const n = (tries.get(key) ?? 0) + 1
      tries.set(key, n)
      const r = opts.score?.(key, n) ?? { ok: true }
      if (r.ok) {
        const row = db.tables.ux_surfaces!.find((s) => (s.facts as { key: string }).key === key)!
        Object.assign(row, { score: 7, status: 'baseline', scorecard: storedScore(key, String(row.label ?? key)) })
      }
      return { ok: r.ok, data: r.ok ? { score: { overall: 7 } } : undefined, message: r.message, code: r.code }
    }
    if (path.endsWith('/group')) {
      if (opts.onGroup) await opts.onGroup()
      if (opts.realGroup) return callGroupRoute()
      // The group route stores the causes and moves updated_at, the same write the real handler makes.
      const localRunId = /\/ux-scorecard\/([^/]+)\/group$/.exec(path)?.[1]
      const row = db.tables.ux_runs!.find((r) => r.local_run_id === localRunId) ?? db.tables.ux_runs![0]!
      Object.assign(row, { findings: [{ title: 'cause' }], updated_at: new Date(Date.now() + 1).toISOString() })
      return { ok: true, data: { causes: [{ title: 'cause' }] } }
    }
    if (method === 'PUT') {
      if (opts.onPut) await opts.onPut(b)
      Object.assign(db.tables.ux_runs![0]!, { status: b.status, error: b.error ?? null, updated_at: new Date(Date.now() + 1).toISOString() })
      // The scorecard sync releases the budget when the run leaves `running`.
      if (b.status && b.status !== 'running') await db.rpc('release_llm_run_reservation', { p_ux_run_id: 'run1' })
      return { ok: true, data: { budgetReleased: true } }
    }
    return { ok: true, data: {} }
  }
  const deps = { ownAs, background: () => null, shotHash: async () => 'abcdef0123456789' }
  const handlers = new Map<string, (c: unknown) => Promise<unknown>>()
  routes.registerUxUploadReviewRoutes({ post: (p: string, ...h: Array<(c: unknown) => Promise<unknown>>) => handlers.set(`POST ${p}`, h[h.length - 1]!) } as never, deps as never)
  const ctx = (b: unknown, userId: string) => {
    const vars: Record<string, unknown> = { userId }
    return { req: { json: async () => b, param: (k: string) => ({ pid: P, runId: RUN })[k], header: () => undefined }, get: (k: string) => vars[k], json: (x: unknown, status = 200) => ({ body: x, status }) }
  }
  const review = async (b: unknown = { app: 'Shop' }, userId = 'u1') => {
    if (opts.browserOpen && !opts.browserOpen()) throw new Error('the browser stopped')
    return (await handlers.get('POST /v1/admin/projects/:pid/ux-scorecard/:runId/review')!(ctx(b, userId))) as Res
  }
  const cancel = async (userId = 'u1') => (await routes.cancelUploadReview(ctx({}, userId) as never, db as never, deps as never)) as unknown as Res | null
  const progress = () => readUploadReviewProgress(db.tables.ux_runs![0]!.current_progress)!
  return { db, calls, deps, review, cancel, progress }
}

/** The scorecard's own grouping route, including its write of findings and updated_at. */
async function callGroupRoute(): Promise<{ ok: boolean; data?: unknown; message?: string; code?: string }> {
  ;(globalThis as { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno = { env: { get: () => undefined } }
  const scorecard = await import('../../supabase/functions/api/routes/ux-scorecard.ts')
  const handlers = new Map<string, (c: unknown) => Promise<unknown>>()
  scorecard.registerUxScorecardRoutes({
    get: () => {},
    post: (p: string, ...h: Array<(c: unknown) => Promise<unknown>>) => handlers.set(`POST ${p}`, h[h.length - 1]!),
    put: () => {},
    patch: () => {},
    delete: () => {},
  } as never, { auth: async (_c: unknown, next: () => Promise<void>) => next() })
  const ctx = {
    req: { json: async () => ({}), param: (k: string) => ({ pid: P, runId: RUN })[k], header: () => undefined },
    get: (k: string) => (k === 'userId' ? 'u1' : undefined),
    json: (x: unknown, status = 200) => ({ body: x, status }),
  }
  const res = (await handlers.get('POST /v1/admin/projects/:pid/ux-scorecard/:runId/group')!(ctx)) as Res
  return { ok: res.body.ok, data: res.body.data, message: res.body.error?.message, code: res.body.error?.code }
}

/** The Screens page's read of a check: GET the scorecard, which is what a reload shows. */
async function openScreens(): Promise<Res> {
  ;(globalThis as { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno = { env: { get: () => undefined } }
  const scorecard = await import('../../supabase/functions/api/routes/ux-scorecard.ts')
  const handlers = new Map<string, (c: unknown) => Promise<unknown>>()
  const app = {
    get: (p: string, ...h: Array<(c: unknown) => Promise<unknown>>) => handlers.set(`GET ${p}`, h[h.length - 1]!),
    post: () => {},
    put: () => {},
    patch: () => {},
    delete: () => {},
  }
  scorecard.registerUxScorecardRoutes(app as never, { auth: async (_c: unknown, next: () => Promise<void>) => next() })
  const ctx = {
    req: {
      param: (k: string) => ({ pid: P, runId: RUN })[k],
      query: (k: string) => (k === 'run' ? RUN : undefined),
      header: () => undefined,
    },
    get: (k: string) => (k === 'userId' ? 'u1' : undefined),
    json: (x: unknown, status = 200) => ({ body: x, status }),
  }
  return (await handlers.get('GET /v1/admin/projects/:pid/ux-scorecard')!(ctx)) as Res
}

beforeEach(() => {
  state.role = 'admin'
})

describe('the rules of a folder review', () => {
  const pages = [1, 2, 3, 4, 5, 6].map((i) => ({ key: `/p${i}`, label: `P${i}`, status: 'pending', score: null, shots: ['x'] }))

  it('takes the waiting screens a batch at a time, then groups, then is done', () => {
    const p = newUploadReviewProgress('Shop', [...pages, { key: '/old', label: 'Old', status: 'baseline', score: 6, shots: ['x'] }])
    expect(p).toMatchObject({ kind: 'upload_review', total: 7, done: ['/old'] })
    const first = nextUploadReviewStep(p, pages)
    expect(first.step === 'score' && first.pages.map((x) => x.key)).toEqual(['/p1', '/p2', '/p3', '/p4'].slice(0, UPLOAD_REVIEW_BATCH))
    p.done.push('/p1', '/p2', '/p3', '/p4', '/p5')
    p.failed.push({ key: '/p6', why: 'no' })
    expect(nextUploadReviewStep(p, pages)).toEqual({ step: 'group' })
    expect(nextUploadReviewStep({ ...p, grouped: true }, pages)).toEqual({ step: 'done' })
  })

  it('a failed call is tried again, and recorded as not reviewed after the last try', () => {
    const p = newUploadReviewProgress('Shop', pages)
    for (let i = 1; i < UPLOAD_REVIEW_MAX_TRIES; i++) recordScoreFailure(p, '/p1', 'timeout')
    expect(p.failed).toEqual([])
    recordScoreFailure(p, '/p1', 'timeout')
    expect(p.failed).toEqual([{ key: '/p1', why: 'timeout' }])
  })

  it("reads like a website check on Screens' running line, and a closed check names the screens left out", () => {
    const p: UploadReviewProgress = { ...newUploadReviewProgress('Shop', pages), done: ['/p1', '/p2'], failed: [{ key: '/p3', why: 'The model did not answer.' }] }
    expect(uploadReviewStatus(p)).toMatchObject({ total: 6, captured: 6, scored: 2, handled: 3, step: 'score', failed: [{ page: '/p3', why: 'The model did not answer.' }], closeError: null })
    expect(uploadReviewStatus({ ...p, grouped: true, finalizing: { status: 'done', causes: [], error: null, attempts: 1, closeError: 'The run is locked.' } }).closeError).toBe('The run is locked.')
    const resumed: UploadReviewProgress = newUploadReviewProgress('Shop', pages.map((x) => ({ ...x, status: 'pending', score: null })))
    const saved: UploadReviewPage[] = pages.map((x) => (x.key === '/p1' ? { ...x, status: 'baseline', score: 8 } : x))
    reconcileUploadReview(resumed, saved)
    expect(resumed.done).toEqual(['/p1'])
    expect(nextUploadReviewStep(resumed, saved).step).toBe('score')
    expect(uploadReviewCloseError(p, null)).toBe('1 of 6 screens were not reviewed: The model did not answer.')
    expect(uploadReviewCloseError({ ...p, failed: [] }, 'timeout')).toBe('Grouping did not finish: timeout')
    expect(readUploadReviewProgress({ kind: 'site_check', pages: [] })).toBeNull()
  })
})

describe('starting the review', () => {
  // mushi-report: 7e8b054a-6842-4f4e-8d18-a85f225cedbe
  it('the uploader starts it, and the server reviews every screen once, groups and closes with no page open', async () => {
    const { review, calls, db, deps, progress } = setup({ pages: Array.from({ length: 9 }, (_, i) => page(i + 1)) })
    const r = await review()
    // No background runtime here: the call takes the first step itself.
    expect(r.body.data).toMatchObject({ status: 'running', total: 9, scored: UPLOAD_REVIEW_BATCH })
    // The tab is gone: the server's loop goes on, as the member who uploaded.
    await drive.driveUploadReview(db as never, 'run1', deps as never)
    const scored = calls.filter((c) => c.path === '/score').map((c) => (c.body.facts as { key: string }).key)
    expect(scored.sort()).toEqual(Array.from({ length: 9 }, (_, i) => `/p${i + 1}`).sort())
    expect(new Set(calls.map((c) => c.actor))).toEqual(new Set(['u1']))
    expect(calls.find((c) => c.path === '/score')!.body).toMatchObject({ app: 'Shop', shot_hash: 'abcdef0123456789' })
    const close = calls.find((c) => c.method === 'PUT')!
    expect(close.body).toMatchObject({ status: 'done', fromSaved: true, pages: [], viewport: '390x844', error: null, causes: [{ title: 'cause' }] })
    expect(calls.map((c) => c.path).slice(-2)).toEqual(['/group', '/'])
    expect(db.tables.ux_runs![0]).toMatchObject({ status: 'done' })
    expect(progress()).toMatchObject({ grouped: true, leaseUntil: null, failed: [] })
    expect(progress().done).toHaveLength(9)
  })

  // mushi-report: 7e8b054a-6842-4f4e-8d18-a85f225cedbe
  it('grouping through the scorecard route still saves the close request', async () => {
    const t = setup({ pages: [page(1)], realGroup: true })
    await t.review()
    await drive.driveUploadReview(t.db as never, 'run1', t.deps as never)
    expect(t.calls.some((c) => c.path === '/group')).toBe(true)
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'done' })
    expect(t.progress()).toMatchObject({ grouped: true, leaseUntil: null })
    expect(t.calls.filter((c) => c.method === 'PUT')).toHaveLength(1)
  })

  it('refuses a viewer, another member, a check that runs by itself, and a check with no screens', async () => {
    state.role = 'viewer'
    expect((await setup({ pages: [page(1)] }).review()).status).toBe(403)
    state.role = 'admin'
    expect((await setup({ pages: [page(1)] }).review({}, 'u2')).body.error?.code).toBe('NOT_YOURS')
    const site = setup({ runs: [run({ start_url: 'https://app.example.com/', current_progress: { kind: 'site_check', pages: [] } })], pages: [page(1)] })
    expect((await site.review()).body.error?.code).toBe('NOT_AN_UPLOAD')
    expect(site.db.tables.ux_runs![0]!.current_progress).toEqual({ kind: 'site_check', pages: [] })
    const worker = setup({ runs: [run({ current_progress: { kind: 'worker_capture' } })], pages: [page(1)] })
    expect((await worker.review()).body.error?.code).toBe('NOT_AN_UPLOAD')
    expect((await setup({ pages: [] }).review()).body.error?.code).toBe('NO_SCREENS')
  })

  it('a second call only answers where the review is; it never starts a second one', async () => {
    const t = setup({ pages: [page(1), page(2)] })
    await t.review()
    const before = t.calls.length
    t.db.tables.ux_runs![0]!.current_progress = { ...t.progress(), leaseUntil: '2999-01-01T00:00:00Z' }
    const again = await t.review()
    expect(again.body.data).toMatchObject({ status: 'running', total: 2 })
    expect(t.calls.length).toBe(before)
  })

  it('finishes after the browser stops, and Screens shows the scores when it opens again', async () => {
    let open = true
    const t = setup({ pages: [page(1), page(2), page(3)], browserOpen: () => open })
    await t.review()
    open = false
    await drive.driveUploadReview(t.db as never, 'run1', t.deps as never)
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'done' })
    const reopened = await openScreens()
    const rows = (reopened.body.data?.rows ?? []) as Array<{ key: string; overall: number }>
    expect(rows.map((r) => r.key).sort()).toEqual(['/p01', '/p02', '/p03'])
    expect(rows.every((r) => r.overall === 7)).toBe(true)
  })
})

describe('the server loop', () => {
  it('scores nothing while another driver holds the lease, and two drivers never score one screen twice', async () => {
    const held = setup({ runs: [run({ current_progress: { ...newUploadReviewProgress('Shop', []), total: 2, leaseUntil: '2999-01-01T00:00:00Z' } })], pages: [page(1), page(2)] })
    await drive.driveUploadReview(held.db as never, 'run1', held.deps as never)
    expect(held.calls).toEqual([])

    const pages = Array.from({ length: 12 }, (_, i) => page(i + 1))
    const t = setup({ runs: [run({ current_progress: newUploadReviewProgress('Shop', pages.map((p) => ({ key: p.path, label: p.label, status: 'pending', score: null, shots: ['x'] }))) })], pages })
    await Promise.all([drive.driveUploadReview(t.db as never, 'run1', t.deps as never), drive.driveUploadReview(t.db as never, 'run1', t.deps as never)])
    await drive.driveUploadReview(t.db as never, 'run1', t.deps as never)
    const keys = t.calls.filter((c) => c.path === '/score').map((c) => (c.body.facts as { key: string }).key)
    expect(keys).toHaveLength(12)
    expect(new Set(keys).size).toBe(12)
  })

  it('tries a failing screen again, then closes saying it was not reviewed; it is never counted as scored', async () => {
    const t = setup({ pages: [page(1), page(2)], score: (key) => (key === '/p2' ? { ok: false, message: 'The model did not answer.' } : { ok: true }) })
    await t.review()
    await drive.driveUploadReview(t.db as never, 'run1', t.deps as never)
    expect(t.calls.filter((c) => c.path === '/score' && (c.body.facts as { key: string }).key === '/p2')).toHaveLength(UPLOAD_REVIEW_MAX_TRIES)
    expect(t.progress()).toMatchObject({ done: ['/p01'], failed: [{ key: '/p02', why: 'The model did not answer.' }] })
    expect(t.db.tables.ux_surfaces!.find((s) => s.path === '/p02')).toMatchObject({ status: 'blocked', score: null, note: 'Not reviewed: The model did not answer.' })
    expect(t.calls.find((c) => c.method === 'PUT')!.body.error).toBe('1 of 2 screens were not reviewed: The model did not answer.')
    expect(uploadReviewStatus(t.progress())).toMatchObject({ scored: 1, handled: 2 })
  })

  it('a screen with no stored picture is recorded, never sent to be scored', async () => {
    const t = setup({ pages: [page(1), page(2, { thumbs: { scorecard: [] } })] })
    await t.review()
    await drive.driveUploadReview(t.db as never, 'run1', t.deps as never)
    expect(t.calls.filter((c) => c.path === '/score')).toHaveLength(1)
    expect(t.progress().failed).toEqual([{ key: '/p02', why: 'No screenshot was stored for this screen.' }])
  })

  it("a spent budget sets the waiting screens aside for 'Score the rest' and closes the check", async () => {
    const pages = Array.from({ length: 7 }, (_, i) => page(i + 1))
    let n = 0
    const t = setup({ pages, score: () => (++n <= 2 ? { ok: true } : { ok: false, code: 'RUN_BUDGET_SPENT', message: 'The AI budget held for this check ran out.' }) })
    await t.review()
    await drive.driveUploadReview(t.db as never, 'run1', t.deps as never)
    expect(t.calls.filter((c) => c.path === '/score')).toHaveLength(UPLOAD_REVIEW_BATCH)
    const aside = t.db.tables.ux_surfaces!.filter((s) => s.status === 'blocked')
    expect(aside).toHaveLength(5)
    expect(aside.every((s) => String(s.note).startsWith('Not scored: the AI budget held for this check covered 2 screens'))).toBe(true)
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'done' })
  })

  it('counts a screen that was scored after the last checkpoint', async () => {
    const pending = [1, 2].map((i) => ({ key: `/p${String(i).padStart(2, '0')}`, label: `Page ${i}`, status: 'pending', score: null, shots: ['x'] }))
    const job = newUploadReviewProgress('Shop', pending)
    const t = setup({
      runs: [run({ current_progress: job })],
      pages: [page(1, { status: 'baseline', score: 7, scorecard: storedScore('/p01', 'Page 1') }), page(2)],
    })
    await drive.driveUploadReview(t.db as never, 'run1', t.deps as never)
    expect(t.calls.filter((c) => c.path === '/score').map((c) => (c.body.facts as { key: string }).key)).toEqual(['/p2'])
    expect(t.progress().done.slice().sort()).toEqual(['/p01', '/p02'])
    expect(uploadReviewStatus(t.progress())).toMatchObject({ scored: 2, handled: 2 })
    expect(t.db.tables.ux_surfaces!.every((s) => s.score === 7)).toBe(true)
  })
})

describe('Cancel and the tick', () => {
  it('Cancel closes the review with the screens already reviewed, and the loop stops', async () => {
    const t = setup({ pages: Array.from({ length: 9 }, (_, i) => page(i + 1)) })
    await t.review()
    const r = (await t.cancel())!
    expect(r.body.data).toMatchObject({ status: 'stopped', total: 9 })
    expect(t.calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ status: 'stopped', fromSaved: true })
    const before = t.calls.filter((c) => c.path === '/score').length
    await drive.driveUploadReview(t.db as never, 'run1', t.deps as never)
    expect(t.calls.filter((c) => c.path === '/score').length).toBe(before)
    expect(await setup({ runs: [run({ current_progress: { kind: 'site_check', pages: [] } })] }).cancel()).toBeNull()
  })

  it('Cancel while grouping is in flight keeps the stopped check, and the completion does not close it again', async () => {
    let releasePut = () => {}
    let markPut = () => {}
    const hold = new Promise<void>((resolve) => { releasePut = resolve })
    const putStarted = new Promise<void>((resolve) => { markPut = resolve })
    let cancelP: Promise<unknown> = Promise.resolve()
    let t!: ReturnType<typeof setup>
    t = setup({
      pages: [page(1)],
      onGroup: async () => {
        cancelP = t.cancel()
        await putStarted
      },
      onPut: async (body) => {
        if (body.status === 'stopped') {
          markPut()
          await hold
        }
      },
    })
    await t.review()
    await drive.driveUploadReview(t.db as never, 'run1', t.deps as never)
    releasePut()
    await cancelP
    expect(t.calls.filter((c) => c.method === 'PUT').map((c) => c.body.status)).toEqual(['stopped'])
    expect(t.db.rpcCalls.filter((c) => c.fn === 'release_llm_run_reservation')).toHaveLength(1)
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'stopped' })
    expect(t.progress()).toMatchObject({ grouped: false, leaseUntil: null })
    expect(t.progress().done).toContain('/p01')
  })

  it('Cancel retries from the latest checkpoint when progress changes after its read', async () => {
    let raced = false
    let t!: ReturnType<typeof setup>
    t = setup({
      pages: [page(1), page(2)],
      beforeWrite: (table, op, payload) => {
        const finalizing = !Array.isArray(payload)
          ? (payload?.current_progress as { finalizing?: { status?: string } } | undefined)?.finalizing
          : null
        const stopping = !Array.isArray(payload) && (payload?.status === 'stopped' || finalizing?.status === 'stopped')
        if (raced || table !== 'ux_runs' || op !== 'update' || !stopping) return
        raced = true
        const current = t.db.tables.ux_runs![0]!
        t.db.tables.ux_runs![0] = {
          ...current,
          updated_at: '2026-12-13T10:01:00Z',
          current_progress: {
            ...t.progress(),
            done: ['/p01', '/p02'],
            leaseUntil: null,
          },
        }
      },
    })
    await t.review()
    const result = (await t.cancel())!
    expect(result.body.data).toMatchObject({ status: 'stopped', scored: 2, handled: 2 })
    expect(t.progress().done).toEqual(['/p01', '/p02'])
    expect(t.calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ status: 'stopped' })
  })

  it('retries finalization after the worker exits between the terminal checkpoint and close', async () => {
    let interrupt = true
    const t = setup({
      pages: [page(1)],
      onPut: async () => {
        if (interrupt) throw new Error('worker exited')
      },
    })
    await t.review()
    await drive.driveUploadReview(t.db as never, 'run1', t.deps as never)
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'running' })
    expect(t.progress()).toMatchObject({
      grouped: true,
      finalizing: { status: 'done', causes: [{ title: 'cause' }], error: null },
    })
    expect(t.db.rpcCalls.filter((c) => c.fn === 'release_llm_run_reservation')).toHaveLength(0)
    expect(t.progress().finalizing).toMatchObject({ attempts: 1, closeError: 'worker exited' })

    // The close waits out its delay: a tick before it sends nothing.
    const puts = () => t.calls.filter((c) => c.method === 'PUT').length
    const before = puts()
    await routes.tickUploadReviews(t.db as never, t.deps as never, new Date())
    expect(puts()).toBe(before)
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'running' })

    interrupt = false
    t.db.tables.ux_runs![0]!.current_progress = { ...t.progress(), leaseUntil: new Date(Date.now() - 1000).toISOString() }
    await routes.tickUploadReviews(t.db as never, t.deps as never, new Date())
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'done' })
    expect(t.db.rpcCalls.filter((c) => c.fn === 'release_llm_run_reservation')).toHaveLength(1)
  })

  // mushi-report: 7e8b054a-6842-4f4e-8d18-a85f225cedbe
  it('the tick never sends a second close while the first one is still in flight', async () => {
    let tickPuts = -1
    const t = setup({
      pages: [page(1)],
      onPut: async () => {
        // The minute tick runs while the worker's close is still pending.
        if (tickPuts < 0) {
          tickPuts = 0
          const before = t.calls.filter((c) => c.method === 'PUT').length
          await routes.tickUploadReviews(t.db as never, t.deps as never, new Date())
          tickPuts = t.calls.filter((c) => c.method === 'PUT').length - before
        }
      },
    })
    await t.review()
    await drive.driveUploadReview(t.db as never, 'run1', t.deps as never)
    expect(tickPuts).toBe(0)
    expect(t.calls.filter((c) => c.method === 'PUT')).toHaveLength(1)
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'done' })
  })

  it('a refused close is recorded and retried later, then fails with its reason and gives the budget back', async () => {
    const progress: UploadReviewProgress = { ...newUploadReviewProgress('Shop', []), grouped: true, finalizing: { status: 'done', causes: [], error: null } }
    const t = setup({ runs: [run({ current_progress: progress })] })
    t.deps.ownAs = () => async (path: string, body: unknown, method = 'POST') => {
      t.calls.push({ actor: 'u1', path, body: body as Record<string, unknown>, method })
      return { ok: false, message: 'The run is locked.' }
    }
    const expire = () => (t.db.tables.ux_runs![0]!.current_progress = { ...t.progress(), leaseUntil: new Date(Date.now() - 1000).toISOString() })
    await routes.tickUploadReviews(t.db as never, t.deps as never, new Date())
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'running' })
    expect(t.progress().finalizing).toMatchObject({ attempts: 1, closeError: 'The run is locked.' })
    expect(uploadReviewStatus(t.progress()).closeError).toBe('The run is locked.')
    expect(Date.parse(t.progress().leaseUntil!)).toBeGreaterThan(Date.now() + 30_000)
    for (let i = 2; i <= UPLOAD_REVIEW_CLOSE_MAX_TRIES; i++) {
      expire()
      await routes.tickUploadReviews(t.db as never, t.deps as never, new Date())
    }
    expect(t.calls.filter((c) => c.method === 'PUT')).toHaveLength(UPLOAD_REVIEW_CLOSE_MAX_TRIES)
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'failed', error: 'The check could not be closed: The run is locked.' })
    expect(t.progress().finalizing).toBeUndefined()
    expect(t.db.rpcCalls.filter((c) => c.fn === 'release_llm_run_reservation')).toHaveLength(1)
  })

  it('a saved close request older than 3 hours is finished, not timed out', async () => {
    const old = new Date(Date.now() - 4 * 3600_000).toISOString()
    const progress: UploadReviewProgress = { ...newUploadReviewProgress('Shop', []), grouped: true, finalizing: { status: 'done', causes: [{ title: 'cause' }], error: null } }
    const t = setup({ runs: [run({ started_at: old, current_progress: progress })] })
    await routes.tickUploadReviews(t.db as never, t.deps as never, new Date())
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'done', error: null })
    expect(t.calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ status: 'done', causes: [{ title: 'cause' }] })
  })

  it('the tick releases the budget after a terminal result was saved before cleanup', async () => {
    const progress: UploadReviewProgress = {
      ...newUploadReviewProgress('Shop', []),
      grouped: true,
      finalizing: { status: 'done', causes: [{ title: 'cause' }], error: null },
    }
    const t = setup({
      runs: [run({ status: 'done', current_progress: progress })],
    })
    expect(await routes.tickUploadReviews(t.db as never, t.deps as never, new Date())).toBe(0)
    expect(t.db.rpcCalls.filter((c) => c.fn === 'release_llm_run_reservation')).toHaveLength(1)
    expect(t.progress().finalizing).toBeUndefined()
  })

  // mushi-report: 7e8b054a-6842-4f4e-8d18-a85f225cedbe
  it('a close claim still holds when the database returns the same instant as +00:00', async () => {
    const progress: UploadReviewProgress = { ...newUploadReviewProgress('Shop', []), grouped: true, finalizing: { status: 'done', causes: [], error: null }, leaseUntil: new Date(Date.now() + 60_000).toISOString() }
    const t = setup({ runs: [run({ current_progress: progress, updated_at: '2026-12-13T10:00:00.000+00:00' })] })
    const held = await drive.finishUploadReviewFinalization(t.db as never, t.db.tables.ux_runs![0] as never, t.deps.ownAs('u1'), progress, '2026-12-13T10:00:00.000Z')
    expect(held.outcome).toBe('stepped')
    expect(t.calls.filter((c) => c.method === 'PUT')).toHaveLength(1)
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'done' })
  })

  it('a closer that lost its claim does not send the terminal PUT', async () => {
    const progress: UploadReviewProgress = { ...newUploadReviewProgress('Shop', []), grouped: true, finalizing: { status: 'done', causes: [], error: null }, leaseUntil: new Date(Date.now() + 60_000).toISOString() }
    const t = setup({ runs: [run({ current_progress: progress, updated_at: '2026-12-13T10:00:00.000Z' })] })
    const held = await drive.finishUploadReviewFinalization(t.db as never, t.db.tables.ux_runs![0] as never, t.deps.ownAs('u1'), progress, '2026-12-13T10:00:00.000Z')
    expect(held.outcome).toBe('stepped')
    expect(t.calls.filter((c) => c.method === 'PUT')).toHaveLength(1)

    const again: UploadReviewProgress = { ...newUploadReviewProgress('Shop', []), grouped: true, finalizing: { status: 'done', causes: [], error: null }, leaseUntil: new Date(Date.now() + 60_000).toISOString() }
    const stolen = setup({ runs: [run({ current_progress: again, updated_at: '2026-12-13T10:05:00.000Z' })] })
    const lost = await drive.finishUploadReviewFinalization(stolen.db as never, stolen.db.tables.ux_runs![0] as never, stolen.deps.ownAs('u1'), again, '2026-12-13T10:00:00.000Z')
    expect(lost.outcome).toBe('held')
    expect(stolen.calls.filter((c) => c.method === 'PUT')).toHaveLength(0)
    expect(stolen.db.tables.ux_runs![0]).toMatchObject({ status: 'running' })
  })

  // mushi-report: 7e8b054a-6842-4f4e-8d18-a85f225cedbe
  it('a close claim matches the same instant written as Z or as +00:00', async () => {
    const progress: UploadReviewProgress = { ...newUploadReviewProgress('Shop', []), grouped: true, finalizing: { status: 'done', causes: [], error: null }, leaseUntil: new Date(Date.now() + 60_000).toISOString() }
    const t = setup({ runs: [run({ current_progress: progress, updated_at: '2026-12-13T10:00:00+00:00' })] })
    expect(await drive.holdsUploadReviewCloseClaim(t.db as never, 'run1', '2026-12-13T10:00:00.000Z')).toBe(true)
    const held = await drive.finishUploadReviewFinalization(t.db as never, t.db.tables.ux_runs![0] as never, t.deps.ownAs('u1'), progress, '2026-12-13T10:00:00.000Z')
    expect(held.outcome).toBe('stepped')
    expect(t.calls.filter((c) => c.method === 'PUT')).toHaveLength(1)
  })

  it('the 3-hour timeout does not fail a review that saved a close request after the tick read it', async () => {
    const old = new Date(Date.now() - 4 * 3600_000).toISOString()
    const job = newUploadReviewProgress('Shop', [{ key: '/p01', label: 'Page 1', status: 'pending', score: null, shots: ['x'] }])
    const t = setup({ runs: [run({ started_at: old, current_progress: job })] })
    t.db.tables.ux_runs![0]!.current_progress = { ...job, grouped: true, finalizing: { status: 'done', causes: [{ title: 'cause' }], error: null } }
    await drive.failRun(t.db as never, t.db.tables.ux_runs![0] as never, job, 'The review ran for more than 3 hours and was stopped. The screens it reviewed are kept.')
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'running' })
    expect(t.progress().finalizing).toMatchObject({ status: 'done' })
    expect(t.db.rpcCalls.filter((c) => c.fn === 'release_llm_run_reservation')).toHaveLength(0)
  })

  it('a permanent close failure keeps the close request until the budget is released', async () => {
    let releaseFails = true
    const progress: UploadReviewProgress = { ...newUploadReviewProgress('Shop', []), grouped: true, finalizing: { status: 'done', causes: [], error: null, attempts: UPLOAD_REVIEW_CLOSE_MAX_TRIES - 1 } }
    const t = setup({
      runs: [run({ current_progress: progress })],
      rpcError: (fn) => (releaseFails && fn === 'release_llm_run_reservation' ? { code: 'XX000', message: 'budget still held' } : null),
    })
    t.deps.ownAs = () => async (path: string, body: unknown, method = 'POST') => {
      t.calls.push({ actor: 'u1', path, body: body as Record<string, unknown>, method })
      return { ok: false, message: 'The run is locked.' }
    }
    await routes.tickUploadReviews(t.db as never, t.deps as never, new Date())
    expect(t.db.tables.ux_runs![0]).toMatchObject({ status: 'failed', error: 'The check could not be closed: The run is locked.' })
    expect(t.progress().finalizing).toMatchObject({ closeError: 'The run is locked.' })

    releaseFails = false
    await routes.tickUploadReviews(t.db as never, t.deps as never, new Date())
    expect(t.progress().finalizing).toBeUndefined()
    expect(t.db.rpcCalls.filter((c) => c.fn === 'release_llm_run_reservation').length).toBeGreaterThan(1)
  })

  it('the tick picks up a review no loop holds and stops one older than 3 hours', async () => {
    const old = new Date(Date.now() - 4 * 3600_000).toISOString()
    const job = newUploadReviewProgress('Shop', [{ key: '/p01', label: 'Page 1', status: 'pending', score: null, shots: ['x'] }])
    const t = setup({ runs: [run({ current_progress: job }), run({ id: 'stale', local_run_id: '20261213-050000-aaaa', started_at: old, current_progress: job })], pages: [page(1)] })
    expect(await routes.tickUploadReviews(t.db as never, t.deps as never, new Date())).toBe(1)
    expect(t.db.tables.ux_runs!.find((x) => x.id === 'stale')).toMatchObject({ status: 'failed', error: expect.stringMatching(/more than 3 hours/) })
    expect(t.db.tables.ux_runs!.find((x) => x.id === 'run1')).toMatchObject({ status: 'done' })
  })
})
