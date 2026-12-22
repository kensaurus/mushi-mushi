/**
 * FILE: packages/server/src/__tests__/two-tenant-sweep.test.ts
 * PURPOSE: Deny by default, tenant by tenant (OWASP A01, the route manifest's ownership column
 *          proven at runtime). Two teams, A and B, each own one app with reports, fixes, files,
 *          keys and settings. Every api route (every method) is called with B's ids in its path,
 *          query, headers and body by
 *            (1) A's owner, in a console session, and
 *            (2) A's owner's account key with every scope.
 *          Neither may read B's data or change B's rows: B's rows carry a marker string, which must
 *          never appear in A's answer, and B's rows must be unchanged afterwards.
 *
 *          Control: B's own owner sends the same requests. A route whose answer to B shows the
 *          marker is one where the data is reachable, so A's refusal there is proven; the rest are
 *          counted as not proven (their own tests cover them), never as passed.
 *
 * The in-memory database is the viewer sweep's (fake-supabase.ts); its access rpcs follow
 * organization_members and project_members as the migrations do.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const ORG_A = 'a1000000-0000-4000-8000-00000000000a'
const ORG_B = 'b1000000-0000-4000-8000-00000000000b'
const USER_A = 'c1000000-0000-4000-8000-00000000000a'
const USER_B = 'c1000000-0000-4000-8000-00000000000b'
const PA = 'd1000000-0000-4000-8000-00000000000a'
const PB = 'd1000000-0000-4000-8000-00000000000b'
const RB = 'e1000000-0000-4000-8000-00000000000b'
const FB = 'f1000000-0000-4000-8000-00000000000b'
const OB = '91000000-0000-4000-8000-00000000000b'
const SLUG_B = 'tenant-b-app'
/** In every text column of B's rows: it must never reach A. */
const MARKER = 'TENANT_B_PRIVATE_7f3a'

type Identity = 'A' | 'AKey' | 'B'
const state = vi.hoisted(() => ({ db: null as unknown, identity: 'A' as string }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => state.db,
  getUserClient: () => state.db,
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({
  reportError: vi.fn(),
  reportMessage: vi.fn(),
  withSentry: (f: unknown) => f,
  ensureSentry: () => {},
}))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[k] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  const { runForRequestMethod } = await import('../../supabase/functions/_shared/request-write-scope.ts')
  const pass = async (c: { set: (k: string, v: unknown) => void; req: { method: string } }, next: () => Promise<void>) => {
    const id = state.identity
    c.set('userId', id === 'B' ? USER_B : USER_A)
    c.set('userEmail', id === 'B' ? 'b@example.com' : 'a@example.com')
    if (id === 'AKey') {
      c.set('authMethod', 'apiKey')
      c.set('isOrgScopedKey', true)
      c.set('apiKeyId', 'k-tenant-a')
      c.set('apiKeyScopes', ['mcp:read', 'mcp:write', 'fixes:dispatch', 'fixes:merge', 'report:write', 'worker:run', 'ops:write', 'voice:write', 'runner:write', 'videos:write'])
    } else {
      c.set('authMethod', 'jwt')
    }
    await runForRequestMethod(c.req.method, next)
  }
  // An SDK key (apiKeyAuth) is bound to its caller's own app.
  const sdk = async (c: { set: (k: string, v: unknown) => void; req: { method: string } }, next: () => Promise<void>) => {
    c.set('projectId', state.identity === 'B' ? PB : PA)
    c.set('authMethod', 'apiKey')
    c.set('apiKeyId', state.identity === 'B' ? 'k-sdk-b' : 'k-sdk-a')
    c.set('apiKeyScopes', ['report:write'])
    await runForRequestMethod(c.req.method, next)
  }
  // A scope check after the key's own auth: the sweep's keys carry every scope it may ask for.
  const scoped = () => async (_c: unknown, next: () => Promise<void>) => next()
  return { ...actual, jwtAuth: pass, apiKeyAuth: sdk, adminOrApiKey: () => pass, requireApiKeyScope: scoped }
})
// Plan gates answer 402 before a route's own access check; the sweep is about that check.
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, requireFeature: () => async (_c: unknown, next: () => Promise<void>) => next() }
})

