/**
 * FILE: report-bulk-authz.test.ts
 * PURPOSE: Who may change reports in bulk, and what the change records.
 *            - a viewer cannot bulk-change, PATCH or undo; a member, admin
 *              and owner can (the role matrix);
 *            - one app per bulk call: ids from two apps change nothing;
 *            - the audit row is written first, under that app: when it
 *              cannot be written, no report changes (ADR 0090);
 *            - the answer, the undo record and the undo answer say what undo
 *              cannot take back (reporters told, linked issues resolved,
 *              running fixes stopped).
 *
 * Each role is its own user: the access answer is cached per user and app.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { undoCannotReverse } from '../../supabase/functions/_shared/report-bulk-undo.ts'

const P = '1000000f-0000-4000-8000-000000000001'
const P2 = '1000000f-0000-4000-8000-000000000002'
const R1 = '2000000f-0000-4000-8000-000000000001'
const R2 = '2000000f-0000-4000-8000-000000000002'
const R3 = '2000000f-0000-4000-8000-000000000003'
const R9 = '2000000f-0000-4000-8000-000000000009'
const USERS = {
  owner: '3000000f-0000-4000-8000-000000000001',
  admin: '3000000f-0000-4000-8000-000000000002',
  member: '3000000f-0000-4000-8000-000000000003',
  viewer: '3000000f-0000-4000-8000-000000000004',
} as const
type RoleName = keyof typeof USERS

let db: FakeDb
let currentUser: string = USERS.owner
let auditDown = false

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', currentUser)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass, apiKeyAuth: pass }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/cloud-agent-stop.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  cancelCloudAgentAttempt: async () => ({ vendorCancelled: true }),
}))

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno = {
    env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://x.supabase.co' : k === 'SUPABASE_SERVICE_ROLE_KEY' ? 'srk' : undefined) },
  }
  const { registerReportsRoutes } = await import('../../supabase/functions/api/routes/reports.ts')
  app = new Hono()
  registerReportsRoutes(app as never)
})

const report = (id: string, project_id = P) => ({ id, project_id, source: 'widget', status: 'classified', severity: 'medium', category: 'bug', closed_reason: null, reporter_token_hash: 'rk1_person', description: 'x', created_at: '2026-12-01T00:00:00Z' })

beforeEach(() => {
  currentUser = USERS.owner
  auditDown = false
  db = makeFakeDb(
    {
      projects: [{ id: P, name: 'App', owner_id: USERS.owner, organization_id: null }, { id: P2, name: 'Other', owner_id: USERS.owner, organization_id: null }],
      project_members: (['admin', 'member', 'viewer'] as const).flatMap((role) => [P, P2].map((project_id) => ({ project_id, user_id: USERS[role], role }))),
      reports: [report(R1), report(R2), report(R3), report(R9, P2)],
      report_groups: [],
      report_bulk_mutations: [],
      report_comments: [],
      work_claims: [],
      work_queue: [],
      fix_dispatch_jobs: [],
    },
    {
      autoId: true,
      failWrite: (table, op) => (auditDown && table === 'audit_logs' && op === 'insert' ? { code: '57P01', message: 'down' } : null),
    },
  )
  // project_access_role answers as the database function does (owner_id, then project_members).
  db.rpc = (fn: string, args?: Record<string, unknown>) => {
    let role: string | null = null
    if (fn === 'project_access_role') {
      const project = db.table('projects').find((p) => p.id === args?.p_project_id)
      role = project?.owner_id === args?.p_user_id ? 'owner' : ((db.table('project_members').find((m) => m.project_id === args?.p_project_id && m.user_id === args?.p_user_id)?.role as string | undefined) ?? null)
    }
    const res = { data: role, error: null }
    const pending = Promise.resolve(res) as Promise<typeof res> & { maybeSingle: () => Promise<typeof res> }
    pending.maybeSingle = () => Promise.resolve(res)
    return pending as never
  }
})

async function call(method: string, path: string, body?: unknown, as: RoleName = 'owner') {
  currentUser = USERS[as]
  const res = await app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  return { status: res.status, json: (await res.json()) as { ok: boolean; data?: Record<string, any>; error?: { code: string; message?: string } } }
}

const status = (id: string) => db.table('reports').find((r) => r.id === id)!.status
const triageAudits = () => db.table('audit_logs').filter((a) => a.action === 'report.triaged')

// 2026-12-30: a closed report set back to triaged was closed again by the next 30-day tick. Not
// `reopened_at`: that would start a new automatic-fix budget and read as a fix that did not hold.
describe('a closed report taken back starts its 30 days again', () => {
  const row = (id: string) => db.table('reports').find((r) => r.id === id)! as { status: string; reopened_at?: string | null; custom_metadata?: Record<string, unknown> | null }
  const back = (id: string) => {
    expect(row(id).custom_metadata).toMatchObject({ keep: 1, taken_back_at: expect.any(String) })
    expect(row(id).reopened_at ?? null).toBeNull()
  }
  beforeEach(() => {
    for (const id of [R1, R2, R3]) Object.assign(row(id), { custom_metadata: { keep: 1 } })
  })

  it('from the report page and from the bulk bar', async () => {
    Object.assign(row(R1), { status: 'dismissed' })
    Object.assign(row(R2), { status: 'dismissed' })
    expect((await call('PATCH', `/v1/admin/reports/${R1}`, { status: 'triaged' })).status).toBe(200)
    expect((await call('POST', '/v1/admin/reports/bulk', { ids: [R2, R3], action: 'set_status', value: 'classified', projectId: P })).status).toBe(200)
    expect([row(R1).status, row(R2).status]).toEqual(['triaged', 'classified'])
    back(R1)
    back(R2)
    // This one was open all along.
    expect(row(R3).custom_metadata).toEqual({ keep: 1 })
  })

  it('from the Undo of a bulk close', async () => {
    await call('POST', '/v1/admin/reports/bulk', { ids: [R1], action: 'dismiss', projectId: P })
    expect(row(R1).status).toBe('dismissed')
    const mutation = db.table('report_bulk_mutations')[0]!
    Object.assign(mutation, { undone_at: null, expires_at: new Date(Date.now() + 60_000).toISOString() })
    expect((await call('POST', `/v1/admin/reports/bulk/${mutation.id}/undo`)).status).toBe(200)
    expect(row(R1).status).toBe('classified')
    back(R1)
  })
})

describe('bulk report changes: who and which app', () => {
  it('role matrix: a viewer is refused and changes nothing; member, admin and owner change one app', async () => {
    const viewer = await call('POST', '/v1/admin/reports/bulk', { ids: [R1], action: 'set_severity', value: 'high', projectId: P }, 'viewer')
    expect([viewer.status, viewer.json.error?.code]).toEqual([403, 'FORBIDDEN'])
    expect(db.table('reports').find((r) => r.id === R1)!.severity).toBe('medium')
    expect(triageAudits()).toEqual([])
    for (const [as, value] of [['member', 'high'], ['admin', 'critical'], ['owner', 'low']] as const) {
      const res = await call('POST', '/v1/admin/reports/bulk', { ids: [R1], action: 'set_severity', value, projectId: P }, as)
      expect(res.status, as).toBe(200)
      expect(db.table('reports').find((r) => r.id === R1)!.severity).toBe(value)
    }
    expect(triageAudits().map((a) => [a.actor_id, a.project_id])).toEqual([[USERS.member, P], [USERS.admin, P], [USERS.owner, P]])
  })

  it('ids from two apps change nothing, with or without projectId', async () => {
    for (const body of [{ ids: [R1, R9], action: 'dismiss' }, { ids: [R1, R9], action: 'dismiss', projectId: P }, { ids: [R9], action: 'dismiss', projectId: P }]) {
      const res = await call('POST', '/v1/admin/reports/bulk', body)
      expect([res.status, res.json.error?.code], JSON.stringify(body)).toEqual([400, 'ONE_APP_PER_CALL'])
    }
    expect([status(R1), status(R9)]).toEqual(['classified', 'classified'])
    expect(triageAudits()).toEqual([])
  })

  it('the audit row is written under the app, before the change; when it cannot be written nothing changes', async () => {
    auditDown = true
    const res = await call('POST', '/v1/admin/reports/bulk', { ids: [R1, R2], action: 'dismiss', projectId: P })
    expect([res.status, res.json.error?.code]).toEqual([503, 'AUDIT_UNAVAILABLE'])
    expect([status(R1), status(R2)]).toEqual(['classified', 'classified'])
    expect(db.table('report_bulk_mutations')).toEqual([])

    auditDown = false
    const ok = await call('POST', '/v1/admin/reports/bulk', { ids: [R1, R2], action: 'dismiss', projectId: P })
    expect(ok.status).toBe(200)
    const [row] = triageAudits()
    expect(row).toMatchObject({ project_id: P, metadata: expect.objectContaining({ action: 'dismiss', count: 2, mutation_id: ok.json.data?.mutation_id }) })
  })

  it('close as fixed says what undo cannot take back, and undo says it again', async () => {
    const res = await call('POST', '/v1/admin/reports/bulk', { ids: [R1, R2], action: 'close_fixed', projectId: P })
    expect(res.status).toBe(200)
    const notUndone = res.json.data?.notUndone as string[]
    expect(notUndone.join(' ')).toMatch(/reporters of 2 reports were told/)
    expect(notUndone.join(' ')).toMatch(/Linked GitHub, Linear, Jira and Sentry issues were marked resolved/)
    expect(db.table('report_bulk_mutations')[0]!.payload).toMatchObject({ not_undone: notUndone })

    const undo = await call('POST', `/v1/admin/reports/bulk/${res.json.data?.mutation_id}/undo`)
    expect(undo.status).toBe(200)
    expect(undo.json.data).toMatchObject({ restored: 2, notUndone })
    expect([status(R1), status(R2)]).toEqual(['classified', 'classified'])
    expect(db.table('audit_logs').find((a) => a.action === 'report.bulk_undone')).toMatchObject({ project_id: P, metadata: expect.objectContaining({ not_undone: notUndone }) })
  })

  it('undo: a viewer is refused; no audit row, no undo', async () => {
    // The member made the change; their role is then lowered to viewer.
    const res = await call('POST', '/v1/admin/reports/bulk', { ids: [R1], action: 'dismiss', projectId: P }, 'member')
    const id = res.json.data?.mutation_id as string
    auditDown = true
    const down = await call('POST', `/v1/admin/reports/bulk/${id}/undo`, undefined, 'member')
    expect([down.status, down.json.error?.code]).toEqual([503, 'AUDIT_UNAVAILABLE'])
    expect(status(R1)).toBe('dismissed')
    auditDown = false
    db.table('report_bulk_mutations')[0]!.admin_id = USERS.viewer
    const viewer = await call('POST', `/v1/admin/reports/bulk/${id}/undo`, undefined, 'viewer')
    expect([viewer.status, viewer.json.error?.code]).toEqual([403, 'FORBIDDEN'])
    expect(status(R1)).toBe('dismissed')
  })
})

describe('one report (PATCH): viewers have read-only access', () => {
  it('a viewer is refused; a member changes it', async () => {
    const viewer = await call('PATCH', `/v1/admin/reports/${R1}`, { status: 'dismissed' }, 'viewer')
    expect([viewer.status, viewer.json.error?.code]).toEqual([403, 'FORBIDDEN'])
    expect(status(R1)).toBe('classified')
    const member = await call('PATCH', `/v1/admin/reports/${R1}`, { severity: 'high' }, 'member')
    expect(member.status).toBe(200)
  })
})

describe('undoCannotReverse', () => {
  const base = { newStatus: 'dismissed', closedReason: null, changed: 2, withReporter: 2, stoppedRuns: 0, cloudStopped: 0 }
  it('nothing to say when the status did not change', () => {
    expect(undoCannotReverse({ ...base, newStatus: null })).toEqual([])
    expect(undoCannotReverse({ ...base, changed: 0 })).toEqual([])
  })
  it('a silent close reason tells no reporter; a stopped fix is named', () => {
    const lines = undoCannotReverse({ ...base, closedReason: 'spam', stoppedRuns: 1 })
    expect(lines.join(' ')).not.toMatch(/reporters/)
    expect(lines.join(' ')).toMatch(/1 running fix was stopped/)
  })
})

// "Same as another report" for many at once (2026-12-06): the bulk dismiss groups each under
// the report they duplicate, as the single-report close does, so the reporters follow it.
describe('bulk dismiss as the same as another report', () => {
  const row = (id: string) => db.table('reports').find((r) => r.id === id)!

  it('groups each under that report, closes them as duplicates, keeps it open, and audits the link', async () => {
    const res = await call('POST', '/v1/admin/reports/bulk', { ids: [R1, R2, R3], action: 'dismiss', duplicate_of: R3, projectId: P })
    expect(res.status).toBe(200)
    expect([status(R1), status(R2), status(R3)]).toEqual(['dismissed', 'dismissed', 'classified'])
    expect([row(R1).closed_reason, row(R2).closed_reason]).toEqual(['duplicate', 'duplicate'])
    const group = db.table('report_groups')[0]!
    expect(group.canonical_report_id).toBe(R3)
    expect([row(R1).report_group_id, row(R2).report_group_id, row(R3).report_group_id]).toEqual([group.id, group.id, group.id])
    expect(res.json.data?.skipped).toEqual([{ id: R3, reason: 'This is the report the others are the same as: it stays open.' }])
    expect(res.json.data?.message).toContain('as the same as report 2000000f')
    expect(triageAudits()[0]!.metadata).toMatchObject({ duplicate_of: R3, ids: [R1, R2] })
  })

  it('a report in another app, or a duplicate with no report named, changes nothing', async () => {
    const other = await call('POST', '/v1/admin/reports/bulk', { ids: [R1], action: 'dismiss', duplicate_of: R9, projectId: P })
    expect([other.status, other.json.error?.code]).toEqual([400, 'VALIDATION_ERROR'])
    const unnamed = await call('POST', '/v1/admin/reports/bulk', { ids: [R1], action: 'dismiss', reason: 'duplicate', projectId: P })
    expect([unnamed.status, unnamed.json.error?.code]).toEqual([400, 'INVALID_VALUE'])
    const notDismiss = await call('POST', '/v1/admin/reports/bulk', { ids: [R1], action: 'close_fixed', duplicate_of: R2, projectId: P })
    expect([notDismiss.status, notDismiss.json.error?.code]).toEqual([400, 'INVALID_INPUT'])
    expect(status(R1)).toBe('classified')
    expect(row(R1).report_group_id ?? null).toBeNull()
    expect(triageAudits()).toEqual([])
  })
})
