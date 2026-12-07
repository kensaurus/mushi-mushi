/**
 * FILE: ux-scorecard-budget-left.test.ts
 * PURPOSE: g17 (hhtp 2026-12-05: the budget held for 1 screen, the capture took
 *          25, and 23 came back as raw 402s). Through the real handlers on an
 *          in-memory database:
 *            - Screens' read marks each screen the budget ran out before
 *              (budgetLeft) and sends what "Score the rest" needs;
 *            - POST …/more-budget holds budget for exactly those screens, only
 *              for a member who is not a viewer, and refuses when none is left;
 *            - a screen scored afterwards no longer carries the budget note.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { budgetNotScoredNote } from '../../supabase/functions/_shared/ux-captures.ts'
import { scorecardReserveUsd } from '../../supabase/functions/_shared/llm-reservations.ts'
import { UX_DIMENSIONS, UX_SCORECARD_PROMPT_VERSION } from '../../supabase/functions/_shared/ux-scorecard.ts'

const P = '1a000000-0000-4000-8000-000000000000'
const RUN = '20261205-101037-33q5'

const state = vi.hoisted(() => ({
  db: null as unknown,
  members: new Set<string>(),
  role: null as string | null,
  modelCalls: 0,
  authMethod: 'apiKey' as string,
  extended: [] as Array<{ projectId: string; uxRunId: string; usd: number }>,
  extendAnswer: null as unknown,
}))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => null }))
vi.mock('../../supabase/functions/_shared/quota.ts', () => ({ checkIngestQuota: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/report-classification.ts', () => ({ queueReportClassification: async () => null }))
vi.mock('../../supabase/functions/_shared/tenant-observability.ts', () => ({ claimTenantRateLimit: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/llm-cost.ts', () => ({ priceLlmCall: async () => ({ costUsd: 0.0125 }) }))
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({
  withAnthropicOrOpenAi: async () => {
    state.modelCalls++
    const scores = Object.fromEntries(UX_DIMENSIONS.map((d) => [d, 8]))
    return { result: { text: JSON.stringify({ page: 'Settings', scores, issues: [], claims: [] }), usage: { inputTokens: 1000, outputTokens: 200 } }, model: 'claude-sonnet-5', usedProvider: 'anthropic' }
  },
}))
vi.mock('../../supabase/functions/_shared/llm-reservations.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../supabase/functions/_shared/llm-reservations.ts')>()
  return {
    ...real,
    extendRunBudget: async (_db: unknown, input: { projectId: string; uxRunId: string; usd: number }) => {
      state.extended.push(input)
      return state.extendAnswer ?? { ok: true, reservationId: 'res1', reservedUsd: input.usd }
    },
  }
})
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) =>
    c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  jsonError: (c: { json: (b: unknown, s: number) => unknown }, code: string, message: string, status = 400) =>
    c.json({ ok: false, error: { code, message } }, status),
  callerCanAccessProject: async (_c: unknown, _db: unknown, _u: string, projectId: string) => ({
    allowed: state.members.has(projectId),
    role: state.role,
  }),
}))

type Res = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string } } }
type Handler = (c: unknown) => Promise<unknown>

/** A real Response (the routes test `instanceof Response`) that keeps the JSON payload readable. */
class JsonRes extends Response {
  constructor(
    readonly payload: unknown,
    status: number,
  ) {
    super(null, { status })
  }
}

class FakeApp {
  routes: Array<{ method: string; path: string; auth: unknown; handler: Handler }> = []
  private add(method: string) {
    return (path: string, ...handlers: Handler[]) => this.routes.push({ method, path, auth: handlers[0], handler: handlers[handlers.length - 1] })
  }
  get = this.add('GET')
  post = this.add('POST')
  put = this.add('PUT')
  patch = this.add('PATCH')
  delete = this.add('DELETE')
  async call(method: string, path: string, params: Record<string, string>, body?: unknown, query: Record<string, string> = {}): Promise<Res> {
    const route = this.routes.find((r) => r.method === method && r.path === path)
    if (!route) throw new Error(`no route ${method} ${path}`)
    const c = {
      req: { json: async () => body, param: (k: string) => params[k], query: (k: string) => query[k] },
      get: (k: string) => ({ userId: 'u1', authMethod: state.authMethod })[k as 'userId'],
      json: (b: unknown, status = 200) => new JsonRes(b, status),
    }
    const r = (await route.handler(c)) as JsonRes
    return { status: r.status, body: r.payload as Res['body'] }
  }
}