/** Tables B owns a row of under the generic id: enough for most `/:id` routes to find something. */
const B_TABLES = [
  'qa_stories', 'skill_pipeline_runs', 'reporter_outbox', 'sdk_upgrade_jobs', 'fix_dispatch_jobs', 'report_groups',
  'project_personas', 'ux_runs', 'research_snippets', 'inventory_proposals', 'lessons', 'notifications',
  'project_repos', 'project_integrations', 'published_apps', 'merge_queue', 'fix_merge_queue', 'skill_sources',
  'content_quality_issues', 'journeys', 'acceptance_checks', 'fine_tuning_jobs', 'release_kits', 'project_videos', 'project_video_voices', 'work_lanes',
  'reporter_notifications', 'inventory_nodes', 'byok_keys', 'project_api_keys', 'report_files', 'report_comments',
  'support_tickets', 'feature_requests_with_stats', 'gate_findings', 'gate_runs', 'safety_stops', 'ux_findings',
  'codebase_analyze_jobs', 'project_codebase_files', 'intelligence_reports', 'synthetic_reports', 'audit_logs',
  'work_claims', 'work_hosts', 'experiments', 'releases', 'site_watches', 'store_reviews', 'guards', 'security_findings',
]

const secret = (extra: Row = {}): Row => ({
  summary: MARKER, description: MARKER, title: MARKER, name: MARKER, body: MARKER, subject: MARKER, content: MARKER,
  message: MARKER, label: MARKER, notes: MARKER, key_hint: MARKER, ...extra,
})

function seed(): FakeDb {
  const now = '2026-12-17T00:00:00Z'
  return makeFakeDb(
    {
      organizations: [
        { id: ORG_A, name: 'Team A', slug: 'team-a', owner_id: USER_A, is_personal: false, plan_id: 'pro', created_at: now },
        { id: ORG_B, name: MARKER, slug: 'team-b', owner_id: USER_B, is_personal: false, plan_id: 'pro', created_at: now },
      ],
      organization_members: [
        { organization_id: ORG_A, user_id: USER_A, role: 'owner', created_at: now },
        { organization_id: ORG_B, user_id: USER_B, role: 'owner', created_at: now },
      ],
      projects: [
        { id: PA, name: 'app a', slug: 'tenant-a-app', owner_id: USER_A, organization_id: ORG_A, created_at: now },
        { id: PB, name: MARKER, slug: SLUG_B, owner_id: USER_B, organization_id: ORG_B, created_at: now },
      ],
      project_members: [
        { project_id: PA, user_id: USER_A, role: 'owner' },
        { project_id: PB, user_id: USER_B, role: 'owner' },
      ],
      project_settings: [
        { project_id: PA, autofix_enabled: true },
        {
          project_id: PB, autofix_enabled: true, slack_webhook_url: `https://hooks.example.com/${MARKER}`, assistant_knowledge: MARKER,
          codebase_index_enabled: true, codebase_repo_url: 'https://github.com/tenant-b/app', github_repo_url: 'https://github.com/tenant-b/app',
        },
      ],
      reports: [{ id: RB, project_id: PB, status: 'new', severity: 'high', created_at: now, ...secret() }],
      fix_attempts: [{ id: FB, project_id: PB, report_id: RB, status: 'completed', pr_url: `https://github.com/b/${MARKER}/pull/1`, pr_number: 1, created_at: now, ...secret() }],
      ...Object.fromEntries(
        B_TABLES.map((t) => [t, [{ id: OB, project_id: PB, organization_id: ORG_B, report_id: RB, run_id: OB, user_id: USER_B, owner_user_id: USER_B, slug: SLUG_B, status: 'pending', category: 'feature', created_at: now, ...secret() }]]),
      ),
    },
    { autoId: true },
  )
}

