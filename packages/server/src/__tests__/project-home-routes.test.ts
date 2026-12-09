/**
 * FILE: project-home-routes.test.ts
 * PURPOSE: The per-app Home routes (api/routes/project-home.ts, served by
 *          api-ext) through the real handlers on an in-memory database:
 *            - GET returns every section with exact counts; a failed read
 *              makes only its own section `error` (never "not connected",
 *              never "ok with 0") and the call still answers 200;
 *            - before the thumbnail table exists the app card falls back to
 *              the icon instead of failing the page;
 *            - "Needs you" carries the pipeline group's own label and count;
 *            - capture on view runs only with the watch on and the app's own
 *              Firecrawl key; Refresh is refused for viewers, without an
 *              own key, and inside the 10-minute gap.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fromSetupGap } from '../../supabase/functions/_shared/health-checks.ts'
import { deployGap, followupKeyGap, noRepoGap } from '../../supabase/functions/_shared/setup-gaps.ts'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { fakeElapsed } from './__stubs__/fake-clock.ts'

const state = vi.hoisted(() => ({
  db: null as unknown,
  accessible: [] as string[],
  roles: {} as Record<string, string>,
  params: {} as Record<string, string>,
  query: {} as Record<string, string>,
  firecrawl: null as null | { key: string; source: 'byok' | 'env' },
  background: [] as string[],
  captures: [] as string[],
  pipelineFails: false,
  userId: 'u1',
}))

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/background.ts', () => ({
  runInBackground: (p: Promise<unknown>, label: string) => {
    state.background.push(label)
    void p.catch(() => {})
  },
}))
vi.mock('../../supabase/functions/_shared/firecrawl.ts', () => ({ resolveFirecrawl: async () => state.firecrawl }))
vi.mock('../../supabase/functions/_shared/sdk-observation.ts', () => ({
  fetchProjectSdkObservations: async () => [{ project_id: P, sdk_package: '@mushi-mushi/web', sdk_version: '1.30.0', source: 'heartbeat', observed_at: '2026-10-26T00:00:00Z' }],
  fetchLatestStampedSdkReports: async () => [],
  resolveProjectSdkIdentity: (o: { sdk_package: string; sdk_version: string } | undefined) => ({ sdk_package: o?.sdk_package ?? null, sdk_version: o?.sdk_version ?? null, sdk_observation_source: 'heartbeat' }),
}))
vi.mock('../../supabase/functions/api/routes/pipeline.ts', () => ({
  readPipeline: async () => {
    if (state.pipelineFails) throw new Error('fix_attempts: timeout')
    return {
      stages: [
        { id: 'review', label: 'Reviewed', count: 45, stuck: 45, oldestAt: null, groups: [{ id: 'hold', stage: 'review', tone: 'stuck', label: '45 PRs: the review says do not merge; you decide', count: 45, oldestAt: null, actions: [], settings: null, items: [] }] },
        { id: 'train', label: 'Release train', count: 2, stuck: 0, oldestAt: null, groups: [] },
        { id: 'merged', label: 'Merged', count: 3, stuck: 0, oldestAt: null, groups: [] },
      ],
      trains: [{ repo: 'kensaurus/glot.it', projectId: P, merged: 1, failed: 0, active: 1, topFailures: [], trains: [{ id: 't1', state: 'testing', prNumber: 812, members: 2, attempt: 1, detail: null, createdAt: '2026-10-27T10:00:00Z' }] }],
    }
  },
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) => c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  jsonError: (c: { json: (b: unknown, s: number) => unknown }, code: string, message: string, status = 400) => c.json({ ok: false, error: { code, message } }, status),
  OPEN_REPORT_STATUSES: ['new', 'queued', 'pending', 'submitted', 'classified', 'triaged', 'grouped', 'reopened'],
  parseUuidParam: (c: { req: { param: (k: string) => string } }) => ({ ok: true, value: c.req.param('id') }),
  enumerateAccessibleProjectIds: async () => state.accessible,
  callerCanAccessProjects: async () => new Map(state.accessible.map((id) => [id, { allowed: true, role: state.roles[id] ?? 'owner' }])),
  userCanAccessProject: async (_db: unknown, _user: string, projectId: string) => ({
    allowed: state.accessible.includes(projectId),
    role: state.accessible.includes(projectId) ? (state.roles[projectId] ?? 'member') : null,
  }),
}))

const P = '1000000a-0000-4000-8000-000000000000'
const NOW = new Date('2026-10-27T12:00:00Z')
const ago = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString()

let routes: typeof import('../../supabase/functions/api/routes/project-home.ts')
let connections: typeof import('../../supabase/functions/api/routes/connections.ts')
beforeAll(async () => {
  routes = await import('../../supabase/functions/api/routes/project-home.ts')
  connections = await import('../../supabase/functions/api/routes/connections.ts')
})

type Res = { status: number; headers?: Record<string, string>; body: { ok: boolean; data?: Record<string, any> | null; error?: { code: string; message?: string } } }
type Handler = (c: unknown, next?: () => Promise<void>) => Promise<unknown> | unknown

class FakeApp {
  routes: Array<{ method: string; path: string; handlers: Handler[] }> = []
  get(path: string, ...h: Handler[]) { this.routes.push({ method: 'GET', path, handlers: h }) }
  post(path: string, ...h: Handler[]) { this.routes.push({ method: 'POST', path, handlers: h }) }
  async call(method: string, path: string): Promise<Res> {
    const route = this.routes.find((r) => r.method === method && r.path === path)
    if (!route) throw new Error(`no route ${method} ${path}`)
    const vars: Record<string, unknown> = { userId: state.userId }
    const headers: Record<string, string> = {}
    const c = {
      header: (k: string, v: string) => { headers[k] = v },
      req: { json: async () => ({}), param: (k: string) => state.params[k], header: () => undefined, query: (k: string) => state.query[k] },
      get: (k: string) => vars[k],
      set: (k: string, v: unknown) => { vars[k] = v },
      json: (b: unknown, status = 200) => ({ body: b, status, headers }),
    }
    return (await route.handlers[route.handlers.length - 1](c)) as Res
  }
}

function seed(): Record<string, Array<Record<string, unknown>>> {
  const report = (i: number, over: Record<string, unknown>) => ({ id: `r${i}`, project_id: P, status: 'classified', severity: 'medium', created_at: ago(30), environment: { url: 'https://glot.it/lessons/1' }, lane: 'bug', ...over })
  return {
    projects: [{ id: P, name: 'glot.it', slug: 'glot-it', created_at: '2026-01-01T00:00:00Z', organization_id: null, owner_id: 'u1', icon_url: null, icon_source: 'app_store' }],
    project_api_keys: [
      { project_id: P, label: 'Web SDK', scopes: ['report:write'], is_active: true, created_at: ago(500), last_seen_at: ago(1), last_seen_origin: 'https://glot.it', last_seen_user_agent: 'Mozilla/5.0' },
      { project_id: P, label: 'Old', scopes: ['report:write'], is_active: false, created_at: ago(900), last_seen_at: ago(800), last_seen_origin: null, last_seen_user_agent: null },
    ],
    site_watches: [{ project_id: P, base_url: 'https://glot.it', status: 'active', last_checked_at: ago(2), last_error: null }],
    site_watch_pages: [
      { project_id: P, url: 'https://glot.it/pricing', resolved_at: null, confirmed_at: ago(3), report_id: null },
      // A suspect seen once is not broken yet (ADR 0029).
      { project_id: P, url: 'https://glot.it/about', resolved_at: null, confirmed_at: null, report_id: null },
    ],
    project_repos: [{ project_id: P, repo_url: 'https://github.com/kensaurus/glot.it', default_branch: 'main', is_primary: true, created_at: ago(900) }],
    ci_jobs: [{ project_id: P, repo: 'kensaurus/glot.it', head_branch: 'main', run_id: 9, run_attempt: 1, job_name: 'build', status: 'completed', conclusion: 'success', infra: false, gh_created_at: ago(5), completed_at: ago(4) }],
    reports: [
      report(1, { severity: 'critical', created_at: ago(2) }),
      report(2, { created_at: ago(30) }),
      report(3, { severity: 'high', created_at: ago(30), status: 'fixed' }),
      report(4, { severity: null, created_at: ago(24 * 9) }),
      // 23:00 UTC yesterday: inside a rolling 24 h, but yesterday on the report list's calendar days.
      report(5, { severity: 'low', status: 'fixed', created_at: '2026-10-26T23:00:00Z' }),
      // The "Send a test report" sample: not a bug of this app, never counted or mapped.
      report(6, { severity: 'high', created_at: ago(1), environment: { url: '/login' }, custom_metadata: { source: 'admin_test_report' } }),
      // A code-audit guess (ADR 0075 §7): it is on the Signals tab, never in Home's bug counts.
      report(7, { severity: 'critical', created_at: ago(1), source: 'code_audit', lane: 'signal' }),
    ],
    fix_attempts: [{ id: 'f1', project_id: P, merged_at: ago(1), created_at: ago(20), pr_url: 'https://github.com/kensaurus/glot.it/pull/1' }],
    deploy_observations: [{ id: 'd1', project_id: P, observed_at: ago(3), observed_version: 'v1.103.0', ok: true }],
    session_page_views: [{ project_id: P, route: '/', ts: ago(1) }, { project_id: P, route: '/lessons/9', ts: ago(1) }],
    sdk_versions: [{ package: '@mushi-mushi/web', version: '1.33.0', deprecated: false }],
    project_members: [],
    project_settings: [],
    site_audits: [],
    synthetic_runs: [],
    end_user_sessions: [],
  }
}

function setup(opts: {
  failRead?: (t: string) => string | { code: string; message: string } | null
  noThumbTable?: boolean
  workerFlags?: (db: unknown, userId: string, projectId: string) => Promise<unknown[]>
  healthChecks?: (db: unknown, project: { id: string }) => Promise<unknown[]>
  /** Simulated latency per table read (fake-supabase readDelayMs). */
  readDelayMs?: (t: string) => number
  /** Replace the pipeline read (e.g. a slow or hanging one). */
  readPipeline?: (...args: unknown[]) => Promise<unknown>
  sectionMs?: number
  /** MB-089: the series row cap; 1 forces every window count back to its head count. */
  seriesRowCap?: number
  /** ADR 0128: the starting_point flag for this app, and the goal steps' signal read. */
  startingPointOn?: boolean
  goalSignals?: (...args: unknown[]) => Promise<unknown>
  rpc?: (fn: string, args: Record<string, unknown>) => unknown
  rpcError?: (fn: string) => { code: string; message: string } | null
  /** PostgREST's row cap. A key past it is still read when the route pages. */
  maxRows?: number
} = {}) {
  const db: FakeDb = makeFakeDb(seed(), {
    failRead: (t) => (opts.noThumbTable && t === 'project_home_thumbnails' ? { code: '42P01', message: 'relation "project_home_thumbnails" does not exist' } : opts.failRead?.(t) ?? null),
    ...(opts.readDelayMs ? { readDelayMs: opts.readDelayMs } : {}),
    ...(opts.rpc ? { rpc: opts.rpc } : {}),
    ...(opts.rpcError ? { rpcError: opts.rpcError } : {}),
    ...(opts.maxRows != null ? { maxRows: opts.maxRows } : {}),
  })
  ;(db as unknown as { storage: unknown }).storage = {
    from: () => ({ createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://x.supabase.co/sign/${path}?token=t` }, error: null }) }),
  }
  state.db = db
  // Each setup is a fresh worker: nothing kept from an earlier setup in the same test (the /home memo).
  ;(globalThis as { __mushiTtlCaches?: Set<{ clear(): void }> }).__mushiTtlCaches?.forEach((c) => c.clear())
  state.accessible = [P]
  state.roles = {}
  state.params = { id: P }
  state.query = {}
  state.background = []
  state.captures = []
  state.pipelineFails = false
  state.firecrawl = null
  state.userId = 'u1'
  const app = new FakeApp()
  routes.registerProjectHomeRoutes(app as never, {
    now: () => NOW,
    // The mocked pipeline.ts above.
    readPipeline: (opts.readPipeline ?? routes.defaultProjectHomeDeps.readPipeline) as never,
    ...(opts.sectionMs ? { sectionMs: opts.sectionMs } : {}),
    ...(opts.seriesRowCap ? { seriesRowCap: opts.seriesRowCap } : {}),
    resolveFirecrawl: (async () => state.firecrawl) as never,
    captureThumbnail: (async (_db: unknown, _id: string, url: string) => {
      state.captures.push(url)
      return `${P}/home.png`
    }) as never,
    lookupUser: async () => ({ name: 'Kenji', avatarUrl: 'https://avatars.githubusercontent.com/u/1' }),
    ...(opts.workerFlags ? { workerFlags: opts.workerFlags as never } : {}),
    ...(opts.healthChecks ? { healthChecks: opts.healthChecks as never } : {}),
    ...(opts.startingPointOn !== undefined ? { startingPointOn: async () => opts.startingPointOn! } : {}),
    ...(opts.goalSignals ? { goalSignals: opts.goalSignals as never } : {}),
  })
  return { app, db }
}

describe('GET /v1/admin/projects/:id/home', () => {
  beforeEach(() => vi.clearAllMocks())

  it('hides another team\'s app', async () => {
    const { app } = setup()
    state.accessible = []
    expect((await app.call('GET', '/v1/admin/projects/:id/home')).status).toBe(404)
  })

  // J5 (user-walk 2026-12-06): Home said "automatic fixes are stopped" while Spend credits said the
  // app can be fixed now, when you ask. One rule (fix-availability.ts) decides both.
  it('no "automatic fixes are stopped" row while a fixer runs on request; a Cursor-only app keeps it', async () => {
    const noAgent = {
      id: 'autofix_no_agent', stage: 'review', tone: 'stuck', label: '1 app: auto-fix is on but has no Cursor key to start fixes', count: 1, oldestAt: null, actions: [], settings: null,
      items: [{ id: P, projectId: P, reportId: null, title: 'glot.it', repo: null, prNumber: null, prUrl: null, queueId: null, since: ago(48), lastError: 'Automatic fixes are stopped. No Cursor key can start fixes.', lastEventAt: null, lastEventLabel: null, failingChecks: [], review: null, blocked: {}, repairs: ['Add a Cursor key that can open the repo.'] }],
    }
    const readPipeline = async () => ({ stages: [{ id: 'review', label: 'Reviewed', count: 1, stuck: 1, oldestAt: null, groups: [noAgent] }], trains: [] })
    const ids = async (agent: string) => {
      const { app, db } = setup({ readPipeline })
      db.tables.project_settings = [{ project_id: P, autofix_mode: 'confident', autofix_enabled: true, autofix_agent: agent, github_repo_url: null }]
      const d = (await app.call('GET', '/v1/admin/projects/:id/home')).body.data!
      return (d.needsYou.data as Array<{ id: string }>).map((n) => n.id)
    }
    expect(await ids('claude_code')).not.toContain('pipeline_autofix_no_agent')
    expect(await ids('cursor_cloud')).toContain('pipeline_autofix_no_agent')
  })

  // UW-P5: Pages said "Home (/) 5 bugs" beside "0 open bugs". All five were fixed, on four hash routes.
  it('Pages counts the open bugs the severity bar counts, each on its own page', async () => {
    const read = async (over: Record<string, unknown>) => {
      const { app, db } = setup()
      // The fake returns whole rows, so `url` is the select's alias (environment->>url).
      const bug = (i: number, hash: string) => ({ id: `h${i}`, project_id: P, severity: 'medium', created_at: ago(30), lane: 'bug', custom_metadata: null, url: `https://glot.it/${hash}`, ...over })
      db.tables.reports = ['#/', '#/', '#/accounts', '#/posting', '#/footage'].map((h, i) => bug(i, h))
      const d = (await app.call('GET', '/v1/admin/projects/:id/home')).body.data!
      const pages = (d.sitemap.data.pages as Array<{ path: string; bugs: number }>).filter((p) => p.bugs > 0)
      return { open: d.release.data.waiting.total as number, pages: Object.fromEntries(pages.map((p) => [p.path, p.bugs])) }
    }
    expect(await read({ status: 'fixed' })).toEqual({ open: 0, pages: {} })
    const open = { open: 5, pages: { '/': 2, '/#/accounts': 1, '/#/posting': 1, '/#/footage': 1 } }
    expect(await read({ status: 'classified' })).toEqual(open)
    // Any age, as the bar counts them; a machine guess (lane 'signal') is in neither.
    expect(await read({ status: 'classified', created_at: ago(24 * 60) })).toEqual(open)
    expect(await read({ status: 'classified', lane: 'signal' })).toEqual({ open: 0, pages: {} })
  })

  it('returns every section with exact counts and plain links', async () => {
    const { app } = setup()
    const res = await app.call('GET', '/v1/admin/projects/:id/home')
    expect(res.status).toBe(200)
    const d = res.body.data!
    const health = Object.fromEntries((d.health.data as Array<{ id: string }>).map((h) => [h.id, h])) as Record<string, any>
    expect(health.site).toMatchObject({ light: 'bad', headline: '1 page broken' })
    // Same calendar windows as /reports?days=1, so the click shows the same count.
    expect(health.errors).toMatchObject({ label: 'Errors today', light: 'bad', headline: '1 critical', detail: '1 new report today; 3 yesterday.', href: '/reports?days=1&severity=critical' })
    expect(health.sdk).toMatchObject({ light: 'good' })
    expect(health.ci).toMatchObject({ light: 'good', label: 'CI on main' })

    expect(d.app.data).toMatchObject({ name: 'glot.it', liveUrl: 'https://glot.it', platforms: ['web', 'ios'], version: { value: 'v1.103.0' } })
    expect(d.release.status).toBe('ok')
    expect(d.release.data.train).toMatchObject({ state: 'testing', prNumber: 812, active: true })
    // Open reports only (report 3 is fixed): 1 critical, 1 medium, 1 unrated.
    expect(d.release.data.waiting).toEqual({ counts: { critical: 1, high: 0, medium: 1, low: 0, unrated: 1 }, total: 3 })

    const needs = d.needsYou.data as Array<{ id: string; text: string }>
    expect(needs.map((n) => n.id)).toEqual(['site_broken', 'critical_waiting', 'pipeline_hold', 'sdk_upgrade'])
    expect(needs.find((n) => n.id === 'pipeline_hold')!.text).toBe('45 PRs: the review says do not merge; you decide.')

    expect(d.access.data).toMatchObject({
      repo: { url: 'https://github.com/kensaurus/glot.it', branch: 'main' },
      members: { total: 1, people: [{ name: 'Kenji', role: 'owner' }] },
      sdk: { version: '1.30.0', latest: '1.33.0', status: 'outdated' },
      keysTotal: 1,
    })
    // Labels and last use only: never a key, prefix or hash.
    expect(JSON.stringify(d.access.data.keys)).not.toMatch(/key_prefix|hash|mushi_/)
    expect(d.week.data.find((r: { id: string }) => r.id === 'reports')).toMatchObject({ thisWeek: 4, lastWeek: 1 })
    // The sparkline: 14 UTC days from 2026-10-14, the same rows as the counts (the sample report left out).
    const week = Object.fromEntries((d.week.data as Array<{ id: string; daily?: number[]; thisWeek: number; lastWeek: number }>).map((r) => [r.id, r]))
    expect(week.reports.daily).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 3, 1])
    expect(week.critical.daily).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])
    expect(week.merged.daily![13]).toBe(1)
    for (const r of Object.values(week)) {
      const sum = (a: number[]) => a.reduce((n, x) => n + x, 0)
      expect(sum(r.daily!.slice(7))).toBe(r.thisWeek)
      expect(sum(r.daily!.slice(0, 7))).toBe(r.lastWeek)
    }
    expect((d.activity.data as Array<{ text: string }>).map((l) => l.text)).toContain('1 fix merged today')
    expect(d.sitemap.status).toBe('ok')
    expect(JSON.stringify(d.sitemap.data)).not.toContain('/login')
  })

  // Scorecard 2026-12-02: "51 deploys seen this week" counted deploy checks; glot.it read
  // "13 deploys" from checks that saw no version at all.
  it('Recent activity counts the versions the deploy checks saw, not the checks', async () => {
    const { app, db } = setup()
    db.table('deploy_observations').push(
      { id: 'd2', project_id: P, observed_at: ago(2), observed_version: 'v1.103.0', ok: true },
      { id: 'd3', project_id: P, observed_at: ago(1), observed_version: 'v1.104.0', ok: true },
      { id: 'd4', project_id: P, observed_at: ago(1), observed_version: null, ok: true },
      { id: 'd5', project_id: P, observed_at: ago(1), observed_version: 'v1.105.0', ok: false },
    )
    const lines = ((await app.call('GET', '/v1/admin/projects/:id/home')).body.data!.activity.data as Array<{ id: string; text: string }>)
    expect(lines.find((l) => l.id === 'deploys_week')?.text).toMatch(/^2 new versions went live this week/)

    const none = setup()
    none.db.table('deploy_observations').splice(0, Infinity, { id: 'd1', project_id: P, observed_at: ago(1), observed_version: null, ok: true })
    const quiet = (await none.app.call('GET', '/v1/admin/projects/:id/home')).body.data!.activity.data as Array<{ id: string }>
    expect(quiet.map((l) => l.id)).not.toContain('deploys_week')
  })

  it('a failed read makes only its own section an error', async () => {
    const { app } = setup({ failRead: (t) => (t === 'site_watches' ? 'site_watches: timeout' : null) })
    state.pipelineFails = true
    const res = await app.call('GET', '/v1/admin/projects/:id/home')
    expect(res.status).toBe(200)
    const d = res.body.data!
    const site = (d.health.data as Array<{ id: string; status: string; light: string }>).find((h) => h.id === 'site')!
    expect(site).toMatchObject({ status: 'error', light: 'off' })
    expect(d.release).toMatchObject({ status: 'error', data: null })
    expect(d.release.error).toContain('timeout')
    expect(d.partial).toEqual(['pipeline'])
    expect(d.access.status).toBe('ok')
    // Without a site signal, Needs you does not claim the site is fine or broken.
    expect((d.needsYou.data as Array<{ id: string }>).some((n) => n.id === 'site_broken')).toBe(false)
  })

  it('Needs you leads with a stuck local worker of this app, read for the signed-in user', async () => {
    const asked: string[] = []
    const { app } = setup({
      workerFlags: async (_db, userId, projectId) => {
        asked.push(`${userId}:${projectId}`)
        return [{ id: 'run_stuck:c1', severity: 'danger', title: 'glot: a run has held an agent space for 4 h' }]
      },
    })
    const d = (await app.call('GET', '/v1/admin/projects/:id/home')).body.data!
    expect(asked).toEqual([`u1:${P}`])
    const needs = d.needsYou.data as Array<{ id: string; text: string; action: { to: string } }>
    expect(needs.find((n) => n.id === 'worker_run_stuck:c1')).toMatchObject({ text: expect.stringMatching(/^Local worker: glot: a run has held an agent space for 4 h\./), action: { to: `/pipeline?tab=workers&project=${P}` } })
    // A failed worker read is named, never shown as "no problems".
    const failing = setup({ workerFlags: async () => { throw new Error('work_lanes: timeout') } })
    expect((await failing.app.call('GET', '/v1/admin/projects/:id/home')).body.data!.partial).toEqual(['workers'])
  })

  it('Needs you tells an owner or admin how many lessons wait for their approval (ADR 0089 §11); a member is not asked', async () => {
    const { app, db } = setup()
    const lesson = (id: string, over: Record<string, unknown>) => ({ id, project_id: P, rule_text: id, retired_at: null, approved_at: null, ...over })
    db.tables.lessons = [
      lesson('l1', {}),
      lesson('l2', {}),
      lesson('l3', { approved_at: ago(60) }),
      lesson('l4', { retired_at: ago(60) }),
      lesson('l5', { project_id: 'other-project' }),
    ]
    const needsOf = async () =>
      ((await app.call('GET', '/v1/admin/projects/:id/home')).body.data!.needsYou.data as Array<{ id: string; text: string; count?: number; action: { to: string } }>)
        .find((n) => n.id === 'lessons_waiting')
    state.roles[P] = 'admin'
    expect(await needsOf()).toEqual({
      id: 'lessons_waiting',
      impact: 60,
      count: 2,
      text: '2 lessons are waiting for your approval before agents can use them.',
      action: { label: 'Review lessons', to: `/lessons?tab=lessons&project=${P}` },
    })
    state.roles[P] = 'member'
    expect(await needsOf()).toBeUndefined()
  })

  it('Fix these first (plan-simplicity Phase 1): root causes from the stored Health check, unconnected parts of a new app not among them', async () => {
    const at = '2026-10-27T11:00:00Z'
    const followups = followupKeyGap({ projectId: P, settings: { enabled: false, offReason: 'the Cursor key chosen for review follow-ups was deleted.', keyId: null } })
    const asked: string[] = []
    const { app } = setup({
      healthChecks: async (_db, project) => {
        asked.push(project.id)
        return [fromSetupGap(noRepoGap(P), at), fromSetupGap(deployGap(P, null, new Date(at)), at), fromSetupGap(followups, at)]
      },
    })
    const d = (await app.call('GET', '/v1/admin/projects/:id/home')).body.data!
    expect(asked).toEqual([P])
    expect(d.fixFirst.status).toBe('ok')
    expect((d.fixFirst.data as Array<{ id: string }>).map((f) => f.id)).toEqual(['review_followup_key'])
    // The hold group is not explained by it, so it stays in Needs you.
    expect((d.needsYou.data as Array<{ id: string }>).map((n) => n.id)).toContain('pipeline_hold')
    // Without the dependency (older deploys of this route), Home is as before.
    const plain = setup()
    expect((await plain.app.call('GET', '/v1/admin/projects/:id/home')).body.data!.fixFirst).toMatchObject({ status: 'ok', data: [] })
    // A failed read is named, never shown as "nothing to fix".
    const failing = setup({ healthChecks: async () => { throw new Error('setup_gap_results: timeout') } })
    const f = (await failing.app.call('GET', '/v1/admin/projects/:id/home')).body.data!
    expect(f.fixFirst.status).toBe('error')
    expect(f.partial).toEqual(['health'])
  })

  it('answers before the thumbnail table exists, falling back to the icon', async () => {
    const { app } = setup({ noThumbTable: true })
    state.firecrawl = { key: 'fc-own', source: 'byok' }
    const res = await app.call('GET', '/v1/admin/projects/:id/home')
    expect(res.status).toBe(200)
    expect(res.body.data!.app.data).toMatchObject({ thumbnail: null, thumbnailState: { available: false, canRefresh: false } })
    expect(state.background).toEqual([])
  })

  it('captures on view with the watch on and an own key; never on the platform key', async () => {
    const { app } = setup()
    state.firecrawl = { key: 'fc-platform', source: 'env' }
    await app.call('GET', '/v1/admin/projects/:id/home')
    expect(state.background).toEqual([])
    state.firecrawl = { key: 'fc-own', source: 'byok' }
    // Saving the Firecrawl key is a console write: it drops the worker's kept Home answers (MB-089).
    const { consoleWriteHappened } = await import('../../supabase/functions/_shared/console-write-hooks.ts')
    consoleWriteHappened()
    await app.call('GET', '/v1/admin/projects/:id/home')
    expect(state.background).toEqual(['home-thumbnail-auto'])
  })

  it('signs a stored thumbnail for the card', async () => {
    const { app, db } = setup()
    db.table('project_home_thumbnails').push({ project_id: P, storage_path: `${P}/home.png`, page_url: 'https://glot.it', captured_at: ago(1), last_attempt_at: ago(1), last_error: null })
    const res = await app.call('GET', '/v1/admin/projects/:id/home')
    expect(res.body.data!.app.data.thumbnail).toMatchObject({ url: `https://x.supabase.co/sign/${P}/home.png?token=t`, pageUrl: 'https://glot.it' })
  })
})

