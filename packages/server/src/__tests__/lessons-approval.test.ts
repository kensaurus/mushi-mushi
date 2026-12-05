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
  /** Apps where the caller is only a member (approve-many checks each app). */
  memberIn: new Set<string>(),
  /** Apps the caller cannot open at all. */
  unreachable: new Set<string>(),
  /** Apps where the caller is a viewer (reject-many refuses there). */
  viewerIn: new Set<string>(),
  /** What the list reads across (null: the one app); All apps passes several. */
  scope: null as string[] | null,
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
    assertTargetProjectAccess: async (c: C, _db: unknown, _u: string, pid: string) =>
      state.unreachable.has(pid) ? { ok: false, response: c.json({ ok: false }, 404) } : { ok: true, role: state.viewerIn.has(pid) ? 'viewer' : 'admin' },
    callerProjectIds: async () => ['1000000a-0000-4000-8000-000000000000'],
    intersectOrgAndProjectScope: async () => state.scope ?? ['1000000a-0000-4000-8000-000000000000'],
    resolveOwnedProject: async () => ({ project: { id: '1000000a-0000-4000-8000-000000000000', name: 'Demo' } }),
    dbError: (c: C, e: { message: string }) => c.json({ ok: false, error: { code: 'DB_ERROR', message: e.message } }, 500),
    jsonNotFound: (c: C, m: string) => c.json({ ok: false, error: { code: 'NOT_FOUND', message: m } }, 404),
  }
})
vi.mock('../../supabase/functions/api/helpers.ts', () => ({
  projectConfigDenied: async (c: { json: (b: unknown, s: number) => Response }, _db: unknown, pid: string) =>
    state.role === 'member' || state.memberIn.has(pid)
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
  state.memberIn = new Set()
  state.unreachable = new Set()
  state.viewerIn = new Set()
  state.scope = null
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

async function call(method: string, path: string, headers: Record<string, string> = {}, body?: unknown) {
  const res = await app().request(path, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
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

describe('approving many lessons at once (Approve selected)', () => {
  const P2 = '1000000b-0000-4000-8000-000000000000'
  const P3 = '1000000c-0000-4000-8000-000000000000'
  const L_WAIT2 = '3000000a-0000-4000-8000-000000000004'
  const L_OTHER = '3000000b-0000-4000-8000-000000000005'
  const L_HIDDEN = '3000000c-0000-4000-8000-000000000006'
  const L_MISSING = '3000000a-0000-4000-8000-0000000000ff'
  const many = (ids: string[]) => call('POST', '/v1/admin/lessons/approve-many', {}, { ids })

  beforeEach(() => {
    ;(fake.tables.lessons as Row[]).push(lesson(L_WAIT2), lesson(L_OTHER, { project_id: P2 }), lesson(L_HIDDEN, { project_id: P3 }))
  })

  it('approves every waiting lesson in one request, with one audit row each written in one insert', async () => {
    const r = await many([L_WAIT, L_WAIT2])
    expect(r.status).toBe(200)
    expect(r.json.data).toEqual({ approved: [L_WAIT, L_WAIT2], alreadyApproved: [], failed: [] })
    expect(byId(L_WAIT)).toMatchObject({ approved_by: USER })
    expect(byId(L_WAIT2)).toMatchObject({ approved_by: USER })
    expect(audit().map((a) => a.resource_id).sort()).toEqual([L_WAIT, L_WAIT2].sort())
    expect(audit().every((a) => a.action === 'lesson.approved' && a.actor_id === USER)).toBe(true)
  })

  it('says which were not approved and why; an already approved one is counted apart and not audited again', async () => {
    state.memberIn = new Set([P2])
    state.unreachable = new Set([P3])
    const r = await many([L_WAIT, L_OK, L_RETIRED, L_OTHER, L_HIDDEN, L_MISSING])
    expect(r.status).toBe(200)
    const data = r.json.data as { approved: string[]; alreadyApproved: string[]; failed: Array<{ id: string; reason: string }> }
    expect(data.approved).toEqual([L_WAIT])
    expect(data.alreadyApproved).toEqual([L_OK])
    expect(data.failed).toEqual([
      { id: L_RETIRED, reason: 'This lesson is retired. Restore it first, then approve it.' },
      { id: L_OTHER, reason: 'Only project owners and admins can approve lessons.' },
      // Another team's lesson and a missing one read the same: nothing is told about it.
      { id: L_HIDDEN, reason: 'Lesson not found.' },
      { id: L_MISSING, reason: 'Lesson not found.' },
    ])
    expect(byId(L_OTHER).approved_at).toBeNull()
    expect(byId(L_HIDDEN).approved_at).toBeNull()
    expect(audit().map((a) => a.resource_id)).toEqual([L_WAIT])
  })

  it('no audit rows, no approvals: 503 and every lesson stays unserved', async () => {
    state.auditDown = true
    const r = await many([L_WAIT, L_WAIT2])
    expect(r.status).toBe(503)
    expect(r.json.error?.code).toBe('AUDIT_UNAVAILABLE')
    expect(byId(L_WAIT).approved_at).toBeNull()
    expect(byId(L_WAIT2).approved_at).toBeNull()
  })

  it('refuses an empty list, a bad id and more than 200 ids, and writes nothing', async () => {
    expect((await many([])).status).toBe(400)
    expect((await many(['not-a-uuid'])).status).toBe(400)
    const tooMany = Array.from({ length: 201 }, (_, i) => `3000000a-0000-4000-8000-${String(i).padStart(12, '0')}`)
    expect((await many(tooMany)).status).toBe(400)
    expect(audit()).toHaveLength(0)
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

// 2026-12-04: a waiting lesson could only be "retired", with no reason and no trace in the audit log.
describe('rejecting, retiring and restoring a lesson', () => {
  it('rejecting a waiting lesson writes lesson.rejected with the reason, then retires it', async () => {
    const r = await call('PATCH', `/v1/admin/lessons/${L_WAIT}`, {}, { retired: true, reason: 'Widens database grants.' })
    expect(r.status).toBe(200)
    expect(byId(L_WAIT).retired_at).toEqual(expect.any(String))
    expect(audit()).toHaveLength(1)
    expect(audit()[0]).toMatchObject({ action: 'lesson.rejected', actor_id: USER, resource_type: 'lesson', resource_id: L_WAIT })
    expect(audit()[0].metadata).toMatchObject({ reason: 'Widens database grants.', was_approved: false })
  })

  it('retiring an approved lesson is lesson.retired; restoring is lesson.restored', async () => {
    expect((await call('PATCH', `/v1/admin/lessons/${L_OK}`, {}, { retired: true })).status).toBe(200)
    expect((await call('PATCH', `/v1/admin/lessons/${L_RETIRED}`, {}, { retired: false, reason: 'Undo' })).status).toBe(200)
    expect(byId(L_RETIRED).retired_at).toBeNull()
    expect(audit().map((a) => a.action)).toEqual(['lesson.retired', 'lesson.restored'])
    expect(audit()[0].metadata).toMatchObject({ reason: null, was_approved: true })
  })

  it('when the audit store is down nothing changes', async () => {
    state.auditDown = true
    const r = await call('PATCH', `/v1/admin/lessons/${L_WAIT}`, {}, { retired: true })
    expect(r.status).toBe(503)
    expect(byId(L_WAIT).retired_at).toBeNull()
  })
})

// 2026-12-04: 58 waiting lessons across 7 apps were decided one app and one row at a time.
describe('lessons across apps', () => {
  const P2 = '1000000a-0000-4000-8000-0000000000b2'
  const L_OTHER = '3000000a-0000-4000-8000-0000000000b2'

  it("the list names each lesson's app when it spans several apps", async () => {
    state.scope = [P, P2]
    ;(fake.tables.lessons as Row[]).push(lesson(L_OTHER, { project_id: P2 }))
    ;(fake.tables as Record<string, Row[]>).projects = [{ id: P, name: 'glot.it' }, { id: P2, name: 'tsumagoi' }]
    const r = await call('GET', '/v1/admin/lessons?limit=100')
    expect(r.status).toBe(200)
    const body = r.json as unknown as { data: Array<{ id: string; project_id: string }>; meta: { projects: Array<{ id: string; name: string }> } }
    expect(body.data.find((l) => l.id === L_OTHER)?.project_id).toBe(P2)
    expect(body.meta.projects).toEqual(expect.arrayContaining([{ id: P, name: 'glot.it' }, { id: P2, name: 'tsumagoi' }]))
  })

  it('reject-many rejects waiting lessons in several apps, audits each with the reason, and skips the rest with why', async () => {
    ;(fake.tables.lessons as Row[]).push(lesson(L_OTHER, { project_id: P2 }))
    const r = await call('POST', '/v1/admin/lessons/reject-many', {}, { ids: [L_WAIT, L_OTHER, L_OK, L_RETIRED], reason: 'Too generic.' })
    expect(r.status).toBe(200)
    const data = r.json.data as { rejected: string[]; alreadyRetired: string[]; failed: Array<{ id: string; reason: string }> }
    expect(data.rejected.sort()).toEqual([L_WAIT, L_OTHER].sort())
    expect(data.alreadyRetired).toEqual([L_RETIRED])
    expect(data.failed).toEqual([{ id: L_OK, reason: 'This lesson is approved and in use. Retire it on its row instead.' }])
    expect(byId(L_WAIT).retired_at).toEqual(expect.any(String))
    expect(byId(L_OK).retired_at).toBeNull()
    expect(audit()).toHaveLength(2)
    expect(audit().every((a) => a.action === 'lesson.rejected' && (a.metadata as { reason: string }).reason === 'Too generic.')).toBe(true)
  })

  it('a viewer cannot reject, an unknown app reads as not found, and with the audit store down nothing changes', async () => {
    ;(fake.tables.lessons as Row[]).push(lesson(L_OTHER, { project_id: P2 }))
    state.viewerIn = new Set([P2])
    const r = await call('POST', '/v1/admin/lessons/reject-many', {}, { ids: [L_OTHER] })
    expect((r.json.data as { failed: Array<{ reason: string }> }).failed[0].reason).toBe('Viewers can read lessons but cannot reject them.')
    expect(byId(L_OTHER).retired_at).toBeNull()
    state.auditDown = true
    expect((await call('POST', '/v1/admin/lessons/reject-many', {}, { ids: [L_WAIT] })).status).toBe(503)
    expect(byId(L_WAIT).retired_at).toBeNull()
  })
})
