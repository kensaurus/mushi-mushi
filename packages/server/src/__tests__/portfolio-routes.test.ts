/**
 * `api/routes/portfolio.ts` — the portfolio rollup (Plan 019 Phase P1),
 * driven on a fake Hono app with a fake DB and injected GitHub deps.
 *
 * Covers the P1 acceptance (a 7-project organization → 7 cards, the demo
 * project's SDK skew `unknown`), the access rule (organization members and
 * account-level keys only; project-bound keys and other organizations get
 * 403), one card failing without failing the page, and "open" meaning the
 * latest completed run per (project, gate).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { countReads } from './__stubs__/counting-db.ts'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { refuseCombinedRuns } from './__stubs__/refuse-combined-runs.ts'
import { ciSignal } from '../../supabase/functions/_shared/project-home.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('real getServiceClient must not be used in tests')
  },
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/sdk-diagnostics.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../supabase/functions/_shared/sdk-diagnostics.ts')>()),
  inferStack: () => 'nextjs',
  requiredCiVarNames: () => [{ name: 'NEXT_PUBLIC_MUSHI_PROJECT_ID', ghKind: 'variable' }],
}))

type PortfolioModule = typeof import('../../supabase/functions/api/routes/portfolio.ts')
let portfolio: PortfolioModule
let compose: typeof import('../../supabase/functions/api/routes/recipe-compose.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  portfolio = await import('../../supabase/functions/api/routes/portfolio.ts')
  compose = await import('../../supabase/functions/api/routes/recipe-compose.ts')
})

type Handler = (c: FakeContext, next?: () => Promise<void>) => Promise<unknown> | unknown
interface JsonResult { body: { ok: boolean; data?: any; error?: any }; status: number; headers: Record<string, string> }
interface FakeContext {
  req: { header: (k: string) => string | undefined; param: (k: string) => string | undefined; query: (k: string) => string | undefined }
  get: (k: string) => unknown
  set: (k: string, v: unknown) => void
  json: (body: Record<string, unknown>, status?: number) => JsonResult
  header: (k: string, v: string) => void
}

class FakeApp {
  routes: Array<{ method: string; pattern: RegExp; keys: string[]; handlers: Handler[] }> = []
  get(path: string, ...h: Handler[]) {
    const keys: string[] = []
    const pattern = new RegExp(`^${path.replace(/:(\w+)/g, (_m, k) => { keys.push(k); return '([^/]+)' })}$`)
    this.routes.push({ method: 'GET', pattern, keys, handlers: h })
  }
  async call(url: string, vars: Record<string, unknown> = {}): Promise<JsonResult> {
    const [path, qs] = url.split('?')
    for (const r of this.routes) {
      const m = r.pattern.exec(path)
      if (!m) continue
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]))
      const query = new URLSearchParams(qs ?? '')
      const v: Record<string, unknown> = { userId: 'user-a', authMethod: 'jwt', ...vars }
      const headers: Record<string, string> = {}
      const c: FakeContext = {
        req: { header: () => undefined, param: (k) => params[k], query: (k) => query.get(k) ?? undefined },
        get: (k) => v[k],
        set: (k, val) => { v[k] = val },
        json: (body, status = 200) => ({ body: body as JsonResult['body'], status, headers }),
        header: (k, val) => { headers[k] = val },
      }
      let result: unknown
      const run = async (i: number): Promise<void> => {
        if (i === r.handlers.length - 1) { result = await r.handlers[i](c); return }
        const short = await r.handlers[i](c, () => run(i + 1))
        if (result === undefined && short !== undefined) result = short
      }
      await run(0)
      return result as JsonResult
    }
    throw new Error(`no route ${url}`)
  }
}

const ORG_A = '0000000a-0000-4000-8000-000000000000'
const ORG_B = '0000000b-0000-4000-8000-000000000000'
const NOW = new Date('2026-10-02T12:00:00Z')
const pid = (n: number) => `1000000${n}-0000-4000-8000-000000000000`
const NAMES = ['glot.it', 'solo-boss-cloud', 'yen-yen', 'the-wanting-mind', 'Help Her Take Photo', 'tsumagoi', 'mushi-demo']
const P_OTHER = '2000000b-0000-4000-8000-000000000000'

/** billing_llm_cost_by_project, as the SQL function sums it (rows with a cost only). */
function costRpc(rows: Array<{ project_id: string; cost_usd: unknown; created_at: string }>) {
  return (fn: string, args: Record<string, unknown>) => {
    if (fn !== 'billing_llm_cost_by_project') return null
    const ids = args.p_project_ids as string[]
    const since = Date.parse(String(args.p_since))
    const sums = new Map<string, number>()
    for (const r of rows) {
      if (!ids.includes(r.project_id) || r.cost_usd == null || Date.parse(r.created_at) < since) continue
      sums.set(r.project_id, (sums.get(r.project_id) ?? 0) + Number(r.cost_usd))
    }
    return [...sums.entries()].map(([project_id, cost_usd]) => ({ project_id, cost_usd }))
  }
}

