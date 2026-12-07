/**
 * FILE: shell-read-budget.test.ts
 * PURPOSE: MB-089: PostgREST reads per console hard navigation, measured through the real
 *          handlers on an in-memory database (every db.from and db.rpc counts as one read).
 *
 * The console shell (components/Layout.tsx) loads these paths on every hard navigation; a page
 * adds its own (Home: project-home-routes.test.ts pins 44). The counts are a ratchet: a change
 * that adds reads to a shell path fails here and must update SHELL_READS on purpose.
 * Goal (not yet met, so recorded rather than asserted): <= 60 reads per hard navigation,
 * shell + page. nav-meta is not run here (it dispatches to ~10 sub-routes in process); its
 * cost comes from the 2026-11-29 request logs (useNavCounts.ts: ~30 database calls each).
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { HOME_READS, NAV_META_READS_RECORDED, READ_BUDGET_GOAL, SHELL_READS } from './__fixtures__/console-read-budget.ts'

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
    await next()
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
    organization_members: [{ organization_id: O, user_id: 'u1', role: 'owner', created_at: now }],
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

beforeAll(async () => {
  const [crud, setup, ent, org, repo] = await Promise.all([
    import('../../supabase/functions/api/routes/projects-crud.ts'),
    import('../../supabase/functions/api/routes/onboarding-setup.ts'),
    import('../../supabase/functions/api/routes/modernization-health-super.ts'),
    import('../../supabase/functions/api/routes/organizations.ts'),
    import('../../supabase/functions/api/routes/query-fixes-repo.ts'),
  ])
  app = new Hono()
  crud.registerProjectsCrudRoutes(app as never)
  setup.registerOnboardingSetupRoutes(app as never)
  ent.registerModernizationHealthSuperRoutes(app as never)
  org.registerOrganizationRoutes(app as never)
  repo.registerQueryFixesRepoRoutes(app as never)
})

/**
 * The batch RPCs the shell paths call, answered as production answers them: console_project_counts
 * (20261016100100) and project_latest_reports (20261130120000) are live, so a load sends one call
 * each, not the per-project head counts and reads they fall back to on a database without them.
 */
function liveRpc(fn: string, args: Record<string, unknown>): unknown {
  const ids = (args.p_project_ids as string[] | undefined) ?? []
  if (fn === 'mushi_accessible_project_ids') return [P1, P2]
  if (fn === 'console_project_counts') {
    return ids.map((pid) => ({ project_id: pid, report_count: 0, fix_count: 0, merged_fix_count: 0, indexed_file_count: 0 }))
  }
  if (fn === 'project_latest_reports') {
    return ids.map((pid) => ({ project_id: pid, last_report_at: null, stamped_at: null, sdk_package: null, sdk_version: null }))
  }
  return null
}

let rpcMode: 'live' | 'none' = 'live'

beforeEach(() => {
  rpcMode = 'live'
  db = makeFakeDb(seed(), {
    rpc: (fn, args) => (rpcMode === 'live' ? liveRpc(fn, args) : fn === 'mushi_accessible_project_ids' ? [P1, P2] : null),
  })
  state.db = db
})

/** Reads (db.from + db.rpc) one GET costs, and its status. */
async function readsFor(path: string): Promise<{ reads: number; status: number }> {
  const from = vi.spyOn(db, 'from')
  const rpc = vi.spyOn(db, 'rpc')
  const res = await app.request(path)
  const reads = from.mock.calls.length + rpc.mock.calls.length
  from.mockRestore()
  rpc.mockRestore()
  return { reads, status: res.status }
}

const SHELL_PATHS: Record<keyof typeof SHELL_READS, string> = {
  projects: '/v1/admin/projects',
  setup: `/v1/admin/setup?project=${P1}`,
  entitlements: `/v1/admin/entitlements?project=${P1}`,
  org: '/v1/org',
  activity: `/v1/admin/repo/activity?project_id=${P1}&limit=50`,
}

describe('console shell: reads per hard navigation (MB-089 budget)', () => {
  for (const [name, path] of Object.entries(SHELL_PATHS) as Array<[keyof typeof SHELL_READS, string]>) {
    it(`${name}: ${SHELL_READS[name]} reads, and it answers 200`, async () => {
      const { reads, status } = await readsFor(path)
      expect(status, `${path} status`).toBe(200)
      expect(reads, `${path} reads (update SHELL_READS on purpose if this grows)`).toBe(SHELL_READS[name])
    })
  }

  it('without the batch RPCs (a database before 20261016100100) the fallbacks cost more but still answer', async () => {
    rpcMode = 'none'
    const projects = await readsFor(SHELL_PATHS.projects)
    const setup = await readsFor(SHELL_PATHS.setup)
    expect([projects.status, setup.status]).toEqual([200, 200])
    // Per-project head counts and latest-report reads (2 apps here): 12 more on /projects, at least
    // 7 more on /setup (a cached release-flag read may already be warm).
    expect(projects.reads).toBe(SHELL_READS.projects + 12)
    expect(setup.reads).toBeGreaterThanOrEqual(SHELL_READS.setup + 7)
  })

  it('records the totals against the goal', () => {
    const shell = Object.values(SHELL_READS).reduce((a, b) => a + b, 0) + NAV_META_READS_RECORDED
    const withHome = shell + HOME_READS
    // A ratchet: lower these with the cuts in the MB-089 plan; never raise them to pass.
    // The goal (<= 60, shell + page) is recorded, not asserted, until the cuts land.
    expect({ shell, withHome, goal: READ_BUDGET_GOAL }).toEqual({ shell: 79, withHome: 123, goal: 60 })
  })
})