describe('GET /v1/admin/projects/:id/home: sections read side by side', () => {
  // Every table read waits READ ms; the pipeline read (the slowest on
  // production) waits PIPE ms. Read one after another, Home took the
  // pipeline plus four more rounds of reads; side by side it takes about
  // the pipeline alone.
  const READ = 40
  const PIPE = 300
  const slowPipeline = async (...args: unknown[]) => {
    await new Promise((r) => setTimeout(r, PIPE))
    return (routes.defaultProjectHomeDeps.readPipeline as (...a: unknown[]) => Promise<unknown>)(...args)
  }

  it('answers in about the slowest read, not the sum of the reads', async () => {
    const { app } = setup({ readDelayMs: () => READ, readPipeline: slowPipeline })
    // On a fake clock (setTimeout and performance): a loaded machine cannot move the answer.
    const { value: res, ms: took } = await fakeElapsed(() => app.call('GET', '/v1/admin/projects/:id/home'), 10)
    expect(res.status).toBe(200)
    const d = res.body.data!
    for (const k of ['app', 'health', 'release', 'sitemap', 'week', 'activity', 'access', 'needsYou']) expect(d[k].status, k).not.toBe('error')
    expect(d.partial).toEqual([])
    // Serial stages were PIPE + 4 × READ or more (≈ 500 ms measured); side by side ≈ PIPE.
    expect(took).toBeLessThan(PIPE + 2 * READ + 60)
    // Each section's time goes out for DevTools, the pipeline the slowest.
    const timing = Object.fromEntries(res.headers!['Server-Timing'].split(', ').map((p) => [p.split(';dur=')[0], Number(p.split(';dur=')[1])]))
    expect(Object.keys(timing)).toEqual(expect.arrayContaining(['pipeline', 'health', 'week', 'sitemap', 'access', 'total']))
    expect(timing.pipeline).toBeGreaterThanOrEqual(PIPE - 5)
    expect(timing.week).toBeLessThan(PIPE)
  })

  it('a slow failing section does not hold up or break the others', async () => {
    const { app } = setup({
      readDelayMs: (t) => (t === 'session_page_views' ? PIPE : READ),
      failRead: (t) => (t === 'session_page_views' ? 'session_page_views: timeout' : null),
    })
    const { value: res, ms: took } = await fakeElapsed(() => app.call('GET', '/v1/admin/projects/:id/home'), 10)
    const d = res.body.data!
    expect(d.sitemap.status).toBe('error')
    for (const k of ['health', 'release', 'week', 'activity', 'access']) expect(d[k].status, k).toBe('ok')
    expect(took).toBeLessThan(PIPE + 2 * READ + 60)
  })

  it('a read that never answers turns only its section into an error at the deadline', async () => {
    const { app } = setup({ readDelayMs: () => READ, readPipeline: () => new Promise(() => {}), sectionMs: 200, workerFlags: async () => [] })
    const { value: res, ms: took } = await fakeElapsed(() => app.call('GET', '/v1/admin/projects/:id/home'), 10)
    const d = res.body.data!
    expect(d.release.status).toBe('error')
    expect(d.release.error).toMatch(/took longer/)
    expect(d.partial).toEqual(['pipeline'])
    for (const k of ['health', 'week', 'activity', 'access', 'sitemap']) expect(d[k].status, k).toBe('ok')
    expect(took).toBeLessThan(200 + 2 * READ + 100)
  })
})