function seed(extra: Record<string, unknown[]> = {}, options: Parameters<typeof makeFakeDb>[1] = {}): FakeDb {
  return makeFakeDb({
    organizations: [{ id: ORG_A, name: 'Kenji apps' }, { id: ORG_B, name: 'Other' }],
    projects: [
      ...NAMES.map((name, i) => ({ id: pid(i + 1), name, slug: name.toLowerCase().replace(/\W+/g, '-'), owner_id: 'user-a', organization_id: ORG_A })),
      { id: P_OTHER, name: 'other', slug: 'other', owner_id: 'user-b', organization_id: ORG_B },
    ],
    organization_members: [
      { organization_id: ORG_A, user_id: 'user-a', role: 'owner' },
      { organization_id: ORG_B, user_id: 'user-b', role: 'owner' },
    ],
    project_members: [],
    project_sdk_observations: [
      { project_id: pid(1), sdk_package: '@mushi-mushi/web', sdk_version: '1.28.0' },
      { project_id: pid(3), sdk_package: '@mushi-mushi/react-native', sdk_version: '0.21.0' },
      ...[2, 4, 5, 6].map((n) => ({ project_id: pid(n), sdk_package: '@mushi-mushi/web', sdk_version: '1.29.0' })),
    ],
    sdk_versions: [
      { package: '@mushi-mushi/web', version: '1.29.0', deprecated: false },
      { package: '@mushi-mushi/web', version: '1.28.0', deprecated: false },
      { package: '@mushi-mushi/react-native', version: '0.21.0', deprecated: false },
    ],
    ...extra,
  } as never, options)
}

function harness(db: FakeDb, over: Partial<PortfolioModule['defaultPortfolioDeps']> = {}) {
  const app = new FakeApp()
  const pass = (async (_c: unknown, next: () => Promise<void>) => next()) as never
  const deps = {
    getServiceClient: () => db as never,
    adminOrApiKeyRead: pass,
    compose: {
      resolveRepo: vi.fn(async () => ({ ok: false as const, repoConnected: false, tokenAvailable: false, reason: 'no repo' })),
      getDefaultHead: vi.fn(),
      fetchWorkflowRun: vi.fn(),
      listActionsNames: vi.fn(),
      requiredEnvNames: () => ['NEXT_PUBLIC_MUSHI_PROJECT_ID'],
      now: () => NOW,
    },
    composeRecipe: compose.composeRecipe,
    ...over,
  }
  portfolio.registerPortfolioRoutes(app as never, deps as never)
  return { app, deps }
}

