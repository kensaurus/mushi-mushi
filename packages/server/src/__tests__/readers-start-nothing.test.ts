/**
 * Looking at a page as a viewer or a guest: they get what is stored, and nothing starts, is paid for
 * or changes. The owner, on the same rows, sets each of these off, so the rows are the right ones.
 * (Home's screenshot: project-home-routes.test.ts. The list of such routes: get-routes-that-write.test.ts.)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { diffReadRefusal } from '../../supabase/functions/_shared/diff-read-gate.ts'

const id = (n: number) => `${n.toString(16)}000000a-0000-4000-8000-000000000000`
const [APP, TEAM, OWNER, MEMBER, VIEWER, GUEST, REPORT, FIX, JOB, RELEASE] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(id) as [string, string, string, string, string, string, string, string, string, string]
const SHA = 'a'.repeat(40)
const AT = '2026-12-10T00:00:00Z'

let db: FakeDb
let me = OWNER
const embedded = vi.fn(async () => { throw new Error('no AI here') })
vi.mock('../../supabase/functions/_shared/embeddings.ts', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), createEmbedding: (...a: unknown[]) => embedded(...(a as [])) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => { c.set('userId', me); c.set('authMethod', 'jwt'); await next() }
  return { ...(await importOriginal<Record<string, unknown>>()), jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

const pending: Promise<unknown>[] = []
const fetched = vi.fn(async () => new Response('{}', { status: 503 }))
let app: Hono
beforeAll(async () => {
  const ENV: Record<string, string> = { SUPABASE_URL: 'http://fake.local', SUPABASE_SERVICE_ROLE_KEY: 'made-up' }
  Object.assign(globalThis, { Deno: { env: { get: (k: string) => ENV[k] } }, EdgeRuntime: { waitUntil: (p: Promise<unknown>) => void pending.push(p) } })
  vi.stubGlobal('fetch', fetched)
  app = new Hono()
  const routes = '../../supabase/functions/api/routes'
  ;(await import(`${routes}/report-agent-context.ts`)).registerReportAgentContextRoutes(app)
  ;(await import(`${routes}/reports.ts`)).registerReportsRoutes(app)
  ;(await import(`${routes}/repo-digest.ts`)).registerRepoDigestRoutes(app)
  ;(await import(`${routes}/ci-cost-fix.ts`)).registerCiCostFixRoutes(app)
  ;(await import(`${routes}/ci-cost-fix-bundle.ts`)).registerCiCostFixBundleRoutes(app)
  ;(await import(`${routes}/sdk-upgrade.ts`)).registerSdkUpgradeRoutes(app)
  ;(await import(`${routes}/query-fixes-repo.ts`)).registerQueryFixesRepoRoutes(app)
  ;(await import(`${routes}/release-kits.ts`)).registerReleaseKitRoutes(app)
  ;(await import(`${routes}/mcp-admin.ts`)).registerMcpAdminRoutes(app)
}, 120_000)
afterAll(() => vi.unstubAllGlobals())

beforeEach(() => {
  embedded.mockClear()
  fetched.mockClear()
  const team = { id: TEAM, name: 'Team', slug: 'team', is_personal: false }
  db = makeFakeDb({
    projects: [{ id: APP, name: 'Shop', slug: 'shop', organization_id: TEAM, owner_id: OWNER, created_at: AT }],
    organizations: [team],
    organization_members: [[OWNER, 'owner'], [MEMBER, 'member'], [VIEWER, 'viewer']].map(([user_id, role]) => ({ organization_id: TEAM, user_id, role, organizations: team })),
    // On the app without its team: they look, whatever the row's role says.
    project_members: [{ project_id: APP, user_id: GUEST, role: 'admin' }],
    project_settings: [{ project_id: APP, codebase_index_enabled: true }],
    reports: [{ id: REPORT, project_id: APP, status: 'classified', severity: 'high', summary: 'The total is wrong', description: 'Wrong total', created_at: AT, admin_seen_at: null }],
    ci_cost_fix_jobs: [{ id: JOB, bundle_id: JOB, project_id: APP, repo: 'o/web', workflow_path: 'ci.yml', kind: 'cache', status: 'queued', created_at: AT }],
    sdk_upgrade_jobs: [{ id: JOB, project_id: APP, status: 'queued', created_at: AT }],
    fix_attempts: [{ id: FIX, project_id: APP, report_id: REPORT, status: 'completed', pr_url: 'https://github.com/o/web/pull/1', pr_number: 1, commit_sha: SHA, expectation: { risk: 'high', riskAreas: ['payments'] }, created_at: AT }],
    // A person read this diff, so the merge this gate held may go on.
    fix_attention_events: [{ fix_attempt_id: FIX, project_id: APP, source: 'github_review', actor_kind: 'person', state: 'approved', head_sha: SHA }],
    fix_merge_queue: [{ id: JOB, fix_attempt_id: FIX, project_id: APP, state: 'blocked', detail: diffReadRefusal({ required: true, areas: ['payments'] }, 'not_read')!.message }],
    releases: [{ id: RELEASE, project_id: APP, version: '1.2.0', title: '1.2.0', body_md: '- Faster till', status: 'published', created_at: AT }],
    release_kits: [],
    project_api_keys: [],
  }, { autoId: true })
  // The report page reads two of its functions as one row.
  const rpc = db.rpc.bind(db)
  db.rpc = ((fn: string, args?: Record<string, unknown>) => Object.assign(rpc(fn, args), { maybeSingle: async () => ({ data: null, error: null }) })) as never
})

const look = async (who: string, path: string) => {
  me = who
  const res = await app.request(path, { headers: { 'X-Mushi-Project-Id': APP } })
  // A stream stays open while a job waits: its first words are enough.
  if (res.headers.get('content-type')?.includes('event-stream')) { const r = res.body!.getReader(); await r.read(); await r.cancel(); await Promise.allSettled(pending.splice(0)); return { status: res.status, body: null } }
  const body = (await res.json()) as { data: Record<string, unknown>; error?: { code: string } }
  await Promise.allSettled(pending.splice(0))
  return { status: res.status, body }
}
const rows = () => JSON.stringify(['reports', 'ci_cost_fix_jobs', 'sdk_upgrade_jobs', 'fix_attention_events', 'fix_merge_queue', 'release_kits', 'repo_digest_cache'].map((t) => db.tables[t]))
const READERS = [['a viewer', VIEWER], ['a guest', GUEST]] as const

describe.each([
  ['a report', `/v1/admin/reports/${REPORT}`],
  ["a report's fix prompt", `/v1/admin/reports/${REPORT}/fix-context`],
  ['a CI saving', `/v1/admin/ci/cost-fixes/${JOB}`],
  ['a bundle of CI savings', `/v1/admin/ci/cost-fix-bundles/${JOB}`],
  ['a waiting SDK upgrade', `/v1/admin/projects/${APP}/sdk-upgrade/in-flight`],
  ['a waiting SDK upgrade, live', `/v1/admin/projects/${APP}/sdk-upgrade/${JOB}/stream`],
  ["a fix's timeline", `/v1/admin/fixes/${FIX}/timeline`],
  ["a release's kit", `/v1/admin/projects/${APP}/releases/${RELEASE}/kit`],
])('%s', (_what, path) => {
  it.each(READERS)('%s reads it and starts nothing', async (_name, who) => {
    const before = rows()
    expect((await look(who, path)).status).toBe(200)
    expect(rows()).toBe(before)
    expect(embedded).not.toHaveBeenCalled()
    expect(fetched).not.toHaveBeenCalled()
  })
  it.each([['the owner', OWNER], ['a member', MEMBER]] as const)('%s sets it off', async (_name, who) => {
    const before = rows()
    expect((await look(who, path)).status).toBe(200)
    expect(rows() !== before || embedded.mock.calls.length > 0 || fetched.mock.calls.length > 0).toBe(true)
  })
})

it("a reader's fix prompt says that similar code is left out; a member's doesn't", async () => {
  const prompt = async (who: string) => String((await look(who, `/v1/admin/reports/${REPORT}/fix-context`)).body!.data.fix_prompt)
  for (const [, who] of READERS) expect(await prompt(who)).toContain('Similar code is left out here')
  expect(await prompt(MEMBER)).not.toContain('left out')
})

it.each(READERS)('%s is refused the connection test, which makes a key', async (_name, who) => {
  const inserts = vi.spyOn(db, 'from')
  expect((await look(who, '/v1/admin/mcp/test-connection')).status).toBe(403)
  expect(inserts.mock.calls.flat()).not.toContain('project_api_keys')
  // The endpoint it asks doesn't answer here; the key was made all the same.
  expect((await look(MEMBER, '/v1/admin/mcp/test-connection')).status).toBe(502)
  expect(inserts.mock.calls.flat()).toContain('project_api_keys')
})

it.each(READERS)('%s sees the kit a release starts with', async (_name, who) => {
  const kit = (await look(who, `/v1/admin/projects/${APP}/releases/${RELEASE}/kit`)).body!.data.kit as { changelog: string[]; exportCount: number }
  expect(kit).toMatchObject({ changelog: ['Faster till'], exportCount: 0 })
})

it.each(READERS)('%s gets a digest somebody made, and never makes one', async (_name, who) => {
  const res = await look(who, `/v1/admin/projects/${APP}/codebase/digest?report_id=${REPORT}`)
  expect([res.status, res.body!.error?.code]).toEqual([404, 'NOT_BUILT'])
  expect(embedded).not.toHaveBeenCalled()
  // A member gets past that, to the question which repository.
  expect((await look(MEMBER, `/v1/admin/projects/${APP}/codebase/digest?report_id=${REPORT}`)).body!.error?.code).not.toBe('NOT_BUILT')
})
