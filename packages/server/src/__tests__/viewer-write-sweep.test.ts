/**
 * FILE: packages/server/src/__tests__/viewer-write-sweep.test.ts
 * PURPOSE: Review r5 (lead, on the owner's delegation, 2026-12-10). A viewer is read only. Every
 *          changing route (POST, PUT, PATCH, DELETE) of every api route module is called as
 *          (1) a console session of a viewer of one app who is not on its team (the viewer
 *          account of a signed-in Screens check) and (2) that person's account key with every
 *          scope, aimed at that app. None may change a row of the app's data, call an outside
 *          service, or start database work: the in-memory database must be unchanged, no fetch
 *          may leave, and only reading rpcs may run.
 *
 * The rule is enforced in one place (api/shared.ts forRequest, resolveOwnedProject;
 * _shared/project-access.ts withoutViewerApps): in a changing request a viewer role reaches
 * nothing. Status codes differ by route (403 from the resolver, 404 where a route hides an app it
 * cannot open, 400 for a body it rejects first); what this test holds is that nothing changes.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const T = 'a0000000-0000-4000-8000-0000000000a1'
const VP = 'a0000000-0000-4000-8000-0000000000a3'
const OWNER = 'c0000000-0000-4000-8000-000000000001'
const VIEWER = 'c0000000-0000-4000-8000-000000000004'
const TEAM_VIEWER = 'c0000000-0000-4000-8000-000000000005'
/** Not on the team; an ADMIN row on the app (the guest rule: writes nothing whatever the role). */
const GUEST_ADMIN = 'c0000000-0000-4000-8000-000000000006'
/** Controls: on the team; they must keep the owner's writes (catches a gate that refuses too much). */
const TEAM_ADMIN = 'c0000000-0000-4000-8000-000000000007'
const TEAM_MEMBER_APP_ADMIN = 'c0000000-0000-4000-8000-000000000008'
const TEAM_MEMBER = 'c0000000-0000-4000-8000-000000000009'
const P1 = 'b0000000-0000-4000-8000-000000000001'
const R1 = 'd0000000-0000-4000-8000-000000000001'
const F1 = 'e0000000-0000-4000-8000-000000000001'
const OTHER_ID = 'f0000000-0000-4000-8000-000000000009'

type Identity = 'session' | 'accountKey' | 'teamViewer' | 'teamViewerKey' | 'guestAdmin' | 'guestAdminKey' | 'owner' | 'teamAdmin' | 'teamMemberAppAdmin' | 'teamMember'
const state = vi.hoisted(() => ({ db: null as unknown, identity: 'session' as string }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => state.db,
  getUserClient: () => state.db,
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), withSentry: (f: unknown) => f }))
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
    c.set('userId', { owner: OWNER, teamAdmin: TEAM_ADMIN, teamMemberAppAdmin: TEAM_MEMBER_APP_ADMIN, teamMember: TEAM_MEMBER }[id] ?? (id.startsWith('teamViewer') ? TEAM_VIEWER : id.startsWith('guestAdmin') ? GUEST_ADMIN : VIEWER))
    c.set('userEmail', 'viewer@example.com')
    if (id === 'accountKey' || id.endsWith('Key')) {
      c.set('authMethod', 'apiKey')
      c.set('isOrgScopedKey', true)
      c.set('apiKeyId', 'k-viewer')
      // Every scope: the worst case for a key; only the viewer role may stop a write.
      c.set('apiKeyScopes', ['mcp:read', 'mcp:write', 'fixes:dispatch', 'report:write'])
    } else {
      c.set('authMethod', 'jwt')
    }
    await runForRequestMethod(c.req.method, next)
  }
  return {
    ...actual,
    jwtAuth: pass,
    apiKeyAuth: pass,
    adminOrApiKey: () => pass,
    requireApiKeyScope: () => pass,
  }
})

// Plan gates answer 402 before a route's own access check; the sweep is about that check.
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, requireFeature: () => async (_c: unknown, next: () => Promise<void>) => next() }
})