describe('GET /v1/admin/orgs/:orgId/portfolio', () => {
  it('returns one card per project of a 7-project organization, never green from no data', async () => {
    const { app } = harness(seed())
    const res = await app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    expect(res.status).toBe(200)
    const data = res.body.data
    expect(data.totalProjects).toBe(7)
    expect(data.cards).toHaveLength(7)
    expect(data.organizationName).toBe('Kenji apps')
    for (const card of data.cards) {
      expect(card.error).toBeNull()
      // Nothing is connected or observed in the fixture: no card may read ok.
      expect(card.worst).not.toBe('ok')
      expect(card.radar.status).toBe('never_run')
      // The headline is explained on the card: each named problem carries its element's own reason.
      expect(Array.isArray(card.needsLook)).toBe(true)
      for (const p of card.needsLook) expect(p.reason.length).toBeGreaterThan(0)
    }
    const demo = data.cards.find((c: { name: string }) => c.name === 'mushi-demo')
    expect(demo.sdk).toEqual([expect.objectContaining({ status: 'unknown', package: null })])
    expect(demo.kindSource).toBe('unknown')
    const glot = data.cards.find((c: { name: string }) => c.name === 'glot.it')
    expect(glot.sdk[0]).toMatchObject({ package: '@mushi-mushi/web', version: '1.28.0', latest: '1.29.0', status: 'behind' })
    expect(glot.kind).toBe('site')
    expect(data.cards.find((c: { name: string }) => c.name === 'yen-yen').kind).toBe('app')
  })

  // Console walk r8 (2026-12-11, #10): "Release age mushi-mushi 204d" from three seven-month-old test
  // releases while the app deployed an hour before. The newest production deploy wins; a preview
  // deploy or a failed one does not count; an app with only a release keeps it.
  it('gives each card its newest production deploy; a preview or failed deploy does not count', async () => {
    const hAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString()
    const { app } = harness(seed({
      releases: [
        { id: 'r1', project_id: pid(1), version: 'v3.0.0', published_at: hAgo(24 * 204), created_at: hAgo(24 * 204) },
        { id: 'r2', project_id: pid(2), version: 'v1.2.0', published_at: hAgo(24 * 9), created_at: hAgo(24 * 9) },
      ],
      deploy_observations: [
        { project_id: pid(1), observed_at: hAgo(1), observed_commit: '3568c9130abc', observed_version: null, source: 'github_deployment', environment: 'production', ok: true },
        { project_id: pid(1), observed_at: hAgo(0.5), observed_commit: 'feedbeef', observed_version: null, source: 'github_deployment', environment: 'preview', ok: true },
        { project_id: pid(2), observed_at: hAgo(2), observed_commit: 'badc0de', observed_version: null, source: 'github_deployment', environment: 'production', ok: false },
      ],
    }))
    const res = await app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    const card = (id: string) => res.body.data.cards.find((c: { projectId: string }) => c.projectId === id)
    // The console takes the newer of lastDeploy and latestRelease (apps/admin lib/appSignals.ts lastShipOf).
    expect(card(pid(1)).lastDeploy).toEqual({ label: '3568c91', at: hAgo(1) })
    expect(card(pid(1)).latestRelease).toEqual({ version: 'v3.0.0', publishedAt: hAgo(24 * 204) })
    expect(card(pid(2)).lastDeploy).toBeNull()
    expect(card(pid(2)).latestRelease).toEqual({ version: 'v1.2.0', publishedAt: hAgo(24 * 9) })
    expect(card(pid(3)).lastDeploy).toBeNull()
  })

  // r8 follow-up 6: a deploy read that fails is unknown (no lastDeploy), never "none recorded" (null),
  // so the console says release age was not read instead of falling back to an old release row.
  it('leaves lastDeploy out when the deploys could not be read', async () => {
    const { app } = harness(seed({
      releases: [{ id: 'r1', project_id: pid(1), version: 'v3.0.0', published_at: '2026-05-01T00:00:00Z', created_at: '2026-05-01T00:00:00Z' }],
    }, { failRead: (t) => (t === 'deploy_observations' ? 'timeout' : null) }))
    const res = await app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    expect(res.status).toBe(200)
    const card = res.body.data.cards.find((c: { projectId: string }) => c.projectId === pid(1))
    // undefined here; JSON drops the key on the wire. The console reads both as not read.
    expect(card.lastDeploy).toBeUndefined()
    expect(card.latestRelease).toEqual({ version: 'v3.0.0', publishedAt: '2026-05-01T00:00:00Z' })
  })

  it('a card whose recipe cannot be composed reads error; the page still answers', async () => {
    const real = compose.composeRecipe
    const { app } = harness(seed(), {
      composeRecipe: (async (db: never, deps: never, id: string) => {
        if (id === pid(2)) throw new Error('boom')
        return real(db, deps, id)
      }) as never,
    })
    const res = await app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    expect(res.status).toBe(200)
    const bad = res.body.data.cards.find((c: { projectId: string }) => c.projectId === pid(2))
    expect(bad).toMatchObject({ worst: 'error', elements: {} })
    expect(bad.error).toMatch(/could not be composed/)
    expect(bad.error).toContain('the page "What it is built from"')
    expect(bad.error).not.toMatch(/Recipe page/)
    expect(res.body.data.cards.filter((c: { error: string | null }) => c.error === null)).toHaveLength(6)
  })

  it('sums 30 days of Mushi LLM spend and reports caps as facts', async () => {
    const calls = [
      { project_id: pid(1), cost_usd: '0.40', created_at: '2026-09-30T00:00:00Z' },
      { project_id: pid(1), cost_usd: 0.11, created_at: '2026-09-20T00:00:00Z' },
      { project_id: pid(1), cost_usd: 9, created_at: '2026-08-01T00:00:00Z' },
    ]
    const db = seed({
      llm_invocations: calls,
      project_settings: [{ project_id: pid(1), autofix_max_spend_usd: '5.0000', monthly_llm_budget_usd: null }],
    }, { rpc: costRpc(calls) })
    const res = await harness(db).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    const glot = res.body.data.cards.find((c: { projectId: string }) => c.projectId === pid(1))
    expect(glot.spend).toEqual({ llmUsd30d: 0.51, llmCalls30d: 2, partial: false, autofixCapUsd: 5, monthlyLlmBudgetUsd: null, capsKnown: true })
    expect(glot.unreadable).toEqual([])
    expect(res.body.data.readErrors).toEqual([])
  })

  it('sums every AI call even when the server returns at most 1,000 rows per request', async () => {
    const calls = Array.from({ length: 2_500 }, (_, i) => ({
      id: `call-${String(i).padStart(5, '0')}`, project_id: pid(1), cost_usd: 0.01, created_at: '2026-09-30T00:00:00Z',
    }))
    const db = seed({ llm_invocations: calls }, { maxRows: 1_000, rpc: costRpc(calls) })
    const res = await harness(db).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    const glot = res.body.data.cards.find((c: { projectId: string }) => c.projectId === pid(1))
    expect(glot.spend).toMatchObject({ llmCalls30d: 2_500, llmUsd30d: 25, partial: false })
    expect(res.body.data.readErrors).toEqual([])
    // One SQL sum and a head count per app, never a page-by-page read of every call (7 s live, 2026-11-18).
    expect(db.rpcCalls.filter((r) => r.fn === 'billing_llm_cost_by_project')).toHaveLength(1)
  })

  it('leaves the public demo app out of the Fix once count', async () => {
    const run = (id: string, project: number) => ({ id, project_id: pid(project), gate: 'code_health', status: 'fail', summary: {}, started_at: '2026-10-01T00:00:00Z', completed_at: '2026-10-01T00:00:00Z' })
    const finding = (runId: string, project: number, rule: string) => ({ gate_run_id: runId, project_id: pid(project), rule_id: rule, severity: 'warn', message: rule, allowlisted: false })
    const db = seed({
      gate_runs: [run('r1', 1), run('r2', 2), run('r7', 7)],
      // god_file: glot.it and solo-boss-cloud, a real repeat. demo_only: glot.it and the demo only.
      gate_findings: [finding('r1', 1, 'god_file'), finding('r2', 2, 'god_file'), finding('r1', 1, 'demo_only'), finding('r7', 7, 'demo_only')],
    })
    const res = await harness(db).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    expect(res.body.data.repeatedGroups).toBe(1)
  })

  it('times each read part in a Server-Timing header', async () => {
    const res = await harness(seed()).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    const parts = res.headers['Server-Timing']!.split(', ').map((p) => p.split(';')[0])
    expect(parts).toEqual(expect.arrayContaining(['runs', 'sdk', 'reports', 'spend', 'presence', 'kind', 'releases', 'ci', 'findings', 'total']))
    expect(res.headers['Server-Timing']).toMatch(/spend;dur=\d+/)
  })

  it('times the slowest card per part of its recipe, and names no app', async () => {
    const { app } = harness(seed())
    const timing = (await app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)).headers['Server-Timing']!
    for (const part of ['base', 'runs', 'reads']) expect(timing).toMatch(new RegExp(`compose_${part};dur=\\d+`))
    // One entry per part, not one per app; no app has a repo here, so nothing was read from GitHub.
    expect(timing.match(/compose_/g)).toHaveLength(3)
    expect(timing).toMatch(/^[a-z_]+;dur=\d+(, [a-z_]+;dur=\d+)*$/)
    for (const name of NAMES) expect(timing).not.toContain(name)
  })

  it('reads the runs once for all apps and gates, and stays far under a request per gate per app', async () => {
    const { db, counter } = countReads(seed())
    const from = vi.spyOn(db, 'from')
    const res = await harness(db).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    expect(res.status).toBe(200)
    expect(from.mock.calls.filter(([table]) => table === 'gate_runs')).toHaveLength(0)
    // 7 apps cost more than 230 requests when every card read its own.
    expect(counter.raw()).toBeLessThanOrEqual(60)
  })

  it('composes each card beside the batch reads, not after them, and times it', async () => {
    // The cards composed only after every batch read and the findings (about 0.9 s live, 2026-12-03).
    const log: string[] = []
    const real = compose.composeRecipe
    const { app } = harness(seed({ project_repos: [{ id: 'r1', project_id: pid(1), repo_url: 'https://github.com/acme/web' }] }, { readDelayMs: (table) => (log.push(`db:${table}`), 0) }), {
      composeRecipe: (async (db: never, deps: never, id: string) => {
        log.push('compose')
        return real(db, deps, id)
      }) as never,
    })
    const res = await app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    expect(res.status).toBe(200)
    expect(res.body.data.cards.filter((c: { error: string | null }) => c.error === null)).toHaveLength(7)
    // ci_jobs is one of the batch reads (the failing code checks).
    expect(log).toContain('db:ci_jobs')
    expect(log.indexOf('compose')).toBeGreaterThan(-1)
    expect(log.indexOf('compose')).toBeLessThan(log.indexOf('db:ci_jobs'))
    expect(res.headers['Server-Timing']).toMatch(/compose;dur=\d+/)
  })

  it('finds the latest SDK release even when the catalog is longer than one 1,000-row response', async () => {
    // 1,200 older releases come first in the table: a single capped read would never reach 1.29.0.
    const old = Array.from({ length: 1_200 }, (_, i) => ({ package: '@mushi-mushi/node', version: `0.${i}.0`, deprecated: false }))
    const db = seed({
      sdk_versions: [
        ...old,
        { package: '@mushi-mushi/web', version: '1.28.0', deprecated: false },
        { package: '@mushi-mushi/web', version: '1.29.0', deprecated: false },
        { package: '@mushi-mushi/react-native', version: '0.21.0', deprecated: false },
      ],
    }, { maxRows: 1_000 })
    const res = await harness(db).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    const glot = res.body.data.cards.find((c: { projectId: string }) => c.projectId === pid(1))
    expect(glot.sdk[0]).toMatchObject({ version: '1.28.0', latest: '1.29.0', status: 'behind' })
    expect(glot.unreadable).not.toContain('sdk')
    expect(res.body.data.readErrors).toEqual([])
  })
})

