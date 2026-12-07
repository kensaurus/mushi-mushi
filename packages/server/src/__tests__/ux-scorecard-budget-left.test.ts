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
  routes: Array<{ method: string; path: string; handler: Handler }> = []
  private add(method: string) {
    return (path: string, ...handlers: Handler[]) => this.routes.push({ method, path, handler: handlers[handlers.length - 1] })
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

  it('a screen with the home picture is not scored as that screen, and names the link', async () => {
    const shot = 'aaaaaaaaaaaaaaaa'
    for (const row of db.table('ux_surfaces')) {
      if (row.path === '/' || row.path === '/camera') row.thumbs = { ...(row.thumbs as object), shot }
    }
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    expect(res.status).toBe(200)
    const data = res.body.data as { rows: Array<{ key: string }>; unscored: Array<{ key: string; notReached?: boolean; deepLink?: string | null }>; summary: { screens: number } }
    expect(data.rows.map((r) => r.key)).not.toContain('/camera')
    expect(data.rows.map((r) => r.key)).toContain('/')
    expect(data.unscored.find((u) => u.key === '/camera')).toMatchObject({ notReached: true, deepLink: '/camera' })
    expect(data.summary.screens).toBe(1)
  })

  it('does not ask the model to score a screen whose picture is already home', async () => {
    const shot = 'aaaaaaaaaaaaaaaa'
    const home = db.table('ux_surfaces').find((r) => r.path === '/')
    home!.thumbs = { shot }
    state.modelCalls = 0
    const res = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/score', { pid: P, runId: RUN }, { facts: facts('/changelog', 'Changelog'), shots: [], shot_hash: shot })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ notReached: true, deepLink: '/changelog', score: null })
    expect(state.modelCalls).toBe(0)
    expect(db.table('ux_surfaces').find((r) => r.path === '/changelog')).toMatchObject({ score: null, status: 'blocked', note: "Didn't reach this screen: /changelog" })
  })

  it('does not call the model when the home picture is already stored and this screen is scored first', async () => {
    const { PNG } = await import('../../../ux/node_modules/pngjs/lib/png.js')
    const { dHashPng, PHONE_BAR_SHARE } = await import('../../supabase/functions/_shared/png-dhash.ts')
    const p = new PNG({ width: 32, height: 48 })
    for (let i = 0; i < p.data.length; i += 4) {
      p.data[i] = p.data[i + 1] = p.data[i + 2] = i % 80 < 40 ? 20 : 220
      p.data[i + 3] = 255
    }
    const bytes = PNG.sync.write(p)
    const shot = await dHashPng(bytes, PHONE_BAR_SHARE)
    const home = db.table('ux_surfaces').find((r) => r.path === '/')!
    home.thumbs = { scorecard: ['root/settled.png'] }
    ;(db as unknown as { storage: unknown }).storage = { from: () => ({ download: async () => ({ data: new Blob([bytes]), error: null }) }) }
    state.modelCalls = 0
    const res = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/score', { pid: P, runId: RUN }, { facts: facts('/changelog', 'Changelog'), shots: [], shot_hash: shot })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ notReached: true, score: null })
    expect(state.modelCalls).toBe(0)
  })

  it('keeps the scores of a folder review that is not a phone capture', async () => {
    const shot = 'aaaaaaaaaaaaaaaa'
    db.table('ux_runs')[0]!.platform = 'web'
    for (const row of db.table('ux_surfaces')) {
      if (row.path === '/' || row.path === '/camera') row.thumbs = { ...(row.thumbs as object), shot }
    }
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    const data = res.body.data as { rows: Array<{ key: string }> }
    expect(data.rows.map((r) => r.key).sort()).toEqual(['/', '/camera'])
  })

  it('reads the seven existing tiles from their screenshots when no picture hash was stored', async () => {
    const { PNG } = await import('../../../ux/node_modules/pngjs/lib/png.js')
    const p = new PNG({ width: 32, height: 48 })
    for (let i = 0; i < p.data.length; i += 4) {
      p.data[i] = p.data[i + 1] = p.data[i + 2] = 80
      p.data[i + 3] = 255
    }
    const bytes = PNG.sync.write(p)
    ;(db as unknown as { storage: unknown }).storage = { from: () => ({ download: async () => ({ data: new Blob([bytes]), error: null }) }) }
    const seven: Array<[string, string]> = [
      ['/changelog', 'Changelog'],
      ['/circle-new', 'Circle new'],
      ['/direct', 'Direct'],
      ['/frame', 'Frame'],
      ['/mushi-reports', 'MushiReports'],
      ['/onboarding', 'Onboarding'],
      ['/open', 'Open'],
    ]
    const table = db.table('ux_surfaces')
    table.length = 0
    const home = scored('/', 'Launch screen')
    home.thumbs = { scorecard: ['root/settled.png'] }
    table.push(home)
    for (const [key, label] of seven) {
      const row = scored(key, label)
      row.thumbs = { scorecard: [`${key.slice(1)}/settled.png`] }
      table.push(row)
    }
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    const data = res.body.data as { rows: Array<{ key: string }>; unscored: Array<{ key: string; notReached?: boolean }>; summary: { screens: number } }
    expect(data.rows.map((r) => r.key)).toEqual(['/'])
    expect(data.summary.screens).toBe(1)
    for (const [key] of seven) expect(data.unscored.find((u) => u.key === key)).toMatchObject({ notReached: true })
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