describe('POST /v1/admin/projects/:id/home/thumbnail', () => {
  it('refuses viewers and apps without their own Firecrawl key', async () => {
    const { app } = setup()
    state.roles[P] = 'viewer'
    expect((await app.call('POST', '/v1/admin/projects/:id/home/thumbnail')).status).toBe(403)
    state.roles[P] = 'member'
    state.firecrawl = { key: 'fc-platform', source: 'env' }
    const res = await app.call('POST', '/v1/admin/projects/:id/home/thumbnail')
    expect(res.status).toBe(409)
    expect(res.body.error?.code).toBe('FIRECRAWL_KEY_REQUIRED')
    expect(state.captures).toEqual([])
  })

  it('captures once, then waits out the 10-minute gap', async () => {
    const { app } = setup()
    state.firecrawl = { key: 'fc-own', source: 'byok' }
    const first = await app.call('POST', '/v1/admin/projects/:id/home/thumbnail')
    expect(first.status).toBe(200)
    expect(first.body.data).toMatchObject({ pageUrl: 'https://glot.it' })
    const second = await app.call('POST', '/v1/admin/projects/:id/home/thumbnail')
    expect(second.status).toBe(429)
    expect(state.captures).toEqual(['https://glot.it'])
  })
})

// ADR 0128: Home's First steps follow the starting point the caller picked, only for an app in the
// starting_point ring, and only for a goal the server knows.
describe('GET /v1/admin/projects/:id/home: starting point', () => {
  const signals = {
    activation: null,
    sdkInstalled: true,
    githubConnected: true,
    prCheckOn: true,
    prCheckPostedAt: null,
    prCheckScreens: false,
    prCheckBlock: false,
    nativeOriginAt: null,
    mcpOkAt: null,
    mcpFixContextAt: null,
    byokKey: false,
    workerSeenAt: null,
  }

  it('off for the app: no goal steps, even with a goal', async () => {
    const read = vi.fn(async () => signals)
    const { app } = setup({ startingPointOn: false, goalSignals: read })
    state.query = { goal: 'pr_check' }
    const d = (await app.call('GET', '/v1/admin/projects/:id/home')).body.data!
    expect(d.startingPoint).toBe(false)
    expect(d.firstSteps).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it("on with ?goal=pr_check: that goal's rows, next is the first open required one", async () => {
    const read = vi.fn(async (..._a: unknown[]) => signals)
    const { app } = setup({ startingPointOn: true, goalSignals: read })
    state.query = { goal: 'pr_check' }
    const d = (await app.call('GET', '/v1/admin/projects/:id/home')).body.data!
    expect(d.startingPoint).toBe(true)
    expect(d.firstSteps.goal).toBe('pr_check')
    expect(d.firstSteps.rows.map((r: { id: string }) => r.id)).toEqual(['github', 'check_on', 'check_posted', 'check_screens', 'check_block'])
    expect(d.firstSteps.next).toBe('check_posted')
    expect(d.firstSteps.complete).toBe(false)
    // Home's own SDK signal and the app's key ids reach the loader; only the goal's reads run.
    expect(read.mock.calls[0]![1]).toMatchObject({ projectId: P, sdkInstalled: true })
    expect(read.mock.calls[0]![2]).toBe('pr_check')
  })

  it('on with no goal or an unknown one: no goal steps (the A1-A3 rows stay)', async () => {
    const read = vi.fn(async () => signals)
    const { app } = setup({ startingPointOn: true, goalSignals: read })
    for (const q of [{}, { goal: 'admin' }]) {
      state.query = q
      const d = (await app.call('GET', '/v1/admin/projects/:id/home')).body.data!
      expect(d.startingPoint).toBe(true)
      expect(d.firstSteps).toBeNull()
    }
    expect(read).not.toHaveBeenCalled()
  })

  it('a failed signal read leaves no goal steps and Home still answers', async () => {
    const { app } = setup({ startingPointOn: true, goalSignals: async () => { throw new Error('pr_checks: timeout') } })
    state.query = { goal: 'agent' }
    const res = await app.call('GET', '/v1/admin/projects/:id/home')
    expect(res.status).toBe(200)
    expect(res.body.data!.firstSteps).toBeNull()
  })
})

// MB-089: one Home answer per (user, app, query) is kept 10 s on the worker; access is checked on
// every call; another user never gets it; a console write on the worker drops it.
describe('GET /home: the 10 s memo', () => {
  const reads = (db: FakeDb) => vi.spyOn(db, 'from')

  it('a second call inside 10 s reads nothing; after 10 s it reads again', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-07T02:00:00Z'))
    try {
      const { app, db } = setup()
      const from = reads(db)
      const first = await app.call('GET', '/v1/admin/projects/:id/home')
      expect(first.status).toBe(200)
      const afterFirst = from.mock.calls.length
      expect(afterFirst).toBeGreaterThan(5)
      vi.setSystemTime(new Date('2026-12-07T02:00:09Z'))
      const second = await app.call('GET', '/v1/admin/projects/:id/home')
      expect(second.body).toEqual(first.body)
      // Only the access check's own project row is read again (projectFor runs on every call).
      expect(from.mock.calls.length).toBe(afterFirst + 1)
      vi.setSystemTime(new Date('2026-12-07T02:00:10Z'))
      await app.call('GET', '/v1/admin/projects/:id/home')
      expect(from.mock.calls.length).toBeGreaterThan(afterFirst)
    } finally {
      vi.useRealTimers()
    }
  })

  it('another user is never served the answer kept for the first', async () => {
    const { app, db } = setup()
    const from = reads(db)
    await app.call('GET', '/v1/admin/projects/:id/home')
    const afterFirst = from.mock.calls.length
    state.userId = 'u2'
    await app.call('GET', '/v1/admin/projects/:id/home')
    expect(from.mock.calls.length).toBeGreaterThan(afterFirst)
  })

  it('access is checked on every call: a member removed inside 10 s gets 404, not the kept answer', async () => {
    const { app } = setup()
    expect((await app.call('GET', '/v1/admin/projects/:id/home')).status).toBe(200)
    state.accessible = []
    expect((await app.call('GET', '/v1/admin/projects/:id/home')).status).toBe(404)
  })

  it('a console write on the worker drops the kept answer', async () => {
    const { consoleWriteHappened } = await import('../../supabase/functions/_shared/console-write-hooks.ts')
    const { app, db } = setup()
    const from = reads(db)
    await app.call('GET', '/v1/admin/projects/:id/home')
    const afterFirst = from.mock.calls.length
    consoleWriteHappened()
    await app.call('GET', '/v1/admin/projects/:id/home')
    expect(from.mock.calls.length).toBeGreaterThan(afterFirst)
  })
})

// MB-089 budget: one Home load on this seed costs 42 PostgREST reads (every db.from and rpc;
// 62 before the 14-day window counts came from one series read and the open bugs from one read). The pipeline read and the access RPC
// are mocked here, so a live load costs more. A repeat inside the 10 s memo costs 1 (the access
// check's project row). The number lives in scripts/console-read-budget.json (HOME_READS);
// apps/admin/src/lib/realtimeBudget.test.ts multiplies reloads by it: keep HOME_READS_PER_LOAD
// there equal. A section that adds reads must update both.
// MB-089: counts inside the 14-day window come from the series rows; a capped series falls back
// to the head counts. Both paths must give Home the same answer.
describe('GET /home: window counts from the series rows', () => {
  it('the series path and the head-count path give the same numbers', async () => {
    const fromSeries = (await setup().app.call('GET', '/v1/admin/projects/:id/home')).body.data!
    const fromCounts = (await setup({ seriesRowCap: 1 }).app.call('GET', '/v1/admin/projects/:id/home')).body.data!
    // The whole answer (errors, waiting, week, activity) except the sparklines, which a capped series
    // drops by design (the cap of 1 here).
    const noDaily = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x) => (k === 'daily' ? undefined : x)))
    expect(noDaily(fromSeries)).toEqual(noDaily(fromCounts))
    expect(JSON.stringify(fromSeries)).toContain('daily')
  })

  it('the head-count fallback reads more: the series saves the window counts', async () => {
    const reads = async (cap?: number) => {
      const { app, db } = setup(cap ? { seriesRowCap: cap } : {})
      const from = vi.spyOn(db, 'from')
      await app.call('GET', '/v1/admin/projects/:id/home')
      return from.mock.calls.length
    }
    expect(await reads(1)).toBeGreaterThan((await reads()) + 15)
  })
})