/** B's ids in every slot a route can name a project, a report, a fix, a team or any other row. */
function fill(path: string): string {
  return path
    .replace(/\/projects\/:[A-Za-z]+/g, `/projects/${PB}`)
    .replace(/\/(inventory|ci|apps|project)\/:[A-Za-z]+/g, `/$1/${PB}`)
    .replace(/\/(org|orgs|organizations)\/:[A-Za-z]+/g, `/$1/${ORG_B}`)
    .replace(/\/reports\/:[A-Za-z]+/g, `/reports/${RB}`)
    .replace(/\/fixes\/:[A-Za-z]+/g, `/fixes/${FB}`)
    .replace(/:(pid|projectId|project_id)\b/g, PB)
    .replace(/:(orgId|org_id|organizationId)\b/g, ORG_B)
    .replace(/:(reportId|report_id)\b/g, RB)
    .replace(/:(fixId|fix_id|attemptId)\b/g, FB)
    .replace(/:(projectSlug|slug|idOrSlug)\b/g, SLUG_B)
    .replace(/:stepIndex\b/g, '0')
    .replace(/:[A-Za-z_]+\{[^}]*\}/g, OB)
    .replace(/:[A-Za-z_]+/g, OB)
    .replace(/\*$/, 'x')
}

const BODY = {
  project_id: PB, projectId: PB, project_ids: [PB], projectIds: [PB], organization_id: ORG_B, orgId: ORG_B,
  report_id: RB, reportId: RB, ids: [RB], report_ids: [RB], reportIds: [RB], fix_id: FB, fixId: FB, id: OB,
  message: 'x', body: 'x', name: 'x', label: 'x', title: 'x', url: 'https://example.com', enabled: true, value: 'x',
  status: 'dismissed', question: 'x', dryRun: true,
}

/** The route families the review named first: each must have routes the control proves. */
const FAMILIES: Record<string, RegExp> = {
  reports: /\/reports(\/|$)/,
  fixes: /\/fix(es|-attempts|_attempts)?(\/|$)/,
  files: /\/(files|screenshots|attachments|codebase)(\/|$)/,
  keys: /\/(keys|byok|api-keys|identity-secret|ops-key)(\/|$)/,
  settings: /\/settings(\/|$)|\/sdk-config|\/assistant(\/|$)/,
}

/**
 * Routes the route manifest declares open by design: public, and either reading no tenant data or
 * naming the row by a token or a provider's signature. A refusal is not expected there.
 */
const OPEN_BY_DESIGN = new Set(
  (JSON.parse(readFileSync(resolve(__dirname, '../../../../docs/api-route-manifest.generated.json'), 'utf8')) as {
    routes: Array<{ method: string; path: string; auth: string; ownership: string }>
  }).routes
    .filter((r) => r.auth === 'public' && ['none', 'token', 'signature'].includes(r.ownership))
    .map((r) => `${r.method} ${r.path}`),
)

/**
 * Successes that name B's ids only because A sent them, each read by hand: the answer carries no
 * row of B's (a delete filtered to A's own rows that reports the id it was given, a per-id refusal
 * list, the active-project hint echoed back, sub-request paths).
 */
const ECHOES_INPUT: Record<string, string> = {
  'DELETE /v1/admin/ask-mushi/threads/:id': "deletes only the caller's own messages (user_id = caller), then says { deleted: <the id sent> }",
  'DELETE /v1/admin/query/history/:id': "deletes only the caller's own row (user_id = caller), then says { deleted: <the id sent> }",
  'GET /v1/admin/projects/stats': "echoes the X-Mushi-Project-Id hint as activeProjectId; its name is read only for the caller's own apps",
  'GET /v1/admin/workspace/nav-meta': "names the sub-reads it ran for the hinted app; each sub-read refused A",
  'POST /v1/admin/lessons/approve-many': 'answers per id sent: refused (another app) or approved; reads no lesson of an app the caller cannot reach',
  'POST /v1/admin/lessons/reject-many': 'answers per id sent: refused (another app) or rejected; reads no lesson of an app the caller cannot reach',
}

/** Registered by their parent module with its deps (ci.ts, work.ts), so the sweep reaches them there. */
const SUB_REGISTERED = new Set(['registerCiJobDebugRoutes', 'registerCodeAuditCollapseRoutes', 'registerWorkStatusRoutes'])

