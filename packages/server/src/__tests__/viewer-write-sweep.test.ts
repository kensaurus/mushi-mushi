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
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const T = 'a0000000-0000-4000-8000-0000000000a1'
const VP = 'a0000000-0000-4000-8000-0000000000a3'
const OWNER = 'c0000000-0000-4000-8000-000000000001'
const VIEWER = 'c0000000-0000-4000-8000-000000000004'
const P1 = 'b0000000-0000-4000-8000-000000000001'
const R1 = 'd0000000-0000-4000-8000-000000000001'
const F1 = 'e0000000-0000-4000-8000-000000000001'
const OTHER_ID = 'f0000000-0000-4000-8000-000000000009'

const state = vi.hoisted(() => ({ db: null as unknown, identity: 'session' as 'session' | 'accountKey' | 'owner' }))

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
    c.set('userId', state.identity === 'owner' ? OWNER : VIEWER)
    c.set('userEmail', 'viewer@example.com')
    if (state.identity === 'accountKey') {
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
      ],
      projects: [{ id: P1, name: 'checked app', slug: 'checked-app', owner_id: OWNER, organization_id: T, created_at: now }],
      project_members: [
        { project_id: P1, user_id: OWNER, role: 'owner' },
        { project_id: P1, user_id: VIEWER, role: 'viewer', invited_by: OWNER },
      ],
      project_settings: [{ project_id: P1, autofix_enabled: true }],
      reports: [{ id: R1, project_id: P1, status: 'new', severity: 'high', summary: 'Broken', description: 'x', created_at: now }],
      fix_attempts: [{ id: F1, project_id: P1, report_id: R1, status: 'completed', pr_url: 'https://github.com/o/r/pull/1', pr_number: 1, created_at: now }],
    },
    { autoId: true },
  )
}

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
    .replace(/:[A-Za-z_]+\{[^}]*\}/g, OTHER_ID)
    .replace(/:[A-Za-z_]+/g, OTHER_ID)
    .replace(/\*$/, 'x')
}

const BODY = {
  project_id: P1, projectId: P1, project_ids: [P1], projectIds: [P1],
  report_id: R1, reportId: R1, ids: [R1], report_ids: [R1], reportIds: [R1],
  fix_id: F1, fixId: F1, message: 'x', body: 'x', name: 'x', label: 'x', title: 'x', url: 'https://example.com',
  enabled: true, value: 'x', status: 'dismissed', scopes: ['mcp:read', 'mcp:write'], dryRun: false,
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

async function sweep(identity: 'session' | 'accountKey' | 'owner') {
  state.identity = identity
  const seen = new Set<string>()
  const routes = app.routes.filter((r) => /^(POST|PUT|PATCH|DELETE)$/.test(r.method) && /^\/v1\/(admin|org)\//.test(r.path))
  const findings: Finding[] = []
  const statuses: Record<string, number> = {}
  const answered: string[] = []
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
    statuses[String(status)] = (statuses[String(status)] ?? 0) + 1
    if (status < 300) answered.push(`${status} ${key}`)
    const after = JSON.parse(JSON.stringify(db.tables)) as Record<string, unknown[]>
    const was = JSON.parse(before) as Record<string, unknown[]>
    const tables = Object.keys({ ...was, ...after }).filter(
      (t) => !INFRASTRUCTURE.has(t) && JSON.stringify(was[t] ?? []) !== JSON.stringify(after[t] ?? []),
    )
    const rpcs = rpcCalls.filter((f) => !READING_RPCS.has(f))
    if (tables.length || rpcs.length || fetches.length) findings.push({ method: r.method, path: r.path, status, tables, rpcs, fetches: [...fetches] })
  }
  return { count: seen.size, findings, statuses, answered }
}

describe('a viewer changes nothing through any changing api route', () => {
  it('every route module loads (the sweep covers them all)', () => {
    expect(loadFailures).toEqual([])
    expect(app.routes.length).toBeGreaterThan(500)
  })

  for (const identity of ['session', 'accountKey'] as const) {
    it(`as a ${identity === 'session' ? 'console session' : 'account key with every scope'}: no row, no outside call, no database work`, async () => {
      const { count, findings, statuses, answered } = await sweep(identity)
      expect(count).toBeGreaterThan(200)
      // Printed so the review can see how each route refused (403 / 404 / 400 ...), and which
      // answered 2xx while changing nothing.
      console.info(`[viewer-write-sweep] ${identity}: ${count} routes, statuses ${JSON.stringify(statuses)}; 2xx: ${answered.join(' | ')}`)
      expect(findings).toEqual([])
    }, 600_000)
  }

  // The detector works: the app's team owner, sent the same requests, changes rows on many routes.
  it('control: the team owner changes rows through many of the same routes', async () => {
    const { findings } = await sweep('owner')
    console.info(`[viewer-write-sweep] owner control: ${findings.length} routes changed something`)
    expect(findings.length).toBeGreaterThan(40)
  }, 600_000)
})