describe("portfolio failing code checks: Home's own number (Apps heat grid)", () => {
  const repo = (n: number, over: Record<string, unknown> = {}) => ({ id: `r${n}`, project_id: pid(n), repo_url: 'https://github.com/acme/web', is_primary: true, created_at: '2026-01-01T00:00:00Z', default_branch: 'main', ...over })
  const job = (n: number, over: Record<string, unknown> = {}) => ({ id: `job-${n}`, project_id: pid(1), repo: 'acme/web', run_id: n, run_attempt: 1, workflow_name: 'CI', event: 'push', job_name: 'test', head_branch: 'main', status: 'completed', conclusion: 'failure', infra: false, gh_created_at: new Date(Date.parse('2026-09-28T00:00:00Z') + n * 3_600_000).toISOString(), completed_at: null, ...over })
  const read = async (ci_jobs: unknown[], project_repos: unknown[] = [repo(1)]) => {
    const db = seed({ project_repos, ci_jobs })
    const res = await harness(db).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    return { body: res.body.data, of: (n: number) => res.body.data.cards.find((c: { projectId: string }) => c.projectId === pid(n)) }
  }
  const home = (jobs: unknown[]) => ciSignal({ repo: 'acme/web', branch: 'main', jobs: jobs as never, now: NOW }).failing ?? 0

  it('counts what failed days ago and still fails, as Home does; no repo reads null, not 0', async () => {
    const jobs = [job(1, { workflow_name: 'Nightly scan' }), job(2, { job_name: 'lint' }), job(2, { id: 'job-2b' }), job(3, { workflow_name: 'Docs', conclusion: 'success' })]
    const { of, body } = await read(jobs, [repo(1), repo(3)])
    expect(of(1).ciFailsToday).toBe(3)
    expect(of(1).ciFailsToday).toBe(home(jobs))
    expect(of(3).ciFailsToday).toBe(0)
    expect(of(2).ciFailsToday).toBeNull()
    expect(body.readErrors).toEqual([])
  })

  it.each([['success'], ['skipped'], [null]])('a newer run of the same workflow settles an old failure (%s)', async (conclusion) => {
    const jobs = [job(1), job(5, { conclusion, status: conclusion ? 'completed' : 'in_progress' })]
    expect((await read(jobs)).of(1).ciFailsToday).toBe(0)
    expect(home(jobs)).toBe(0)
  })

  it('a second attempt that passed settles the first', async () => {
    const jobs = [job(4), job(4, { id: 'again', run_attempt: 2, conclusion: 'success' })]
    expect((await read(jobs)).of(1).ciFailsToday).toBe(0)
    expect(home(jobs)).toBe(0)
  })

  it('counts the code people have: not a pull request, the update bot, a side branch, a stopped machine, or a second repo', async () => {
    const jobs = [
      job(1),
      job(2, { workflow_name: 'A', event: 'pull_request' }),
      job(3, { workflow_name: 'B', event: 'dynamic' }),
      job(4, { workflow_name: 'C', head_branch: 'feat/b' }),
      job(5, { workflow_name: 'D', infra: true }),
      job(6, { workflow_name: 'E', repo: 'acme/tools' }),
    ]
    expect((await read(jobs, [repo(9, { id: 'r9', project_id: pid(1), repo_url: 'https://github.com/acme/tools', is_primary: false }), repo(1)])).of(1).ciFailsToday).toBe(1)
  })

  it('a failed CI read is unknown on every card and named, never 0', async () => {
    const db = seed({ project_repos: [repo(1)] }, { failRead: (t: string) => (t === 'ci_jobs' ? 'relation "ci_jobs" is unavailable' : null) })
    const res = await harness(db).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    expect(res.status).toBe(200)
    for (const card of res.body.data.cards) {
      expect(card.ciFailsToday).toBeNull()
      expect(card.unreadable).toContain('ci')
    }
    expect(res.body.data.readErrors).toEqual([expect.objectContaining({ part: 'ci', kind: 'failed' })])
  })
})