/** Tables a refused request may still touch: none of them is the app's data. */
const INFRASTRUCTURE = new Set(['request_idempotency', 'scoped_rate_limits', 'rate_limit_buckets', 'api_rate_limits'])
/** rpcs that only read (or count a rate limit). Anything else run in a viewer's write is flagged. */
const READING_RPCS = new Set([
  'mushi_accessible_project_ids',
  'project_access_role',
  'project_access_roles',
  'console_project_counts',
  'project_latest_reports',
  'billing_llm_cost_by_project',
  // A rate-limit claim (the natural-language query's per-user limit), not the app's data.
  'nl_query_rate_limit_claim',
])

function seed(): FakeDb {
  const now = '2026-12-10T00:00:00Z'
  return makeFakeDb(
    {
      organizations: [
        { id: T, name: 'Acme', slug: 'acme', owner_id: OWNER, is_personal: false, plan_id: 'pro', created_at: now },
        { id: VP, name: 'Viewer personal', slug: 'vp', owner_id: VIEWER, is_personal: true, plan_id: 'free_cloud', created_at: now },
      ],
      organization_members: [
        { organization_id: T, user_id: OWNER, role: 'owner', created_at: now },
        { organization_id: VP, user_id: VIEWER, role: 'owner', created_at: now },
        // A viewer on the team itself (every app of the team, read only).
        { organization_id: T, user_id: TEAM_VIEWER, role: 'viewer', created_at: now },
        { organization_id: T, user_id: TEAM_ADMIN, role: 'admin', created_at: now },
        { organization_id: T, user_id: TEAM_MEMBER_APP_ADMIN, role: 'member', created_at: now },
        { organization_id: T, user_id: TEAM_MEMBER, role: 'member', created_at: now },
      ],
      projects: [{ id: P1, name: 'checked app', slug: 'checked-app', owner_id: OWNER, organization_id: T, created_at: now }],
      project_members: [
        { project_id: P1, user_id: OWNER, role: 'owner' },
        { project_id: P1, user_id: VIEWER, role: 'viewer', invited_by: OWNER },
        { project_id: P1, user_id: GUEST_ADMIN, role: 'admin', invited_by: OWNER },
        { project_id: P1, user_id: TEAM_MEMBER_APP_ADMIN, role: 'admin', invited_by: OWNER },
      ],
      project_settings: [{ project_id: P1, autofix_enabled: true }],
      reports: [{ id: R1, project_id: P1, status: 'new', severity: 'high', summary: 'Broken', description: 'x', created_at: now }],
      fix_attempts: [{ id: F1, project_id: P1, report_id: R1, status: 'completed', pr_url: 'https://github.com/o/r/pull/1', pr_number: 1, created_at: now }],
      // A row of the viewer's app under the id every other path parameter gets, so routes get past
      // "not found" and reach their access check (the owner control shows which do).
      ...Object.fromEntries(ROWS_UNDER_OTHER_ID.map((t) => [t, [{ id: OTHER_ID, project_id: P1, report_id: R1, status: 'pending', created_at: now, run_id: OTHER_ID, step_index: 0 }]])),
      skill_pipeline_step_runs: [{ id: OTHER_ID, run_id: OTHER_ID, project_id: P1, step_index: 0, status: 'pending' }],
    },
    { autoId: true },
  )
}

const ROWS_UNDER_OTHER_ID = [
  'qa_stories', 'skill_pipeline_runs', 'reporter_outbox', 'sdk_upgrade_jobs', 'fix_dispatch_jobs', 'report_groups',
  'project_personas', 'ux_runs', 'research_snippets', 'inventory_proposals', 'lessons', 'notifications',
  'project_repos', 'project_integrations', 'published_apps', 'merge_queue', 'fix_merge_queue', 'skill_sources',
  'content_quality_issues', 'journeys', 'acceptance_checks', 'fine_tuning_jobs', 'release_kits', 'project_videos', 'project_video_voices', 'work_lanes',
  'reporter_notifications', 'inventory_nodes',
]

