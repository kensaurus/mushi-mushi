/**
 * FILE: shell-read-budget.test.ts
 * PURPOSE: MB-089: PostgREST requests per console hard navigation, measured through the real
 *          handlers on an in-memory database (counting-db.ts: identical reads inside one fan-out
 *          go out once, as the service client sends them).
 *
 * A hard navigation loads the shell batch (GET /v1/admin/workspace/shell), the sidebar counts
 * (nav-meta) and the activity feed; a page adds its own (Home: project-home-routes.test.ts pins
 * HOME_READS). The numbers are a ratchet: a change that adds reads fails here and must update
 * scripts/console-read-budget.json on purpose. Requests carry the team and app headers, as the
 * console sends them. Until r14 nav-meta was a figure from old logs (30), and privacy-status and billing were
 * not counted, so the earlier totals (79, 123) were too low.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { countReads, type ReadCounter } from './__stubs__/counting-db.ts'
import { HOME_READS, NAVIGATION, READ_BUDGET_GOAL, SHELL_READS } from './__fixtures__/console-read-budget.ts'

vi.stubGlobal('Deno', { env: { get: () => undefined } })

const state = vi.hoisted(() => ({ db: null as unknown, userId: 'u1' }))
const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {}, reportMessage: () => {} }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', state.userId)
    c.set('userEmail', 'owner@example.com')
    // As jwtAuth runs a console read: access is read afresh, once per request.
    const { runAsConsoleRead } = await import('../../supabase/functions/_shared/request-access-scope.ts')
    await runAsConsoleRead(state.userId, next)
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, requireAuth: pass }
})

const O = '0000000a-0000-4000-8000-000000000000'
const P1 = '1000000a-0000-4000-8000-000000000000'
const P2 = '2000000a-0000-4000-8000-000000000000'

function seed() {
  const now = '2026-12-07T00:00:00Z'
  return {
    organizations: [{ id: O, name: 'Acme', slug: 'acme', created_at: now }],
    // `organizations`: what GET /v1/org's `organizations!inner(...)` embed returns (the fake returns
    // rows as stored). Without it the user's own team read as a team of an app they are not on.
    organization_members: [{ organization_id: O, user_id: 'u1', role: 'owner', created_at: now, organizations: { id: O, name: 'Acme', slug: 'acme', created_at: now } }],
    projects: [
      { id: P1, name: 'Web', organization_id: O, owner_id: 'u1', created_at: now },
      { id: P2, name: 'Mobile', organization_id: O, owner_id: 'u1', created_at: now },
    ],
    project_members: [{ project_id: P1, user_id: 'u1', role: 'owner' }],
    project_settings: [{ project_id: P1 }, { project_id: P2 }],
    project_api_keys: [{ id: 'k1', project_id: P1, is_active: true, created_at: now, scopes: ['report:write'] }],
    reports: [
      { id: 'r1', project_id: P1, status: 'new', severity: 'high', created_at: now },
      { id: 'r2', project_id: P1, status: 'fixed', severity: 'low', created_at: now },
    ],
    fix_attempts: [{ id: 'f1', project_id: P1, report_id: 'r1', status: 'completed', created_at: now }],
    fix_events: [{ id: 'e1', project_id: P1, fix_attempt_id: 'f1', kind: 'pr_opened', created_at: now }],
  }
}

let app: Hono
let db: FakeDb
let counter: ReadCounter

beforeAll(async () => {
  const [crud, setup, ent, org, repo, dash, reports, ops, queue, judge, settings, research, billing, evolution, nav] = await Promise.all([
    import('../../supabase/functions/api/routes/projects-crud.ts'),
    import('../../supabase/functions/api/routes/onboarding-setup.ts'),
    import('../../supabase/functions/api/routes/modernization-health-super.ts'),
    import('../../supabase/functions/api/routes/organizations.ts'),
    import('../../supabase/functions/api/routes/query-fixes-repo.ts'),
    import('../../supabase/functions/api/routes/dashboard.ts'),
    import('../../supabase/functions/api/routes/reports.ts'),
    import('../../supabase/functions/api/routes/admin-ops.ts'),
    import('../../supabase/functions/api/routes/queue.ts'),
    import('../../supabase/functions/api/routes/judge.ts'),
    import('../../supabase/functions/api/routes/settings-research.ts'),
    // Research moved to research.ts (served by api-repo) on 2026-12-14; nav-meta still reads its stats.
    import('../../supabase/functions/api/routes/research.ts'),
    import('../../supabase/functions/api/routes/billing.ts'),
    import('../../supabase/functions/api/routes/evolution.ts'),
    import('../../supabase/functions/api/routes/workspace-nav-meta.ts'),
  ])
  app = new Hono()
  for (const mod of [crud, setup, ent, org, repo, dash, reports, ops, queue, judge, settings, research, billing, evolution, nav]) {
    for (const [name, register] of Object.entries(mod)) {
      if (/^register.*Routes$/.test(name)) (register as (a: never) => void)(app as never)
    }
  }
})

/**
 * The batch RPCs the shell paths call, answered as production answers them: console_project_counts
 * (20261016100100), project_latest_reports (20261130120000) and billing_llm_cost_by_project are live, so a load sends one call
 * each, not the per-project head counts and reads they fall back to on a database without them.
 */
