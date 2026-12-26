/**
 * FILE: packages/server/src/__tests__/upkeep-is-no-fixed-bug.test.ts
 * PURPOSE: Merged upkeep (ADR 0161) is no fixed bug. Every number about bugs and fixes that a person reads is
 *          worked out for an app, then the app gets merged and closed upkeep, and no number may move. The
 *          counting functions in SQL have the same check in upkeep-is-no-fixed-bug-migration.runtime.test.ts.
 */
import { Hono } from 'hono'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

vi.hoisted(() => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
})
const P = '1000000b-0000-4000-8000-000000000000'
const USER = '2000000b-0000-4000-8000-000000000000'
const ORG = '3000000b-0000-4000-8000-000000000000'
let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l, createLogger: () => l }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (original) => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('projectId', P)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { ...(await original<object>()), jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, requireApiKeyScope: () => pass, getOrgIdFromContext: () => null }
})
vi.mock('../../supabase/functions/api/shared.ts', async (original) => ({
  ...(await original<object>()),
  callerProjectIds: async () => [P],
  callerReachableProjectIds: async () => [P],
  scopedOwnedProjectIds: async () => [P],
  callerCanAccessProject: async () => ({ allowed: true, project: { id: P } }),
  resolveOwnedProject: async () => ({ project: { id: P, name: 'My app', owner_id: USER, organization_role: 'owner' } }),
}))

import { changeFailureFor } from '../../supabase/functions/_shared/change-failure.ts'
import { guardSummary } from '../../supabase/functions/_shared/bug-guards-db.ts'
import { claimFiling } from '../../supabase/functions/_shared/filing-limit-db.ts'
import { loadRecentFixTruths } from '../../supabase/functions/_shared/fix-report-truth-load.ts'
import { loadFixSupervision } from '../../supabase/functions/_shared/fix-supervision.ts'
import { runAutoRelease } from '../../supabase/functions/_shared/auto-release.ts'
import { computeWeeklyStats } from '../../supabase/functions/_shared/intelligence.ts'
import { collectDigest } from '../../supabase/functions/_shared/operator-digest.ts'
import { loadPromiseHealthInputs } from '../../supabase/functions/_shared/promise-health-db.ts'
import { countRowsPerProject, loadProjectCounts } from '../../supabase/functions/_shared/setup-signals.ts'
import { REAL_REPORT_OR_FILTER } from '../../supabase/functions/_shared/open-bugs.ts'

const NOW = new Date('2026-12-24T12:00:00.000Z')
const AT = '2026-12-23T12:00:00.000Z'
const report = (id: string, over: Row = {}): Row => ({
  id, project_id: P, status: 'fixed', category: 'bug', severity: 'high', component: 'Cart', summary: `Bug ${id}`, source: 'widget', platform: 'web', lane: 'bug', known_by: 'reported',
  reporter_token_hash: `rk1_${id}`, custom_metadata: null, created_at: AT, updated_at: AT, fixed_at: AT, regression_count: 0, stage2_analysis: { component: 'Cart' }, ...over,
})
const fix = (id: string, over: Row = {}): Row => ({
  id, project_id: P, report_id: id, agent: 'cursor_cloud', status: 'completed', llm_model: 'a-model', pr_number: Number(id.replace(/\D/g, '')), pr_url: `https://github.com/me/app/pull/${id.replace(/\D/g, '')}`,
  pr_state: 'merged', branch: `b-${id}`, files_changed: ['src/pay.ts'], lines_changed: 3, expectation: { risk: 'high' }, live_commit: 'a'.repeat(40), check_run_conclusion: 'success', spec_validation_warnings: null, shipped_as_is: false,
  created_at: AT, updated_at: AT, started_at: AT, completed_at: AT, merged_at: AT, shipped_at: AT, live_at: AT, ...over,
})