const app = new FakeApp()
beforeAll(async () => {
  const sc = await import('../../supabase/functions/api/routes/ux-scorecard.ts')
  sc.registerUxScorecardRoutes(app as never)
  // "Score the rest" runs in api-more (its own module); the score route stays in api-loop.
  const budget = await import('../../supabase/functions/api/routes/ux-scorecard-budget.ts')
  budget.registerUxScorecardBudgetRoutes(app as never)
})

const facts = (key: string, label: string) => ({
  key,
  path: key,
  label,
  title: label,
  headings: [label],
  text: `${label} screen`,
  controls: ['Back'],
  settleMs: 900,
  axe: { critical: 0, serious: 0, rules: [] },
  overflowX: false,
  consoleErrors: 0,
  cls: 0,
  viewport: { width: 411, height: 914 },
})

const scores = Object.fromEntries(UX_DIMENSIONS.map((d) => [d, 8]))
const scored = (key: string, label: string) => ({
  run_id: 'run-hh', project_id: P, surface_key: key.replace(/^\//, '') || 'root', kind: 'page', path: key, label, status: 'baseline', note: null,
  score: 8, facts: facts(key, label), thumbs: { scorecard: [`${key}/settled.png`] },
  scorecard: { key, page: label, scores, why: {}, capped: {}, overall: 8, issues: [], claims: [], promptVersion: UX_SCORECARD_PROMPT_VERSION },
  updated_at: '2026-12-05T11:13:00Z',
})
const left = (key: string, label: string) => ({
  run_id: 'run-hh', project_id: P, surface_key: key.replace(/^\//, ''), kind: 'page', path: key, label, status: 'blocked', note: budgetNotScoredNote(2),
  score: null, scorecard: null, facts: facts(key, label), thumbs: { scorecard: [`${key}/settled.png`] }, updated_at: '2026-12-05T11:13:00Z',
})

let db: FakeDb
beforeEach(() => {
  db = makeFakeDb(
    {
      ux_runs: [{ id: 'run-hh', project_id: P, local_run_id: RUN, kind: 'scorecard', status: 'done', platform: 'android', start_url: null, findings: [], counts: { pages: 6, scored: 2 }, started_at: '2026-12-05T10:10:37Z', finished_at: '2026-12-05T11:13:41Z' }],
      ux_surfaces: [
        scored('/', 'Launch screen'),
        scored('/camera', 'Camera'),
        left('/pair', 'Pair'),
        left('/scanQR', 'ScanQR'),
        left('/tokushoho', 'Tokushoho'),
        { ...left('/pairing', 'Pairing'), note: 'Not checked: The app showed Pair instead.' },
      ],
      reports: [],
      releases: [],
      ux_baselines: [],
      ux_iterations: [],
      project_settings: [],
      llm_run_reservations: [{ id: 'res1', ux_run_id: 'run-hh', project_id: P, status: 'released' }],
    },
    { rpc: (fn) => (fn === 'charge_llm_run_reservation' ? true : null) },
  )
  state.db = db
  state.members = new Set([P])
  state.role = null
  state.modelCalls = 0
  state.authMethod = 'jwt'
  state.extended = []
  state.extendAnswer = null
})

const more = '/v1/admin/projects/:pid/ux-scorecard/:runId/more-budget'

describe('the budget note', () => {
  it("is mushi-ux upload's, word for word (budgetNotScoredNote in packages/ux/src/upload.ts)", () => {
    expect(budgetNotScoredNote(2)).toBe('Not scored: the AI budget held for this check covered 2 screens.')
    expect(budgetNotScoredNote(1)).toBe('Not scored: the AI budget held for this check covered 1 screen.')
  })
})

describe("Screens' read of a check whose budget ran out", () => {
  it('marks each screen the budget left out and sends what Score the rest needs; never for a not-checked screen', async () => {
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    expect(res.status).toBe(200)
    const unscored = (res.body.data as { unscored: Array<{ key: string; budgetLeft?: boolean; facts?: unknown; shots?: string[] }> }).unscored
    const byKey = Object.fromEntries(unscored.map((u) => [u.key, u]))
    for (const k of ['/pair', '/scanQR', '/tokushoho']) {
      expect(byKey[k], k).toMatchObject({ budgetLeft: true, shots: [`${k}/settled.png`] })
      expect(byKey[k]!.facts, k).toMatchObject({ key: k })
    }
    expect(byKey['/pairing']).toMatchObject({ budgetLeft: false, notChecked: true })
    expect(byKey['/pairing']!.facts).toBeUndefined()
  })

  it('a screen with the home picture and the home words is not scored as that screen, and names the link', async () => {
    const shot = 'aaaaaaaaaaaaaaaa'
    const text = 'What are you doing today? Pick one.'
    for (const row of db.table('ux_surfaces')) {
      if (row.path === '/' || row.path === '/camera') {
        row.thumbs = { ...(row.thumbs as object), shot }
        row.facts = { ...(row.facts as object), text, controls: ['Today'], ...(row.path === '/camera' ? { link: 'cheezu://camera' } : {}) }
      }
    }
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    expect(res.status).toBe(200)
    const data = res.body.data as { rows: Array<{ key: string }>; unscored: Array<{ key: string; notReached?: boolean; deepLink?: string | null }>; summary: { screens: number; notReached: number } }
    expect(data.rows.map((r) => r.key)).not.toContain('/camera')
    expect(data.rows.map((r) => r.key)).toContain('/')
    expect(data.unscored.find((u) => u.key === '/camera')).toMatchObject({ notReached: true, deepLink: 'cheezu://camera' })
    expect(data.summary.screens).toBe(1)
    expect(data.summary.notReached).toBe(1)
  })

  it('a picture within 2 bits of home whose words differ keeps its score', async () => {
    const text = 'What are you doing today? Pick one.'
    const home = db.table('ux_surfaces').find((r) => r.path === '/')!
    home.thumbs = { ...(home.thumbs as object), shot: 'aaaaaaaaaaaaaaaa' }
    home.facts = { ...(home.facts as object), text, controls: ['Today'] }
    const camera = db.table('ux_surfaces').find((r) => r.path === '/camera')!
    camera.thumbs = { ...(camera.thumbs as object), shot: 'aaaaaaaaaaaaaaab' }
    camera.facts = { ...(camera.facts as object), text: 'Open a direct chat with someone new today.', controls: ['Send'] }
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    const data = res.body.data as { rows: Array<{ key: string }>; summary: { notReached: number } }
    expect(data.rows.map((r) => r.key).sort()).toEqual(['/', '/camera'])
    expect(data.summary.notReached).toBe(0)
  })

  it('does not ask the model to score a screen whose picture is already home', async () => {
    const shot = 'aaaaaaaaaaaaaaaa'
    const home = db.table('ux_surfaces').find((r) => r.path === '/')
    home!.thumbs = { shot }
    state.modelCalls = 0
    const res = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/score', { pid: P, runId: RUN }, { facts: { ...facts('/changelog', 'Changelog'), text: 'Launch screen screen', controls: ['Back'], link: 'cheezu://changelog' }, shots: [], shot_hash: shot })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ notReached: true, deepLink: 'cheezu://changelog', score: null })
    expect(state.modelCalls).toBe(0)
    expect(db.table('ux_surfaces').find((r) => r.path === '/changelog')).toMatchObject({ score: null, status: 'blocked', note: "Didn't reach this screen: cheezu://changelog" })
  })

  it('does not call the model when the home picture is already stored and this screen is scored first', async () => {
    const { dHashPng, PHONE_BAR_SHARE } = await import('../../supabase/functions/_shared/png-dhash.ts')
    const { HOME_SCREEN_PNG } = await import('./home-screen-png.ts')
    const shot = await dHashPng(HOME_SCREEN_PNG, PHONE_BAR_SHARE)
    const home = db.table('ux_surfaces').find((r) => r.path === '/')!
    home.thumbs = { scorecard: ['root/settled.png'] }
    ;(db as unknown as { storage: unknown }).storage = { from: () => ({ download: async () => ({ data: new Blob([HOME_SCREEN_PNG]), error: null }) }) }
    state.modelCalls = 0
    const res = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/score', { pid: P, runId: RUN }, { facts: { ...facts('/changelog', 'Changelog'), text: 'Launch screen screen', controls: ['Back'] }, shots: [], shot_hash: shot })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ notReached: true, score: null })
    expect(state.modelCalls).toBe(0)
  })

  it('keeps the scores of a web folder review whose pictures match and whose words differ', async () => {
    const shot = 'aaaaaaaaaaaaaaaa'
    db.table('ux_runs')[0]!.platform = 'web'
    for (const row of db.table('ux_surfaces')) {
      if (row.path === '/' || row.path === '/camera') row.thumbs = { ...(row.thumbs as object), shot }
    }
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    const data = res.body.data as { rows: Array<{ key: string }> }
    expect(data.rows.map((r) => r.key).sort()).toEqual(['/', '/camera'])
  })

  it('reads the seven existing tiles from their screenshots when Check again hashes them, and the page read does not', async () => {
    const { HOME_SCREEN_PNG } = await import('./home-screen-png.ts')
    let downloads = 0
    ;(db as unknown as { storage: unknown }).storage = { from: () => ({ download: async () => { downloads++; return { data: new Blob([HOME_SCREEN_PNG]), error: null } } }) }
    const seven: Array<[string, string]> = [
      ['/changelog', 'Changelog'],
      ['/circle-new', 'Circle new'],
      ['/direct', 'Direct'],
      ['/frame', 'Frame'],
      ['/mushi-reports', 'MushiReports'],
      ['/onboarding', 'Onboarding'],
      ['/open', 'Open'],
    ]
    const text = 'What are you doing today? Pick one.'
    const table = db.table('ux_surfaces')
    table.length = 0
    const home = scored('/', 'Launch screen')
    home.thumbs = { scorecard: ['root/settled.png'] }
    home.facts = { ...(home.facts as object), text, controls: ['Today'] }
    table.push(home)
    for (const [key, label] of seven) {
      const row = scored(key, label)
      row.thumbs = { scorecard: [`${key.slice(1)}/settled.png`] }
      row.facts = { ...(row.facts as object), text, controls: ['Today'] }
      table.push(row)
    }
    const before = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    const early = before.body.data as { rows: Array<{ key: string }>; picturesLeft: number }
    expect(downloads).toBe(0)
    expect(early.picturesLeft).toBe(8)
    expect(early.rows).toHaveLength(8)
    state.modelCalls = 0
    const hashed = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/pictures', { pid: P, runId: RUN }, {})
    expect(hashed.status).toBe(200)
    expect(hashed.body.data).toMatchObject({ hashed: 8, remaining: 0 })
    expect(downloads).toBe(8)
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    expect(downloads).toBe(8)
    expect(state.modelCalls).toBe(0)
    const data = res.body.data as { rows: Array<{ key: string }>; unscored: Array<{ key: string; notReached?: boolean }>; summary: { screens: number; notReached: number }; picturesLeft: number }
    expect(data.rows.map((r) => r.key)).toEqual(['/'])
    expect(data.summary.screens).toBe(1)
    expect(data.summary.notReached).toBe(7)
    expect(data.picturesLeft).toBe(0)
    for (const [key] of seven) expect(data.unscored.find((u) => u.key === key)).toMatchObject({ notReached: true })
  })

  it('a check with no platform still sets a home picture aside', async () => {
    db.table('ux_runs')[0]!.platform = null
    const shot = 'aaaaaaaaaaaaaaaa'
    const text = 'What are you doing today? Pick one.'
    for (const row of db.table('ux_surfaces')) {
      if (row.path === '/' || row.path === '/camera') {
        row.thumbs = { ...(row.thumbs as object), shot }
        row.facts = { ...(row.facts as object), text, controls: ['Today'] }
      }
    }
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    const data = res.body.data as { unscored: Array<{ key: string; notReached?: boolean }> }
    expect(data.unscored.find((u) => u.key === '/camera')).toMatchObject({ notReached: true })
  })

  it('of 25 screens, 2 scored and 23 left by the budget, the 7 that show home are not scored and the other 16 still wait', async () => {
    const homeShot = 'aaaaaaaaaaaaaaaa'
    const homeText = 'What are you doing today? Pick one.'
    const seven = ['/changelog', '/circle-new', '/direct', '/frame', '/mushi-reports', '/onboarding', '/open']
    const rest = ['/a', '/b', '/c', '/d', '/e', '/f', '/g', '/h', '/i', '/j', '/k', '/l', '/m', '/n', '/o', '/p']
    const table = db.table('ux_surfaces')
    table.length = 0
    const launch = scored('/', 'Launch screen')
    launch.thumbs = { scorecard: ['root/settled.png'], shot: homeShot }
    launch.facts = { ...(launch.facts as object), text: homeText, controls: ['Today'] }
    const settings = scored('/settings', 'Settings')
    settings.thumbs = { ...(settings.thumbs as object), shot: 'bbbbbbbbbbbbbbbb' }
    table.push(launch, settings)
    for (const key of seven) {
      const row = left(key, key.slice(1))
      row.thumbs = { scorecard: [`${key.slice(1)}/settled.png`], shot: homeShot }
      row.facts = { ...(row.facts as object), text: homeText, controls: ['Today'] }
      table.push(row)
    }
    for (const key of rest) {
      const row = left(key, key.slice(1))
      row.thumbs = { ...(row.thumbs as object), shot: '0000000000000000' }
      table.push(row)
    }
    expect(table).toHaveLength(25)
    state.modelCalls = 0
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    const data = res.body.data as { rows: Array<{ key: string }>; unscored: Array<{ key: string; notReached?: boolean; budgetLeft?: boolean; deepLink?: string | null }>; summary: { screens: number; notReached: number } }
    expect(data.rows.map((r) => r.key).sort()).toEqual(['/', '/settings'])
    expect(data.summary.screens).toBe(2)
    expect(data.summary.notReached).toBe(7)
    // These captures recorded no link: none is shown, never the route posing as the link tried.
    for (const key of seven) expect(data.unscored.find((u) => u.key === key)).toMatchObject({ notReached: true, budgetLeft: false, deepLink: null, note: "Didn't reach this screen." })
    const waiting = data.unscored.filter((u) => u.budgetLeft)
    expect(waiting).toHaveLength(16)
    expect(waiting.every((u) => u.notReached !== true)).toBe(true)
    expect(state.modelCalls).toBe(0)
    const held = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/more-budget', { pid: P, runId: RUN }, {})
    expect(held.status).toBe(200)
    expect(held.body.data).toMatchObject({ screens: 16 })
    expect(state.modelCalls).toBe(0)
  })

  // Mushi's review of #1415: the score route compared with a home that had no words, so a real
  // screen near home's picture was set aside before it was scored.
  it('scores a screen near home\'s picture when its words differ from the words home has stored', async () => {
    const home = db.table('ux_surfaces').find((r) => r.path === '/')!
    home.thumbs = { ...(home.thumbs as object), shot: 'aaaaaaaaaaaaaaaa' }
    home.facts = { ...(home.facts as object), text: 'What are you doing today? Pick one.', controls: ['Today'] }
    state.modelCalls = 0
    const res = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/score', { pid: P, runId: RUN }, { facts: { ...facts('/open', 'Open'), text: 'Open a direct chat with someone new.', controls: ['Send'] }, shots: [], shot_hash: 'aaaaaaaaaaaaaaab' })
    expect(res.status).toBe(200)
    expect(res.body.data).not.toMatchObject({ notReached: true })
    expect(state.modelCalls).toBe(1)
  })

  it('a scored screen that matches home\'s picture only (no words to compare) keeps its score', async () => {
    const shot = 'aaaaaaaaaaaaaaaa'
    for (const row of db.table('ux_surfaces')) {
      if (row.path === '/') row.thumbs = { ...(row.thumbs as object), shot }
      // An app that never went idle: the capture read no words.
      if (row.path === '/camera') { row.thumbs = { ...(row.thumbs as object), shot }; row.facts = { ...(row.facts as object), text: '', controls: [] } }
    }
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    const data = res.body.data as { rows: Array<{ key: string }>; summary: { notReached: number } }
    expect(data.rows.map((r) => r.key).sort()).toEqual(['/', '/camera'])
    expect(data.summary.notReached).toBe(0)
  })

  it('a score saved while the screens are settled is not erased by the older read', async () => {
    const shot = 'aaaaaaaaaaaaaaaa'
    const words = { text: 'What are you doing today? Pick one.', controls: ['Today'] }
    const camera = db.table('ux_surfaces').find((r) => r.path === '/camera')!
    camera.thumbs = { ...(camera.thumbs as object), shot }
    camera.facts = { ...(camera.facts as object), ...words }
    const home = db.table('ux_surfaces').find((r) => r.path === '/')!
    home.facts = { ...(home.facts as object), ...words }
    // Just before the settle writes /camera, a new capture of it lands with its own words and score.
    let landed = false
    const realFrom = db.from.bind(db)
    ;(db as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      const q = realFrom(t) as { update: (p: Record<string, unknown>) => unknown }
      if (t === 'ux_surfaces') {
        const realUpdate = q.update.bind(q)
        q.update = (payload: Record<string, unknown>) => {
          if (!landed && payload.note && String(payload.note).startsWith("Didn't reach")) {
            landed = true
            Object.assign(camera, { score: 9, updated_at: '2026-12-07T09:00:00Z', facts: { ...(camera.facts as object), text: 'Point the camera at your partner.', controls: ['Shoot'] } })
          }
          return realUpdate(payload)
        }
      }
      return q
    }
    await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/score', { pid: P, runId: RUN }, { facts: { ...facts('/', 'Launch screen'), ...words }, shots: [], shot_hash: shot })
    expect(camera.score).toBe(9)
  })

  it('a close sent with pages and fromSaved keeps its pages; screens not reached come apart and keep any score', async () => {
    const page = { facts: facts('/album', 'Album'), score: null, shots: [], error: 'Not scored.' }
    const res = await app.call('PUT', '/v1/admin/projects/:pid/ux-scorecard/:runId', { pid: P, runId: RUN }, {
      status: 'done', viewport: '411x914', scored_by: 'server', started_at: '2026-12-05T10:10:37Z', finished_at: '2026-12-05T11:20:00Z', error: null,
      pages: [page], fromSaved: true,
    })
    expect(res.status).toBe(200)
    expect(db.table('ux_surfaces').some((r) => r.path === '/album')).toBe(true)
    const parts = await app.call('PUT', '/v1/admin/projects/:pid/ux-scorecard/:runId', { pid: P, runId: RUN }, {
      status: 'done', viewport: '411x914', scored_by: 'server', started_at: '2026-12-05T10:10:37Z', finished_at: '2026-12-05T11:21:00Z', error: null,
      pages: [], fromSaved: true, notReached: [{ key: '/pair', deepLink: 'cheezu://pair' }, { key: '/camera', deepLink: null }],
    })
    expect(parts.status).toBe(200)
    expect(db.table('ux_surfaces').find((r) => r.path === '/pair')).toMatchObject({ status: 'blocked', note: "Didn't reach this screen: cheezu://pair" })
    expect(db.table('ux_surfaces').find((r) => r.path === '/camera')).toMatchObject({ score: 8 })
  })

  it('hashing older pictures takes a console session: no API key or worker can call it', async () => {
    const { jwtAuth } = await import('../../supabase/functions/_shared/auth.ts')
    expect(app.routes.find((r) => r.path.endsWith('/ux-scorecard/:runId/pictures'))!.auth).toBe(jwtAuth)
    // The score route stays open to the CLI and a worker.
    expect(app.routes.find((r) => r.path.endsWith('/ux-scorecard/:runId/score'))!.auth).not.toBe(jwtAuth)
  })

  it('a viewer cannot start the hashing', async () => {
    state.role = 'viewer'
    expect((await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/pictures', { pid: P, runId: RUN }, {})).status).toBe(403)
  })

  it('Check again hashes past one batch, each screen from its own picture, and never over a newer upload', async () => {
    const { HOME_SCREEN_PNG } = await import('./home-screen-png.ts')
    const { OTHER_SCREEN_PNG } = await import('./other-screen-png.ts')
    const homeKeys = ['/k1', '/k3', '/k5', '/k7', '/k9', '/k10', '/k11']
    const otherKeys = ['/k2', '/k4', '/k6', '/k8', '/k12']
    const table = db.table('ux_surfaces')
    table.length = 0
    const launch = scored('/', 'Launch screen')
    launch.thumbs = { scorecard: ['root/settled.png'] }
    launch.facts = { ...(launch.facts as object), text: '', controls: [] }
    table.push(launch)
    for (const key of [...homeKeys, ...otherKeys]) {
      const row = left(key, key.slice(1))
      row.thumbs = { scorecard: [`${key.slice(1)}/settled.png`] }
      row.facts = { ...(row.facts as object), text: '', controls: [] }
      table.push(row)
    }
    const raced = table.find((r) => r.path === '/k12')!
    ;(db as unknown as { storage: unknown }).storage = {
      from: () => ({
        download: async (path: string) => {
          // A new capture of /k12 is uploaded while its old picture is being hashed.
          if (path.includes('/k12/')) Object.assign(raced, { thumbs: { scorecard: ['k12/settled-new.png'] }, updated_at: '2026-12-07T09:00:00Z' })
          const home = path.endsWith('/root/settled.png') || homeKeys.some((k) => path.includes(`${k}/`))
          return { data: new Blob([home ? HOME_SCREEN_PNG : OTHER_SCREEN_PNG]), error: null }
        },
      }),
    }
    let calls = 0
    for (;;) {
      const r = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/pictures', { pid: P, runId: RUN }, {})
      expect(r.status).toBe(200)
      calls++
      if (((r.body.data as { remaining: number }).remaining ?? 0) === 0 || calls > 10) break
    }
    expect(calls).toBeGreaterThan(1)
    expect(raced.thumbs).toEqual({ scorecard: ['k12/settled-new.png'] })
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    const data = res.body.data as { unscored: Array<{ key: string; notReached?: boolean; looksLikeHome?: boolean }> }
    // No words were read, so these only look like the launch screen.
    expect(data.unscored.filter((u) => u.looksLikeHome).map((u) => u.key).sort()).toEqual([...homeKeys].sort())
    expect(data.unscored.filter((u) => u.notReached)).toEqual([])
  })

  for (const platform of ['web', 'other']) {
    it(`a ${platform} folder review sets aside a screen with home's picture and words`, async () => {
      db.table('ux_runs')[0]!.platform = platform
      for (const row of db.table('ux_surfaces')) {
        if (row.path === '/' || row.path === '/camera') Object.assign(row, { thumbs: { ...(row.thumbs as object), shot: 'aaaaaaaaaaaaaaaa' }, facts: { ...(row.facts as object), text: 'Pick one.', controls: ['Today'] } })
      }
      const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
      expect((res.body.data as { unscored: Array<{ key: string }> }).unscored.find((u) => u.key === '/camera')).toMatchObject({ notReached: true, looksLikeHome: false })
    })
  }

  describe('a screen that looks like the launch screen (no words to compare)', () => {
    const shot = 'aaaaaaaaaaaaaaaa'
    const score = '/v1/admin/projects/:pid/ux-scorecard/:runId/score'
    const noWords = (key: string) => ({ ...facts(key, key.slice(1)), text: '', controls: [], link: `cheezu:/${key}` })
    const seven = ['/q1', '/q2', '/q3', '/q4', '/q5', '/q6', '/q7']
    const seed = () => {
      const table = db.table('ux_surfaces')
      table.length = 0
      table.push({ ...scored('/', 'Launch screen'), thumbs: { scorecard: ['root/settled.png'], shot } }, { ...scored('/settings', 'Settings'), thumbs: { shot: 'bbbbbbbbbbbbbbbb' } })
      for (const key of seven) table.push({ ...left(key, key.slice(1)), facts: noWords(key), thumbs: { scorecard: [`${key.slice(1)}/settled.png`], shot } })
      for (let i = 0; i < 16; i++) table.push({ ...left(`/r${i}`, `r${i}`), thumbs: { scorecard: [`r${i}/settled.png`], shot: '0000000000000000' } })
    }

    it('of 25 screens, the 7 are counted apart, claim no link, and carry what Score it anyway sends', async () => {
      seed()
      const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
      const data = res.body.data as { rows: unknown[]; unscored: Array<{ key: string; budgetLeft?: boolean; looksLikeHome?: boolean }>; summary: object }
      expect(data.rows).toHaveLength(2)
      expect(data.summary).toMatchObject({ screens: 2, notReached: 0, looksLikeHome: 7 })
      for (const key of seven) expect(data.unscored.find((u) => u.key === key)).toMatchObject({ looksLikeHome: true, notReached: false, budgetLeft: false, deepLink: null, note: 'Looks like the launch screen.', facts: { key }, shots: [`${key.slice(1)}/settled.png`], shotHash: shot })
      expect(data.unscored.filter((u) => u.budgetLeft)).toHaveLength(16)
    })

    it('Score the rest holds budget for the other 16; Score it anyway only for the screens named that look like home', async () => {
      seed()
      const rest = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/more-budget', { pid: P, runId: RUN }, {})
      expect(rest.body.data).toMatchObject({ screens: 16 })
      const two = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/more-budget', { pid: P, runId: RUN }, { keys: ['/q1', '/q2', '/r1', '/settings', '/nope'] })
      expect(two.body.data).toEqual({ screens: 2, reservedUsd: scorecardReserveUsd(2) })
      const none = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/more-budget', { pid: P, runId: RUN }, { keys: ['/settings'] })
      expect(none.status).toBe(409)
    })

    it('is held without a model call, then scored when a person says so, and keeps that score', async () => {
      seed()
      ;(db as unknown as { storage: unknown }).storage = { from: () => ({ createSignedUrls: async () => ({ data: [], error: null }) }) }
      const body = { facts: noWords('/q1'), shots: ['q1/settled.png'], shot_hash: shot }
      const held = await app.call('POST', score, { pid: P, runId: RUN }, body)
      expect(held.body.data).toMatchObject({ score: null, looksLikeHome: true })
      expect(held.body.data).not.toHaveProperty('notReached')
      expect(state.modelCalls).toBe(0)
      expect(db.table('ux_surfaces').find((r) => r.path === '/q1')).toMatchObject({ score: null, note: 'Looks like the launch screen.' })
      const anyway = await app.call('POST', score, { pid: P, runId: RUN }, { ...body, anyway: true })
      expect(anyway.status).toBe(200)
      expect(state.modelCalls).toBe(1)
      expect(db.table('ux_surfaces').find((r) => r.path === '/q1')).toMatchObject({ note: null, thumbs: { shot } })
      const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
      const data = res.body.data as { rows: Array<{ key: string }>; summary: object }
      expect(data.rows.map((r) => r.key)).toContain('/q1')
      expect(data.summary).toMatchObject({ looksLikeHome: 6, notReached: 0 })
    })

    it('Score it anyway never pays for a confirmed miss', async () => {
      seed()
      const home = facts('/', 'Launch screen')
      const res = await app.call('POST', score, { pid: P, runId: RUN }, { facts: { ...facts('/q1', 'q1'), text: home.text, controls: home.controls }, shots: [], shot_hash: shot, anyway: true })
      expect(res.body.data).toMatchObject({ score: null, notReached: true })
      expect(state.modelCalls).toBe(0)
    })
  })
})

describe('POST …/more-budget (Score the rest)', () => {
  it('holds budget for exactly the screens the budget left out, one call each plus the grouping', async () => {
    const res = await app.call('POST', more, { pid: P, runId: RUN }, {})
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ screens: 3, reservedUsd: scorecardReserveUsd(3) })
    expect(state.extended).toEqual([{ projectId: P, uxRunId: 'run-hh', usd: scorecardReserveUsd(3) }])
  })

  it('refuses a viewer, a check with nothing left, and says why when the month cannot hold it', async () => {
    state.role = 'viewer'
    expect((await app.call('POST', more, { pid: P, runId: RUN }, {})).status).toBe(403)
    state.role = null
    state.extendAnswer = { ok: false, code: 'RUN_BUDGET_RESERVED', message: 'This run needs up to $0.23 of AI budget, and $0.00 is left this month.', status: 402 }
    const full = await app.call('POST', more, { pid: P, runId: RUN }, {})
    expect(full.status).toBe(402)
    expect(full.body.error?.code).toBe('RUN_BUDGET_RESERVED')
    for (const r of db.table('ux_surfaces')) if (String(r.note ?? '').startsWith('Not scored')) Object.assign(r, { status: 'baseline', score: 7, note: null })
    expect(state.extended).toHaveLength(1)
    const none = await app.call('POST', more, { pid: P, runId: RUN }, {})
    expect(none.status).toBe(409)
    expect(none.body.error?.code).toBe('NOTHING_LEFT')
    expect(state.extended).toHaveLength(1)
  })

  it('a screen scored afterwards no longer says the budget ran out', async () => {
    const res = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/score', { pid: P, runId: RUN }, { facts: facts('/pair', 'Pair'), shots: [] })
    expect(res.status).toBe(200)
    expect(db.table('ux_surfaces').find((r) => r.path === '/pair')).toMatchObject({ status: 'baseline', score: 8, note: null })
  })
})