function liveRpc(fn: string, args: Record<string, unknown>): unknown {
  const ids = (args.p_project_ids as string[] | undefined) ?? []
  if (fn === 'mushi_accessible_project_ids') return access
  if (fn === 'project_access_role') return access.includes(args.p_project_id as string) ? 'member' : null
  if (fn === 'console_project_counts') {
    return ids.map((pid) => ({ project_id: pid, report_count: 0, fix_count: 0, merged_fix_count: 0, indexed_file_count: 0 }))
  }
  if (fn === 'project_latest_reports') {
    return ids.map((pid) => ({ project_id: pid, last_report_at: null, stamped_at: null, sdk_package: null, sdk_version: null }))
  }
  if (fn === 'billing_llm_cost_by_project') return []
  return null
}

let access = [P1, P2]
let rpcMode: 'live' | 'none' = 'live'

beforeEach(() => {
  rpcMode = 'live'
  access = [P1, P2]
  db = makeFakeDb(seed(), {
    rpc: (fn, args) => (rpcMode === 'live' ? liveRpc(fn, args) : fn === 'mushi_accessible_project_ids' ? access : null),
  })
  const counted = countReads(db)
  counter = counted.counter
  state.db = counted.db
})

const HEADERS = { Authorization: 'Bearer t', 'X-Mushi-Org-Id': O, 'X-Mushi-Project-Id': P1 }

/** What one GET costs, sent the way the console sends it. */
async function readsFor(path: string, headers: Record<string, string> = HEADERS) {
  counter.reset()
  const res = await app.request(path, { headers })
  const text = await res.text()
  return { status: res.status, text, raw: counter.raw(), coalesced: counter.coalesced() }
}

/**
 * The same on a warm worker: per-worker caches (release flags, the key probes) are filled first, so
 * the number does not depend on which test ran before.
 */
async function warmReadsFor(path: string, headers: Record<string, string> = HEADERS) {
  await readsFor(path, headers)
  return readsFor(path, headers)
}

/** Each shell read with the headers its scope takes (SHELL_READS in workspace-nav-meta.ts). */
const PARTS: Array<{ name: keyof typeof SHELL_READS; path: string; headers: Record<string, string> }> = [
  { name: 'org', path: '/v1/org', headers: { Authorization: 'Bearer t' } },
  // The shell asks for the switcher's view (useProjectSnapshots); the Projects page reads the full list.
  { name: 'projects', path: '/v1/admin/projects?view=switcher', headers: { Authorization: 'Bearer t', 'X-Mushi-Org-Id': O } },
  { name: 'setup', path: '/v1/admin/setup', headers: { Authorization: 'Bearer t', 'X-Mushi-Org-Id': O } },
  { name: 'entitlements', path: '/v1/admin/entitlements', headers: HEADERS },
  { name: 'privacy', path: `/v1/admin/privacy-status?project_id=${P1}`, headers: HEADERS },
  // The plan badge's view (useActivePlan); the Billing page reads the full answer.
  { name: 'billing', path: '/v1/admin/billing?view=plan', headers: HEADERS },
]
const shellUrl = (paths: string[]) => `/v1/admin/workspace/shell?${new URLSearchParams(paths.map((p) => ['get', p]))}`
const SHELL_URL = shellUrl(PARTS.map((p) => p.path))
const NAV_META_URL = '/v1/admin/workspace/nav-meta?include=counts%2Csidebar&slices=dashboard%2Cfixes%2Csettings'
const ACTIVITY_URL = `/v1/admin/repo/activity?project_id=${P1}&limit=50`