describe('portfolio fail-open: a failed read is never $0, "no cap", "none yet" or "no holes"', () => {
  const failing = (...tables: string[]) => ({ failRead: (t: string) => (tables.includes(t) ? `relation "${t}" is unavailable` : null) })

  it('a failed spend read leaves the spend unknown and names it, the page still answers', async () => {
    const res = await harness(seed({}, failing('llm_invocations'))).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    expect(res.status).toBe(200)
    for (const card of res.body.data.cards) {
      expect(card.spend.llmUsd30d).toBeNull()
      expect(card.spend.llmCalls30d).toBeNull()
      expect(card.unreadable).toContain('spend')
    }
    expect(res.body.data.readErrors).toEqual([expect.objectContaining({ part: 'spend', kind: 'failed' })])
    // The raw database message never reaches the payload.
    expect(JSON.stringify(res.body.data.readErrors)).not.toMatch(/relation/)
  })

  it('failed settings reads make caps and integration holes unknown, not "no cap" / "no holes"', async () => {
    const page = await harness(seed({}, failing('project_settings'))).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    expect(page.status).toBe(200)
    expect(page.body.data.holes).toBeNull()
    for (const card of page.body.data.cards) {
      expect(card.spend.capsKnown).toBe(false)
      expect(card.unreadable).toContain('caps')
      // The recipe reads the same settings: its card reads error, never "not connected".
      expect(card.worst).toBe('error')
    }
    const parts = page.body.data.readErrors.map((e: { part: string }) => e.part).sort()
    expect(parts).toEqual(['caps', 'integrations'])

    const findings = await harness(seed({}, failing('project_repos'))).app.call(`/v1/admin/orgs/${ORG_A}/portfolio/findings`)
    expect(findings.status).toBe(200)
    expect(findings.body.data.holes).toEqual([])
    expect(findings.body.data.readErrors).toEqual([expect.objectContaining({ part: 'integrations', kind: 'failed' })])
  })

  it('failed SDK, kind and release reads are listed per card', async () => {
    const res = await harness(seed({}, failing('project_sdk_observations', 'app_recipe_snapshots', 'releases'))).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    expect(res.status).toBe(200)
    const glot = res.body.data.cards.find((c: { projectId: string }) => c.projectId === pid(1))
    expect(glot.sdk).toEqual([])
    expect(glot.kind).toBeNull()
    expect(glot.kindSource).toBe('unknown')
    expect(glot.unreadable).toEqual(['sdk', 'releases', 'kind'])
  })

  it('a failed cross-project read is named on the findings page', async () => {
    const res = await harness(seed({}, failing('portfolio_findings'))).app.call(`/v1/admin/orgs/${ORG_A}/portfolio/findings`)
    expect(res.status).toBe(200)
    expect(res.body.data.crossProject).toEqual([])
    expect(res.body.data.readErrors).toEqual([expect.objectContaining({ part: 'cross_project', kind: 'failed' })])
  })

  it('without the project list or the gate runs the page fails loudly instead of showing "no apps"', async () => {
    const codes: Record<string, string> = { projects: 'DB_ERROR', project_members: 'DB_ERROR', gate_runs: 'PORTFOLIO_FAILED', reports: 'PORTFOLIO_FAILED' }
    for (const [table, code] of Object.entries(codes)) {
      const res = await harness(seed({}, failing(table))).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
      expect(res.status, table).toBe(500)
      expect(res.body.error.code, table).toBe(code)
    }
  })

  it('a membership read that fails is a 500, not "you are not a member"', async () => {
    const res = await harness(seed({}, failing('organization_members'))).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    expect(res.status).toBe(500)
  })
})

