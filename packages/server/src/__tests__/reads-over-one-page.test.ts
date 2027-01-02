// The database gives at most 1,000 rows in one answer and says nothing about the rest. What is added up,
// counted, limited or decided from a read has to see every row: each case here has more than 1,000, and
// what matters lies past the first page.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({ db: null as unknown }))
const noop = vi.hoisted(() => { const n: Record<string, unknown> = { info() {}, warn() {}, error() {}, debug() {} }; n.child = () => n; return n })
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: noop }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => { c.set('userId', 'u1'); c.set('authMethod', 'jwt'); await next() }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/api/shared.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  callerProjectIds: async () => ['p1'],
  scopedOwnedProjectIds: async () => ['p1'],
  callerReachableProjectIds: async () => ['p1'],
}))

const FUNCTIONS = join(__dirname, '../../supabase/functions')
const N = 1205
const NOW = new Date()
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString()
const many = (make: (i: number) => Record<string, unknown>, n = N) => Array.from({ length: n }, (_, i) => ({ id: `r${String(i).padStart(5, '0')}`, project_id: 'p1', ...make(i) }))
const db = (tables: Record<string, Array<Record<string, unknown>>>): FakeDb => makeFakeDb(tables as never, { maxRows: 1000 })
const load = <T>(path: string) => import(/* @vite-ignore */ `../../supabase/functions/${path}`) as Promise<T>

beforeAll(() => { ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined }, serve: () => undefined } })

describe('money', () => {
  it('a spend limit sees every call of the 30 days', async () => {
    const { checkAutofixBudget } = await load<typeof import('../../supabase/functions/_shared/autofix-budget.ts')>('_shared/autofix-budget.ts')
    const spend = db({ llm_invocations: many(() => ({ function_name: 'fix-worker', cost_usd: 0.01, created_at: ago(1) })), fix_dispatch_jobs: [], fix_review_followups: [], reports: [] })
    const res = await checkAutofixBudget(spend as never, 'p1', { autofix_max_spend_usd: 12, autofix_max_dispatches_per_day: null, autofix_approval_cost_threshold_usd: null } as never, { trigger: 'automatic' as never })
    expect(res.spendUsd30d).toBeCloseTo(12.05)
    expect(res.capExceeded).toBe(true)
  })

  it('the AI cost of an app is the whole sum when the database function is missing', async () => {
    const { llmCostSince } = await load<typeof import('../../supabase/functions/_shared/billing-usage-counts.ts')>('_shared/billing-usage-counts.ts')
    const rows = db({ llm_invocations: many(() => ({ cost_usd: 1, created_at: ago(1) })) })
    const noRpc = { from: (t: string) => rows.from(t), rpc: async () => ({ data: null, error: { message: 'missing' } }) }
    expect(await llmCostSince(noRpc as never, 'p1', ago(30))).toBe(N)
  })

  it('the measured cost per run counts every run', async () => {
    const { loadMeasuredCosts } = await load<typeof import('../../supabase/functions/_shared/model-router-db.ts')>('_shared/model-router-db.ts')
    const role = (await load<{ FIX_ROLES: readonly string[] }>('_shared/model-router.ts')).FIX_ROLES[0]
    const res = await loadMeasuredCosts(db({ model_router_decisions: many(() => ({ role, model_id: 'm', pool: 'first', measured_pct: 1, cost_usd_prior: 1, measure_note: null, run_finished_at: ago(1), created_at: ago(1) })) }) as never, NOW)
    expect(res.measured).toMatchObject([{ runs: N }])
  })
})

describe('what is decided, retried or warned about', () => {
  it('a failed test past the first page still sends the fix back', async () => {
    const { ciJobsForHeads } = await load<typeof import('../../supabase/functions/_shared/review-followup-db.ts')>('_shared/review-followup-db.ts')
    const jobs = (await ciJobsForHeads(db({ ci_jobs: many((i) => ({ head_sha: 'h1', job_id: i, conclusion: i === N - 1 ? 'failure' : 'success' })) }) as never, ['p1'], ['h1'])).get('h1')!
    expect(jobs).toHaveLength(N)
    expect(jobs.some((j) => j.conclusion === 'failure')).toBe(true)
  })

  it('the share of fixes that broke something counts them all', async () => {
    const { changeFailureFor } = await load<typeof import('../../supabase/functions/_shared/change-failure.ts')>('_shared/change-failure.ts')
    const attempts = many(() => ({ agent: 'mcp', llm_model: 'm', shipped_at: ago(20), merged_at: ago(20), shipped_as_is: null, report_id: null }))
    const res = await changeFailureFor(db({ fix_attempts: attempts, reports: [], fix_regressions: many((i) => ({ fix_attempt_id: attempts[i]!.id, created_at: ago(19) })) }) as never, 'p1', NOW)
    expect(res!.rows).toMatchObject([{ shipped: N, failed: N }])
  })

  it('how risky a kind of change is counts every merged fix', async () => {
    const { reviewTierValue } = await load<typeof import('../../supabase/functions/_shared/model-router-harm.ts')>('_shared/model-router-harm.ts')
    const fixes = many(() => ({ agent: 'mcp', report_id: null, merged_at: ago(40), files_changed: ['README.md'] }))
    const tiers = await Promise.all(([1, 2, 3] as const).map((t) => reviewTierValue(db({ fix_attempts: fixes, fix_regressions: [], reports: [] }) as never, t, NOW)))
    expect(Math.max(...tiers.map((t) => t.n))).toBe(N)
  })

  it('fixed bugs with a test that guards them', async () => {
    const { guardSummary } = await load<typeof import('../../supabase/functions/_shared/bug-guards-db.ts')>('_shared/bug-guards-db.ts')
    const res = await guardSummary(db({
      fix_attempts: many((i) => ({ report_id: `b${i}`, agent: 'mcp', shipped_at: ago(2) })),
      bug_guards: many((i) => ({ report_id: `b${i}`, repo: 'a/b', test_path: 't', state: i === N - 1 ? 'retired' : 'guarded', reason_checked: true, source: 's', proof_head_sha: 'x', created_at: ago(1) })),
    }) as never, 'p1', 90, NOW)
    expect(Object.values(res.coverage)).toContain(N)
    expect(res.removed).toHaveLength(1)
  })
})

