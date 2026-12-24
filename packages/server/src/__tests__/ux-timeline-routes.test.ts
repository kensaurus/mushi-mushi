/**
 * FILE: ux-timeline-routes.test.ts
 * PURPOSE: ADR 0072 through the real handlers on an in-memory database:
 *            - the scorecard's /score reuses an earlier verdict for the same
 *              capture with NO model call, stores it as cached at $0, and
 *              totals the run's cost;
 *            - a changed capture is scored by the model and priced;
 *            - the timeline reads for members only, pins only for non-viewers,
 *              and falls back to UX runs when the app has no releases;
 *            - start_ux_run's route starts nothing.
 *          And Screens' verdicts (owner's re-check 2026-12-01, R5/R6): a
 *          member marks a cause, a viewer cannot, a "not a problem" cause is
 *          shown with its verdict and not counted, and the accuracy counts
 *          every mark.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { scoreCacheKey } from '../../supabase/functions/_shared/ux-score-cache.ts'
import { UX_DIMENSIONS, UX_SCORECARD_PROMPT_VERSION } from '../../supabase/functions/_shared/ux-scorecard.ts'

const P = '1a000000-0000-4000-8000-000000000000'
const OTHER = '1b000000-0000-4000-8000-000000000000'
const RUN = '20261127-091500-ab3d'
const SHOT = 'a1b2c3d4e5f60718'

const state = vi.hoisted(() => ({
  db: null as unknown,
  members: new Set<string>(),
  role: null as string | null,
  modelCalls: 0,
  /** What the model answers for `look`, and the system text it was last given. */
  look: undefined as unknown,
  system: '',
  /** The page's own prompt, as the model was sent it. */
  user: '',
  /** The provider that answers, what its result says about tokens, and what the price source was asked. */
  provider: 'anthropic' as 'anthropic' | 'openai',
  answer: {} as Record<string, unknown>,
  priced: [] as unknown[],
  authMethod: 'apiKey' as string,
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
vi.mock('../../supabase/functions/_shared/llm-cost.ts', () => ({
  priceLlmCall: async (call: unknown) => {
    state.priced.push(call)
    return { costUsd: 0.0125 }
  },
}))
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({
  withAnthropicOrOpenAi: async (_db: unknown, _p: string, claude: (key: unknown) => Promise<unknown>, openai: (key: unknown) => Promise<unknown>) => {
    state.modelCalls++
    const { usage } = (await (state.provider === 'openai' ? openai : claude)({ key: 'k', source: 'env', model: 'm' })) as { usage: unknown }
    const scores = Object.fromEntries(UX_DIMENSIONS.map((d) => [d, 8]))
    return { result: { text: JSON.stringify({ page: 'Settings', scores, issues: [], claims: [], ...(state.look ? { look: state.look } : {}) }), usage }, model: 'claude-sonnet-5', usedProvider: state.provider }
  },
}))
vi.mock('../../supabase/functions/_shared/claude-messages.ts', () => ({
  claudeGenerateText: async (o: { system: string; messages?: unknown }) => {
    state.system = o.system
    state.user = JSON.stringify(o.messages ?? '')
    return { text: '', ...state.answer }
  },
}))
vi.mock('../../supabase/functions/_shared/openai-compat.ts', () => ({ openAiProvider: () => (model: string) => model }))
vi.mock('../../supabase/functions/_shared/ai-sdk.ts', () => ({ generateText: async () => ({ text: '', ...state.answer }) }))
// The real token reader, with no row written.
vi.mock('../../supabase/functions/_shared/llm-usage.ts', async (original) => ({
  ...(await original<typeof import('../../supabase/functions/_shared/llm-usage.ts')>()),
  withLlmUsage: async (_db: unknown, _u: unknown, run: () => Promise<unknown>) => run(),
}))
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
  const tl = await import('../../supabase/functions/api/routes/ux-timeline.ts')
  sc.registerUxScorecardRoutes(app as never)
  tl.registerUxTimelineRoutes(app as never)
})

const facts = {
  key: '/settings',
  path: '/settings',
  label: 'Settings',
  title: 'Settings',
  headings: ['Settings'],
  text: 'Checks: 7 of 7 passed',
  controls: ['Save'],
  settleMs: 900,
  axe: { critical: 0, serious: 0, rules: [] },
  overflowX: false,
  consoleErrors: 0,
  cls: 0,
  viewport: { width: 1440, height: 900 },
}

