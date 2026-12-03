/**
 * FILE: lessons-approval.test.ts
 * PURPOSE: ADR 0089 §11. A lesson is a model's text that agents read as
 *          advice, so it is served only after an owner or admin approves it:
 *          - approve is owner/admin only, writes its audit row first, and
 *            changes nothing when the audit row cannot be written;
 *          - /v1/sync/lessons (the CLI's lessons file) and an API key on
 *            /v1/admin/lessons (the MCP tools) get approved lessons only;
 *          - the console still lists the ones waiting, and the stats say so.
 *          lessons.query filters in SQL (match_lessons), tested on Postgres.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = vi.fn()
  logger.child = () => logger
  return logger
})

const state = vi.hoisted(() => ({
  db: null as unknown,
  role: 'admin' as 'owner' | 'admin' | 'member',
  auditDown: false,
}))

const P = '1000000a-0000-4000-8000-000000000000'
const USER = '2000000a-0000-4000-8000-000000000000'
const L_WAIT = '3000000a-0000-4000-8000-000000000001'
const L_OK = '3000000a-0000-4000-8000-000000000002'
const L_RETIRED = '3000000a-0000-4000-8000-000000000003'

vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn() }))
vi.mock('../../supabase/functions/_shared/edge-proxy.ts', () => ({ forwardedClientIp: async () => null }))
vi.mock('../../supabase/functions/_shared/llm-usage.ts', () => ({ recordLlmUsage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/lesson-cluster-retire.ts', () => ({ retirePromotedCluster: async () => ({ error: null }) }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  type C = { set: (k: string, v: unknown) => void; req: { header: (n: string) => string | undefined } }
  const asCaller = async (c: C, next: () => Promise<void>) => {
    if (c.req.header('x-mushi-api-key')) {
      c.set('authMethod', 'apiKey')
      c.set('projectId', '1000000a-0000-4000-8000-000000000000')
    } else {
      c.set('authMethod', 'jwt')
      c.set('userId', '2000000a-0000-4000-8000-000000000000')
    }
    await next()
  }
  return {
    jwtAuth: asCaller,
    apiKeyAuth: asCaller,
    adminOrApiKey: () => asCaller,
    requireApiKeyScope: () => async (_c: unknown, next: () => Promise<void>) => next(),
  }
})
vi.mock('../../supabase/functions/api/viewer-gate.ts', () => ({ denyViewerWrite: () => null }))
vi.mock('../../supabase/functions/api/shared.ts', () => {
  type C = { req: { param: (n: string) => string }; json: (b: unknown, s?: number) => Response }
  return {
    parseUuidParam: (c: C, name: string) => ({ ok: true, value: c.req.param(name) }),
    assertTargetProjectAccess: async () => ({ ok: true, role: 'admin' }),
    callerProjectIds: async () => ['1000000a-0000-4000-8000-000000000000'],
    intersectOrgAndProjectScope: async () => ['1000000a-0000-4000-8000-000000000000'],
    resolveOwnedProject: async () => ({ project: { id: '1000000a-0000-4000-8000-000000000000', name: 'Demo' } }),
    dbError: (c: C, e: { message: string }) => c.json({ ok: false, error: { code: 'DB_ERROR', message: e.message } }, 500),
    jsonNotFound: (c: C, m: string) => c.json({ ok: false, error: { code: 'NOT_FOUND', message: m } }, 404),
  }
})
vi.mock('../../supabase/functions/api/helpers.ts', () => ({
  projectConfigDenied: async (c: { json: (b: unknown, s: number) => Response }) =>
    state.role === 'member'
      ? c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Only project owners and admins can approve lessons.' } }, 403)
      : null,
}))

type Routes = typeof import('../../supabase/functions/api/routes/lessons.ts')
let routes: Routes
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  routes = await import('../../supabase/functions/api/routes/lessons.ts')
})

function lesson(id: string, over: Partial<Row> = {}): Row {
  return {
    id,
    project_id: P,
    cluster_id: null,
    rule_text: `Rule ${id.slice(-1)}`,
    anti_pattern: null,
    summary_paragraph: null,
    severity: 'warn',
    frequency: 3,
    last_reinforced_at: '2026-12-01T00:00:00Z',
    promoted_at: '2026-12-01T00:00:00Z',
    retired_at: null,
    approved_at: null,
    approved_by: null,
    ...over,
  }
}

let fake: FakeDb
beforeEach(() => {
  state.role = 'admin'
  state.auditDown = false
  fake = makeFakeDb(
    {
      lessons: [
        lesson(L_WAIT),
        lesson(L_OK, { approved_at: '2026-12-01T00:00:00Z', approved_by: USER }),
        lesson(L_RETIRED, { retired_at: '2026-12-01T00:00:00Z' }),
      ],
      mistake_clusters: [],
      audit_logs: [],
    },
    { autoId: true },
  )
  state.db = {
    ...fake,
    from: (table: string) =>
      table === 'audit_logs' && state.auditDown
        ? { insert: async () => ({ data: null, error: { code: '57P01', message: 'audit store unavailable' } }) }
        : fake.from(table),
  }
})

function app() {
  const a = new Hono()
  routes.registerLessonsRoutes(a as never)
  return a
}

async function call(method: string, path: string, headers: Record<string, string> = {}) {
  const res = await app().request(path, { method, headers: { 'content-type': 'application/json', ...headers } })
  return { status: res.status, json: (await res.json()) as { ok: boolean; data?: unknown; error?: { code?: string } } }
}

const rows = () => fake.tables.lessons as Row[]
const byId = (id: string) => rows().find((r) => r.id === id)!
const audit = () => (fake.tables.audit_logs ?? []) as Row[]

describe('approving a lesson', () => {
  it('an owner or admin approves it; the audit row names who and what', async () => {
    const r = await call('POST', `/v1/admin/lessons/${L_WAIT}/approve`)
    expect(r.status).toBe(200)
    expect(byId(L_WAIT)).toMatchObject({ approved_by: USER })
    expect(byId(L_WAIT).approved_at).toEqual(expect.any(String))
    expect(audit()).toHaveLength(1)
    expect(audit()[0]).toMatchObject({ action: 'lesson.approved', actor_id: USER, project_id: P, resource_type: 'lesson', resource_id: L_WAIT })
  })

  it('a member cannot approve, and nothing is written', async () => {
    state.role = 'member'
    const r = await call('POST', `/v1/admin/lessons/${L_WAIT}/approve`)
    expect(r.status).toBe(403)
    expect(byId(L_WAIT).approved_at).toBeNull()
    expect(audit()).toHaveLength(0)
  })

  it('no audit row, no approval: 503 and the lesson stays unserved', async () => {
    state.auditDown = true
    const r = await call('POST', `/v1/admin/lessons/${L_WAIT}/approve`)
    expect(r.status).toBe(503)
    expect(r.json.error?.code).toBe('AUDIT_UNAVAILABLE')
    expect(byId(L_WAIT)).toMatchObject({ approved_at: null, approved_by: null })
  })

  it('a retired lesson must be restored first', async () => {
    const r = await call('POST', `/v1/admin/lessons/${L_RETIRED}/approve`)
    expect(r.status).toBe(409)
    expect(byId(L_RETIRED).approved_at).toBeNull()
  })

  it('approving twice writes one audit row', async () => {
    await call('POST', `/v1/admin/lessons/${L_WAIT}/approve`)
    const again = await call('POST', `/v1/admin/lessons/${L_WAIT}/approve`)
    expect(again.status).toBe(200)
    expect(audit()).toHaveLength(1)
  })
})

describe('what agents read', () => {
  it('/v1/sync/lessons (the lessons file) returns approved lessons only', async () => {
    const r = await call('GET', '/v1/sync/lessons', { 'x-mushi-api-key': 'k' })
    expect(r.status).toBe(200)
    expect((r.json.data as Row[]).map((l) => l.id)).toEqual([L_OK])
  })

  it('an API key on /v1/admin/lessons (the MCP tools) sees approved lessons only', async () => {
    const r = await call('GET', '/v1/admin/lessons', { 'x-mushi-api-key': 'k' })
    expect((r.json.data as Row[]).map((l) => l.id)).toEqual([L_OK])
  })

  it('the MCP tools over a passed-through console session (?approved=only) see approved lessons only', async () => {
    const r = await call('GET', '/v1/admin/lessons?approved=only')
    expect((r.json.data as Row[]).map((l) => l.id)).toEqual([L_OK])
  })

  it('both list_lessons tools ask for approved lessons only', async () => {
    const { readFileSync } = await import('node:fs')
    const hosted = readFileSync(new URL('../../supabase/functions/mcp/index.ts', import.meta.url), 'utf8')
    const stdio = readFileSync(new URL('../../../mcp/src/server.ts', import.meta.url), 'utf8')
    const tool = (src: string) => src.slice(src.indexOf('list_lessons'), src.indexOf('/v1/admin/lessons?', src.indexOf('list_lessons')))
    expect(tool(hosted)).toContain("params.set('approved', 'only')")
    expect(tool(stdio)).toContain("params.set('approved', 'only')")
  })

  it('the console still lists the lesson waiting for approval, marked as such', async () => {
    const r = await call('GET', '/v1/admin/lessons')
    const listed = r.json.data as Row[]
    expect(listed.map((l) => l.id).sort()).toEqual([L_WAIT, L_OK].sort())
    expect(listed.find((l) => l.id === L_WAIT)).toMatchObject({ approved_at: null })
  })

  it('the stats lead with the lessons waiting for approval', async () => {
    const r = await call('GET', '/v1/admin/lessons/stats')
    expect(r.json.data).toMatchObject({ waitingApproval: 1, topPriority: 'lessons_waiting', topPriorityTo: '/lessons?tab=lessons' })
  })
})
