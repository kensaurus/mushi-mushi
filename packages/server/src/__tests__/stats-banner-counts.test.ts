/**
 * Banner stats that fed the sidebar from capped row reads (console repair
 * group H, 2026-10-04), against the real route modules with PostgREST's
 * 1,000-row cap modelled:
 *
 *   costs/stats     `.limit(10000)` returned at most 1,000 rows, so spend and
 *                   call counts stopped at the 1,000th call; older all-time
 *                   spend was a second capped read.
 *   costs/summary   `.limit(5000)` stopped at the same 1,000 rows, so the day
 *                   chart and the task and model sums were short.
 *   releases/stats  read every release row and every credit row unbounded.
 *   judge/stats     read up to 200 prompt rows to count them.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const P = '1000000c-0000-4000-8000-000000000000'
const USER = '2000000c-0000-4000-8000-000000000000'

let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, getOrgIdFromContext: () => null }
})
vi.mock('../../supabase/functions/api/middleware/auth.ts', () => ({
  requireAuth: async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    await next()
  },
}))
vi.mock('../../supabase/functions/api/middleware/project.ts', () => ({
  requireProjectAccess: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    callerProjectIds: async () => [P],
    scopedOwnedProjectIds: async () => [P],
    resolveOwnedProject: async () => ({ project: { id: P, name: 'glot.it', owner_id: USER, organization_role: 'owner' } }),
  }
})

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  // One after another: loads that overlap can hand a mock a half-loaded original (vitest), seen on a busy machine.
  const [{ registerCostsRoutes }, { registerReleasesRoutes }, { registerJudgeRoutes }] = [
    await import('../../supabase/functions/api/routes/costs.ts'),
    await import('../../supabase/functions/api/routes/releases.ts'),
    await import('../../supabase/functions/api/routes/judge.ts'),
  ]
  app = new Hono()
  registerCostsRoutes(app as never)
  registerReleasesRoutes(app as never)
  registerJudgeRoutes(app as never)
})

const HOUR = 60 * 60 * 1000
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString()

function invocation(i: number, p: Partial<Row> = {}): Row {
  return {
    id: `inv-${i}`,
    project_id: P,
    function_name: 'classify-report',
    stage: null,
    used_model: 'claude-sonnet-4-5',
    input_tokens: 100,
    output_tokens: 10,
    cost_usd: 0.01,
    created_at: iso(2 * HOUR + i * 1000),
    status: 'success',
    key_source: 'byok',
    ...p,
  }
}

async function get(path: string) {
  const res = await app.request(path)
  return { status: res.status, body: (await res.json()) as { ok: boolean; data: Record<string, any> } }
}

describe('costs/stats', () => {
  it('counts and sums every call in 30 days, past the 1,000-row page', async () => {
    db = makeFakeDb(
      {
        projects: [{ id: P, name: 'glot.it' }],
        project_settings: [{ project_id: P, byok_anthropic_key_ref: 'ref' }],
        llm_invocations: Array.from({ length: 2500 }, (_, i) => invocation(i)),
        llm_cost_usd: [],
      },
      { maxRows: 1000 },
    )
    const { body } = await get(`/v1/admin/costs/stats?project_id=${P}`)
    expect(body.data.calls30d).toBe(2500)
    expect(body.data.spend30dUsd).toBeCloseTo(25, 4)
    expect(body.data.totalSpendUsd).toBeCloseTo(25, 4)
  })

  it('adds older spend from the SQL sum plus the rows with no persisted cost', async () => {
    db = makeFakeDb(
      {
        projects: [{ id: P, name: 'glot.it' }],
        project_settings: [{ project_id: P, byok_anthropic_key_ref: 'ref' }],
        llm_invocations: [
          invocation(1),
          invocation(2, { created_at: iso(40 * 24 * HOUR), cost_usd: 1 }),
          invocation(3, { created_at: iso(40 * 24 * HOUR), cost_usd: null, used_model: 'unknown-model', input_tokens: 0, output_tokens: 0 }),
        ],
        llm_cost_usd: [],
      },
      {
        maxRows: 1000,
        rpc: (fn) => (fn === 'llm_spend_before' ? { persisted_usd: 1, ledger_usd: 0.5, unpriced_rows: 1 } : null),
      },
    )
    const { body } = await get(`/v1/admin/costs/stats?project_id=${P}`)
    // 0.01 in the window + 1 persisted + 0.5 ledger; the older unpriced row is counted, not priced.
    expect(body.data.totalSpendUsd).toBeCloseTo(1.51, 4)
    expect(body.data.unpricedCallsOlder).toBe(1)
    expect(db.rpcCalls.map((c) => c.fn)).toContain('llm_spend_before')
  })

  it('keeps unpriced calls out of the dollar totals and lists them by model', async () => {
    db = makeFakeDb(
      {
        projects: [{ id: P, name: 'glot.it' }],
        project_settings: [{ project_id: P, byok_anthropic_key_ref: 'ref' }],
        llm_invocations: [
          invocation(1),
          invocation(2, { cost_usd: null, used_model: 'claude-made-up-9', input_tokens: 500, output_tokens: 50, unpriced_reason: 'anthropic:claude-made-up-9: no price in force' }),
          invocation(3, { cost_usd: null, used_model: 'claude-made-up-9', input_tokens: 100, output_tokens: 5, unpriced_reason: 'anthropic:claude-made-up-9: no price in force' }),
        ],
        llm_cost_usd: [],
      },
      { maxRows: 1000 },
    )
    const { body } = await get(`/v1/admin/costs/stats?project_id=${P}`)
    expect(body.data.spend30dUsd).toBeCloseTo(0.01, 6)
    expect(body.data.calls30d).toBe(3)
    expect(body.data.unpricedCalls30d).toBe(2)
    expect(body.data.unpriced).toEqual([
      expect.objectContaining({ provider: 'anthropic', model: 'claude-made-up-9', calls: 2, inputTokens: 600, outputTokens: 55, reason: 'anthropic:claude-made-up-9: no price in force' }),
    ])
  })

  it('counts a call logged between two pages once, and reads the later pages side by side', async () => {
    const calls = Array.from({ length: 4500 }, (_, i) => invocation(i, { id: `inv-${String(i).padStart(5, '0')}`, created_at: iso(2 * HOUR) }))
    db = makeFakeDb(
      { projects: [{ id: P, name: 'glot.it' }], project_settings: [{ project_id: P }], llm_invocations: calls, llm_cost_usd: [] },
      { maxRows: 1000 },
    )
    const from = db.from.bind(db)
    let pages = 0
    let open = 0
    let most = 0
    ;(db as unknown as { from: unknown }).from = (table: string) => {
      const q = from(table) as unknown as { range: (a: number, b: number) => PromiseLike<unknown> }
      if (table !== 'llm_invocations') return q
      const range = q.range.bind(q)
      q.range = async (a, b) => {
        most = Math.max(most, ++open)
        const page = await range(a, b)
        // A new call lands right after the first page was read.
        if (++pages === 1) db.tables.llm_invocations!.push(invocation(0, { id: 'new', cost_usd: 5, created_at: iso(0) }))
        await new Promise((r) => setTimeout(r, 0))
        open--
        return page
      }
      return q
    }
    const { body } = await get(`/v1/admin/costs/stats?project_id=${P}`)
    expect(body.data.calls30d).toBe(4501)
    expect(body.data.spend30dUsd).toBeCloseTo(50, 4)
    expect(most).toBeGreaterThan(1)
  })

  it('answers a failed read with an error instead of $0', async () => {
    db = makeFakeDb(
      { projects: [{ id: P, name: 'glot.it' }], llm_invocations: [invocation(1)] },
      { failRead: (t) => (t === 'llm_invocations' ? 'boom' : null) },
    )
    const { status, body } = await get(`/v1/admin/costs/stats?project_id=${P}`)
    expect(status).toBe(500)
    expect(body.ok).toBe(false)
  })
})

describe('costs/summary', () => {
  it('sums every call by day, task and model, and agrees with costs/stats', async () => {
    db = makeFakeDb(
      {
        projects: [{ id: P, name: 'glot.it' }],
        project_settings: [{ project_id: P, byok_anthropic_key_ref: 'ref' }],
        llm_invocations: [
          ...Array.from({ length: 1500 }, (_, i) => invocation(i)),
          ...Array.from({ length: 800 }, (_, i) => invocation(1500 + i, { function_name: 'fix-worker', used_model: 'gpt-made-up-1', cost_usd: 0.02 })),
          ...Array.from({ length: 5 }, (_, i) => invocation(2300 + i, { cost_usd: null })),
        ],
        llm_cost_usd: Array.from({ length: 1200 }, (_, i) => ({
          id: `old-${i}`, project_id: P, operation: 'embed', model: 'old-model', cost_usd: 0.001, occurred_at: iso(3 * HOUR + i * 1000),
        })),
      },
      { maxRows: 1000 },
    )
    const summary = (await get(`/v1/admin/costs/summary?project_id=${P}`)).body.data as unknown as Array<{
      operation: string; model: string; total_cost_usd: number; calls: number; unpriced_calls: number
    }>
    const of = (operation: string, field: 'calls' | 'total_cost_usd' | 'unpriced_calls') =>
      summary.filter((r) => r.operation === operation).reduce((sum, r) => sum + r[field], 0)
    expect(of('classify-report', 'calls')).toBe(1505)
    expect(of('classify-report', 'unpriced_calls')).toBe(5)
    expect(of('classify-report', 'total_cost_usd')).toBeCloseTo(15, 6)
    expect(of('fix-worker', 'total_cost_usd')).toBeCloseTo(16, 6)
    expect(of('embed', 'calls')).toBe(1200)

    const stats = (await get(`/v1/admin/costs/stats?project_id=${P}`)).body.data
    expect(summary.reduce((sum, r) => sum + r.calls, 0)).toBe(stats.totalCalls)
    expect(summary.reduce((sum, r) => sum + r.total_cost_usd, 0)).toBeCloseTo(stats.totalSpendUsd, 4)
  })

  it('answers a failed read with an error, never with a part of the sum', async () => {
    db = makeFakeDb(
      { projects: [{ id: P, name: 'glot.it' }], llm_invocations: [invocation(1)], llm_cost_usd: [] },
      { failRead: (t) => (t === 'llm_cost_usd' ? 'boom' : null) },
    )
    const { status, body } = await get(`/v1/admin/costs/summary?project_id=${P}`)
    expect(status).toBe(500)
    expect(body.ok).toBe(false)
  })
})

describe('releases/stats', () => {
  it('counts releases and credits exactly, past the 1,000-row cap, before release_stats_totals exists', async () => {
    const releases = Array.from({ length: 1200 }, (_, i) => ({
      id: `rel-${i}`,
      project_id: P,
      status: i < 2 ? 'draft' : 'published',
      fixed_report_ids: ['a'],
      credited_reporter_ids: i < 2 ? ['x', 'y'] : [],
      published_at: i < 2 ? null : iso(i * 1000),
      created_at: iso(i * 1000),
    }))
    const credits = Array.from({ length: 1100 }, (_, i) => ({
      id: `cr-${i}`,
      release_id: `rel-${i}`,
      notified_at: i % 2 === 0 ? iso(1000) : null,
    }))
    db = makeFakeDb(
      { releases, release_credits: credits, reports: [], support_tickets: [] },
      { maxRows: 1000 },
    )
    // Migration 20261010180000 not applied yet: PostgREST answers PGRST202.
    ;(db as unknown as { rpc: unknown }).rpc = async () => ({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function public.release_stats_totals' },
    })
    const { body } = await get('/v1/admin/releases/stats')
    expect(body.data.totalReleases).toBe(1200)
    expect(body.data.draftCount).toBe(2)
    expect(body.data.publishedCount).toBe(1198)
    expect(body.data.totalFixesLinked).toBe(1200)
    expect(body.data.totalCredits).toBe(1100)
    expect(body.data.creditsNotified).toBe(550)
    expect(body.data.creditsPending).toBe(550)
    expect(body.data.topPriority).toBe('drafts_pending')
    expect(body.data.topPriorityLabel).toContain('4 contributors credited · 2 fixes linked')
  })
})

describe('releases/stats with release_stats_totals', () => {
  it('takes the array totals and credit counts from the SQL function, without paging releases', async () => {
    const releases = [
      { id: 'rel-0', project_id: P, status: 'draft', fixed_report_ids: ['a'], credited_reporter_ids: ['x'], published_at: null, created_at: iso(0) },
    ]
    db = makeFakeDb(
      { releases, release_credits: [], reports: [], support_tickets: [] },
      {
        rpc: (fn) =>
          fn === 'release_stats_totals'
            ? { total_fixes_linked: 7, total_contributors: 5, draft_fixes: 3, draft_contributors: 2, total_credits: 4, credits_notified: 1 }
            : null,
      },
    )
    const { body } = await get('/v1/admin/releases/stats')
    expect(db.rpcCalls.map((c) => c.fn)).toContain('release_stats_totals')
    expect(body.data.totalFixesLinked).toBe(7)
    expect(body.data.totalCredits).toBe(4)
    expect(body.data.creditsNotified).toBe(1)
    expect(body.data.creditsPending).toBe(3)
  })

  it('answers a failed SQL read with an error instead of zeros', async () => {
    db = makeFakeDb({ releases: [], release_credits: [], reports: [], support_tickets: [] })
    ;(db as unknown as { rpc: unknown }).rpc = async () => ({ data: null, error: { code: '57014', message: 'statement timeout' } })
    const { status } = await get('/v1/admin/releases/stats')
    expect(status).toBe(500)
  })
})

describe('judge/stats', () => {
  it('counts prompt versions without reading them', async () => {
    db = makeFakeDb(
      {
        classification_evaluations: [],
        reports: [],
        prompt_versions: Array.from({ length: 250 }, (_, i) => ({ id: `pv-${i}`, project_id: P, is_active: i < 3 })),
      },
      { maxRows: 1000, rpc: () => [] },
    )
    const { body } = await get('/v1/admin/judge/stats')
    expect(body.data.promptVersionCount).toBe(250)
    expect(body.data.activePromptCount).toBe(3)
  })
})