let db: FakeDb
beforeEach(() => {
  db = makeFakeDb({
    ux_runs: [
      { id: 'run-new', project_id: P, local_run_id: RUN, kind: 'scorecard', status: 'running', start_url: 'https://app.example', findings: null, started_at: '2026-11-27T09:15:00Z' },
      { id: 'run-old', project_id: P, local_run_id: '20261120-091500-zz11', kind: 'scorecard', status: 'done', start_url: 'https://app.example', findings: null, started_at: '2026-11-20T09:15:00Z' },
    ],
    ux_surfaces: [],
    reports: [],
    report_repair: [],
    releases: [],
    ux_baselines: [],
    ux_iterations: [],
    project_settings: [],
  })
  state.db = db
  state.members = new Set([P])
  state.role = null
  state.modelCalls = 0
  state.look = undefined
  state.system = ''
  state.provider = 'anthropic'
  state.answer = {}
  state.priced = []
  state.authMethod = 'apiKey'
})

const scorePath = '/v1/admin/projects/:pid/ux-scorecard/:runId/score'

describe('POST …/ux-scorecard/:runId/score (P8 verdict cache)', () => {
  async function seedEarlierVerdict(text = facts.text) {
    const scores = Object.fromEntries(UX_DIMENSIONS.map((d) => [d, 9]))
    db.table('ux_surfaces').push({
      id: 's-old',
      run_id: 'run-old',
      project_id: P,
      surface_key: 'settings',
      kind: 'page',
      path: '/settings',
      label: 'Settings',
      score: 9,
      scorecard: { key: '/settings', page: 'Settings', scores, why: {}, capped: {}, overall: 9, issues: [], claims: [], promptVersion: UX_SCORECARD_PROMPT_VERSION },
      capture_hash: await scoreCacheKey({ ...facts, text }, SHOT),
      judge_cached: false,
      cost_usd: 0.02,
      updated_at: new Date().toISOString(),
    })
  }

  it('reuses the earlier verdict with no model call, stores it as cached at $0, and totals the run', async () => {
    await seedEarlierVerdict()
    const res = await app.call('POST', scorePath, { pid: P, runId: RUN }, { facts, shots: [], shot_hash: SHOT })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ cached: true, cost_usd: 0, model: null })
    expect(state.modelCalls).toBe(0)
    const row = db.table('ux_surfaces').find((r) => r.run_id === 'run-new')
    expect(row).toMatchObject({ judge_cached: true, cost_usd: 0, score: 9, capture_hash: await scoreCacheKey(facts, SHOT) })
    expect(db.table('ux_runs').find((r) => r.id === 'run-new')).toMatchObject({ cost_usd: 0, cost: { judged: 0, cached: 1, unpriced: 0 } })
  })

  it('reuses the verdict of the same page from another build, and keeps the words as captured', async () => {
    await seedEarlierVerdict('Checks: 7 of 7 passed vdev (2026.12.14.1104)')
    const now = { ...facts, text: 'Checks: 7 of 7 passed vdev (2026.12.15.0932)' }
    const res = await app.call('POST', scorePath, { pid: P, runId: RUN }, { facts: now, shots: [], shot_hash: SHOT })
    expect(res.body.data).toMatchObject({ cached: true })
    expect(state.modelCalls).toBe(0)
    expect(db.table('ux_surfaces').find((r) => r.run_id === 'run-new')!.facts).toMatchObject({ text: now.text })
  })

  it('sends the model the words as captured, build time included', async () => {
    const now = { ...facts, text: 'Checks: 7 of 7 passed vdev (2026.12.15.0932)' }
    await app.call('POST', scorePath, { pid: P, runId: RUN }, { facts: now, shots: [], shot_hash: SHOT })
    expect(state.modelCalls).toBe(1)
    expect(state.user).toContain('vdev (2026.12.15.0932)')
  })

  it('scores a changed page with the model and records its price', async () => {
    await seedEarlierVerdict('Checks: Not run yet')
    const res = await app.call('POST', scorePath, { pid: P, runId: RUN }, { facts, shots: [], shot_hash: SHOT })
    expect(res.status).toBe(200)
    expect(state.modelCalls).toBe(1)
    expect(res.body.data).toMatchObject({ cached: false, cost_usd: 0.0125 })
    expect(db.table('ux_surfaces').find((r) => r.run_id === 'run-new')).toMatchObject({ judge_cached: false, cost_usd: 0.0125, score: 8 })
    expect(db.table('ux_runs').find((r) => r.id === 'run-new')).toMatchObject({ cost_usd: 0.0125, cost: { judged: 1, cached: 0 } })
  })

  it('prices a call with the prompt cache’s share of its tokens, from either provider', async () => {
    state.answer = { usage: { promptTokens: 100, completionTokens: 200 }, experimental_providerMetadata: { anthropic: { cacheReadInputTokens: 900, cacheCreationInputTokens: 40 } } }
    await app.call('POST', scorePath, { pid: P, runId: RUN }, { facts, shots: [] })
    state.provider = 'openai'
    state.answer = { usage: { promptTokens: 1000, completionTokens: 200 }, providerMetadata: { openai: { cachedPromptTokens: 768 } } }
    await app.call('POST', scorePath, { pid: P, runId: RUN }, { facts, shots: [] })
    expect(state.priced).toEqual([
      { model: 'claude-sonnet-5', inputTokens: 100, outputTokens: 200, cacheReadTokens: 900, cacheWriteTokens: 40 },
      { model: 'claude-sonnet-5', inputTokens: 1000, outputTokens: 200, cacheReadTokens: 768, cacheWriteTokens: null },
    ])
  })

  it('always calls the model when the CLI sends no shot hash, or asks to rescore', async () => {
    await seedEarlierVerdict()
    await app.call('POST', scorePath, { pid: P, runId: RUN }, { facts, shots: [] })
    await app.call('POST', scorePath, { pid: P, runId: RUN }, { facts, shots: [], shot_hash: SHOT, rescore: true })
    expect(state.modelCalls).toBe(2)
  })

  it('never reuses another app’s verdict', async () => {
    await seedEarlierVerdict()
    db.table('ux_surfaces')[0].project_id = OTHER
    await app.call('POST', scorePath, { pid: P, runId: RUN }, { facts, shots: [], shot_hash: SHOT })
    expect(state.modelCalls).toBe(1)
  })
})