/** A path with its params filled: the viewer's app for app ids, its report and fix where named. */
function fill(path: string): string {
  return path
    .replace(/\/projects\/:[A-Za-z]+/g, `/projects/${P1}`)
    .replace(/\/(inventory|ci|apps|project)\/:[A-Za-z]+/g, `/$1/${P1}`)
    .replace(/\/reports\/:[A-Za-z]+/g, `/reports/${R1}`)
    .replace(/\/fixes\/:[A-Za-z]+/g, `/fixes/${F1}`)
    .replace(/:(pid|projectId|project_id)\b/g, P1)
    .replace(/:(reportId|report_id)\b/g, R1)
    .replace(/:(fixId|fix_id|attemptId)\b/g, F1)
    .replace(/:stepIndex\b/g, '0')
    .replace(/:[A-Za-z_]+\{[^}]*\}/g, OTHER_ID)
    .replace(/:[A-Za-z_]+/g, OTHER_ID)
    .replace(/\*$/, 'x')
}

const BODY = {
  project_id: P1, projectId: P1, project_ids: [P1], projectIds: [P1],
  report_id: R1, reportId: R1, ids: [R1], report_ids: [R1], reportIds: [R1],
  fix_id: F1, fixId: F1, message: 'x', body: 'x', name: 'x', label: 'x', title: 'x', url: 'https://example.com',
  enabled: true, value: 'x', status: 'dismissed', scopes: ['mcp:read', 'mcp:write'], dryRun: false, question: 'x',
}

/** Registered by their parent module with its deps (ci.ts, work.ts), so the sweep reaches them there. */
const SUB_REGISTERED = new Set(['registerCiJobDebugRoutes', 'registerCodeAuditCollapseRoutes', 'registerWorkStatusRoutes'])