describe('GET /home: one read where two said the same (MB-089)', () => {
  /** Each read's table and select, as the service client would send it. */
  function selects(db: FakeDb) {
    const seen: Array<{ table: string; columns: string }> = []
    const from = db.from.bind(db)
    vi.spyOn(db, 'from').mockImplementation((table: string) => {
      const q = from(table) as unknown as { select: (c: string, o?: unknown) => unknown }
      const select = q.select.bind(q)
      q.select = (c: string, o?: unknown) => {
        seen.push({ table, columns: c })
        return select(c, o)
      }
      return q as never
    })
    return seen
  }
  /** A database before a migration: a select naming `column` answers 42703. */
  function without(db: FakeDb, column: string) {
    const from = db.from.bind(db)
    vi.spyOn(db, 'from').mockImplementation((table: string) => {
      const q = from(table) as unknown as { select: (c: string, o?: unknown) => unknown }
      const select = q.select.bind(q)
      q.select = (c: string, o?: unknown) => (c.includes(column) ? from('__missing_column__').select(c, o) : select(c, o))
      return q as never
    })
  }

  it('reads the live-site flag with the project, and the revoked keys with the keys', async () => {
    const { app, db } = setup()
    ;(db.tables.projects as Array<Record<string, unknown>>)[0].no_live_site = true
    db.tables.site_watches = []
    ;(db.tables.project_api_keys as Array<Record<string, unknown>>)[1].revoked_seen_at = ago(0.5)
    const seen = selects(db)
    const res = await app.call('GET', '/v1/admin/projects/:id/home')
    expect(res.status).toBe(200)
    expect(seen.filter((r) => r.table === 'projects' && r.columns.trim() === 'no_live_site')).toEqual([])
    expect(seen.filter((r) => r.table === 'project_api_keys')).toHaveLength(1)
    const d = res.body.data!
    const health = Object.fromEntries((d.health.data as Array<{ id: string }>).map((h) => [h.id, h])) as Record<string, { headline: string; liveSite?: string }>
    expect(health.site.liveSite).toBe('none')
    expect(health.sdk.headline).toBe('A revoked key is still in use')
  })

  for (const column of ['no_live_site', 'revoked_seen_at']) {
    it(`a database without ${column} still answers Home, losing only that line`, async () => {
      const { app, db } = setup({ failRead: (t) => (t === '__missing_column__' ? { code: '42703', message: `column ${column} does not exist` } : null) })
      ;(db.tables.projects as Array<Record<string, unknown>>)[0].no_live_site = true
      db.tables.site_watches = []
      without(db, column)
      const res = await app.call('GET', '/v1/admin/projects/:id/home')
      expect(res.status).toBe(200)
      const d = res.body.data!
      const health = Object.fromEntries((d.health.data as Array<{ id: string }>).map((h) => [h.id, h])) as Record<string, { headline: string; status: string; liveSite?: string }>
      // Only the line that needs the column is lost; the SDK tile still reads its keys.
      expect(health.sdk.status).not.toBe('error')
      expect(health.sdk.headline).not.toMatch(/took longer|project_api_keys/)
      if (column === 'no_live_site') expect(health.site.liveSite).not.toBe('none')
      else expect(health.site.liveSite).toBe('none')
    })
  }
})