// ADR 0067 amendment 2026-12-22: the look question, through the real handlers.
describe('a public page is asked whether it looks plain', () => {
  const look = { page: 'public', plain: 'yes', signs: [{ sign: 'no_picture', where: 'beside the title' }, { sign: 'empty_areas', where: 'the right half' }], change: 'Show the app beside the title.' }
  const pricing = { ...facts, key: '/pricing', path: '/pricing', label: 'Pricing' }
  const score = (run: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    Object.assign(db.table('ux_runs').find((r) => r.id === 'run-new')!, run)
    state.look = look
    return app.call('POST', scorePath, { pid: P, runId: RUN }, { facts: pricing, shots: [], shot_hash: SHOT, ...extra })
  }
  const stored = () => db.table('ux_surfaces').find((r) => r.run_id === 'run-new')!.scorecard as { look?: { plain: boolean }; overall: number }

  it('asks on a web run with no account, and stores the answer beside the same score', async () => {
    expect((await score({ platform: 'web', has_account: false })).status).toBe(200)
    expect(state.system).toContain('`look`')
    expect(stored().look).toMatchObject({ plain: true })
    expect(stored().overall).toBe(8)
    expect(db.table('reports')).toHaveLength(0)
  })

  it('does not ask a signed-in run, or one that does not say, and ignores an answer nobody asked for', async () => {
    for (const has_account of [true, null]) {
      db.table('ux_surfaces').length = 0
      await score({ platform: 'web', has_account })
      expect(state.system).not.toContain('`look`')
      expect(stored().look).toBeUndefined()
    }
  })

  it('keeps the answer when the run is closed with the score it was given, and shows it on the page row', async () => {
    const res = await score({ platform: 'web', has_account: false })
    const put = await app.call('PUT', '/v1/admin/projects/:pid/ux-scorecard/:runId', { pid: P, runId: RUN }, { status: 'done', start_url: 'https://app.example', viewport: '1440x900', scored_by: 'server', started_at: '2026-11-27T09:15:00Z', pages: [{ facts: pricing, score: (res.body.data as { score: unknown }).score, shots: [] }], causes: [] })
    expect(put.status).toBe(200)
    const read = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    const rows = (read.body.data as { rows: Array<{ key: string; overall: number; look?: unknown }> }).rows
    expect(rows.find((r) => r.key === '/pricing')).toMatchObject({ overall: 8, look: { plain: true, change: look.change } })
  })

  it('the closing sync, whose facts do not say public, leaves the answer to be reused by the next run for free', async () => {
    const first = await score({ platform: 'web', has_account: false })
    await app.call('PUT', '/v1/admin/projects/:pid/ux-scorecard/:runId', { pid: P, runId: RUN }, { status: 'done', start_url: 'https://app.example', viewport: '1440x900', scored_by: 'server', started_at: '2026-11-27T09:15:00Z', pages: [{ facts: pricing, score: (first.body.data as { score: unknown }).score, shots: [] }], causes: [] })
    const NEXT = '20261128-091500-cd4e'
    db.table('ux_runs').push({ ...db.table('ux_runs').find((r) => r.id === 'run-new')!, id: 'run-next', local_run_id: NEXT, status: 'running', has_account: false })
    const again = await app.call('POST', scorePath, { pid: P, runId: NEXT }, { facts: pricing, shots: [], shot_hash: SHOT })
    expect(again.body.data).toMatchObject({ cached: true, score: { look: { plain: true } } })
    expect(state.modelCalls).toBe(1)
  })

  it('an earlier score without the answer is scored once more; the next check reuses the answer', async () => {
    db.table('ux_surfaces').push({ run_id: 'run-old', project_id: P, surface_key: 'pricing', path: '/pricing', label: 'Pricing', score: 9, scorecard: { key: '/pricing', page: 'x', scores: Object.fromEntries(UX_DIMENSIONS.map((d) => [d, 9])), why: {}, capped: {}, overall: 9, issues: [], claims: [], promptVersion: UX_SCORECARD_PROMPT_VERSION }, capture_hash: await scoreCacheKey(pricing, SHOT), updated_at: new Date().toISOString() })
    await score({ platform: 'web', has_account: false })
    expect(state.modelCalls).toBe(1)
    const again = await score({ platform: 'web', has_account: false })
    expect(state.modelCalls).toBe(1)
    expect(again.body.data).toMatchObject({ cached: true, score: { look: { plain: true } } })
  })
})