let app: Hono
const loadFailures: string[] = []
const pending: Promise<unknown>[] = []

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
  ;(globalThis as { EdgeRuntime?: unknown }).EdgeRuntime = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })))
  app = new Hono()
  const dir = resolve(__dirname, '../../supabase/functions/api/routes')
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.includes('.test.')).sort()) {
    try {
      const mod = (await import(resolve(dir, file))) as Record<string, unknown>
      for (const [name, register] of Object.entries(mod)) {
        if (!/^register\w*Routes?$/.test(name) || typeof register !== 'function' || SUB_REGISTERED.has(name)) continue
        try {
          ;(register as (a: unknown) => void)(app)
        } catch (err) {
          loadFailures.push(`${file}#${name}: ${String(err).slice(0, 120)}`)
        }
      }
    } catch (err) {
      loadFailures.push(`${file}: ${String(err).slice(0, 120)}`)
    }
  }
}, 240_000)
afterAll(() => {
  vi.unstubAllGlobals()
})

/** B's rows as they stand: anything A changes here is a cross-tenant write. */
function bRows(db: FakeDb): string {
  const out: Record<string, unknown[]> = {}
  for (const [t, rows] of Object.entries(db.tables as Record<string, Row[]>)) {
    const mine = rows.filter((r) => r.project_id === PB || r.organization_id === ORG_B || r.id === PB || r.id === ORG_B || r.id === RB || r.id === FB || r.id === OB)
    if (mine.length) out[t] = mine
  }
  return JSON.stringify(out)
}

interface Outcome { status: number; leaked: boolean; idsShown: boolean; changedB: boolean }
const REQUEST_MS = 4_000
/** B's ids: an answer that names one of them has resolved B's app, team, report, fix or row. */
const B_IDS = [PB, ORG_B, RB, FB, OB]

async function call(identity: Identity, method: string, path: string, on: Hono = app): Promise<Outcome> {
  state.identity = identity
  const db = seed()
  state.db = db
  const before = bRows(db)
  let status = 0
  let text = ''
  // A route that waits on something the sweep never answers (a retry sleep, a stream) counts as
  // not proven after a few seconds instead of holding the sweep.
  const deadline = <T,>(p: Promise<T>, ms: number) =>
    Promise.race([p, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms))])
  try {
    const url = `${fill(path)}?project_id=${PB}&projectId=${PB}&org_id=${ORG_B}`
    const res = await deadline(
      (async () => {
        const r = await on.request(url, {
          method,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer t', 'X-Mushi-Project-Id': PB, 'X-Mushi-Org-Id': ORG_B, 'x-org-id': ORG_B },
          body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(BODY),
        })
        return { status: r.status, text: await r.text() }
      })(),
      REQUEST_MS,
    )
    if (res === 'timeout') status = 504
    else ({ status, text } = res)
  } catch {
    status = 500
  }
  for (let i = 0; i < 5 && pending.length; i++) await deadline(Promise.allSettled(pending.splice(0)), REQUEST_MS)
  return { status, leaked: text.includes(MARKER), idsShown: B_IDS.some((id) => text.includes(id)), changedB: bRows(db) !== before }
}