function app(): FakeDb {
  return makeFakeDb({
    projects: [{ id: P, name: 'My app', owner_id: USER, organization_id: ORG, created_at: AT }],
    organizations: [{ id: ORG, name: 'Me' }],
    project_settings: [{ project_id: P }],
    reports: [report('r1'), report('r2', { status: 'new', fixed_at: null })],
    // An old row without an agent stays a fix.
    fix_attempts: [fix('r1'), fix('r2', { agent: null, status: 'failed', pr_state: null, merged_at: null, shipped_at: null, live_at: null })],
    fix_decisions: [{ id: 'd1', project_id: P, fix_attempt_id: 'r1', decision: 'merged', decided_by_kind: 'person', actor_evidence: 'person_verified', decided_at: AT }],
    deploy_observations: [{ id: 'o1', project_id: P, observed_at: AT, observed_commit: 'a'.repeat(40), observed_version: '1.0.0', source: 'github_deployment', environment: 'production', ok: true, target_id: 'production' }],
    report_repair: [{ report_id: 'r1', project_id: P, path: 'agent_fix', reported_at: AT, repaired_at: AT, created_at: AT }],
  }, { autoId: true })
}
/** Thirty merged runs, enough to move a number that is worked out per day, and one a person closed. */
function addUpkeep(): void {
  for (let n = 71; n <= 101; n++) {
    const id = `u${n}`
    const merged = n < 101
    db.table('reports').push(report(id, { severity: 'low', category: 'other', source: 'skill_run', reporter_token_hash: `skill:${id}`, tags: ['upkeep'], custom_metadata: { source: 'upkeep' }, status: merged ? 'fixed' : 'dismissed' }))
    db.table('fix_attempts').push(fix(id, { agent: 'upkeep', llm_model: null, ...(merged ? {} : { pr_state: 'closed', merged_at: null, shipped_at: null, live_at: null }) }))
    db.table('fix_decisions').push({ id: `d${n}`, project_id: P, fix_attempt_id: id, decision: merged ? 'merged' : 'closed', decided_by_kind: 'mushi_policy', actor_evidence: null, decided_at: AT })
    if (merged) db.table('report_repair').push({ report_id: id, project_id: P, path: 'agent_fix', reported_at: AT, repaired_at: AT, created_at: AT })
  }
}

let http: Hono
beforeAll(async () => {
  http = new Hono()
  const at = '../../supabase/functions/api/routes'
  ;(await import(`${at}/dashboard.ts`)).registerDashboardRoutes(http as never)
  ;(await import(`${at}/query-fixes-repo.ts`)).registerQueryFixesRepoRoutes(http as never)
  ;(await import(`${at}/sync.ts`)).registerSyncRoutes(http as never)
  ;(await import(`${at}/release-deploys.ts`)).registerReleaseDeploysRoutes(http as never)
  ;(await import(`${at}/ux-timeline.ts`)).registerUxTimelineRoutes(http as never)
}, 60_000)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  db = app()
})
afterEach(() => {
  vi.useRealTimers()
})

/** What the function answers for the app without upkeep, then with it. */
async function both(read: () => Promise<unknown>): Promise<[unknown, unknown]> {
  const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (x instanceof Map ? [...x] : x instanceof Set ? [...x] : x)) ?? 'null') as unknown
  const before = plain(await read())
  addUpkeep()
  return [before, plain(await read())]
}
const d = () => db as never