const ORG = '3000000c-0000-4000-8000-000000000000'

/** Home's Needs you and the Connections fix-agent row, for one seeded app. */
async function homeAndConnections(keys: Array<Record<string, unknown>>) {
  const noAgent = {
    id: 'autofix_no_agent', stage: 'review', tone: 'stuck', label: '1 app: auto-fix is on but has no Cursor key to start fixes', count: 1, oldestAt: null, actions: [], settings: null,
    items: [{ id: P, projectId: P, reportId: null, title: 'glot.it', repo: null, prNumber: null, prUrl: null, queueId: null, since: ago(48), lastError: 'Automatic fixes are stopped. No Cursor key can start fixes.', lastEventAt: null, lastEventLabel: null, failingChecks: [], review: null, blocked: {}, repairs: ['Add a Cursor key that can open the repo.'] }],
  }
  const { app, db } = setup({ readPipeline: async () => ({ stages: [{ id: 'review', label: 'Reviewed', count: 1, stuck: 1, oldestAt: null, groups: [noAgent] }], trains: [] }) })
  ;(db.tables.projects as Array<Record<string, unknown>>)[0].organization_id = ORG
  db.tables.project_settings = [{ project_id: P, autofix_mode: 'on_request', autofix_enabled: true, autofix_agent: 'cursor_cloud', github_repo_url: null }]
  ;(db.tables.project_repos as Array<Record<string, unknown>>)[0].github_app_installation_id = 5
  db.tables.byok_keys = keys
  connections.registerConnectionsRoutes(app as never)
  const home = await app.call('GET', '/v1/admin/projects/:id/home')
  const conn = await app.call('GET', '/v1/admin/connections')
  const needs = (home.body.data!.needsYou.data as Array<{ id: string }>).map((n) => n.id)
  const row = (conn.body.data!.apps as Array<{ projectId: string; fixAgent: { state: string; reason: string } }>).find((a) => a.projectId === P)
  return { homeStatus: home.status, status: conn.status, needs, fixAgent: row!.fixAgent, needsAttention: conn.body.data!.needsAttention as number }
}