describe('portfolio app icons', () => {
  const APPLE_ICON = 'https://is1-ssl.mzstatic.com/image/thumb/Purple/AppIcon/512x512bb.jpg'

  it('shows a stored store icon, drops an untrusted URL, and refreshes only missing or day-old icons after the read', async () => {
    const db = seed()
    const rows = db.table('projects')
    const fresh = new Date(NOW.getTime() - 3600_000).toISOString()
    Object.assign(rows.find((r) => r.id === pid(1))!, { icon_url: APPLE_ICON, icon_checked_at: fresh })
    Object.assign(rows.find((r) => r.id === pid(2))!, { icon_url: 'https://evil.example/x.png', icon_checked_at: fresh })
    const refreshIcons = vi.fn()
    const { app } = harness(db, { refreshIcons } as never)
    const res = await app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    expect(res.status).toBe(200)
    const byId = new Map(res.body.data.cards.map((c: { projectId: string; iconUrl: string | null }) => [c.projectId, c.iconUrl]))
    expect(byId.get(pid(1))).toBe(APPLE_ICON)
    expect(byId.get(pid(2))).toBeNull()
    expect(refreshIcons).toHaveBeenCalledTimes(1)
    const due = refreshIcons.mock.calls[0][1] as string[]
    expect(due).not.toContain(pid(1))
    expect(due).not.toContain(pid(2))
    expect(due).toContain(pid(3))
  })

  it('Refresh (?refreshIcons=1) re-checks an icon checked two hours ago and shows the new one in the same response', async () => {
    const NEW_ICON = 'https://is1-ssl.mzstatic.com/image/thumb/Purple/AppIcon/new-512x512bb.jpg'
    const db = seed()
    const rows = db.table('projects')
    const hours = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString()
    for (const r of rows) Object.assign(r, { icon_url: APPLE_ICON, icon_checked_at: hours(0.01) })
    Object.assign(rows.find((r) => r.id === pid(1))!, { icon_url: APPLE_ICON, icon_checked_at: hours(2) })
    const refreshIcons = vi.fn(async (_db: unknown, ids: string[]) => new Map(ids.map((id) => [id, NEW_ICON] as [string, string | null])))
    const { app } = harness(db, { refreshIcons } as never)

    const plain = await app.call(`/v1/admin/orgs/${ORG_A}/portfolio`)
    expect(plain.status).toBe(200)
    expect(refreshIcons).not.toHaveBeenCalled()

    const res = await app.call(`/v1/admin/orgs/${ORG_A}/portfolio?refreshIcons=1`)
    expect(res.status).toBe(200)
    expect(refreshIcons).toHaveBeenCalledTimes(1)
    // Two hours old is re-checked; seconds old (every other app) is not.
    expect(refreshIcons.mock.calls[0][1]).toEqual([pid(1)])
    const byId = new Map(res.body.data.cards.map((c: { projectId: string; iconUrl: string | null }) => [c.projectId, c.iconUrl]))
    expect(byId.get(pid(1))).toBe(NEW_ICON)
    expect(byId.get(pid(2))).toBe(APPLE_ICON)
  })
})