interface Line { path: string; status: number; body: { ok?: boolean; data?: unknown } | null }
const linesOf = (text: string): Line[] => text.trim().split('\n').map((l) => JSON.parse(l) as Line)
/** Answers carry "now" in places: compare everything but timestamps and durations. */
const stable = (v: unknown) =>
  JSON.parse(JSON.stringify(v).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T')) as unknown

describe('console shell: reads per call (MB-089 budget)', () => {
  for (const { name, path, headers } of PARTS) {
    it(`${name}: ${SHELL_READS[name]} reads, and it answers 200`, async () => {
      const r = await warmReadsFor(path, headers)
      expect(r.status, `${path} status`).toBe(200)
      expect(r.raw, `${path} reads (update console-read-budget.json on purpose if this grows)`).toBe(SHELL_READS[name])
    })
  }

  it('without the batch RPCs (a database before 20261016100100) the fallbacks cost more but still answer', async () => {
    rpcMode = 'none'
    const [projects, setup] = [await warmReadsFor(PARTS[1].path, PARTS[1].headers), await warmReadsFor(PARTS[2].path, PARTS[2].headers)]
    expect([projects.status, setup.status]).toEqual([200, 200])
    // Per-project latest-report reads (2 apps here): 4 more on the switcher view (it counts nothing),
    // at least 7 more on /setup.
    expect(projects.raw).toBe(SHELL_READS.projects + 4)
    expect(setup.raw).toBeGreaterThanOrEqual(SHELL_READS.setup + 7)
  })

  it('one hard navigation: shell batch + activity, then Home', async () => {
    const batch = await warmReadsFor(SHELL_URL)
    const activity = await warmReadsFor(ACTIVITY_URL)
    expect([batch.status, activity.status]).toEqual([200, 200])
    const measured = { batch: batch.coalesced, activity: activity.raw }
    const shell = measured.batch + measured.activity
    const withHome = shell + HOME_READS
    // Within 60 s the console reuses the shell batch across page loads
    // (apps/admin lib/supabase.ts SHELL_READ_TTL_MS; apiFetchShellAcrossLoads.test.ts): a second
    // navigation re-reads only the activity feed and its page.
    const secondWithin60s = measured.activity + HOME_READS
    // Nothing on Home loads after the first screen yet, so the cold first screen is the cold total.
    const counts = { ...measured, shell, withHome, coldFirstScreen: withHome, coldTotal: withHome, secondWithin60s }
    // A ratchet: lower these with further cuts; never raise them to pass (lead 2026-12-07).
    expect(counts).toEqual(NAVIGATION)
    expect(READ_BUDGET_GOAL).toBe(60)
    expect(counts.secondWithin60s).toBeLessThanOrEqual(READ_BUDGET_GOAL)
    // Sent one by one, the same six reads cost more.
    expect(batch.coalesced).toBeLessThan(batch.raw)
  })

  it('include=sidebar gives the sidebar the same counters as include=counts for fewer reads', async () => {
    const lean = await warmReadsFor(NAV_META_URL)
    const full = await warmReadsFor(NAV_META_URL.replace('%2Csidebar', ''))
    const counts = (t: string) => (JSON.parse(t) as { data: { counts: unknown } }).data.counts
    expect(counts(lean.text)).toEqual(counts(full.text))
    expect(full.coalesced - lean.coalesced).toBeGreaterThanOrEqual(13)
  })
})

describe('the plan badge reads only the plan (MB-089)', () => {
  /** What useActivePlan reads off each app (PlanBadge, the sidebar plan pill). */
  const SHOWN = ['project_id', 'tier', 'usage', 'limit_reports', 'usage_pct', 'over_quota', 'limit_diagnoses', 'diagnoses_used', 'diagnoses_usage_pct', 'billing_mode']
  const rowsOf = (text: string) => (JSON.parse(text) as { data: { projects: Array<Record<string, unknown>> } }).data.projects
  const shown = (rows: Array<Record<string, unknown>>) =>
    rows.map((r) => ({ ...Object.fromEntries(SHOWN.map((k) => [k, r[k]])), status: (r.subscription as { status?: string } | null)?.status ?? null, cancel: (r.subscription as { cancel_at_period_end?: boolean } | null)?.cancel_at_period_end ?? null }))

  for (const role of ['owner', 'admin', 'member', 'viewer']) {
    it(`${role}: the plan view has the same plan, usage and quota as the full billing answer, for fewer reads`, async () => {
      ;(db.tables.organization_members as Array<{ role: string }>)[0].role = role
      const full = await warmReadsFor('/v1/admin/billing')
      const slim = await warmReadsFor('/v1/admin/billing?view=plan')
      expect([full.status, slim.status]).toEqual([200, 200])
      expect(shown(rowsOf(slim.text))).toEqual(shown(rowsOf(full.text)))
      expect(slim.raw).toBeLessThanOrEqual(full.raw - 4)
    })
  }
})

describe('the app switcher reads only what the shell shows (MB-089)', () => {
  /** What the shell reads off a project row (useProjectSnapshots: Layout, ProjectSwitcher, faviconSourceFromProject). */
  const SHOWN = ['id', 'name', 'slug', 'icon_url', 'last_report_at', 'open_critical', 'sdk_package', 'sdk_version', 'sdk_latest_version', 'sdk_deprecation_message', 'sdk_status', 'primary_repo', 'api_keys']
  const rowsOf = (text: string) => (JSON.parse(text) as { data: { projects: Array<Record<string, unknown>> } }).data.projects
  const shown = (rows: Array<Record<string, unknown>>) => rows.map((r) => Object.fromEntries(SHOWN.map((k) => [k, r[k]])))
  const ORG_HEADERS = { Authorization: 'Bearer t', 'X-Mushi-Org-Id': O }

  for (const role of ['owner', 'admin', 'member', 'viewer']) {
    it(`${role}: the switcher view has the same shown fields as the full list, for fewer reads`, async () => {
      ;(db.tables.organization_members as Array<{ role: string }>)[0].role = role
      const full = await warmReadsFor('/v1/admin/projects', ORG_HEADERS)
      const slim = await warmReadsFor('/v1/admin/projects?view=switcher', ORG_HEADERS)
      expect([full.status, slim.status]).toEqual([200, 200])
      expect(shown(rowsOf(slim.text))).toEqual(shown(rowsOf(full.text)))
      expect(slim.raw).toBeLessThanOrEqual(full.raw - 10)
    })
  }

  it('a person with no access gets no apps', async () => {
    access = []
    db.tables.organization_members = []
    db.tables.project_members = []
    for (const p of db.tables.projects as Array<{ owner_id: string }>) p.owner_id = 'someone-else'
    expect(rowsOf((await warmReadsFor('/v1/admin/projects?view=switcher', ORG_HEADERS)).text)).toEqual([])
  })
})

describe('the sidebar badges read only their numbers (MB-089)', () => {
  type Slices = Record<'dashboard' | 'fixes' | 'settings', Record<string, unknown>>
  const navOf = (text: string) => (JSON.parse(text) as { data: { slices: Slices; timingsMs: Record<string, number>; failedSlices: unknown[] } }).data
  /** What each badge reads (extendedNavMeta.ts dashboardNavBadge, fixesStatsNavBadge, settingsNavBadge; useNavCounts healthIssues). */
  const badgeFields = (s: Slices) => ({
    dashboard: { openBacklog: s.dashboard.openBacklog, integrationIssues: s.dashboard.integrationIssues, backlogFirst: s.dashboard.topPriority === 'backlog' },
    fixes: { failed: s.fixes.failed, inProgress: s.fixes.inProgress, specWarnings: s.fixes.specWarnings },
    settings: Object.fromEntries(['byokKeysFailing', 'byokKeysNeedingAction', 'byokKeysUntested', 'byokKeysExpiring', 'byokKeysConfigured', 'slackConfigured', 'githubRepoConfigured'].map((k) => [k, s.settings[k]])),
  })

  for (const role of ['owner', 'admin', 'member', 'viewer']) {
    for (const setupDone of [false, true]) {
      it(`${role}, setup ${setupDone ? 'done' : 'not done'}: count-only reads give the same badges as the full stats`, async () => {
        ;(db.tables.organization_members as Array<{ role: string }>)[0].role = role
        if (setupDone) (db.tables.project_api_keys as Array<Record<string, unknown>>)[0].last_seen_at = '2026-12-06T00:00:00Z'
        const lean = navOf((await warmReadsFor(NAV_META_URL)).text)
        const full = navOf((await warmReadsFor(NAV_META_URL.replace('%2Csidebar', ''))).text)
        expect([lean.failedSlices, full.failedSlices]).toEqual([[], []])
        expect(badgeFields(lean.slices)).toEqual(badgeFields(full.slices))
        expect(Object.keys(lean.timingsMs).filter((p) => /\/(dashboard|fixes|settings)\/stats/.test(p)).sort()).toEqual([
          '/v1/admin/dashboard/stats?counts=1', '/v1/admin/fixes/stats?counts=1', '/v1/admin/settings/stats?counts=1',
        ])
      })
    }
  }

  it('a person with no access to the app gets no numbers', async () => {
    access = []
    db.tables.organization_members = []
    db.tables.project_members = []
    for (const p of db.tables.projects as Array<{ owner_id: string }>) p.owner_id = 'someone-else'
    const lean = navOf((await warmReadsFor(NAV_META_URL)).text)
    expect([lean.slices.dashboard?.openBacklog ?? 0, lean.slices.fixes?.failed ?? 0, lean.slices.settings?.byokKeysConfigured ?? 0]).toEqual([0, 0, 0])
  })
})

// Lead 2026-12-07: the 60 s reuse is in the browser only. A member removed from the team gets nothing
// from the server on the very next request, with every per-worker cache warm from the one before.
describe('a member removed from the team', () => {
  for (const [name, path] of [...PARTS.map((p) => [p.name, p.path]), ['full project list', '/v1/admin/projects'], ['full billing', '/v1/admin/billing'], ['shell batch', SHELL_URL], ['sidebar counts', NAV_META_URL], ['activity', ACTIVITY_URL]]) {
    it(`${name}: nothing of the team's on the next request`, async () => {
      for (const p of db.tables.projects as Array<{ owner_id: string }>) p.owner_id = 'someone-else'
      db.tables.project_members = []
      const part = PARTS.find((p) => p.path === path)
      await readsFor(path, part?.headers)
      const before = await readsFor(path, part?.headers)
      expect(before.status).toBe(200)
      access = []
      db.tables.organization_members = []
      const after = await readsFor(path, part?.headers)
      for (const theirs of [P1, P2, '"Web"', '"Mobile"', '"Acme"']) expect(after.text.replaceAll(`project_id=${P1}`, ''), theirs).not.toContain(theirs)
      if (path === NAV_META_URL) {
        const { counts, slices } = (JSON.parse(after.text) as { data: { counts: Record<string, unknown>; slices: Record<string, Record<string, unknown> | null> } }).data
        const numbers = [...Object.values(counts), ...Object.values(slices).flatMap((x) => Object.values(x ?? {}))].filter((n) => typeof n === 'number')
        expect(numbers.filter((n) => n !== 0)).toEqual([])
      }
    })
  }
})

describe('GET /v1/admin/workspace/shell', () => {
  for (const role of ['owner', 'admin', 'member', 'viewer']) {
    it(`${role}: each line is exactly the separate call's answer`, async () => {
      ;(db.tables.organization_members as Array<{ role: string }>)[0].role = role
      const lines = linesOf((await readsFor(SHELL_URL)).text)
      expect(lines.map((l) => l.path).sort()).toEqual(PARTS.map((p) => p.path).sort())
      for (const { path, headers } of PARTS) {
        const alone = await readsFor(path, headers)
        const line = lines.find((l) => l.path === path)!
        expect(line.status, path).toBe(alone.status)
        expect(stable(line.body), path).toEqual(stable(JSON.parse(alone.text)))
      }
    })
  }

  it('checks access once, on every call: a removed member gets no project on the next one', async () => {
    const rpc = vi.spyOn(db, 'rpc')
    const projectsOf = (text: string) =>
      (linesOf(text).find((l) => l.path === PARTS[1].path)!.body!.data as { projects: unknown[] }).projects
    expect(projectsOf((await readsFor(SHELL_URL)).text)).toHaveLength(2)
    expect(rpc.mock.calls.filter(([fn]) => fn === 'mushi_accessible_project_ids').length).toBeLessThanOrEqual(2)
    access = []
    db.tables.organization_members = []
    // What the removal does on Postgres (team_access_change, migration 20261212600300): their apps in
    // the team move to its heir and their per-app rows there go. Since review r5 a per-app row or an
    // owned app keeps that app in the team's list for someone not on the team, so the fake must not
    // leave them behind.
    db.tables.project_members = []
    for (const p of db.tables.projects as Array<{ owner_id: string }>) p.owner_id = 'heir'
    expect(projectsOf((await readsFor(SHELL_URL)).text)).toHaveLength(0)
  })

  it('a failed read fails alone', async () => {
    const boom = new Hono()
    boom.get('/v1/org', (c) => c.json({ ok: true, data: { organizations: [] } }))
    boom.get('/v1/admin/projects', () => { throw new Error('boom') })
    const { registerWorkspaceNavMetaRoutes } = await import('../../supabase/functions/api/routes/workspace-nav-meta.ts')
    registerWorkspaceNavMetaRoutes(boom as never)
    const lines = linesOf(await (await boom.request(shellUrl(['/v1/org', '/v1/admin/projects']), { headers: HEADERS })).text())
    expect(lines.find((l) => l.path === '/v1/org')).toMatchObject({ status: 200, body: { ok: true } })
    expect(lines.find((l) => l.path === '/v1/admin/projects')).toMatchObject({ status: 500 })
  })

  it('takes what "Needs you" in the menu reads of one app, and nothing else of that app (ADR 0176)', async () => {
    const app = `/v1/admin/projects/${P1}`
    for (const path of [`${app}/home?view=needs`, `${app}/security-line`, `${app}/held-fixes?view=counts`]) expect((await readsFor(shellUrl([path]))).status, path).toBe(200)
    for (const path of [`${app}/home`, `${app}/home?view=needs&x=1`, `${app}/held-fixes`, `${app}/members`, '/v1/admin/projects/x/security-line', `/x${app}/security-line`]) expect((await readsFor(shellUrl([path]))).status, path).toBe(400)
  })

  it('refuses anything that is not a shell read', async () => {
    for (const paths of [[], ['/v1/admin/reports'], ['/v1/org', '/v1/admin/byok'], ['constructor'], ['/v1/admin/projects/../byok'], ['//evil.test/v1/org']]) {
      expect((await readsFor(shellUrl(paths))).status, paths.join()).toBe(400)
    }
  })
})

// Review r5 (2026-12-10): someone given one app of the team (a project_members row, as the viewer
// account of a signed-in Screens check is), without being on the team. Every shell read, the full
// lists, the sidebar counts and the activity feed answer that app and the team's name, and nothing
// else of the team's: not its other app, not its owner.
describe('a viewer of one app who is not on its team', () => {
  const GUEST = 'g1'
  const PERSONAL = '0000000b-0000-4000-8000-000000000000'
  beforeEach(() => {
    state.userId = GUEST
    ;(db.tables.organizations as unknown[]).push({ id: PERSONAL, name: 'Guest personal', slug: 'guest', created_at: '2026-12-10T00:00:00Z' })
    ;(db.tables.organization_members as unknown[]).push({
      organization_id: PERSONAL, user_id: GUEST, role: 'owner', created_at: '2026-12-10T00:00:00Z',
      organizations: { id: PERSONAL, name: 'Guest personal', slug: 'guest', created_at: '2026-12-10T00:00:00Z' },
    })
    ;(db.tables.project_members as unknown[]).push({ project_id: P1, user_id: GUEST, role: 'viewer' })
  })
  afterEach(() => {
    state.userId = 'u1'
  })

  for (const [name, path] of [...PARTS.map((p) => [p.name, p.path]), ['full project list', '/v1/admin/projects'], ['full billing', '/v1/admin/billing'], ['shell batch', SHELL_URL], ['sidebar counts', NAV_META_URL], ['activity', ACTIVITY_URL]]) {
    it(`${name}: the one app, nothing else of the team's`, async () => {
      const part = PARTS.find((p) => p.path === path)
      const res = await readsFor(path, part?.headers)
      expect(res.status, path).toBe(200)
      // The full list names each listed app's own per-app members (user id and role, no email), as
      // it did for this viewer before r5 without a team header: u1 is one of the app's. Nothing else.
      const body = path === '/v1/admin/projects'
        ? JSON.stringify(JSON.parse(res.text), (k, v) => (k === 'members' ? undefined : v))
        : res.text
      for (const other of [P2, '"Mobile"', '"u1"']) expect(body, `${path} carries ${other}`).not.toContain(other)
    })
  }

  it('the switcher list and the team list show the app and the team as a guest team', async () => {
    const projects = JSON.parse((await readsFor(PARTS[1].path, PARTS[1].headers)).text) as { data: { projects: Array<{ id: string }> } }
    expect(projects.data.projects.map((p) => p.id)).toEqual([P1])
    const setupList = JSON.parse((await readsFor(PARTS[2].path, PARTS[2].headers)).text) as { data: { projects: Array<{ project_id: string }> } }
    expect(setupList.data.projects.map((p) => p.project_id)).toEqual([P1])
    const orgs = JSON.parse((await readsFor('/v1/org', { Authorization: 'Bearer t' })).text) as { data: { organizations: Array<{ id: string; role: string }> } }
    expect(orgs.data.organizations.map((o) => [o.id, o.role])).toEqual([[PERSONAL, 'owner'], [O, 'guest']])
  })
})