describe('Home readiness and Connections', () => {
  it('agree for the same app when a serving Cursor key is seeded', async () => {
    const without = await homeAndConnections([])
    expect(without.homeStatus).toBe(200)
    expect(without.status).toBe(200)
    expect(without.needs).toContain('pipeline_autofix_no_agent')
    expect(without.fixAgent.state).toBe('problem')
    // The header pill is this count from the same endpoint.
    expect(without.needsAttention).toBe(1)

    const teamKey = {
      provider_slug: 'cursor', project_id: null, organization_id: ORG, owner_user_id: null,
      status: 'active', test_status: 'ok', exhausted_until: null, cooldown_until: null, expires_at: null,
    }
    const withKey = await homeAndConnections([teamKey])
    expect(withKey.needs).not.toContain('pipeline_autofix_no_agent')
    expect(withKey.fixAgent).toMatchObject({ state: 'ok', reason: 'Cursor can fix bugs.' })
    expect(withKey.needsAttention).toBe(0)
  })

  it('an expired, cooling, or untested Cursor key keeps Home\'s warning and the header count', async () => {
    const base = {
      provider_slug: 'cursor', project_id: P, organization_id: null, owner_user_id: null,
      status: 'active', test_status: 'ok', exhausted_until: null, cooldown_until: null, expires_at: null,
    }
    const keys = [
      { ...base, expires_at: '2020-01-01T00:00:00Z' },
      { ...base, cooldown_until: '2999-01-01T00:00:00Z' },
      { ...base, test_status: null },
    ]
    for (const key of keys) {
      const r = await homeAndConnections([key])
      expect(r.needs).toContain('pipeline_autofix_no_agent')
      expect(r.fixAgent.state).toBe('problem')
      expect(r.needsAttention).toBe(1)
    }
  })

  it('agree when inactive keys would fill a shared cap ahead of the Working project key', async () => {
    const inactive = Array.from({ length: 500 }, (_, i) => ({
      provider_slug: 'cursor', project_id: P, organization_id: null, owner_user_id: null,
      status: 'disabled', test_status: 'ok', exhausted_until: null, id: `off-${i}`,
    }))
    const active = {
      provider_slug: 'cursor', project_id: P, organization_id: null, owner_user_id: null,
      status: 'active', test_status: 'ok', exhausted_until: null, cooldown_until: null, expires_at: null,
    }
    const r = await homeAndConnections([...inactive, active])
    expect(r.needs).not.toContain('pipeline_autofix_no_agent')
    expect(r.fixAgent.state).toBe('ok')
  })

  it('an online worker or a Claude Code probe does not clear Home\'s missing Cursor key', async () => {
    const noAgent = {
      id: 'autofix_no_agent', stage: 'review', tone: 'stuck', label: '1 app: auto-fix is on but has no Cursor key to start fixes', count: 1, oldestAt: null, actions: [], settings: null,
      items: [{ id: P, projectId: P, reportId: null, title: 'glot.it', repo: null, prNumber: null, prUrl: null, queueId: null, since: ago(48), lastError: 'Automatic fixes are stopped. No Cursor key can start fixes.', lastEventAt: null, lastEventLabel: null, failingChecks: [], review: null, blocked: {}, repairs: ['Add a Cursor key that can open the repo.'] }],
    }
    const readPipeline = async () => ({
      stages: [{ id: 'review', label: 'Reviewed', count: 1, stuck: 1, oldestAt: null, groups: [noAgent] }],
      trains: [],
    })
    const { app, db } = setup({
      readPipeline,
      rpc: (fn) => (fn === 'integration_health_rollup'
        ? [{ project_id: P, kind: 'claude_code_agent', last_status: 'ok', last_at: '2026-12-09T00:00:00Z', ok_count: 1, total_count: 1 }]
        : null),
    })
    db.tables.project_settings = [{ project_id: P, autofix_mode: 'on_request', autofix_enabled: true, autofix_agent: 'cursor_cloud', github_repo_url: null }]
    ;(db.tables.project_repos as Array<Record<string, unknown>>)[0].github_app_installation_id = 5
    db.tables.byok_keys = []
    db.tables.work_lanes = [{ project_id: P, host_id: 'h1' }]
    db.tables.work_hosts = [{ id: 'h1', last_heartbeat_at: new Date().toISOString(), revoked_at: null }]
    connections.registerConnectionsRoutes(app as never)
    const home = await app.call('GET', '/v1/admin/projects/:id/home')
    const from = vi.spyOn(db, 'from')
    const conn = await app.call('GET', '/v1/admin/connections')
    const needs = (home.body.data!.needsYou.data as Array<{ id: string }>).map((n) => n.id)
    const row = (conn.body.data!.apps as Array<{ fixAgent: { state: string; reason: string } }>)[0]
    expect(needs).toContain('pipeline_autofix_no_agent')
    expect(row!.fixAgent).toMatchObject({
      state: 'problem',
      reason: 'Your own worker is online. Claude Code can fix bugs. No Cursor key can start fixes.',
    })
    expect(conn.body.data!.needsAttention).toBe(1)
    expect(from.mock.calls.filter((c) => c[0] === 'byok_keys')).toHaveLength(1)
  })

  it('the header reads Cursor keys once for every app whose line depends on them', async () => {
    const B = '4000000b-0000-4000-8000-000000000000'
    const C = '5000000b-0000-4000-8000-000000000000'
    const orgB = '6000000c-0000-4000-8000-000000000000'
    const { app, db } = setup()
    const projects = db.tables.projects as Array<Record<string, unknown>>
    projects.push(
      { id: B, name: 'Beta', organization_id: orgB, owner_id: 'u1' },
      { id: C, name: 'Gamma', organization_id: null, owner_id: 'u1' },
    )
    db.tables.project_settings = [
      { project_id: P, autofix_enabled: true, autofix_agent: 'cursor_cloud' },
      { project_id: B, autofix_enabled: true, autofix_agent: 'cursor_cloud' },
      { project_id: C, autofix_enabled: true, autofix_agent: 'claude_code' },
    ]
    db.tables.byok_keys = [
      ...Array.from({ length: 500 }, (_, i) => ({
        provider_slug: 'cursor', project_id: `other-${i}`, organization_id: null, owner_user_id: null,
        status: 'active', test_status: 'ok', exhausted_until: null,
      })),
      { provider_slug: 'cursor', project_id: P, organization_id: null, owner_user_id: null, status: 'active', test_status: 'ok', exhausted_until: null, cooldown_until: null, expires_at: null },
      { provider_slug: 'cursor', project_id: null, organization_id: orgB, owner_user_id: null, status: 'active', test_status: 'ok', exhausted_until: null, cooldown_until: null, expires_at: null },
    ]
    state.accessible = [P, B, C]
    connections.registerConnectionsRoutes(app as never)
    const from = vi.spyOn(db, 'from')
    const res = await app.call('GET', '/v1/admin/connections')
    expect(res.status).toBe(200)
    expect(from.mock.calls.filter((c) => c[0] === 'byok_keys')).toHaveLength(1)
    const apps = res.body.data!.apps as Array<{ projectId: string; fixAgent: { state: string } }>
    expect(apps.find((a) => a.projectId === P)!.fixAgent.state).toBe('ok')
    expect(apps.find((a) => a.projectId === B)!.fixAgent.state).toBe('ok')
    expect(apps.find((a) => a.projectId === C)!.fixAgent.state).toBe('problem')

    from.mockClear()
    db.tables.project_settings = [
      { project_id: P, autofix_enabled: true, autofix_agent: 'claude_code' },
      { project_id: B, autofix_enabled: false, autofix_agent: 'cursor_cloud' },
      { project_id: C, autofix_enabled: true, autofix_agent: 'github_cloud_agent' },
    ]
    const skipped = await app.call('GET', '/v1/admin/connections')
    expect(skipped.status).toBe(200)
    expect(from.mock.calls.filter((c) => c[0] === 'byok_keys')).toHaveLength(0)
  })

  it('a failed integration-health read still checks the Cursor key', async () => {
    const { app, db } = setup({ rpcError: (fn) => (fn === 'integration_health_rollup' ? { code: 'XX000', message: 'timeout' } : null) })
    db.tables.project_settings = [{ project_id: P, autofix_enabled: true, autofix_agent: 'cursor_cloud' }]
    ;(db.tables.project_repos as Array<Record<string, unknown>>)[0].github_app_installation_id = 5
    db.tables.byok_keys = [{
      provider_slug: 'cursor', project_id: P, organization_id: null, owner_user_id: null,
      status: 'active', test_status: 'ok', exhausted_until: null, cooldown_until: null, expires_at: null,
    }]
    connections.registerConnectionsRoutes(app as never)
    const from = vi.spyOn(db, 'from')
    const res = await app.call('GET', '/v1/admin/connections')
    expect(res.status).toBe(200)
    expect(from.mock.calls.filter((c) => c[0] === 'byok_keys')).toHaveLength(1)
    const row = (res.body.data!.apps as Array<{ github: { state: string }; fixAgent: { state: string; reason: string } }>)[0]
    expect(row!.github.state).toBe('unknown')
    expect(row!.github.reason).toMatch(/^Not checked:/)
    expect(row!.fixAgent).toMatchObject({ state: 'ok', reason: 'Cursor can fix bugs.' })
    expect(res.body.data!.checks).toEqual({ health: 'not_checked', workers: 'ok' })
  })

  it('a failed health read with nothing depending on it is Not checked, not a quiet ok', async () => {
    const { app, db } = setup({ rpcError: (fn) => (fn === 'integration_health_rollup' ? { code: 'XX000', message: 'timeout' } : null) })
    db.tables.project_repos = []
    db.tables.project_settings = [{ project_id: P, autofix_enabled: true, autofix_agent: 'cursor_cloud', github_repo_url: null, sentry_org_slug: null, sentry_auth_token_ref: null }]
    db.tables.byok_keys = [{
      provider_slug: 'cursor', project_id: P, organization_id: null, owner_user_id: null,
      status: 'active', test_status: 'ok', exhausted_until: null, cooldown_until: null, expires_at: null,
    }]
    db.tables.work_lanes = [{ project_id: P, host_id: 'h1' }]
    db.tables.work_hosts = [{ id: 'h1', last_heartbeat_at: new Date().toISOString(), revoked_at: null }]
    connections.registerConnectionsRoutes(app as never)
    const res = await app.call('GET', '/v1/admin/connections')
    expect(res.status).toBe(200)
    const row = (res.body.data!.apps as Array<{ github: { state: string }; sentry: { state: string }; fixAgent: { state: string } }>)[0]
    expect(row!.github.state).toBe('off')
    expect(row!.sentry.state).toBe('off')
    expect(row!.fixAgent.state).toBe('ok')
    expect(res.body.data!.needsAttention).toBe(0)
    expect(res.body.data!.checks).toEqual({ health: 'not_checked', workers: 'ok' })
  })

  it('a failed worker read is not proof that no worker is online', async () => {
    const { app, db } = setup({ failRead: (t) => (t === 'work_hosts' ? 'timeout' : null) })
    db.tables.project_settings = [{ project_id: P, autofix_enabled: true, autofix_agent: 'cursor_cloud' }]
    ;(db.tables.project_repos as Array<Record<string, unknown>>)[0].github_app_installation_id = 5
    db.tables.work_lanes = [{ project_id: P, host_id: 'h1' }]
    db.tables.byok_keys = []
    connections.registerConnectionsRoutes(app as never)
    const missing = await app.call('GET', '/v1/admin/connections')
    expect(missing.status).toBe(200)
    const missingRow = (missing.body.data!.apps as Array<{ github: { state: string }; fixAgent: { state: string } }>)[0]
    expect(missingRow!.github.state).toBe('ok')
    expect(missingRow!.fixAgent).toMatchObject({ state: 'problem', reason: 'Auto-fix is on, but no fix agent is set up.' })
    expect(missing.body.data!.needsAttention).toBe(1)
    expect(missing.body.data!.checks).toEqual({ health: 'ok', workers: 'not_checked' })

    db.tables.byok_keys = [{
      provider_slug: 'cursor', project_id: P, organization_id: null, owner_user_id: null,
      status: 'active', test_status: 'ok', exhausted_until: null, cooldown_until: null, expires_at: null,
    }]
    const withKey = await app.call('GET', '/v1/admin/connections')
    expect((withKey.body.data!.apps as Array<{ fixAgent: { state: string; reason: string } }>)[0]!.fixAgent).toMatchObject({ state: 'ok', reason: 'Cursor can fix bugs.' })
    // The key serves, so the count is a confirmed zero. The header still sees the worker check that did not finish.
    expect(withKey.body.data!.needsAttention).toBe(0)
    expect(withKey.body.data!.checks).toEqual({ health: 'ok', workers: 'not_checked' })
  })

  it('a failed Cursor key read keeps the other connection rows and marks the fix agent unknown', async () => {
    const { app, db } = setup({ failRead: (t) => (t === 'byok_keys' ? 'timeout' : null) })
    db.tables.project_settings = [{ project_id: P, autofix_enabled: true, autofix_agent: 'cursor_cloud' }]
    ;(db.tables.project_repos as Array<Record<string, unknown>>)[0].github_app_installation_id = 5
    connections.registerConnectionsRoutes(app as never)
    const res = await app.call('GET', '/v1/admin/connections')
    expect(res.status).toBe(200)
    const row = (res.body.data!.apps as Array<{ github: { state: string }; sentry: { state: string }; fixAgent: { state: string; reason: string } }>)[0]
    expect(row.github.state).toBe('ok')
    expect(row.sentry.state).toBe('off')
    expect(row.fixAgent).toMatchObject({ state: 'unknown', reason: 'Not checked: Mushi could not read the Cursor key.' })
    expect(res.body.data!.checks).toEqual({ health: 'ok', workers: 'ok' })
  })

  it('a failed host lookup does not clear a missing Cursor key', async () => {
    const B = '4000000b-0000-4000-8000-000000000000'
    const { app, db } = setup({ failRead: (t) => (t === 'work_hosts' ? 'timeout' : null) })
    const projects = db.tables.projects as Array<Record<string, unknown>>
    projects.push({ id: B, name: 'Beta', organization_id: null, owner_id: 'u1' })
    db.tables.project_settings = [
      { project_id: P, autofix_enabled: true, autofix_agent: 'cursor_cloud' },
      { project_id: B, autofix_enabled: true, autofix_agent: 'cursor_cloud' },
    ]
    db.tables.project_repos = [
      { project_id: P, repo_url: 'https://github.com/acme/alpha', is_primary: true, github_app_installation_id: 5 },
      { project_id: B, repo_url: 'https://github.com/acme/beta', is_primary: true, github_app_installation_id: 6 },
    ]
    db.tables.work_lanes = [{ project_id: P, host_id: 'h1' }]
    db.tables.byok_keys = []
    state.accessible = [P, B]
    connections.registerConnectionsRoutes(app as never)
    const res = await app.call('GET', '/v1/admin/connections')
    expect(res.status).toBe(200)
    const apps = res.body.data!.apps as Array<{ projectId: string; fixAgent: { state: string; reason: string }; needsAttention: boolean }>
    expect(apps.find((a) => a.projectId === P)!.fixAgent).toMatchObject({ state: 'problem', reason: 'Auto-fix is on, but no fix agent is set up.' })
    expect(apps.find((a) => a.projectId === B)!.fixAgent.state).toBe('problem')
    expect(res.body.data!.needsAttention).toBe(2)
    expect(res.body.data!.checks).toEqual({ health: 'ok', workers: 'not_checked' })
  })

  it('a full key page does not hide the next app\'s Cursor key', async () => {
    const { CURSOR_KEY_PAGE_ROWS } = await import('../../supabase/functions/_shared/fix-availability.ts')
    const B = '4000000b-0000-4000-8000-000000000000'
    const { app, db } = setup({ maxRows: CURSOR_KEY_PAGE_ROWS })
    const projects = db.tables.projects as Array<Record<string, unknown>>
    projects.push({ id: B, name: 'Beta', organization_id: null, owner_id: 'u1' })
    db.tables.project_settings = [
      { project_id: P, autofix_enabled: true, autofix_agent: 'cursor_cloud' },
      { project_id: B, autofix_enabled: true, autofix_agent: 'cursor_cloud' },
    ]
    db.tables.project_repos = [
      { project_id: P, repo_url: 'https://github.com/acme/alpha', is_primary: true, github_app_installation_id: 5 },
      { project_id: B, repo_url: 'https://github.com/acme/beta', is_primary: true, github_app_installation_id: 6 },
    ]
    db.tables.byok_keys = [
      ...Array.from({ length: CURSOR_KEY_PAGE_ROWS }, (_, i) => ({
        id: String(i).padStart(6, '0'),
        provider_slug: 'cursor', project_id: P, organization_id: null, owner_user_id: null,
        status: 'active', test_status: 'ok', exhausted_until: null,
      })),
      {
        id: String(CURSOR_KEY_PAGE_ROWS).padStart(6, '0'),
        provider_slug: 'cursor', project_id: B, organization_id: null, owner_user_id: null,
        status: 'active', test_status: 'ok', exhausted_until: null, cooldown_until: null, expires_at: null,
      },
    ]
    state.accessible = [P, B]
    connections.registerConnectionsRoutes(app as never)
    const from = vi.spyOn(db, 'from')
    const res = await app.call('GET', '/v1/admin/connections')
    expect(res.status).toBe(200)
    const apps = res.body.data!.apps as Array<{ projectId: string; fixAgent: { state: string } }>
    expect(apps.find((a) => a.projectId === P)!.fixAgent.state).toBe('ok')
    expect(apps.find((a) => a.projectId === B)!.fixAgent.state).toBe('ok')
    expect(from.mock.calls.filter((c) => c[0] === 'byok_keys').length).toBeGreaterThan(1)
  })
})

describe('GET /home: reads per load (budget)', () => {
  it('one load costs HOME_READS (42) reads on the seed, its access lookup included; a repeat inside 10 s costs 1', async () => {
    const { HOME_READS } = await import('./__fixtures__/console-read-budget.ts')
    const { app, db } = setup()
    const from = vi.spyOn(db, 'from')
    const rpc = vi.spyOn(db, 'rpc')
    await app.call('GET', '/v1/admin/projects/:id/home')
    const cold = from.mock.calls.length + rpc.mock.calls.length
    // The access check is mocked in this file: one lookup on every console request (lead 2026-12-07).
    expect(cold + 1).toBe(HOME_READS)
    await app.call('GET', '/v1/admin/projects/:id/home')
    expect(from.mock.calls.length + rpc.mock.calls.length - cold).toBe(1)
  })
})