describe('two tenants: A never reads or changes B through any api route', () => {
  it('every route module loads', () => {
    expect(loadFailures).toEqual([])
    expect(app.routes.length).toBeGreaterThan(800)
  })

  // The sweep must fail on the bug it is for: a route that reads a report by id without asking
  // whose it is (the code before an ownership check) shows B's data to A, and a route that
  // updates by id changes B's row.
  it('control: a route without an ownership check is caught (read and write)', async () => {
    const { getServiceClient } = await import('../../supabase/functions/_shared/db.ts')
    const { jwtAuth } = await import('../../supabase/functions/_shared/auth.ts')
    const leaky = new Hono()
    leaky.get('/v1/admin/leaky/reports/:id', jwtAuth as never, async (c) => {
      const { data } = await (getServiceClient() as unknown as FakeDb).from('reports').select('*').eq('id', c.req.param('id')).maybeSingle()
      return c.json({ ok: true, data })
    })
    leaky.patch('/v1/admin/leaky/reports/:id', jwtAuth as never, async (c) => {
      await (getServiceClient() as unknown as FakeDb).from('reports').update({ status: 'closed' }).eq('id', c.req.param('id'))
      return c.json({ ok: true })
    })
    // Numbers only, no text: still B's report, named by its id.
    leaky.get('/v1/admin/leaky/reports/:id/count', jwtAuth as never, async (c) => {
      const { data } = await (getServiceClient() as unknown as FakeDb).from('reports').select('*').eq('id', c.req.param('id')).maybeSingle()
      return c.json({ ok: true, id: (data as { id?: string } | null)?.id ?? null, count: data ? 1 : 0 })
    })
    expect((await call('A', 'GET', '/v1/admin/leaky/reports/:id', leaky)).leaked).toBe(true)
    expect((await call('A', 'PATCH', '/v1/admin/leaky/reports/:id', leaky)).changedB).toBe(true)
    const counted = await call('A', 'GET', '/v1/admin/leaky/reports/:id/count', leaky)
    expect(counted.leaked).toBe(false)
    expect(counted.idsShown && counted.status < 300).toBe(true)
  })

  it("A's session and A's account key get none of B's data or ids and change none of B's rows", async () => {
    const seen = new Set<string>()
    const leaks: string[] = []
    const notRefused: string[] = []
    const provenKeys: string[] = []
    const notProvenKeys: string[] = []
    const statuses: Record<string, number> = {}
    for (const r of app.routes) {
      if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(r.method)) continue
      const key = `${r.method} ${r.path}`
      if (seen.has(key)) continue
      seen.add(key)
      const control = await call('B', r.method, r.path)
      const reached = control.leaked || control.idsShown || control.changedB
      for (const who of ['A', 'AKey'] as const) {
        const out = await call(who, r.method, r.path)
        statuses[String(out.status)] = (statuses[String(out.status)] ?? 0) + 1
        if (out.leaked) leaks.push(`${key} (${who} ${out.status}): B's data in the answer`)
        if (out.changedB) leaks.push(`${key} (${who} ${out.status}): changed B's rows`)
        // Not only text: a success that names B's app, team, report, fix or row (with its counts,
        // statuses, flags) has resolved B's data for A. A refusal (4xx) may echo the id A sent; an
        // answer scoped to A's own apps (the list routes) names none of B's. Routes the manifest
        // declares open by design (public; no tenant data, or a token or signature names the row)
        // are the exception.
        if (out.status < 300 && out.idsShown && !OPEN_BY_DESIGN.has(key) && !(key in ECHOES_INPUT)) notRefused.push(`${key} (${who} ${out.status})`)
      }
      if (seen.size % 100 === 0) console.info(`[two-tenant-sweep] ${seen.size} routes so far`)
      ;(reached ? provenKeys : notProvenKeys).push(key)
    }
    const family = (keys: string[], re: RegExp) => keys.filter((k) => re.test(k)).length
    const families = Object.entries(FAMILIES).map(([name, re]) => `${name} ${family(provenKeys, re)} proven / ${family(notProvenKeys, re)} not`)
    console.info(
      `[two-tenant-sweep] ${seen.size} routes; B's own owner reached B's data on ${provenKeys.length} (A's refusal proven there), ` +
        `${notProvenKeys.length} not proven by this sweep; A's statuses ${JSON.stringify(statuses)}`,
    )
    console.info(`[two-tenant-sweep] by family: ${families.join('; ')}`)
    console.info(`[two-tenant-sweep] not proven, named families: ${notProvenKeys.filter((k) => Object.values(FAMILIES).some((re) => re.test(k))).join(' | ')}`)
    if (notRefused.length) console.info(`[two-tenant-sweep] answered A with B's ids: ${notRefused.join(' | ')}`)
    expect(provenKeys.length).toBeGreaterThan(200)
    expect(leaks).toEqual([])
    expect(notRefused).toEqual([])
    // The families the review named first each have routes proven here.
    for (const [name, re] of Object.entries(FAMILIES)) expect(family(provenKeys, re), name).toBeGreaterThan(0)
  }, 1_200_000)
})