describe('no number moves when an app gets upkeep', () => {
  it.each<[string, () => Promise<unknown>, object]>([
    ['the weekly mail', () => computeWeeklyStats(d(), P, new Date('2026-12-21T00:00:00Z')), { reports: { total: 2 }, fixes: { total: 2, completed: 1 } }],
    ['the daily digest', () => collectDigest(d(), ORG, NOW), {}],
    ['the state of the recent fixes', () => loadRecentFixTruths(d(), [P], NOW), {}],
    ['how often a merged fix broke something', () => changeFailureFor(d(), P, NOW), {}],
    ['who decided about fixes', () => loadFixSupervision(d(), P, NOW), { shipped: 1 }],
    ['bugs with a guard', () => guardSummary(d(), P, 90, NOW), {}],
    ['how many findings a checker may file a day', async () => {
      const asked = vi.fn((_fn: string, _args: object) => Promise.resolve({ data: null, error: null }))
      await claimFiling({ from: db.from.bind(db), rpc: asked } as never, P, NOW)
      return asked.mock.calls
    }, [['scoped_rate_limit_claim', { p_max_per_window: expect.any(Number) }]]],
    ['Home', async () => {
      const { readProjectHome, defaultProjectHomeDeps } = await import('../../supabase/functions/api/routes/project-home.ts')
      return readProjectHome(d(), { ...db.table('projects')[0]! } as never, { ...defaultProjectHomeDeps, now: () => NOW, readPipeline: async () => { throw new Error('its own test') }, resolveFirecrawl: async () => null, captureThumbnail: async () => null, lookupUser: async () => ({ name: null, avatarUrl: null }) } as never)
    }, {}],
    ['the promises', () => loadPromiseHealthInputs(d(), P, NOW), {}],
    ['reports in the app list', () => loadProjectCounts(d(), [P]), {}],
    ['open and closed bugs', () => countRowsPerProject(d(), 'reports', [P], { orFilter: REAL_REPORT_OR_FILTER }), {}],
  ])('%s', async (_name, read, shape) => {
    const [before, after] = await both(read)
    expect(before).not.toBeNull()
    if (Object.keys(shape).length) expect(before).toMatchObject(shape)
    expect(after).toEqual(before)
  })

  it.each([
    ['/v1/admin/dashboard'],
    ['/v1/admin/fixes/stats'],
    ['/v1/admin/fixes/summary'],
    ['/v1/sync/stats'],
    ['/v1/admin/releases/deploys'],
    [`/v1/admin/projects/${P}/timeline`],
  ])('GET %s', async (path) => {
    const [before, after] = await both(async () => {
      const res = await http.request(path)
      return { status: res.status, body: await res.json() }
    })
    expect(before).toMatchObject({ status: 200 })
    expect(after).toEqual(before)
  })
})

it('upkeep alone makes no release', async () => {
  db.table('project_settings')[0]!.auto_release_enabled = true
  db.table('reports').length = 0
  addUpkeep()
  const draft = vi.fn(async () => ({ ok: false as const, error: 'not asked' }))
  expect(await runAutoRelease(d(), P, { source: 'api', version: '1.2.3' } as never, { draft: draft as never, now: () => NOW })).toEqual({ status: 'nothing_to_release' })
  expect(draft).not.toHaveBeenCalled()
})

describe('POST /v1/admin/fixes, where an agent says that it works on a report', () => {
  const post = async (body: object) => {
    const res = await http.request('/v1/admin/fixes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return [res.status, ((await res.json()) as { error?: { code: string } }).error?.code]
  }
  it('takes no name that only Mushi Mushi writes', async () => {
    const before = db.table('fix_attempts').length
    for (const agent of ['upkeep', 'outside', ' Upkeep ']) expect(await post({ reportId: 'r2', agent }), agent).toEqual([400, 'AGENT_RESERVED'])
    expect(db.table('fix_attempts')).toHaveLength(before)
    expect((await post({ reportId: 'r2', agent: 'cursor' }))[0]).toBe(200)
  })
  it('takes no fix for the report of an upkeep run', async () => {
    addUpkeep()
    db.tables.skill_runs = [{ id: 'u71', project_id: P, kind: 'upkeep' }]
    const before = db.table('fix_attempts').length
    expect(await post({ reportId: 'u71', agent: 'cursor' })).toEqual([409, 'UPKEEP_FIX'])
    expect(db.table('fix_attempts')).toHaveLength(before)
  })
})

it('the list of fixes still shows upkeep: it is left out of numbers, not hidden', async () => {
  addUpkeep()
  const res = await http.request('/v1/admin/fixes')
  const rows = ((await res.json()) as { data: { fixes: Array<{ id: string }> } }).data.fixes
  expect(rows.map((r) => r.id)).toContain('u71')
})