// ADR 0112: a fix's branch capture keeps the judge's second look beside the first, and is no Screens check.
describe('a fix branch capture on the scorecard routes', () => {
  const branch = { kind: 'branch_capture', fix_attempt_id: 'fix-1', head_sha: 'a'.repeat(40) }
  function asBranch() {
    const run = db.table('ux_runs').find((r) => r.id === 'run-new')!
    run.current_progress = branch
    db.table('ux_surfaces').push({ id: 's-first', run_id: 'run-new', project_id: P, surface_key: 'settings', kind: 'page', path: '/settings', label: 'Settings', score: 6, score_confirm: null, cost_usd: 0.02, judge_cached: false, capture_hash: 'h', updated_at: new Date().toISOString() })
  }

  it('a second look never uses the cache and fills score_confirm, keeping the first score', async () => {
    asBranch()
    const res = await app.call('POST', scorePath, { pid: P, runId: RUN }, { facts, shots: [], shot_hash: SHOT, confirm: true })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ confirm: true })
    expect(state.modelCalls).toBe(1)
    expect(db.table('ux_surfaces').find((r) => r.id === 's-first')).toMatchObject({ score: 6, score_confirm: 8, cost_usd: 0.0325 })
    // Both looks are in what the run cost.
    expect(db.table('ux_runs').find((r) => r.id === 'run-new')).toMatchObject({ cost_usd: 0.0325, cost: { judged: 1, cached: 0, unpriced: 0 } })
  })

  it('refuses a second look on a plain Screens check, and before the page has a first score', async () => {
    expect((await app.call('POST', scorePath, { pid: P, runId: RUN }, { facts, shots: [], confirm: true })).status).toBe(400)
    db.table('ux_runs').find((r) => r.id === 'run-new')!.current_progress = branch
    expect((await app.call('POST', scorePath, { pid: P, runId: RUN }, { facts, shots: [], confirm: true })).status).toBe(404)
  })

  it('groups and files nothing for a branch capture', async () => {
    asBranch()
    const g = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/group', { pid: P, runId: RUN }, {})
    expect(g.status).toBe(200)
    expect(g.body.data).toMatchObject({ causes: [], skipped: expect.stringContaining('files no report') })
    const f = await app.call('POST', '/v1/admin/projects/:pid/ux-scorecard/:runId/file', { pid: P, runId: RUN }, {})
    expect(f.status).toBe(200)
    expect(f.body.data).toMatchObject({ filed: [], skipped: expect.stringContaining('files no report') })
    expect(state.modelCalls).toBe(0)
    expect(db.table('reports')).toHaveLength(0)
  })

  it('is never the Screens headline nor in its list of checks', async () => {
    asBranch()
    const run = db.table('ux_runs').find((r) => r.id === 'run-new')!
    run.status = 'done'
    state.authMethod = 'jwt'
    state.role = 'owner'
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P })
    expect(res.status).toBe(200)
    const ids = JSON.stringify(res.body.data)
    expect(ids).not.toContain(RUN)
  })
})