describe('portfolio access', () => {
  const urls = [`/v1/admin/orgs/${ORG_B}/portfolio`, `/v1/admin/orgs/${ORG_B}/portfolio/findings`]

  it('a member of organization A gets 403 on organization B, by JWT and by account-level key', async () => {
    const { app, deps } = harness(seed())
    for (const url of urls) {
      expect((await app.call(url)).status, url).toBe(403)
      expect((await app.call(url, { authMethod: 'apiKey', isOrgScopedKey: true })).status, url).toBe(403)
    }
    expect(deps.compose.resolveRepo).not.toHaveBeenCalled()
  })

  it('a project-bound key is refused even for its own organization', async () => {
    const { app } = harness(seed())
    const res = await app.call(`/v1/admin/orgs/${ORG_A}/portfolio`, { authMethod: 'apiKey', isOrgScopedKey: false, projectId: pid(1) })
    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('PORTFOLIO_NEEDS_ACCOUNT_KEY')
  })

  it('an account-level key of a member reads the portfolio', async () => {
    const res = await harness(seed()).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`, { authMethod: 'apiKey', isOrgScopedKey: true })
    expect(res.status).toBe(200)
    expect(res.body.data.cards).toHaveLength(7)
  })

  it('only lists projects the caller can reach inside the organization', async () => {
    const db = seed()
    // user-c is an org member who owns nothing: membership grants every org project.
    db.table('organization_members').push({ organization_id: ORG_A, user_id: 'user-c', role: 'member' })
    const res = await harness(db).app.call(`/v1/admin/orgs/${ORG_A}/portfolio`, { userId: 'user-c' })
    expect(res.body.data.cards).toHaveLength(7)
    expect(res.body.data.cards.some((c: { projectId: string }) => c.projectId === P_OTHER)).toBe(false)
  })

  it('`current` resolves a single organization and asks to choose when there are several', async () => {
    const db = seed()
    const { app } = harness(db)
    const one = await app.call('/v1/admin/orgs/current/portfolio')
    expect(one.status).toBe(200)
    expect(one.body.data.organizationId).toBe(ORG_A)
    db.table('organization_members').push({ organization_id: ORG_B, user_id: 'user-a', role: 'member' })
    const two = await app.call('/v1/admin/orgs/current/portfolio')
    expect(two.status).toBe(400)
    expect(two.body.error.code).toBe('ORG_REQUIRED')
    expect(two.body.error.organizations).toHaveLength(2)
  })

  it('a malformed organization id is 404', async () => {
    expect((await harness(seed()).app.call('/v1/admin/orgs/nope/portfolio')).status).toBe(404)
  })
})

describe('the combined check-run read is refused', () => {
  // Two apps with the same finding: the findings list names what repeats across apps.
  const runs = () => ({
    gate_runs: [1, 2].flatMap((n) => ['schema_drift', 'portfolio_radar'].map((gate) => ({ id: `run-${n}-${gate}`, project_id: pid(n), gate, status: 'fail', started_at: NOW.toISOString(), completed_at: NOW.toISOString(), summary: {}, findings_count: 1, commit_sha: 'c1' }))),
    gate_findings: [1, 2].map((n) => ({ id: `f${n}`, gate_run_id: `run-${n}-schema_drift`, project_id: pid(n), severity: 'error', allowlisted: false, rule_id: 'missing_table', message: 'm' })),
  })

  it.each(['portfolio', 'portfolio/findings'])('GET %s answers as before', async (path) => {
    const url = `/v1/admin/orgs/${ORG_A}/${path}`
    const usual = await harness(seed(runs())).app.call(url)
    const { db, refused } = refuseCombinedRuns(seed(runs()), { status: 414 })
    const res = await harness(db).app.call(url)
    expect(refused()).toBe(1)
    expect(res.status).toBe(200)
    expect(JSON.stringify(usual.body)).toContain(path === 'portfolio' ? '"schema"' : 'missing_table')
    expect(res.body).toEqual(usual.body)
  })
})

describe('GET /v1/admin/orgs/:orgId/portfolio/findings', () => {
  it('groups only findings from the latest completed run per (project, gate)', async () => {
    const run = (id: string, project: number, gate: string, startedAt: string, status = 'fail', summary: unknown = {}) =>
      ({ id, project_id: pid(project), gate, status, summary, started_at: startedAt, completed_at: startedAt })
    const finding = (runId: string, project: number, rule: string, severity = 'warn') =>
      ({ gate_run_id: runId, project_id: pid(project), rule_id: rule, severity, message: `${rule} in ${project}`, allowlisted: false })
    const db = seed({
      gate_runs: [
        run('old-1', 1, 'code_health', '2026-09-01T00:00:00Z'),
        run('new-1', 1, 'code_health', '2026-10-01T00:00:00Z'),
        run('new-2', 2, 'code_health', '2026-10-01T00:00:00Z'),
        run('run-3', 3, 'code_health', '2026-10-01T00:00:00Z', 'running'),
        // A design refresh run must not hide the latest design scan.
        run('scan-1', 1, 'design_drift', '2026-09-30T00:00:00Z', 'fail', { phase: 'scan' }),
        run('refresh-1', 1, 'design_drift', '2026-10-01T00:00:00Z', 'pass', { phase: 'refresh' }),
        run('scan-2', 2, 'design_drift', '2026-09-30T00:00:00Z', 'fail', { phase: 'scan' }),
        // Nor may any number of PR pushes newer than it (more than the 3,000-row window).
        ...Array.from({ length: 3001 }, (_, i) => run(`pr-${i}`, 2, 'design_drift', `2026-10-02T00:00:${String(i % 60).padStart(2, '0')}Z`, 'pass', { phase: 'ci_branch_scan' })),
      ],
      gate_findings: [
        finding('old-1', 1, 'stale_rule'),
        finding('new-2', 2, 'stale_rule'),
        finding('new-1', 1, 'god_file'),
        finding('new-2', 2, 'god_file', 'error'),
        finding('run-3', 3, 'god_file'),
        finding('scan-1', 1, 'off_token_color'),
        finding('scan-2', 2, 'off_token_color'),
        { ...finding('new-1', 1, 'allowlisted_rule'), allowlisted: true },
        { ...finding('new-2', 2, 'allowlisted_rule'), allowlisted: true },
      ],
    })
    const res = await harness(db).app.call(`/v1/admin/orgs/${ORG_A}/portfolio/findings`)
    expect(res.status).toBe(200)
    const groups = res.body.data.groups as Array<{ ruleId: string; projectIds: string[]; severity: string }>
    expect(groups.map((g) => g.ruleId).sort()).toEqual(['god_file', 'off_token_color'])
    expect(groups.find((g) => g.ruleId === 'god_file')).toMatchObject({ severity: 'error', projectIds: [pid(1), pid(2)] })
    expect(res.body.data.sdkSkew.filter((e: { status: string }) => e.status === 'unknown')).toHaveLength(1)
  })
})