describe('numbers on a page or in a letter', () => {
  it('the weekly letter', async () => {
    const { computeWeeklyStats } = await load<typeof import('../../supabase/functions/_shared/intelligence.ts')>('_shared/intelligence.ts')
    const rows = db({ reports: many(() => ({ category: 'bug', severity: 'high', component: 'x', status: 'new', created_at: ago(1), source: 'widget' })), fix_attempts: [] })
    const res = await computeWeeklyStats(Object.assign(rows, { rpc: async () => ({ data: [], error: null }) }) as never, 'p1', new Date(ago(3)))
    expect(res.reports.total).toBe(N)
  })

  it('the trend of a promise ends today, not where the first page ends', async () => {
    const { readPromiseTrends } = await load<typeof import('../../supabase/functions/_shared/promise-series.ts')>('_shared/promise-series.ts')
    const { PROMISE_SERIES_PREFIX } = await load<typeof import('../../supabase/functions/_shared/promise-series.ts')>('_shared/promise-series.ts')
    const res = await readPromiseTrends(db({ metric_series: many((i) => ({ metric_name: `${PROMISE_SERIES_PREFIX}m${i % 41}`, ts: ago(29 - Math.floor(i / 42)), value: 1 })) }), 'p1', NOW)
    expect(Object.values(res).flat()).toHaveLength(N)
  })

  it('which pages people open', async () => {
    const { pageVisits } = await load<typeof import('../../supabase/functions/_shared/screens-capture-plan.ts')>('_shared/screens-capture-plan.ts')
    const res = await pageVisits(db({ session_page_views: many(() => ({ route: '/home', ts: ago(1) })) }) as never, 'p1', NOW)
    expect(res).toMatchObject([{ visits: N }])
  })

  it('the severity tiles, the review scores and the queue', async () => {
    state.db = db({
      reports: many((i) => ({ severity: i === N - 1 ? 'critical' : 'low', status: 'new', lane: 'bug', created_at: ago(1), custom_metadata: {} })),
      classification_evaluations: many(() => ({ judge_score: 0.55 })),
      processing_queue: many((i) => ({ stage: 'stage1', status: i === N - 1 ? 'failed' : 'completed' })),
    })
    const app = new Hono()
    ;(await load<typeof import('../../supabase/functions/api/routes/reports.ts')>('api/routes/reports.ts')).registerReportsRoutes(app as never)
    ;(await load<typeof import('../../supabase/functions/api/routes/judge.ts')>('api/routes/judge.ts')).registerJudgeRoutes(app as never)
    ;(await load<typeof import('../../supabase/functions/api/routes/queue.ts')>('api/routes/queue.ts')).registerQueueRoutes(app as never)
    const get = async (path: string) => ((await (await app.request(path)).json()) as { data: Record<string, any> }).data
    expect(await get('/v1/admin/reports/severity-stats?days=14')).toMatchObject({ total: N, bySeverity: { critical: 1, low: N - 1 } })
    expect(await get('/v1/admin/judge/distribution')).toMatchObject({ total: N })
    expect((await get('/v1/admin/queue/summary')).byStatus).toEqual({ completed: N - 1, failed: 1 })
  })
})

describe('no read asks for more than the database gives', () => {
  // A `.limit(5000)` reads as "all of them" and gives 1,000. Use readRows or readAllPages (_shared/paged-read.ts).
  const LATER: Record<string, string> = {
    'status-reconciler/index.ts': 'synthetic runs of a day, from 2,000 runs',
    '_shared/shipped-bugs.ts': 'paged in the change that also touches this file',
  }

  it('in every function', () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      return statSync(path).isDirectory() ? (name === 'node_modules' ? [] : files(path)) : /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : []
    })
    const over: string[] = []
    for (const file of files(FUNCTIONS)) {
      const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      for (const m of code.matchAll(/\.limit\(\s*([0-9_]+|[A-Z][A-Z0-9_]*)\s*\)/g)) {
        const value = /^[0-9]/.test(m[1]!) ? m[1]! : new RegExp(`const ${m[1]}(?:: number)? = ([0-9_]+)\\b`).exec(code)?.[1]
        const name = relative(FUNCTIONS, file).replace(/\\/g, '/')
        if (value && Number(value.replace(/_/g, '')) > 1000 && !(name in LATER)) over.push(`${name}: .limit(${m[1]})`)
      }
    }
    expect(over).toEqual([])
  })
})