describe('timeline routes', () => {
  it('reads for members only', async () => {
    state.members = new Set([OTHER])
    const res = await app.call('GET', '/v1/admin/projects/:pid/timeline', { pid: P })
    expect(res.status).toBe(403)
  })

  it('falls back to UX runs when the app has no releases', async () => {
    db.table('ux_runs')[1].cost_usd = 0.3
    const res = await app.call('GET', '/v1/admin/projects/:pid/timeline', { pid: P }, undefined, { compact: '1' })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ rail: 'runs', settings: { keep_releases: 24 } })
    const points = res.body.data!.points as Array<{ id: string; runs: string[]; cost_usd: number | null }>
    expect(points.map((p) => p.id)).toEqual(['run:run-old'])
    expect(points[0]).toMatchObject({ runs: ['20261120-091500-zz11'], cost_usd: 0.3 })
  })

  // r8 follow-up: the stop's "N with a fix" and the month tile read the same report_repair rows, with titles.
  it('counts the bugs with a fix on each stop from the repairs, never a dismissal, and names them', async () => {
    // Dates relative to now, so the 30-day month never drifts: the done run 5 days ago, one fix the day
    // before it (on its stop), one after it (Unreleased-like: after the last stop, so on no run stop).
    const runOld = db.table('ux_runs')[1]
    const savedStart = runOld.started_at
    runOld.started_at = new Date(Date.now() - 5 * 864e5).toISOString()
    const recent = new Date(Date.now() - 2 * 864e5).toISOString()
    const before = new Date(Date.now() - 6 * 864e5).toISOString()
    db.table('report_repair').push(
      { report_id: 'rep-1', project_id: P, path: 'agent_fix', repaired_at: before },
      { report_id: 'rep-2', project_id: P, path: 'owner_fix', repaired_at: recent },
      { report_id: 'rep-3', project_id: P, path: 'none', repaired_at: before },
    )
    db.table('reports').push({ id: 'rep-1', project_id: P, summary: 'Save does nothing' }, { id: 'rep-2', project_id: P, summary: 'Typo' })
    const res = await app.call('GET', '/v1/admin/projects/:pid/timeline', { pid: P }, undefined, { compact: '1' })
    expect(res.status).toBe(200)
    const data = res.body.data as { points: Array<{ id: string; reports_closed: number | null; reports: Array<{ id: string; title: string }> }>; month: { reports_closed: number | null; top_reports: Array<{ id: string; title: string }> } }
    expect(data.points[0]).toMatchObject({ id: 'run:run-old', reports_closed: 1, reports: [{ id: 'rep-1', title: 'Save does nothing' }] })
    // Both fixes are inside 30 days (newest first); the dismissal is in neither.
    expect(data.month.reports_closed).toBe(2)
    expect(data.month.top_reports).toEqual([{ id: 'rep-2', title: 'Typo' }, { id: 'rep-1', title: 'Save does nothing' }])
    db.table('report_repair').length = 0
    db.table('reports').length = 0
    runOld.started_at = savedStart
  })

  // Re-check 2026-12-01 night (#17): glot.it's May releases each listed one deleted demo report.
  it('a release whose listed reports no longer exist is an old placeholder, and the rail shows the runs', async () => {
    db.table('releases').push({ id: 'rel-demo', project_id: P, version: '1.0.1', title: null, status: 'published', published_at: '2026-05-19T08:28:39Z', created_at: '2026-05-19T04:06:36Z', fixed_report_ids: ['00000000-0000-4000-8000-00000000dead'] })
    const res = await app.call('GET', '/v1/admin/projects/:pid/timeline', { pid: P }, undefined, { compact: '1' })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ rail: 'runs' })
    db.table('releases').length = 0
  })

  it('refuses a viewer’s pin and a malformed version', async () => {
    state.role = 'viewer'
    expect((await app.call('POST', '/v1/admin/projects/:pid/timeline/baselines', { pid: P }, { version: '1.0.0' })).status).toBe(403)
    state.role = 'member'
    const bad = await app.call('POST', '/v1/admin/projects/:pid/timeline/baselines', { pid: P }, { version: '../etc' })
    expect(bad.status).toBe(400)
  })

  it('answers start_ux_run with the console link and commands, and starts nothing', async () => {
    const before = JSON.stringify(db.table('ux_runs'))
    const res = await app.call('GET', '/v1/admin/projects/:pid/timeline/run-plan', { pid: P }, undefined, { kind: 'loop' })
    expect(res.body.data).toMatchObject({ started: false, kind: 'loop', console_path: '/ux-runs' })
    expect(JSON.stringify(db.table('ux_runs'))).toBe(before)
  })
})