let app: Hono
const loadFailures: string[] = []
const fetches: string[] = []

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    fetches.push(String(input instanceof Request ? input.url : input))
    return new Response('{}', { status: 503 })
  }))
  app = new Hono()
  const dir = resolve(__dirname, '../../supabase/functions/api/routes')
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.includes('.test.')).sort()) {
    try {
      const mod = (await import(resolve(dir, file))) as Record<string, unknown>
      for (const [name, register] of Object.entries(mod)) {
        if (!/^register\w*Routes$/.test(name) || typeof register !== 'function' || SUB_REGISTERED.has(name)) continue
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

interface Finding { method: string; path: string; status: number; tables: string[]; rpcs: string[]; fetches: string[] }

/**
 * Writes outside the tables a route may start: storage uploads and removals, and other edge
 * functions it invokes. Recorded per request, as table changes are.
 */
function recordSideEffects(db: FakeDb, out: string[]): void {
  const writes = new Set(['upload', 'update', 'remove', 'move', 'copy', 'uploadToSignedUrl', 'createSignedUploadUrl'])
  ;(db as unknown as { storage: unknown }).storage = {
    from: (bucket: string) =>
      new Proxy({}, {
        get: (_t, method: string) => async () => {
          if (writes.has(method)) out.push(`storage:${bucket}.${method}`)
          return { data: null, error: { message: 'no storage in the sweep' } }
        },
      }),
  }
  ;(db as unknown as { functions: unknown }).functions = {
    invoke: async (name: string) => {
      out.push(`functions:${name}`)
      return { data: null, error: { message: 'no functions in the sweep' } }
    },
  }
}

/** Background work (runInBackground, waitUntil) runs to the end before the database is compared. */
const pending: Promise<unknown>[] = []
;(globalThis as { EdgeRuntime?: unknown }).EdgeRuntime = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
async function flushBackground(): Promise<void> {
  for (let i = 0; i < 5 && pending.length; i++) await Promise.allSettled(pending.splice(0))
}

/** Changing routes a viewer may use: each changes only the caller's own row. */
const OWN_ROW_ROUTES = new Map<string, string>([
  ['DELETE /v1/admin/projects/:id/membership', 'leave an app you were given (your own project_members row)'],
])

async function sweep(identity: Identity) {
  state.identity = identity
  const seen = new Set<string>()
  const routes = app.routes.filter((r) => /^(POST|PUT|PATCH|DELETE)$/.test(r.method) && /^\/v1\/(admin|org)\//.test(r.path))
  const findings: Finding[] = []
  const statuses: Record<string, number> = {}
  const answered: string[] = []
  const statusOf = new Map<string, number>()
  for (const r of routes) {
    const key = `${r.method} ${r.path}`
    if (seen.has(key)) continue
    seen.add(key)
    const db = seed()
    const rpcCalls: string[] = []
    const rpc = db.rpc.bind(db)
    db.rpc = (async (fn: string, args?: Record<string, unknown>) => {
      rpcCalls.push(fn)
      return rpc(fn, args)
    }) as never
    state.db = db
    const sideEffects: string[] = []
    recordSideEffects(db, sideEffects)
    const before = JSON.stringify(db.tables)
    fetches.length = 0
    let status = 0
    try {
      const res = await app.request(fill(r.path), {
        method: r.method,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer t', 'X-Mushi-Project-Id': P1, 'X-Mushi-Org-Id': T },
        body: JSON.stringify(BODY),
      })
      status = res.status
      await res.text()
    } catch {
      status = 500
    }
    await flushBackground()
    statuses[String(status)] = (statuses[String(status)] ?? 0) + 1
    if (status < 300) answered.push(`${status} ${key}`)
    statusOf.set(key, status)
    const after = JSON.parse(JSON.stringify(db.tables)) as Record<string, unknown[]>
    const was = JSON.parse(before) as Record<string, unknown[]>
    const tables = Object.keys({ ...was, ...after }).filter(
      (t) => !INFRASTRUCTURE.has(t) && JSON.stringify(was[t] ?? []) !== JSON.stringify(after[t] ?? []),
    )
    const rpcs = [...rpcCalls.filter((f) => !READING_RPCS.has(f)), ...sideEffects]
    if (identity !== 'owner' && OWN_ROW_ROUTES.has(key)) continue
    if (tables.length || rpcs.length || fetches.length) findings.push({ method: r.method, path: r.path, status, tables, rpcs, fetches: [...fetches] })
  }
  return { count: seen.size, findings, statuses, answered, statusOf }
}

/** Routes the review named (security review r5, finding 5). Each must be proven: the owner changes something through it and the viewer does not. */
const NAMED = [
  'POST /v1/admin/fixes/dispatch', 'POST /v1/admin/skills/pipelines', 'POST /v1/admin/skills/pipelines/:runId/start',
  'POST /v1/admin/skills/pipelines/:runId/steps/:stepIndex/checkin', 'POST /v1/admin/projects/:pid/sdk-upgrade',
  'POST /v1/admin/judge/run', 'POST /v1/admin/projects/:id/radar/run', 'POST /v1/admin/projects/:id/recipe/refresh',
  'POST /v1/admin/projects/:id/design/deviance/run', 'POST /v1/admin/projects/:id/audit', 'POST /v1/admin/fixes', 'POST /v1/admin/fixes/:id/refresh-ci',
  'POST /v1/admin/reports/:id/reply', 'POST /v1/admin/reports/:id/request-info', 'POST /v1/admin/reporter-outbox/:id/release',
  'PATCH /v1/admin/inventory/:projectId/stories/:qaStoryId/approval', 'POST /v1/admin/inventory/:projectId/stories/:storyNodeId/generate-test',
  'POST /v1/admin/inventory/:projectId/map-from-live', 'POST /v1/admin/projects/:id/recipe/changes',
]

/** Every identity that must change nothing: viewers of the app or the team, and guests whatever their app role. */
const REFUSED_IDENTITIES = ['session', 'accountKey', 'teamViewer', 'teamViewerKey', 'guestAdmin', 'guestAdminKey'] as const

/**
 * App-admin writes: gated by canManageProjectSdkConfig / projectConfigDenied (app owner, team
 * owner/admin, or an owner/admin app row of a team member above viewer), as on master. R1.
 */
const APP_ADMIN_WRITES = new Set<string>([
  'POST /v1/admin/projects/:id/identity-secret',
  'DELETE /v1/admin/projects/:id/identity-secret',
  'PUT /v1/admin/projects/:id/assistant',
  'PUT /v1/admin/projects/:id/sdk-config',
  'POST /v1/admin/lessons/:id/approve',
])

let ownerChanged = new Set<string>()
let ownerStatus = new Map<string, number>()
const viewerFindings = new Map<string, Finding[]>()
const viewerStatus = new Map<string, Map<string, number>>()

describe('a viewer changes nothing through any changing api route', () => {
  it('every route module loads (the sweep covers them all)', () => {
    expect(loadFailures).toEqual([])
    expect(app.routes.length).toBeGreaterThan(500)
  })

  // The detector works: the app's team owner, sent the same requests, changes rows on many routes.
  it('control: the team owner changes rows through many of the same routes', async () => {
    const { findings, statusOf } = await sweep('owner')
    ownerChanged = new Set(findings.map((f) => `${f.method} ${f.path}`))
    ownerStatus = statusOf
    console.info(`[viewer-write-sweep] owner control: ${ownerChanged.size} routes changed something`)
    expect(ownerChanged.size).toBeGreaterThan(60)
  }, 600_000)

  for (const identity of REFUSED_IDENTITIES) {
    const who = {
      session: 'console session of a viewer of one app',
      accountKey: 'that viewer\'s account key with every scope',
      teamViewer: 'console session of a viewer on the team',
      teamViewerKey: 'a team viewer\'s account key with every scope',
      guestAdmin: 'console session of a guest with an ADMIN row on the app (not on the team)',
      guestAdminKey: 'that guest\'s account key with every scope',
    }[identity]
    it(`as a ${who}: no row, no outside call, no database work`, async () => {
      const { count, findings, statuses, answered, statusOf } = await sweep(identity)
      viewerFindings.set(identity, findings)
      viewerStatus.set(identity, statusOf)
      expect(count).toBeGreaterThan(200)
      // Printed so the review can see how each route refused (403 / 404 / 400 ...), and which
      // answered 2xx while changing nothing.
      console.info(`[viewer-write-sweep] ${identity}: ${count} routes, statuses ${JSON.stringify(statuses)}; 2xx: ${answered.join(' | ')}`)
      expect(findings).toEqual([])
    }, 600_000)
  }

  // Every changing /v1/admin and /v1/org route the generated reference lists is swept (none is
  // registered only in a function's index.ts or outside api/routes).
  it('the sweep reaches every changing admin route the route reference lists', () => {
    const ref = JSON.parse(readFileSync(resolve(__dirname, '../../../../apps/docs/public/api-routes.json'), 'utf8')) as { routes: Array<{ method: string; path: string }> }
    const norm = (p: string) => p.replace(/\{[^}]+\}/g, ':p').replace(/:[A-Za-z_]+/g, ':p')
    const swept = new Set(app.routes.map((r) => `${r.method} ${norm(r.path)}`))
    const missing = ref.routes
      .filter((r) => /^(POST|PUT|PATCH|DELETE)$/.test(r.method) && /^\/v1\/(admin|org)\//.test(r.path))
      .map((r) => `${r.method} ${norm(r.path)}`)
      .filter((k) => !swept.has(k))
    expect(missing).toEqual([])
  })

  // Controls (security review r5 round 5): the team's admin keeps every write the owner has on
  // the owner's app, and a team member with an admin app row keeps the app-admin writes (R1).
  it('controls: a team admin changes what the owner changes; a team member with an admin app row keeps app-admin writes', async () => {
    const admin = new Set((await sweep('teamAdmin')).findings.map((f) => `${f.method} ${f.path}`))
    const memberAppAdmin = new Set((await sweep('teamMemberAppAdmin')).findings.map((f) => `${f.method} ${f.path}`))
    const member = new Set((await sweep('teamMember')).findings.map((f) => `${f.method} ${f.path}`))
    // Not vacuous: the owner does change the app-admin writes in this run.
    expect([...APP_ADMIN_WRITES].filter((k) => !ownerChanged.has(k))).toEqual([])
    // A plain team member keeps every member-level write: what a team member with an admin app row
    // changes, less the writes that row (or a team owner/admin role) gates.
    const memberLevel = [...memberAppAdmin].filter((k) => !APP_ADMIN_WRITES.has(k))
    expect(memberLevel.length).toBeGreaterThan(40)
    const memberLost = memberLevel.filter((k) => !member.has(k))
    console.info(`[viewer-write-sweep] team member changes ${member.size} of ${memberLevel.length} member-level writes; lost: ${memberLost.join(' | ') || 'none'}`)
    expect(memberLost).toEqual([])
    const adminMissing = [...ownerChanged].filter((k) => !admin.has(k))
    const memberMissing = [...APP_ADMIN_WRITES].filter((k) => ownerChanged.has(k) && !memberAppAdmin.has(k))
    console.info(`[viewer-write-sweep] team admin changes ${admin.size}, member+app-admin ${memberAppAdmin.size}; admin missing: ${adminMissing.join(' | ') || 'none'}; member missing: ${memberMissing.join(' | ') || 'none'}`)
    expect(adminMissing).toEqual([])
    expect(memberMissing).toEqual([])
  }, 600_000)

  it('proven routes: the owner changes something, the viewer nothing; the named ones are among them', () => {
    // (b) Every route the owner changes something through refuses every viewer identity outright.
    const refusedAll = new Set([401, 403, 404])
    const notRefused = [...ownerChanged].flatMap((k) =>
      REFUSED_IDENTITIES.filter((id) => !refusedAll.has(viewerStatus.get(id)?.get(k) ?? 0)).map((id) => `${k} (${id} ${viewerStatus.get(id)?.get(k)})`),
    ).filter((k) => !OWN_ROW_ROUTES.has(k.split(' (')[0]!))
    expect(notRefused).toEqual([])
    const proven = [...ownerChanged].filter((k) => [...viewerFindings.values()].every((fs) => !fs.some((f) => `${f.method} ${f.path}` === k)))
    const named = NAMED.filter((k) => app.routes.some((r) => `${r.method} ${r.path}` === k))
    const unproven = named.filter((k) => !ownerChanged.has(k))
    const statusLine = named.map((k) => `${k}: owner ${ownerStatus.get(k)}, session ${viewerStatus.get('session')?.get(k)}, key ${viewerStatus.get('accountKey')?.get(k)}`)
    console.info(`[viewer-write-sweep] proven: ${proven.length}; named routes not reached by the owner control: ${unproven.join(' | ') || 'none'}`)
    console.info(`[viewer-write-sweep] named statuses: ${statusLine.join(' || ')}`)
    expect(proven.length).toBe(ownerChanged.size)
    expect(named).toHaveLength(NAMED.length)
    // Each named route: the owner gets past the access check (a change, or an answer other than
    // 401/403/404) and both viewer identities are refused there.
    const refused = new Set([401, 403, 404])
    for (const k of named) {
      expect(ownerChanged.has(k) || !refused.has(ownerStatus.get(k) ?? 0), `${k}: owner ${ownerStatus.get(k)}`).toBe(true)
      for (const id of REFUSED_IDENTITIES) expect(refused.has(viewerStatus.get(id)?.get(k) ?? 0), `${k}: ${id} ${viewerStatus.get(id)?.get(k)}`).toBe(true)
    }
  })
})
