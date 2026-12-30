/**
 * FILE: ux-upload-review-server.test.ts
 * PURPOSE: A dropped folder is reviewed by the server (report 7e8b054a):
 *          through the scorecard's REAL score, group and close handlers, on an
 *          in-memory database that keeps times as PostgREST writes them.
 *            - it runs to the end with no page open, also past a dead worker;
 *            - the grouping moves updated_at in the middle of a step, and the
 *              step still owns the check;
 *            - a stop at any moment stays a stop;
 *            - only a console upload that fully arrived is ever taken;
 *            - a failing screen gets two tries, then says why;
 *            - only saved scores are counted.
 */

import { Hono } from 'hono'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { newUploadReview, readUploadReview, UPLOAD_REVIEW_LEASE_MS } from '../../supabase/functions/_shared/upload-review.ts'
import { scorecardReserveUsd } from '../../supabase/functions/_shared/llm-reservations.ts'
import { UX_DIMENSIONS } from '../../supabase/functions/_shared/ux-scorecard.ts'

const P = '1a000000-0000-4000-8000-000000000000'
const RUN = '20261222-090000-ab12'
const BASE = `/v1/admin/projects/${P}/ux-upload-review/${RUN}`

const state = vi.hoisted(() => ({
  db: null as unknown,
  role: 'admin' as string,
  /** Hundredths of a dollar left in the run's reservation. */
  left: 0,
  /** What the model does for a screen, by its number: throws the message, or answers. */
  fails: {} as Record<number, string[]>,
  calls: [] as number[],
  /** Runs before the model answers. */
  onCall: null as null | ((n: number) => Promise<void> | void),
  onGroup: null as null | (() => Promise<void> | void),
}))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'u1')
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass, requireServiceRoleAuth: () => null }
})
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => null }))
vi.mock('../../supabase/functions/_shared/quota.ts', () => ({ checkIngestQuota: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/report-classification.ts', () => ({ queueReportClassification: async () => null }))
vi.mock('../../supabase/functions/_shared/tenant-observability.ts', () => ({ claimTenantRateLimit: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/llm-cost.ts', () => ({ priceLlmCall: async () => ({ costUsd: 0.01 }) }))
vi.mock('../../supabase/functions/_shared/llm-usage.ts', () => ({ withLlmUsage: async (_d: unknown, _c: unknown, call: () => Promise<unknown>) => call(), extractLlmUsage: () => ({ inputTokens: 1, outputTokens: 1 }) }))
vi.mock('../../supabase/functions/_shared/claude-messages.ts', () => ({
  claudeGenerateText: async (o: { messages?: unknown }) => {
    const n = Number(/screen-number-(\d+)/.exec(JSON.stringify(o.messages ?? ''))?.[1] ?? -1)
    if (n < 0) {
      await state.onGroup?.()
      return { text: '{"groups":[]}' }
    }
    state.calls.push(n)
    await state.onCall?.(n)
    const fail = state.fails[n]?.shift()
    if (fail) throw new Error(fail)
    return { text: JSON.stringify({ page: `Screen ${n}`, scores: Object.fromEntries(UX_DIMENSIONS.map((d) => [d, 6])), issues: [], claims: [] }) }
  },
}))
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({
  withAnthropicOrOpenAi: async (_db: unknown, _p: string, claude: (k: { key: string; source: 'env' }) => Promise<unknown>) => ({ result: await claude({ key: 'k', source: 'env' }), model: 'claude-test', usedProvider: 'anthropic' }),
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) => c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  jsonError: (c: { json: (b: unknown, s: number) => unknown }, code: string, message: string, status = 400) => c.json({ ok: false, error: { code, message } }, status),
  callerCanAccessProject: async () => ({ allowed: state.role !== 'none', role: state.role }),
}))

let mod: typeof import('../../supabase/functions/api/routes/ux-upload-review.ts')
beforeAll(async () => {
  mod = await import('../../supabase/functions/api/routes/ux-upload-review.ts')
})

const facts = (n: number) => ({ key: `/s${n}`, path: `/s${n}`, label: `Screen ${n}`, title: `Screen ${n}`, headings: [], text: `screen-number-${n} with enough words to be read by a person`, controls: ['Back'], settleMs: null, axe: null, overflowX: false, consoleErrors: 0, cls: 0, viewport: { width: 390, height: 844 } })
const row = (n: number, over: Record<string, unknown> = {}) => ({ id: `surface-${n}`, run_id: 'run1', project_id: P, surface_key: `s${n}`, kind: 'page', path: `/s${n}`, label: `Screen ${n}`, status: 'pending', note: null, score: null, scorecard: null, facts: facts(n), thumbs: { scorecard: [`s${n}/settled.png`], shot: n.toString(16).padStart(16, '0') }, updated_at: '2026-12-22T09:00:00+00:00', ...over })
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString().replace('Z', '+00:00')

let db: FakeDb
let loops: Array<Promise<unknown>>
let background: boolean
let missingPictures: Set<string>
let app: Hono

function seed(screens: number, over: { progress?: unknown; run?: Record<string, unknown>; rows?: Array<Record<string, unknown>>; usd?: number } = {}) {
  state.left = Math.round((over.usd ?? scorecardReserveUsd(screens)) * 100)
  db = makeFakeDb(
    {
      ux_runs: [
        {
          id: 'run1', project_id: P, local_run_id: RUN, kind: 'scorecard', status: 'running', platform: 'android', capture_source: 'other', start_url: null, detail: 'Shop · Android · viewport 390x844', findings: null, error: null,
          counts: { pages: screens, scored: 0 }, created_by: 'u1', started_at: iso(-60_000), updated_at: iso(-60_000), finished_at: null,
          current_progress: over.progress === undefined ? newUploadReview({ app: 'Shop', viewport: '390x844', token: 'first' }) : over.progress,
          ...over.run,
        },
      ],
      ux_surfaces: over.rows ?? Array.from({ length: screens }, (_, i) => row(i + 1)),
      reports: [], ux_cause_marks: [], project_settings: [],
      llm_run_reservations: [{ id: 'res1', ux_run_id: 'run1', project_id: P, status: 'held' }],
    },
    {
      autoId: true,
      maxRows: 1000,
      rpc: (fn, args) => {
        const cents = Math.round(Number(args.p_usd) * 100)
        if (fn === 'charge_llm_run_reservation') {
          if (cents > state.left) return false
          state.left -= cents
          return true
        }
        if (fn === 'refund_llm_run_reservation') state.left += cents
        return fn === 'release_llm_run_reservation' ? 0 : null
      },
    },
  )
  ;(db as unknown as Record<string, unknown>).storage = {
    from: () => ({
      createSignedUrls: async (paths: string[]) => ({ error: null, data: paths.map((path) => ([...missingPictures].some((m) => path.includes(`/${m}/`)) ? { path, error: 'Object not found', signedUrl: null } : { path, error: null, signedUrl: `https://storage.test/${path}` })) }),
      download: async () => ({ data: null, error: { message: 'none' } }),
    }),
  }
  state.db = db
}

const deps = () => ({ background: () => (background ? (p: Promise<unknown>) => void loops.push(p) : null) })
const run = () => db.tables.ux_runs![0]!
const progress = () => readUploadReview(run().current_progress)!
const rows = () => db.tables.ux_surfaces!
const settle = async () => {
  while (loops.length) await loops.shift()
}
const call = async (method: 'GET' | 'POST', path: string) => {
  const r = await app.request(path, { method })
  return { status: r.status, body: (await r.json()) as { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } }
}
const tick = (at = new Date()) => mod.tickUploadReviews(db as never, deps(), at)

beforeEach(() => {
  loops = []
  background = true
  missingPictures = new Set()
  Object.assign(state, { role: 'admin', fails: {}, calls: [], onCall: null, onGroup: null })
  app = new Hono()
  mod.registerUxUploadReviewRoutes(app as never, deps())
})

describe('a folder the server reviews', () => {
  it('goes from the start call to a closed check with nobody asking again, through the real score, group and close handlers', async () => {
    seed(7)
    const started = await call('POST', `${BASE}/start`)
    expect(started.status).toBe(202)
    expect(started.body.data).toMatchObject({ status: 'running', total: 7 })
    await settle()
    expect(run()).toMatchObject({ status: 'done', error: null, detail: 'Shop · Android · viewport 390x844' })
    expect(run().counts).toMatchObject({ pages: 7, scored: 7, failed: 0 })
    expect(rows().every((r) => r.score === 6)).toBe(true)
    expect([...state.calls].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7])
    // The picture's hash the upload sent is kept, so the next upload of the same picture reuses its review.
    expect(rows()[1]!.thumbs).toMatchObject({ scorecard: ['s2/settled.png'], shot: '0000000000000002' })
    expect(db.rpcCalls.some((c) => c.fn === 'release_llm_run_reservation')).toBe(true)
    expect((await call('GET', BASE)).body.data).toMatchObject({ status: 'done', phase: 'ended', total: 7, scored: 7, waiting: 0, notReviewed: 0 })
  })

  it("keeps the check through its own grouping, which moves the run's updated_at", async () => {
    seed(2)
    const before: unknown[] = []
    state.onGroup = async () => {
      before.push(run().updated_at)
      // The next write must get a later time: both fell into one millisecond on 2026-12-30.
      await vi.waitFor(() => expect(new Date().toISOString() > String(before[0])).toBe(true))
    }
    await call('POST', `${BASE}/start`)
    await settle()
    expect(before).toHaveLength(1)
    expect(run().updated_at).not.toBe(before[0])
    expect(run().status).toBe('done')
    expect(progress().grouped).toBe(true)
  })

  it('reviews 200 screens and counts them all', async () => {
    seed(200)
    await call('POST', `${BASE}/start`)
    await settle()
    expect(state.calls).toHaveLength(200)
    expect(run().counts).toMatchObject({ pages: 200, scored: 200 })
  })

  it('goes on from the minute tick when its worker died between two steps, and never repeats a reviewed screen', async () => {
    seed(6, { progress: { ...newUploadReview({ app: 'Shop', viewport: '390x844', token: 't' }), phase: 'reviewing' }, rows: [1, 2, 3, 4, 5, 6].map((n) => row(n, n <= 3 ? { score: 5, scorecard: { overall: 5, scores: {}, issues: [], claims: [] }, status: 'baseline' } : {})) })
    expect(await tick()).toEqual({ picked: 1, stopped: 0 })
    await settle()
    expect([...state.calls].sort()).toEqual([4, 5, 6])
    expect(run().status).toBe('done')
  })

  it('waits for the lease of a worker that died inside a step, whichever way the time is written', async () => {
    const held = (leaseUntil: string) => ({ ...newUploadReview({ app: 'Shop', viewport: '390x844', token: 't' }), phase: 'reviewing', leaseUntil })
    seed(1, { progress: held(iso(60_000)) })
    expect(await tick()).toEqual({ picked: 0, stopped: 0 })
    seed(1, { progress: held(iso(-1_000)) })
    expect(await tick()).toEqual({ picked: 1, stopped: 0 })
    await settle()
    expect(run().status).toBe('done')
  })

  it('reviews each screen once when two loops start together', async () => {
    seed(3, { progress: { ...newUploadReview({ app: 'Shop', viewport: '390x844', token: 't' }), phase: 'reviewing' } })
    const all = { ownAs: undefined as never, ...deps() }
    const { ownAsActor } = await import('../../supabase/functions/api/routes/ux-actor-calls.ts')
    all.ownAs = ownAsActor as never
    await Promise.all([mod.driveUploadReview(db as never, 'run1', all), mod.driveUploadReview(db as never, 'run1', all)])
    expect([...state.calls].sort()).toEqual([1, 2, 3])
    expect(run().status).toBe('done')
  })

  it('drives the review inside the tick on a server with no background work', async () => {
    seed(2)
    background = false
    await call('POST', `${BASE}/start`)
    expect(state.calls).toEqual([])
    expect(await tick()).toEqual({ picked: 1, stopped: 0 })
    expect(run().status).toBe('done')
  })
})

describe('what the server may take', () => {
  it('refuses a folder that has not fully arrived: a missing screen, a missing picture', async () => {
    seed(3, { rows: [row(1), row(2)] })
    const short = await call('POST', `${BASE}/start`)
    expect(short.status).toBe(409)
    expect(short.body.error).toMatchObject({ code: 'UPLOAD_INCOMPLETE', message: expect.stringContaining('2 of 3 screens') })
    seed(3)
    missingPictures.add('s2')
    const blind = await call('POST', `${BASE}/start`)
    expect(blind.body.error).toMatchObject({ code: 'UPLOAD_INCOMPLETE', message: expect.stringContaining('1 of 3 pictures') })
    expect(progress().phase).toBe('uploading')
    expect(loops).toHaveLength(0)
    // Nor does the tick start one that is still arriving.
    expect(await tick()).toEqual({ picked: 0, stopped: 0 })
    expect(state.calls).toEqual([])
  })

  it("never takes a terminal's own upload, a website check or a phone capture", async () => {
    for (const progress of [null, { kind: 'site_check', pages: [] }, { kind: 'worker_capture' }]) {
      seed(2, { progress })
      expect((await call('POST', `${BASE}/start`)).status).toBe(404)
      expect((await call('POST', `${BASE}/stop`)).status).toBe(404)
      expect(await tick()).toEqual({ picked: 0, stopped: 0 })
      expect(run()).toMatchObject({ status: 'running' })
    }
  })

  it('lets a viewer look, never start or stop', async () => {
    seed(1)
    state.role = 'viewer'
    expect((await call('GET', BASE)).status).toBe(200)
    expect((await call('POST', `${BASE}/start`)).status).toBe(403)
    expect((await call('POST', `${BASE}/stop`)).status).toBe(403)
  })
})

describe('stopping it', () => {
  it('while screens are being reviewed: no further screen is reviewed, and the late step changes nothing', async () => {
    seed(6)
    let stopped: Awaited<ReturnType<typeof call>> | null = null
    state.onCall = async (n) => {
      if (n === 1) stopped = await call('POST', `${BASE}/stop`)
    }
    await call('POST', `${BASE}/start`)
    await settle()
    expect(stopped!.body.data).toMatchObject({ status: 'stopped' })
    expect(run()).toMatchObject({ status: 'stopped' })
    expect(state.calls).toHaveLength(3)
    expect(db.rpcCalls.some((c) => c.fn === 'release_llm_run_reservation')).toBe(true)
  })

  it('while the summary is being written: the check stays stopped, never turned into done', async () => {
    seed(2)
    state.onGroup = async () => {
      expect((await call('POST', `${BASE}/stop`)).body.data).toMatchObject({ status: 'stopped' })
    }
    await call('POST', `${BASE}/start`)
    await settle()
    expect(run().status).toBe('stopped')
  })

  it('while the result is being saved: it finishes, and says so', async () => {
    seed(1, { progress: { ...newUploadReview({ app: 'Shop', viewport: '390x844', token: 't' }), phase: 'closing', leaseUntil: iso(UPLOAD_REVIEW_LEASE_MS) } })
    expect((await call('POST', `${BASE}/stop`)).body.data).toMatchObject({ status: 'running', phase: 'closing' })
    expect(progress().closeAs).toBe('done')
  })

  it('a stop whose close was lost is closed as stopped by the tick', async () => {
    seed(1, { progress: { ...newUploadReview({ app: 'Shop', viewport: '390x844', token: 't' }), phase: 'closing', closeAs: 'stopped', leaseUntil: iso(-1) } })
    await tick()
    await settle()
    expect(run().status).toBe('stopped')
    expect(state.calls).toEqual([])
  })
})

/** Report 7e8b054a, review point: one slow model call can outlive the lease, so its answer comes to a check that moved on. */
describe('an answer that comes after the check moved on', () => {
  const reviewing = (over: Record<string, unknown> = {}) => ({ ...newUploadReview({ app: 'Shop', viewport: '390x844', token: 't' }), phase: 'reviewing', ...over })
  const takenBy = (token: string) => void (run().current_progress = { ...progress(), token, leaseUntil: iso(UPLOAD_REVIEW_LEASE_MS) })
  const score = async (n: number, extra: Record<string, unknown> = {}) => {
    const { ownAsActor } = await import('../../supabase/functions/api/routes/ux-actor-calls.ts')
    return ownAsActor('u1')(`/v1/admin/projects/${P}/ux-scorecard/${RUN}/score`, { facts: facts(n), shots: [`s${n}/settled.png`], shot_hash: n.toString(16).padStart(16, '0'), ...extra })
  }

  it('saves no score on a check that was stopped meanwhile', async () => {
    seed(1)
    state.onCall = async () => void (await call('POST', `${BASE}/stop`))
    await call('POST', `${BASE}/start`)
    await settle()
    expect(run().status).toBe('stopped')
    expect(state.calls).toEqual([1])
    expect(rows()[0]!.score).toBeNull()
    expect(run().counts).toMatchObject({ scored: 0 })
  })

  it('saves no score, and touches no note, on a check another driver took over', async () => {
    seed(1)
    state.onCall = () => {
      takenBy('second')
      rows()[0]!.note = 'Review 2 of 2 started.'
    }
    await call('POST', `${BASE}/start`)
    await settle()
    expect(rows()[0]).toMatchObject({ score: null, status: 'pending', note: 'Review 2 of 2 started.' })
    expect(run().status).toBe('running')
    expect(progress().token).toBe('second')
  })

  it('a late failure of the first try never undoes the second: no third try', async () => {
    seed(1)
    state.fails = { 1: ['overloaded'] }
    state.onCall = () => {
      takenBy('second')
      rows()[0]!.note = 'Review 2 of 2 started.'
    }
    await call('POST', `${BASE}/start`)
    await settle()
    expect(rows()[0]).toMatchObject({ status: 'pending', note: 'Review 2 of 2 started.' })
  })

  it('refuses each way a score is saved: scored, reused, and a picture of another screen', async () => {
    const other = { score: 5, status: 'baseline', scorecard: { overall: 5, scores: {}, issues: [], claims: [] } }
    // Scored by the model, then the same picture again from the 30-day cache.
    seed(1, { progress: reviewing(), usd: 1 })
    expect(await score(1, { review_token: 'old' })).toMatchObject({ ok: false, code: 'REVIEW_MOVED' })
    expect(rows()[0]!.score).toBeNull()
    expect(await score(1, { review_token: 't' })).toMatchObject({ ok: true, data: { cached: false } })
    Object.assign(rows()[0]!, { updated_at: iso() })
    const before = { ...rows()[0]! }
    expect(await score(1, { review_token: 'old' })).toMatchObject({ ok: false, code: 'REVIEW_MOVED' })
    expect(state.calls).toEqual([1, 1])
    expect(rows()[0]).toEqual(before)
    // Its picture and words are another screen's of this check: "not reached" is not saved either.
    const same = { ...facts(2), text: facts(1).text }
    seed(2, { progress: reviewing(), rows: [row(1, { ...other, path: '/', facts: { ...facts(1), key: '/', path: '/' } }), row(2, { facts: same, thumbs: { scorecard: ['s2/settled.png'], shot: '0000000000000001' } })] })
    const missed = { facts: same, shot_hash: '0000000000000001' }
    expect(await score(2, { ...missed, review_token: 'old' })).toMatchObject({ ok: false, code: 'REVIEW_MOVED' })
    expect(rows()[1]).toMatchObject({ status: 'pending', note: null })
    expect(await score(2, { ...missed, review_token: 't' })).toMatchObject({ ok: true, data: { score: null } })
    expect(rows()[1]).toMatchObject({ status: 'blocked' })
  })

  it('saves nothing when the check cannot be read just before the save', async () => {
    seed(1, { progress: reviewing(), usd: 1 })
    const from = db.from.bind(db)
    const broken = { select: () => broken, eq: () => broken, maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }
    state.onCall = () => void Object.assign(db, { from: (t: string) => (t === 'ux_runs' ? broken : from(t)) })
    expect(await score(1, { review_token: 't' })).toMatchObject({ ok: false, code: 'DB_ERROR' })
    expect(rows()[0]!.score).toBeNull()
  })

  it('never asks "Score the rest" on a finished check for a token', async () => {
    seed(1, { run: { status: 'done' }, progress: reviewing({ phase: 'ended' }), usd: 1 })
    expect(await score(1, { review_token: 't' })).toMatchObject({ ok: false, code: 'REVIEW_MOVED' })
    expect(await score(1, { review_token: 7 })).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' })
    expect(rows()[0]!.score).toBeNull()
    expect(await score(1)).toMatchObject({ ok: true })
    expect(rows()[0]!.score).toBe(6)
  })
})

describe('screens that fail', () => {
  it('tries a screen twice, says why it was left out, and counts only saved scores', async () => {
    seed(3)
    state.fails = { 1: ['overloaded'], 2: ['overloaded', 'overloaded'] }
    await call('POST', `${BASE}/start`)
    await settle()
    expect(state.calls.filter((n) => n === 1)).toHaveLength(2)
    expect(state.calls.filter((n) => n === 2)).toHaveLength(2)
    expect(run()).toMatchObject({ status: 'done' })
    expect(run().counts).toMatchObject({ pages: 3, scored: 2, failed: 1 })
    expect(rows().find((r) => r.surface_key === 's2')).toMatchObject({ status: 'blocked', score: null, note: expect.stringMatching(/^Not reviewed: /) })
    expect((await call('GET', BASE)).body.data).toMatchObject({ scored: 2, notReviewed: 1, failures: [{ label: 'Screen 2', why: expect.any(String) }] })
  })

  it('counts a try even when the server died in it, so a screen cannot take the review down for ever', async () => {
    seed(2, { progress: { ...newUploadReview({ app: 'Shop', viewport: '390x844', token: 't' }), phase: 'reviewing' }, rows: [row(1, { note: 'Review 2 of 2 started.' }), row(2)] })
    await tick()
    await settle()
    expect(state.calls).toEqual([2])
    expect(rows()[0]).toMatchObject({ status: 'blocked', note: expect.stringContaining('interrupted') })
    expect(run().status).toBe('done')
  })

  it('is a failed check, with the reason, when no screen at all was reviewed', async () => {
    seed(1)
    state.fails = { 1: ['x', 'x'] }
    await call('POST', `${BASE}/start`)
    await settle()
    expect(run()).toMatchObject({ status: 'failed', error: expect.stringMatching(/^No screen was reviewed: /) })
  })

  it('reviews every screen the budget covers, then leaves the rest for "Score the rest"', async () => {
    seed(5, { usd: scorecardReserveUsd(3) })
    await call('POST', `${BASE}/start`)
    await settle()
    expect(rows().filter((r) => r.score != null)).toHaveLength(3)
    expect(rows().filter((r) => String(r.note).startsWith('Not scored: the AI budget held for this check covered 3 screens'))).toHaveLength(2)
    expect(run()).toMatchObject({ status: 'done' })
  })

  it('ends at once when the person who uploaded it may no longer review', async () => {
    seed(4)
    state.onCall = () => void (state.role = 'none')
    await call('POST', `${BASE}/start`)
    await settle()
    expect(run()).toMatchObject({ status: 'failed', error: expect.stringMatching(/^The review stopped: Not a member/) })
    expect(state.calls).toHaveLength(3)
  })
})

describe('a folder that arrived in full and was never started', () => {
  it('is left alone for 15 minutes, then the tick starts it, also after an hour', async () => {
    seed(2, { run: { started_at: iso(-14 * 60_000) } })
    expect(await tick()).toEqual({ picked: 0, stopped: 0 })
    expect(progress().phase).toBe('uploading')
    for (const minutes of [16, 61]) {
      seed(2, { run: { started_at: iso(-minutes * 60_000) } })
      expect(await tick()).toEqual({ picked: 1, stopped: 0 })
      await settle()
      expect(run()).toMatchObject({ status: 'done', error: null })
      expect(rows().every((r) => r.score === 6)).toBe(true)
    }
  })

  it('is never called "not fully sent" while the pictures cannot be read', async () => {
    const down = () => void ((db as unknown as { storage: unknown }).storage = { from: () => ({ createSignedUrls: async () => ({ data: null, error: { message: 'storage is down' } }) }) })
    seed(2, { run: { started_at: iso(-61 * 60_000) } })
    down()
    expect(await tick()).toEqual({ picked: 0, stopped: 0 })
    expect(run()).toMatchObject({ status: 'running', error: null })
    expect((await call('POST', `${BASE}/start`)).status).toBe(503)
    expect(run()).toMatchObject({ status: 'running', error: null })
    // Not for ever: it holds a budget.
    seed(2, { run: { started_at: iso(-181 * 60_000) } })
    down()
    expect(await tick()).toEqual({ picked: 0, stopped: 1 })
    expect(run()).toMatchObject({ status: 'failed', error: expect.stringContaining('could not be checked') })
  })
})

describe('the tick ends what nobody will finish', () => {
  it('a folder that never fully arrived after an hour, a review after three, and gives the budget back', async () => {
    missingPictures.add('s2')
    seed(2, { run: { started_at: iso(-59 * 60_000) } })
    expect(await tick()).toEqual({ picked: 0, stopped: 0 })
    seed(2, { run: { started_at: iso(-61 * 60_000) } })
    expect(await tick()).toEqual({ picked: 0, stopped: 1 })
    expect(run()).toMatchObject({ status: 'failed', error: expect.stringContaining('not fully sent') })
    expect(db.rpcCalls.some((c) => c.fn === 'release_llm_run_reservation')).toBe(true)
    seed(2, { run: { started_at: iso(-181 * 60_000) }, progress: { ...newUploadReview({ app: 'Shop', viewport: '390x844', token: 't' }), phase: 'reviewing' } })
    expect(await tick()).toEqual({ picked: 0, stopped: 1 })
    expect(run()).toMatchObject({ status: 'failed', error: expect.stringContaining('3 hours') })
  })
})