describe('timeline settings and the opt-in pin on publish (ADR 0072)', () => {
  it('saves auto-pin (off by default) and reads it back', async () => {
    db.table('project_settings').push({ project_id: P, ux_baseline_keep_releases: 24 })
    let res = await app.call('GET', '/v1/admin/projects/:pid/timeline', { pid: P }, undefined, { compact: '1' })
    expect(res.body.data).toMatchObject({ settings: { keep_releases: 24, auto_pin: false } })
    res = await app.call('PATCH', '/v1/admin/projects/:pid/timeline/settings', { pid: P }, { auto_pin: true })
    expect(res.status).toBe(200)
    expect(db.table('project_settings')[0]).toMatchObject({ ux_baseline_auto_pin: true, ux_baseline_keep_releases: 24 })
    res = await app.call('GET', '/v1/admin/projects/:pid/timeline', { pid: P }, undefined, { compact: '1' })
    expect(res.body.data).toMatchObject({ settings: { auto_pin: true } })
  })

  it('refuses a viewer’s settings change and an empty one', async () => {
    state.role = 'viewer'
    expect((await app.call('PATCH', '/v1/admin/projects/:pid/timeline/settings', { pid: P }, { auto_pin: true })).status).toBe(403)
    state.role = 'member'
    expect((await app.call('PATCH', '/v1/admin/projects/:pid/timeline/settings', { pid: P }, {})).status).toBe(400)
  })

  it('pins nothing on publish unless the app opted in, and never throws', async () => {
    const { autoPinOnPublish } = await import('../../supabase/functions/_shared/ux-baseline-pin.ts')
    const pin = vi.fn(async () => ({ ok: true as const, pinned: 3, failed: 0, screens: 2 }))
    const release = { id: 'rel-1', project_id: P, version: '1.4.0' }
    expect(await autoPinOnPublish(db as never, release, pin)).toEqual({ pinned: 0, skipped: 'off' })
    expect(pin).not.toHaveBeenCalled()
    db.table('project_settings').push({ project_id: P, ux_baseline_auto_pin: true })
    expect(await autoPinOnPublish(db as never, release, pin)).toEqual({ pinned: 3 })
    expect(pin).toHaveBeenCalledWith(db, { projectId: P, version: '1.4.0', releaseId: 'rel-1', userId: null })
    const failing = vi.fn(async () => {
      throw new Error('storage down')
    })
    expect(await autoPinOnPublish(db as never, release, failing)).toEqual({ pinned: 0, skipped: 'error' })
  })

  it('copies each screen’s newest capture under baselines/ and records the release', async () => {
    const { pinBaselines } = await import('../../supabase/functions/_shared/ux-baseline-pin.ts')
    const copies: Array<[string, string]> = []
    ;(db as unknown as { storage: unknown }).storage = {
      from: () => ({
        copy: async (from: string, to: string) => (copies.push([from, to]), { error: null }),
        remove: async () => ({ error: null }),
      }),
    }
    db.table('ux_surfaces').push({
      run_id: 'run-old',
      project_id: P,
      surface_key: 'settings',
      kind: 'page',
      path: '/settings',
      label: 'Settings',
      status: 'baseline',
      score: 8,
      thumbs: { scorecard: ['settings/early.png', 'settings/settled.png'] },
      facts: { viewport: { width: 1440 } },
      cost_usd: 0.01,
    })
    const out = await pinBaselines(db as never, { projectId: P, version: '1.4.0', releaseId: 'rel-1', userId: null })
    expect(out).toEqual({ ok: true, pinned: 1, failed: 0, screens: 1 })
    expect(copies[0][0]).toBe(`${P}/run-old/scorecard/settings/settled.png`)
    expect(copies[0][1]).toMatch(new RegExp(`^${P}/baselines/settings/desktop/1\.4\.0-`))
    expect(db.table('ux_baselines')[0]).toMatchObject({ project_id: P, surface_key: 'settings', viewport: 'desktop', version: '1.4.0', release_id: 'rel-1', score: 8, created_by: null })
  })
})

