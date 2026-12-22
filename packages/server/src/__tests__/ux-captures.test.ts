/**
 * FILE: ux-captures.test.ts
 * PURPOSE: UX captures from any driver (ADR 0073): the wire shape, the run a
 *          native upload opens (kind scorecard, with its platform and device),
 *          the page rows and upload names the scorecard's score route reads,
 *          and the route: the key's own app only, never for viewers, the
 *          scoring budget reserved before the run exists.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { capturesBodyError, capturesPartRefusal, capturesPlan, capturesRunRow, capturesViewport, captureShotName, UxCapturesBody } from '../../supabase/functions/_shared/ux-captures.ts'
import { defaultScorecardRun, partialRunIds, savedRowsAsPages, scorecardRunRow, scorecardSurfaceKey, scorecardSurfaceRow, UxScorecardSnapshot } from '../../supabase/functions/_shared/ux-scorecard-io.ts'
import { provenanceColumns } from '../../supabase/functions/_shared/ux-provenance.ts'
import { scorecardPageKey } from '../../supabase/functions/_shared/ux-scorecard.ts'

const P = '1a000000-0000-4000-8000-000000000000'
const OTHER = '1b000000-0000-4000-8000-000000000000'
const NOW = new Date('2026-11-27T10:00:00Z')

const facts = (key: string, over: Record<string, unknown> = {}) => ({
  key,
  path: key.startsWith('/') ? key : `/${key}`,
  label: key,
  title: key,
  headings: [],
  text: 'Welcome',
  controls: ['Get started'],
  settleMs: null,
  axe: null,
  overflowX: false,
  consoleErrors: 0,
  cls: 0,
  viewport: { width: 390, height: 844 },
  ...over,
})

const body = (over: Record<string, unknown> = {}) => ({ platform: 'android', device: 'Pixel 8', source: 'adb', pages: [{ facts: facts('/welcome'), shots: ['early', 'settled'] }, { facts: facts('/sign-up'), shots: ['settled'] }], ...over })

describe('the wire shape and rows', () => {
  it('takes pages in the scorecard capture shape, and refuses anything else', () => {
    expect(UxCapturesBody.safeParse(body()).success).toBe(true)
    expect(UxCapturesBody.safeParse(body({ platform: 'symbian' })).success).toBe(false)
    expect(UxCapturesBody.safeParse(body({ pages: [] })).success).toBe(false)
    expect(UxCapturesBody.safeParse(body({ pages: [{ facts: facts('/x'), shots: ['final'] }] })).success).toBe(false)
    expect(UxCapturesBody.safeParse(body({ scoreVia: 'me' })).success).toBe(false)
    expect(UxCapturesBody.safeParse(body({ pages: Array.from({ length: 61 }, (_, i) => ({ facts: facts(`/p${i}`), shots: ['settled'] })) })).success).toBe(false)
  })

  it('opens a scorecard run that says where its captures came from', () => {
    const b = UxCapturesBody.parse(body({ app: 'Shop' }))
    expect(capturesViewport(b)).toBe('390x844')
    expect(capturesViewport({ ...b, viewport: '10x10' })).toBeNull()
    const row = capturesRunRow(b, { projectId: P, localRunId: '20261127-100000-abcd', userId: 'u1', viewport: '390x844', now: NOW })
    expect(row).toMatchObject({ kind: 'scorecard', status: 'running', start_url: null, platform: 'android', device: 'Pixel 8', capture_source: 'adb', detail: 'Shop · Android · Pixel 8 · viewport 390x844', model: 'server' })
  })

  it('plans one unscored page row and one upload per shot, named as the score route reads them', () => {
    const plan = capturesPlan(UxCapturesBody.parse(body()), { projectId: P, runRowId: 'run1', now: NOW })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.uploads.map((u) => u.name)).toEqual(['welcome/early.png', 'welcome/settled.png', 'sign-up/settled.png'])
    expect(plan.uploads[0]!.path).toBe(`${P}/run1/scorecard/welcome/early.png`)
    expect(plan.surfaces).toHaveLength(2)
    expect(plan.surfaces[0]).toMatchObject({ run_id: 'run1', kind: 'page', status: 'pending', thumbs: { scorecard: ['welcome/early.png', 'welcome/settled.png'] } })
    expect(captureShotName('/Sign up', 'settled')).toBe('sign-up/settled.png')
  })

  it('stores a screen named "01-home" under a path that starts with / (ux_surfaces_path_check, live 2026-11-30)', () => {
    expect(scorecardPageKey('01-home')).toBe('/01-home')
    expect(scorecardPageKey('')).toBe('/')
    // Stored names do not move: both forms slug to the same surface key.
    expect(scorecardSurfaceKey(scorecardPageKey('01-home'))).toBe(scorecardSurfaceKey('01-home'))
    const row = scorecardSurfaceRow({ facts: facts('x', { key: '01-home', path: '/' }), shots: [] } as never, { projectId: P, runRowId: 'r', now: NOW })
    expect(String(row.path)).toMatch(/^\//)
    expect(row.surface_key).toBe('01-home')
    const plan = capturesPlan(UxCapturesBody.parse(body({ pages: [{ facts: facts('x', { key: '01-home', path: '/' }), shots: ['settled'] }] })), { projectId: P, runRowId: 'r', now: NOW })
    expect(plan.ok && plan.surfaces[0]!.path).toBe('/01-home')
    expect(plan.ok && plan.uploads[0]).toMatchObject({ page: '/01-home', name: '01-home/settled.png' })
  })

  it('refuses facts too big to store (Thai text is 3 bytes a letter), naming the screen, before any run exists', () => {
    const plan = capturesPlan(UxCapturesBody.parse(body({ pages: [{ facts: facts('/big', { label: 'Big page', text: 'ก'.repeat(12_000), controls: Array.from({ length: 120 }, () => 'ข'.repeat(120)), headings: Array.from({ length: 40 }, () => 'ค'.repeat(200)) }), shots: ['settled'] }] })), { projectId: P, runRowId: 'r', now: NOW })
    expect(plan).toMatchObject({ ok: false, message: expect.stringContaining('"Big page"') })
  })

  it('names the screen a refused body is about', () => {
    const raw = body({ pages: [{ facts: facts('/a'), shots: ['settled'] }, { facts: { ...facts('/b', { label: 'Sign up' }), path: 'sign-up' }, shots: ['settled'] }] })
    const r = UxCapturesBody.safeParse(raw)
    expect(r.success).toBe(false)
    if (r.success) return
    expect(capturesBodyError(r.error.issues, raw)).toMatch(/^Screen "Sign up" \(number 2\) facts\.path: /)
  })

  it('refuses two screens with one key', () => {
    const plan = capturesPlan(UxCapturesBody.parse(body({ pages: [{ facts: facts('/a'), shots: ['settled'] }, { facts: facts('/a'), shots: ['settled'] }] })), { projectId: P, runRowId: 'r', now: NOW })
    expect(plan).toMatchObject({ ok: false, message: expect.stringContaining('Two pages') })
  })
})

describe('which build a check shows', () => {
  const build = { appVersion: '1.117.0', buildNumber: '1117', otaId: 'ota.429', commitSha: 'ABCDEF1', envUrl: 'https://kensaur.us/glot-it', capturedAt: '2026-11-30T09:00:00Z', osVersion: 'Android 15', deviceModel: 'Pixel 8' }

  it('records the version, build, OTA, commit, address, time, OS and model on the run', () => {
    const b = UxCapturesBody.parse(body(build))
    const row = capturesRunRow(b, { projectId: P, localRunId: '20261130-100000-abcd', userId: 'u1', viewport: '390x844', now: NOW })
    expect(row).toMatchObject({ app_version: '1.117.0', build_number: '1117', ota_id: 'ota.429', commit_sha: 'abcdef1', env_url: 'https://kensaur.us/glot-it', captured_at: '2026-11-30T09:00:00Z', os_version: 'Android 15', device_model: 'Pixel 8' })
  })

  it('refuses a commit that is not hex, an address that is not http, and text with a line break', () => {
    expect(UxCapturesBody.safeParse(body({ commitSha: 'main' })).success).toBe(false)
    expect(UxCapturesBody.safeParse(body({ envUrl: 'javascript:alert(1)' })).success).toBe(false)
    expect(UxCapturesBody.safeParse(body({ appVersion: '1.0\nx' })).success).toBe(false)
    expect(UxCapturesBody.safeParse(body({ appVersion: 'x'.repeat(41) })).success).toBe(false)
  })

  it('leaves out what a capture did not say, so a later sync never blanks it', () => {
    expect(provenanceColumns({})).toEqual({})
    const snap = UxScorecardSnapshot.parse({ status: 'done', viewport: '1440x900', scored_by: 'server', started_at: '2026-11-30T09:00:00Z', pages: [], appVersion: '2.0.1' })
    const row = scorecardRunRow(snap, { projectId: P, localRunId: '20261130-100000-abcd', userId: 'u1', now: NOW })
    expect(row.app_version).toBe('2.0.1')
    expect('build_number' in row).toBe(false)
  })
})

describe('the check Screens opens', () => {
  const runs = [
    { id: 'new', status: 'failed' },
    { id: 'empty', status: 'done' },
    { id: 'good', status: 'done' },
    { id: 'old', status: 'done' },
  ]
  it('is the newest run that saved screens, never a refused or empty one (live 2026-11-30)', () => {
    expect(defaultScorecardRun(runs, new Map([['new', 0], ['empty', 0], ['good', 12], ['old', 30]]))?.id).toBe('good')
  })
  it('is never a check still running: the overview keeps the last finished one (live walk 2026-12-01)', () => {
    const withRunning = [{ id: 'live', status: 'running' }, { id: 'stopped', status: 'stopped' }, ...runs]
    const saved = new Map([['live', 6], ['stopped', 9], ['good', 12], ['old', 30]])
    // A cancelled check keeps its screens, but a completed one comes first.
    expect(defaultScorecardRun(withRunning, saved)?.id).toBe('good')
    expect(defaultScorecardRun([{ id: 'live', status: 'running' }, { id: 'stopped', status: 'stopped' }], saved)?.id).toBe('stopped')
    expect(defaultScorecardRun([{ id: 'live', status: 'running' }], saved)?.id).toBe('live')
  })
  it('is never a partial check: far fewer screens than a check of the same kind that week (re-score 2026-12-04)', () => {
    const glot = [
      { id: 'auto', status: 'done', platform: 'android', started_at: '2026-12-01T14:02:00Z' },
      { id: 'full', status: 'done', platform: 'android', started_at: '2026-11-30T10:00:00Z' },
      { id: 'web', status: 'done', platform: 'web', started_at: '2026-11-29T10:00:00Z' },
    ]
    const saved = new Map([['auto', 5], ['full', 37], ['web', 2]])
    expect([...partialRunIds(glot, saved)]).toEqual(['auto'])
    expect(defaultScorecardRun(glot, saved)?.id).toBe('full')
    // Comparable size, or another kind of check, or another week: the newest still leads.
    expect(defaultScorecardRun(glot, new Map([['auto', 20], ['full', 37], ['web', 2]]))?.id).toBe('auto')
    const later = glot.map((r) => (r.id === 'auto' ? { ...r, started_at: '2026-12-09T14:02:00Z' } : r))
    expect(defaultScorecardRun(later, saved)?.id).toBe('auto')
    expect(partialRunIds(glot, saved).has('web')).toBe(false)
  })

  it('is the newest run when none saved any, so its error can be shown', () => {
    expect(defaultScorecardRun(runs, new Map())?.id).toBe('new')
    expect(defaultScorecardRun([], new Map())).toBeNull()
  })
})

// ── The route ───────────────────────────────────────────────────────────────

const state = vi.hoisted(() => ({ db: null as unknown, members: new Set<string>(), role: 'admin' as string | null }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => undefined }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) => c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  jsonError: (c: { json: (b: unknown, s: number) => unknown }, code: string, message: string, status = 400) => c.json({ ok: false, error: { code, message } }, status),
  callerCanAccessProject: async (_c: unknown, _db: unknown, _u: string, projectId: string) => ({ allowed: state.members.has(projectId), role: state.role }),
}))

let routes: typeof import('../../supabase/functions/api/routes/ux-captures.ts')
beforeAll(async () => {
  routes = await import('../../supabase/functions/api/routes/ux-captures.ts')
})

type Res = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } }
type Handler = (c: unknown) => Promise<unknown>

function setup(opts: { budgetFull?: boolean; failSign?: boolean; seed?: Record<string, Array<Record<string, unknown>>> } = {}): { db: FakeDb; call: (b: unknown, who?: Record<string, unknown>, headers?: Record<string, string>) => Promise<Res> } {
  const db = makeFakeDb(
    { ux_runs: [], ux_surfaces: [], ...opts.seed },
    {
      autoId: true,
      rpc: (fn) => (fn === 'reserve_llm_run_budget' ? [opts.budgetFull ? { ok: false, reservation_id: null, held_elsewhere_usd: 1 } : { ok: true, reservation_id: 'res1', held_elsewhere_usd: 0 }] : fn === 'release_llm_run_reservation' ? 0.18 : null),
    },
  )
  ;(db as unknown as Record<string, unknown>).storage = {
    from: () => ({ createSignedUploadUrl: async (path: string) => (opts.failSign ? { data: null, error: { message: 'storage down' } } : { data: { signedUrl: `https://storage.test/${path}?token=t` }, error: null }) }),
  }
  state.db = db
  let handler: Handler | null = null
  routes.registerUxCaptureRoutes({ post: (_p: string, ...h: Handler[]) => (handler = h[h.length - 1]!) } as never)
  const call = async (b: unknown, who: Record<string, unknown> = {}, headers: Record<string, string> = {}) => {
    const vars: Record<string, unknown> = { userId: 'u1', authMethod: 'apiKey', projectId: P, ...who }
    const c = { req: { json: async () => b, header: (k: string) => headers[k.toLowerCase()] }, get: (k: string) => vars[k], json: (x: unknown, status = 200) => ({ body: x, status }) }
    return (await handler!(c)) as Res
  }
  return { db, call }
}

beforeEach(() => {
  state.members = new Set([P])
  state.role = 'admin'
})

describe('POST /v1/ux/captures', () => {
  it("opens a run on the key's own app, reserves scoring first, and hands back one upload URL per shot", async () => {
    const { db, call } = setup()
    const r = await call(body())
    expect(r.status).toBe(201)
    expect(r.body.data).toMatchObject({ projectId: P, platform: 'android', reservedUsd: 0.18 })
    expect((r.body.data?.uploads as unknown[]).length).toBe(3)
    expect(db.tables.ux_runs![0]).toMatchObject({ kind: 'scorecard', platform: 'android', device: 'Pixel 8', project_id: P })
    expect(db.tables.ux_surfaces).toHaveLength(2)
    const reserve = db.rpcCalls.find((c) => c.fn === 'reserve_llm_run_budget')!
    expect(reserve.args).toMatchObject({ p_kind: 'scorecard', p_ux_run_id: db.tables.ux_runs![0]!.id })
  })

  it("refuses another app's id with this key, a viewer, and a non-member", async () => {
    const { call } = setup()
    expect((await call(body({ projectId: OTHER }))).status).toBe(403)
    state.role = 'viewer'
    expect((await call(body())).status).toBe(403)
    state.role = 'admin'
    expect((await call(body(), { authMethod: 'jwt', projectId: undefined }, { 'x-mushi-project-id': OTHER })).status).toBe(403)
    expect((await call(body(), { authMethod: 'jwt', projectId: undefined })).status).toBe(400)
  })

  it('ends a run it could not set up and gives its budget back, instead of leaving it running', async () => {
    const { db, call } = setup({ failSign: true })
    const r = await call(body())
    expect(r.status).toBe(502)
    expect(db.tables.ux_runs![0]).toMatchObject({ status: 'failed' })
    expect(db.rpcCalls.some((c) => c.fn === 'release_llm_run_reservation' && c.args.p_ux_run_id === db.tables.ux_runs![0]!.id)).toBe(true)
  })

  it('opens nothing when the AI budget cannot cover the scoring', async () => {
    const { db, call } = setup({ budgetFull: true })
    const r = await call(body())
    expect(r.status).toBe(402)
    expect(db.tables.ux_runs).toHaveLength(0)
  })
})

describe('a check sent in parts (re-score 2026-12-04: a 74-screen console dropped 14 pages)', () => {
  const pages = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ facts: facts(`/p${from + i}`), shots: ['settled'] }))

  it('opens one check for every screen on its first part, then takes the rest into it', async () => {
    const { db, call } = setup()
    const first = await call(body({ totalPages: 70, pages: pages(0, 60) }))
    expect(first.status).toBe(201)
    expect(db.tables.ux_runs![0]).toMatchObject({ counts: { pages: 70 } })
    const runId = first.body.data!.runId as string
    db.tables.ux_runs![0]!.status = 'running'
    const second = await call(body({ runId, pages: pages(60, 10) }))
    expect(second.status).toBe(200)
    expect(db.tables.ux_surfaces).toHaveLength(70)
    expect(db.rpcCalls.filter((c) => c.fn === 'reserve_llm_run_budget')).toHaveLength(1)
  })

  it('refuses a part that would take the check past the screens it was opened for, but takes a retry of a part', async () => {
    const { db, call } = setup()
    const first = await call(body({ totalPages: 62, pages: pages(0, 60) }))
    const runId = first.body.data!.runId as string
    db.tables.ux_runs![0]!.status = 'running'
    const over = await call(body({ runId, pages: pages(60, 5) }))
    expect(over.status).toBe(409)
    expect(over.body.error?.code).toBe('TOO_MANY_PAGES')
    // The same first part again adds nothing new: accepted.
    expect((await call(body({ runId, pages: pages(0, 60) }))).status).toBe(200)
  })

  it('the rule itself', () => {
    expect(capturesPartRefusal({ first: true, totalPages: 50, adding: 60, planned: null, saved: 0 })).toContain('less than')
    expect(capturesPartRefusal({ first: true, totalPages: 130, adding: 60, planned: null, saved: 0 })).toBeNull()
    expect(capturesPartRefusal({ first: false, adding: 10, planned: 70, saved: 60 })).toBeNull()
    expect(capturesPartRefusal({ first: false, adding: 11, planned: 70, saved: 60 })).toContain('opened for 70')
  })

  it('closes from the saved pages: a scored row counts as scored, any other as not reviewed', () => {
    const rows = [
      { facts: facts('/a'), score: 7, scorecard: { overall: 7, issues: [], why: {}, page: 'a', model: 'm' } },
      { facts: facts('/b'), score: null, scorecard: null },
      { facts: { broken: true }, score: null, scorecard: null },
    ]
    const out = savedRowsAsPages(rows as never)
    expect(out.map((p) => p.facts.key)).toEqual(['/a', '/b'])
    expect(out[1]).toMatchObject({ error: 'Not reviewed.' })
  })
})

// Report 7e8b054a: the console asks the server to review what it uploads. The mark is written when the check opens.
describe('POST /v1/ux/captures for a review by the server', () => {
  const console_ = { authMethod: 'jwt', projectId: undefined }
  const here = { 'x-mushi-project-id': P }
  const page = (key: string, shotHash?: string) => ({ facts: facts(key), shots: ['settled'], ...(shotHash ? { shotHash } : {}) })

  it('marks the check, keeps the viewport, and stores each picture hash beside its screenshot', async () => {
    const { db, call } = setup()
    const r = await call(body({ review: 'server', app: 'Shop', pages: [page('/a', '00000000000000aa'), page('/b')] }), console_, here)
    expect(r.status).toBe(201)
    expect(db.tables.ux_runs![0]!.current_progress).toMatchObject({ kind: 'upload_review', phase: 'uploading', app: 'Shop', viewport: '390x844', leaseUntil: null, token: expect.any(String) })
    expect(db.tables.ux_surfaces!.map((x) => x.thumbs)).toEqual([{ scorecard: [captureShotName('/a', 'settled')], shot: '00000000000000aa' }, { scorecard: [captureShotName('/b', 'settled')] }])
  })

  it("leaves a terminal's upload without the mark, and refuses the mark from a key", async () => {
    const { db, call } = setup()
    expect((await call(body())).status).toBe(201)
    expect(db.tables.ux_runs![0]!.current_progress).toBeUndefined()
    expect((await call(body({ review: 'server' }))).status).toBe(400)
    expect(db.tables.ux_runs).toHaveLength(1)
  })

  it('takes further parts while it is being sent, none once its review has started', async () => {
    const { db, call } = setup()
    const runId = (await call(body({ review: 'server', totalPages: 2, pages: [page('/a')] }), console_, here)).body.data!.runId
    expect((await call(body({ runId, pages: [page('/b')] }), console_, here)).status).toBe(200)
    ;(db.tables.ux_runs![0]!.current_progress as { phase: string }).phase = 'reviewing'
    const late = await call(body({ runId, pages: [page('/b')] }), console_, here)
    expect(late.status).toBe(409)
    expect(late.body.error?.code).toBe('REVIEW_STARTED')
  })
})

// ADR 0079: a local worker's key uploads only into the capture its own machine claimed.
describe('POST /v1/ux/captures with a worker key', () => {
  const RUN = '20261201-100000-wk01'
  const worker = { authMethod: 'apiKey', apiKeyScopes: ['worker:run'], apiKeyId: 'key1', projectId: undefined }
  const seed = (claim: Record<string, unknown> = {}) => ({
    ux_runs: [{ id: 'run1', project_id: P, local_run_id: RUN, kind: 'scorecard', status: 'running', platform: 'android', current_progress: { kind: 'worker_capture' } }],
    work_hosts: [{ id: 'h1', api_key_id: 'key1', revoked_at: null }],
    work_claims: [{ id: 'c1', host_id: 'h1', project_id: P, kind: 'capture', status: 'active', ux_run_id: 'run1', lease_until: new Date(Date.now() + 600_000).toISOString(), ...claim }],
  })

  it('binds to the claimed run without naming it, fills in the device and build, and reserves nothing again', async () => {
    const { db, call } = setup({ seed: seed() })
    const r = await call(body({ appVersion: '1.2.3' }), worker, { 'x-mushi-project-id': P })
    expect(r.status).toBe(200)
    expect(r.body.data).toMatchObject({ runId: RUN, reservedUsd: null })
    expect((r.body.data?.uploads as unknown[]).length).toBe(3)
    expect(db.tables.ux_runs).toHaveLength(1)
    expect(db.tables.ux_runs![0]).toMatchObject({ status: 'running', device: 'Pixel 8', app_version: '1.2.3', capture_source: 'adb' })
    expect(db.rpcCalls.find((c) => c.fn === 'reserve_llm_run_budget')).toBeUndefined()
  })

  it('refuses a worker with no active capture claim, another run, or a lease that ran out', async () => {
    expect((await setup({ seed: { ...seed(), work_claims: [] } }).call(body(), worker, { 'x-mushi-project-id': P })).body.error?.code).toBe('NO_WORK_CLAIM')
    expect((await setup({ seed: seed() }).call(body({ runId: '20261201-100000-zz99' }), worker, { 'x-mushi-project-id': P })).status).toBe(403)
    expect((await setup({ seed: seed({ lease_until: new Date(Date.now() - 1000).toISOString() }) }).call(body(), worker, { 'x-mushi-project-id': P })).status).toBe(403)
    expect((await setup({ seed: seed({ kind: 'fresh_eyes' }) }).call(body(), worker, { 'x-mushi-project-id': P })).status).toBe(403)
  })
})
