/**
 * FILE: ux-scorecard-group-budget.test.ts
 * PURPOSE: A check that took more screens than its budget covered still groups its causes
 *          (2026-12-16: the overseas-ci explore runs of 12-11/12 scored 24 of 64 screens,
 *          scoring spent the share held for grouping, /group answered 402, and every run
 *          closed with no causes, so nothing could be filed). Through the real handlers on
 *          an in-memory database whose reservation charges only what is left:
 *            - a page is scored only while the grouping's share stays held;
 *            - the grouping then runs with the model on that share;
 *            - a run whose budget is already spent still groups, by code, with no model call.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { scorecardReserveUsd, UX_GROUP_CALL_RESERVE_USD } from '../../supabase/functions/_shared/llm-reservations.ts'
import { UX_DIMENSIONS, UX_SCORECARD_PROMPT_VERSION } from '../../supabase/functions/_shared/ux-scorecard.ts'

const P = '1a000000-0000-4000-8000-000000000000'
const RUN = '20261216-024156-o6p3'

const state = vi.hoisted(() => ({
  db: null as unknown,
  modelCalls: [] as string[],
  left: 0,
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
  withAnthropicOrOpenAi: async (_db: unknown, _p: string, _a: unknown, _o: unknown, opts: { feature?: string }) => {
    state.modelCalls.push(opts?.feature ?? '?')
    const scores = Object.fromEntries(UX_DIMENSIONS.map((d) => [d, 5]))
    // The page answer; the grouping pass reads it as no extra grouping and keeps the code's.
    return { result: { text: JSON.stringify({ page: 'Page', scores, issues: [], claims: [] }), usage: { inputTokens: 1000, outputTokens: 200 } }, model: 'claude-sonnet-5', usedProvider: 'anthropic' }
  },
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) =>
    c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  jsonError: (c: { json: (b: unknown, s: number) => unknown }, code: string, message: string, status = 400) =>
    c.json({ ok: false, error: { code, message } }, status),
  callerCanAccessProject: async () => ({ allowed: true, role: 'member' }),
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
  async call(method: string, path: string, params: Record<string, string>, body?: unknown): Promise<Res> {
    const route = this.routes.find((r) => r.method === method && r.path === path)
    if (!route) throw new Error(`no route ${method} ${path}`)
    const c = {
      req: { json: async () => body, param: (k: string) => params[k], query: () => undefined },
      get: (k: string) => ({ userId: 'u1', authMethod: 'jwt' })[k as 'userId'],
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
})

const facts = (key: string, label: string) => ({
  key,
  path: key,
  label,
  title: label,
  headings: [label],
  text: `${label} page of the app, with enough words to read`,
  controls: ['Back'],
  settleMs: 900,
  axe: { critical: 0, serious: 0, rules: [] },
  overflowX: false,
  consoleErrors: 0,
  cls: 0,
  viewport: { width: 1440, height: 900 },
})

/** Hundredths of a dollar, as the reservation stores them. */
const c100 = (usd: number) => Math.round(usd * 100)

let db: FakeDb
function seed(reservedUsd: number) {
  state.left = c100(reservedUsd)
  db = makeFakeDb(
    {
      ux_runs: [{ id: 'run-x', project_id: P, local_run_id: RUN, kind: 'scorecard', status: 'running', platform: 'web', start_url: 'https://app.example/', findings: [], counts: { pages: 2, scored: 0 }, current_progress: null, started_at: '2026-12-16T02:41:56Z' }],
      ux_surfaces: [],
      reports: [],
      releases: [],
      ux_baselines: [],
      ux_iterations: [],
      project_settings: [],
      ux_cause_marks: [],
      llm_run_reservations: [{ id: 'res1', ux_run_id: 'run-x', project_id: P, status: 'held' }],
    },
    {
      // The reservation as charge_llm_run_reservation / refund_llm_run_reservation keep it: a charge
      // that does not fit in what is left is refused (false), never taken in part.
      rpc: (fn, args) => {
        const usd = c100(Number(args.p_usd))
        if (fn === 'charge_llm_run_reservation') {
          if (usd > state.left) return false
          state.left -= usd
          return true
        }
        if (fn === 'refund_llm_run_reservation') {
          state.left += usd
          return null
        }
        return null
      },
    },
  )
  state.db = db
  state.modelCalls = []
}

const score = '/v1/admin/projects/:pid/ux-scorecard/:runId/score'
const group = '/v1/admin/projects/:pid/ux-scorecard/:runId/group'
const params = { pid: P, runId: RUN }
const scorePage = (key: string, label: string) => app.call('POST', score, params, { facts: facts(key, label), shots: [] })

describe('a check that took more screens than its budget covered', () => {
  beforeEach(() => seed(scorecardReserveUsd(2)))

  it('scores the screens the budget planned, refuses the next one, and keeps the grouping share', async () => {
    expect((await scorePage('/', 'Home')).status).toBe(200)
    expect((await scorePage('/settings', 'Settings')).status).toBe(200)
    const third = await scorePage('/billing', 'Billing')
    expect(third.status).toBe(402)
    expect(third.body.error?.code).toBe('RUN_BUDGET_SPENT')
    // What is left is exactly the grouping's share: a fourth screen did not eat it either.
    expect((await scorePage('/team', 'Team')).status).toBe(402)
    expect(state.left).toBe(c100(UX_GROUP_CALL_RESERVE_USD))
  })

  it('then groups with the model on the share held for it', async () => {
    await scorePage('/', 'Home')
    await scorePage('/settings', 'Settings')
    await scorePage('/billing', 'Billing')
    state.modelCalls = []
    const res = await app.call('POST', group, params, {})
    expect(res.status).toBe(200)
    expect(state.modelCalls).toHaveLength(1)
    expect(state.left).toBe(0)
  })
})

describe('a run whose budget is already spent', () => {
  it('groups by code instead of refusing, with no model call', async () => {
    seed(scorecardReserveUsd(2))
    await scorePage('/', 'Home')
    await scorePage('/settings', 'Settings')
    // A run from before the fix: its scoring spent the grouping's share too.
    state.left = 0
    state.modelCalls = []
    const res = await app.call('POST', group, params, {})
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ grouped_by: 'code', model: null })
    expect(state.modelCalls).toHaveLength(0)
    expect(db.table('ux_runs')[0]).toMatchObject({ counts: expect.objectContaining({ causes_found: expect.any(Number) }) })
  })
})