describe('your verdict on a finding (R5, R6)', () => {
  const marks = '/v1/admin/projects/:pid/ux-scorecard-marks'
  const body = { patternKey: 'ux:hierarchy:shared-feedback-widget', dimension: 'hierarchy', title: 'Feedback panel covers reading content', verdict: 'not_a_problem', reason: 'capture_fault', note: 'Our own sheet', run: RUN }

  it('saves a verdict for a member, refuses a viewer and a "not a problem" with no reason, and takes it back', async () => {
    db.table('ux_cause_marks')
    state.role = 'viewer'
    expect((await app.call('PUT', marks, { pid: P }, body)).status).toBe(403)
    state.role = 'member'
    expect((await app.call('PUT', marks, { pid: P }, { ...body, reason: undefined })).status).toBe(400)
    const res = await app.call('PUT', marks, { pid: P }, body)
    expect(res.status).toBe(200)
    expect(db.table('ux_cause_marks')).toEqual([expect.objectContaining({ project_id: P, pattern_key: body.patternKey, verdict: 'not_a_problem', reason: 'capture_fault', note: 'Our own sheet', local_run_id: RUN, marked_by: 'u1' })])
    // The latest verdict wins: one row per cause.
    await app.call('PUT', marks, { pid: P }, { ...body, verdict: 'confirmed', reason: undefined, note: undefined })
    expect(db.table('ux_cause_marks')).toHaveLength(1)
    expect(db.table('ux_cause_marks')[0]).toMatchObject({ verdict: 'confirmed', reason: null })
    expect((await app.call('DELETE', marks, { pid: P }, { patternKey: body.patternKey })).status).toBe(200)
    expect(db.table('ux_cause_marks')).toHaveLength(0)
  })

  it('a cause marked not a problem on an earlier check stays marked, greyed and not counted; accuracy counts every mark', async () => {
    const scores = Object.fromEntries(UX_DIMENSIONS.map((d) => [d, 6]))
    const issue = (title: string, cause: string) => ({ dimension: 'hierarchy', severity: 'high', title, problem: 'p', evidence: 'e', fix: 'f', cause, confidence: 0.9, evidenceSeen: true })
    const sheet = { patternKey: 'ux:hierarchy:shared-feedback-widget-reading', dimension: 'hierarchy', severity: 'high', kind: 'page', title: 'Panel covers the chapter', problem: 'p', fix: 'f', pages: [{ key: '/a', label: 'A', issueTitle: 'Panel covers the chapter', evidence: 'e' }], confidence: 0.9, evidenceSeen: true }
    const real = { ...sheet, patternKey: 'ux:hierarchy:chapter-opening-layout', title: 'Openings delay the text', pages: [{ key: '/a', label: 'A', issueTitle: 'Openings delay the text', evidence: 'e' }] }
    Object.assign(db.table('ux_runs')[0], { status: 'done', findings: [sheet, real] })
    db.table('ux_surfaces').push({
      run_id: 'run-new',
      project_id: P,
      surface_key: 'a',
      kind: 'page',
      path: '/a',
      label: 'A',
      status: 'baseline',
      score: 6,
      facts: { ...facts, key: '/a', path: '/a', label: 'A' },
      scorecard: { key: '/a', page: 'A', scores, why: {}, capped: {}, overall: 6, issues: [issue('Panel covers the chapter', 'Chapter panel'), issue('Openings delay the text', 'Chapter opening layout')], claims: [], promptVersion: UX_SCORECARD_PROMPT_VERSION },
    })
    // Marked on an earlier check, under the key that check gave the cause.
    db.table('ux_cause_marks').push(
      { project_id: P, pattern_key: 'ux:hierarchy:shared-feedback-widget', dimension: 'hierarchy', title: 't', verdict: 'not_a_problem', reason: 'capture_fault', note: null, report_id: null, marked_at: '2026-12-01T14:30:00Z' },
      { project_id: P, pattern_key: 'ux:copy:other', dimension: 'copy', title: 't', verdict: 'confirmed', reason: null, note: null, report_id: null, marked_at: '2026-12-01T14:31:00Z' },
    )
    const res = await app.call('GET', '/v1/admin/projects/:pid/ux-scorecard', { pid: P }, undefined, { run: RUN })
    expect(res.status).toBe(200)
    const data = res.body.data as { causes: Array<{ patternKey: string; mark: { verdict: string; reason: string | null } | null }>; summary: { serious: number }; rows: Array<{ serious: number; issues: Array<{ title: string; dismissed?: boolean }> }>; accuracy: unknown }
    expect(data.causes.find((c) => c.patternKey === sheet.patternKey)?.mark).toMatchObject({ verdict: 'not_a_problem', reason: 'capture_fault' })
    expect(data.causes.find((c) => c.patternKey === real.patternKey)?.mark).toBeNull()
    // Only the real cause is counted, as a serious problem; its screen counts one.
    expect(data.summary.serious).toBe(1)
    expect(data.rows[0]!.serious).toBe(1)
    expect(data.rows[0]!.issues.find((i) => i.title === 'Panel covers the chapter')?.dismissed).toBe(true)
    expect(data.accuracy).toEqual({ confirmed: 1, notAProblem: 1 })
  })
})

describe('"Make it a bug" (R5)', () => {
  const filePath = '/v1/admin/projects/:pid/ux-scorecard/:runId/file'
  // Low confidence, evidence not seen, one page: the automatic filing skips it.
  const weak = { patternKey: 'ux:copy:faint-label', dimension: 'copy', severity: 'low', kind: 'page', title: 'Faint label', problem: 'p', fix: 'Darken the label', pages: [{ key: '/settings', label: 'Settings', issueTitle: 'Faint label', evidence: 'e' }], confidence: 0.4, evidenceSeen: false }

  it('files the one cause a person chose, and keeps the bug verdict on it', async () => {
    state.authMethod = 'jwt'
    const res = await app.call('POST', filePath, { pid: P, runId: RUN }, { causes: [weak], cap: 1, chosen: true })
    expect(res.status).toBe(200)
    const filed = (res.body.data as { filed: Array<{ reportId: string; patternKey: string }> }).filed
    expect(filed.map((f) => f.patternKey)).toEqual(['ux:copy:faint-label'])
    expect(db.table('reports').some((r) => r.pattern_key === 'ux:copy:faint-label')).toBe(true)
    expect(db.table('ux_cause_marks')).toEqual([expect.objectContaining({ project_id: P, pattern_key: 'ux:copy:faint-label', verdict: 'bug', report_id: filed[0]!.reportId, reason: null })])
  })

  it('an API key cannot use it to skip the confidence rule', async () => {
    state.authMethod = 'apiKey'
    const res = await app.call('POST', filePath, { pid: P, runId: RUN }, { causes: [weak], cap: 1, chosen: true })
    expect((res.body.data as { filed: unknown[] }).filed).toEqual([])
    expect(db.table('ux_cause_marks')).toHaveLength(0)
  })
})
