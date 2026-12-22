/**
 * FILE: audit-trail-routes.test.ts
 * PURPOSE: Read side of the audit trail (ADR 0090): owners and admins read a
 *          project's whole audit log and MCP log; members and viewers read
 *          only their own actions, scoped on the server; the NDJSON export
 *          carries the chain and is itself recorded; MCP log retention is per
 *          org.
 *
 * Before ADR 0090 any project member read /v1/admin/audit, and none of the
 * other routes existed.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = '5000000b-0000-4000-8000-0000000000b1'
const P = '1000000b-0000-4000-8000-0000000000b1'
const GONE = '1000000b-0000-4000-8000-0000000000b9'
const OWNER = '3000000b-0000-4000-8000-0000000000b1'
const MEMBER = '3000000b-0000-4000-8000-0000000000b2'
// Owner of P2 (another org), member of P.
const MIXED = '3000000b-0000-4000-8000-0000000000b3'
const ORG2 = '5000000b-0000-4000-8000-0000000000b2'
const P2 = '1000000b-0000-4000-8000-0000000000b2'

let db: FakeDb
let caller = OWNER
let auditDown = false
/** Every table read, in order; `readDown` makes the reads of one table fail. */
let reads: string[] = []
let readDown: string | null = null

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', caller)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/entitlements.ts', () => ({
  requireFeature: () => async (_c: unknown, next: () => Promise<void>) => next(),
  resolveActiveEntitlement: async () => null,
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerAuditTrailRoutes } = await import('../../supabase/functions/api/routes/audit-trail.ts')
  const { registerSsoAuditRoutes } = await import('../../supabase/functions/api/routes/sso-audit.ts')
  app = new Hono()
  registerAuditTrailRoutes(app as never)
  registerSsoAuditRoutes(app as never)
})

const row = (seq: number, extra: Record<string, unknown> = {}) => ({
  id: `a${seq}`,
  project_id: P,
  organization_id: ORG,
  project_name: 'App',
  chain_seq: seq,
  prev_hash: seq === 1 ? '0'.repeat(64) : `h${seq - 1}`,
  row_hash: `h${seq}`,
  hash_version: 1,
  actor_id: OWNER,
  actor_type: 'user',
  action: 'settings.updated',
  resource_type: 'project_settings',
  created_at: `2026-11-0${seq}T00:00:00.000000+00:00`,
  ...extra,
})

beforeEach(() => {
  caller = OWNER
  auditDown = false
  reads = []
  readDown = null
  db = makeFakeDb(
    {
      projects: [{ id: P, name: 'App', slug: 'app', organization_id: ORG, owner_id: OWNER, created_at: '2026-01-01' }],
      organizations: [{ id: ORG, name: 'Org', mcp_log_retention_days: 400 }],
      organization_members: [
        { organization_id: ORG, user_id: OWNER, role: 'owner', created_at: '2026-01-01' },
        { organization_id: ORG, user_id: MEMBER, role: 'member', created_at: '2026-01-01' },
      ],
      audit_logs: [
        row(1),
        row(2),
        row(3),
        // A project that was deleted: its rows stay, and its name with them.
        { ...row(1), id: 'g1', project_id: GONE, project_name: 'Old app', action: 'project.deleted' },
      ],
      mcp_tool_invocations: [
        { id: 'm1', project_id: P, organization_id: ORG, key_owner_user_id: MEMBER, tool_name: 'list_reports', status: 'ok', duration_ms: 12, created_at: '2026-11-02T00:00:00Z' },
        { id: 'm2', project_id: null, organization_id: null, key_owner_user_id: MEMBER, tool_name: 'whoami', status: 'ok', duration_ms: 3, created_at: '2026-11-03T00:00:00Z' },
        { id: 'm3', project_id: P, organization_id: ORG, key_owner_user_id: OWNER, tool_name: 'merge_fix', status: 'error', duration_ms: 40, created_at: '2026-11-04T00:00:00Z' },
      ],
    },
    {
      autoId: true,
      rpc: (fn, args) => {
        if (fn === 'project_access_role') {
          if (args.p_user_id === MIXED) return args.p_project_id === P2 ? 'owner' : args.p_project_id === P ? 'member' : null
          return args.p_user_id === OWNER ? 'owner' : args.p_user_id === MEMBER ? 'member' : null
        }
        if (fn === 'audit_log_verify') {
          return [{ intact: true, rows_checked: 3, first_seq: 1, last_seq: 3, first_at: '2026-11-01T00:00:00Z', last_at: '2026-11-03T00:00:00Z', head_hash: 'h3', backfilled_through_seq: 2, backfilled_at: '2026-12-02T22:00:00Z', pruned_through_seq: null, problem: null, problem_seq: null }]
        }
        return null
      },
      failRead: (table) => {
        reads.push(table)
        return table === readDown ? 'connection reset' : null
      },
      failWrite: (table, op) => (auditDown && table === 'audit_logs' && op === 'insert' ? 'connection reset' : null),
    },
  )
})

const get = (path: string, init: RequestInit = {}) =>
  app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-mushi-project-id': P, ...(init.headers ?? {}) } })

describe('GET /v1/admin/audit/integrity', () => {
  it('tells an owner the chain is intact, dated from when existing rows were sealed', async () => {
    const res = await get('/v1/admin/audit/integrity')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data).toMatchObject({ status: 'intact', rowsChecked: 3, since: '2026-12-02T22:00:00Z', headHash: 'h3' })
  })

  it('refuses a member', async () => {
    caller = MEMBER
    const res = await get('/v1/admin/audit/integrity')
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe('Only owners and admins can see the audit log.')
  })
})

describe('GET /v1/admin/audit/export', () => {
  it('streams every row in chain order with its hashes, then the chain head, and records the export first', async () => {
    const res = await get('/v1/admin/audit/export')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/x-ndjson')
    const lines = (await res.text()).trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    const rows = lines.filter((l) => l.type === 'audit_row')
    expect(rows.filter((r) => r.action !== 'audit.exported').map((r) => r.chain_seq)).toEqual([1, 2, 3])
    // Recorded before the stream started, so the export contains it. (In the
    // database the seal trigger gives it the next chain_seq, after row 3; the
    // fake database has no trigger, so here it carries no seq.)
    expect(db.table('audit_logs').filter((r) => r.action === 'audit.exported')).toHaveLength(1)
    expect(rows.filter((r) => r.action === 'audit.exported')).toHaveLength(1)
    // The fake sorts the seq-less export row first; index the chain rows.
    const chain = rows.filter((r) => r.action !== 'audit.exported')
    expect(chain[1]).toMatchObject({ chain_seq: 2, prev_hash: 'h1', row_hash: 'h2' })
    expect(lines.at(-1)).toMatchObject({ type: 'chain_head', intact: true, headHash: 'h3' })
  })

  it('refuses with 503 and sends nothing when the export cannot be recorded', async () => {
    auditDown = true
    const res = await get('/v1/admin/audit/export')
    expect(res.status).toBe(503)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('AUDIT_UNAVAILABLE')
  })

  it('refuses a member', async () => {
    caller = MEMBER
    expect((await get('/v1/admin/audit/export')).status).toBe(403)
  })
})

describe('GET /v1/admin/audit/mcp-calls', () => {
  it("shows an owner the project's calls and the retention", async () => {
    const res = await get('/v1/admin/audit/mcp-calls')
    const body = (await res.json()) as { data: { calls: Array<{ id: string }>; retentionDays: number } }
    expect(res.status).toBe(200)
    expect(body.data.calls.map((r) => r.id)).toEqual(['m3', 'm1'])
    expect(body.data.retentionDays).toBe(400)
  })

  it("refuses a member the project's log but shows them their own keys' calls", async () => {
    caller = MEMBER
    expect((await get('/v1/admin/audit/mcp-calls')).status).toBe(403)
    const mine = (await (await get('/v1/admin/audit/mcp-calls?scope=mine')).json()) as { data: { calls: Array<{ id: string }> } }
    expect(mine.data.calls.map((r) => r.id)).toEqual(['m2', 'm1'])
  })
})

describe('PUT /v1/admin/org/:id/mcp-log-retention', () => {
  const put = (days: unknown) => get(`/v1/admin/org/${ORG}/mcp-log-retention`, { method: 'PUT', body: JSON.stringify({ days }) })

  it('saves a new value after recording the old and new value', async () => {
    const res = await put(90)
    expect(res.status).toBe(200)
    expect(db.table('organizations')[0]!.mcp_log_retention_days).toBe(90)
    expect(db.table('audit_logs').at(-1)).toMatchObject({ action: 'settings.updated', project_id: P, metadata: { action: 'mcp_log_retention_changed', days: 90, previousDays: 400 } })
  })

  it('keeps the old value when the change cannot be recorded', async () => {
    auditDown = true
    expect((await put(90)).status).toBe(503)
    expect(db.table('organizations')[0]!.mcp_log_retention_days).toBe(400)
  })

  it('refuses members and values out of range', async () => {
    expect((await put(10)).status).toBe(400)
    expect((await put(4000)).status).toBe(400)
    caller = MEMBER
    expect((await put(90)).status).toBe(403)
  })
})

describe('GET /v1/admin/audit (list)', () => {
  type ListBody = { data: { logs: Array<{ id: string; actor_id: string }>; count: number; scope: string } }
  const list = async (path: string, headers: Record<string, string> = {}) => {
    const res = await get(path, { headers })
    return { status: res.status, body: (await res.json()) as ListBody }
  }
  const seedMemberActions = () => {
    db.table('audit_logs').push(
      { ...row(4), id: 'own1', actor_id: MEMBER, actor_email: 'member@example.test', action: 'api_key.created', resource_type: 'api_key' },
      { ...row(5), id: 'own2', actor_id: MEMBER, actor_email: 'member@example.test' },
    )
    db.table('audit_logs').find((r) => r.id === 'a1')!.actor_email = 'owner@example.test'
  }

  it("shows a member only their own actions, none of the owner's", async () => {
    seedMemberActions()
    caller = MEMBER
    const { status, body } = await list('/v1/admin/audit')
    expect(status).toBe(200)
    expect(body.data.scope).toBe('own')
    expect(body.data.logs.map((r) => r.id).sort()).toEqual(['own1', 'own2'])
    expect(body.data.count).toBe(2)
    expect(body.data.logs.every((r) => r.actor_id === MEMBER)).toBe(true)
  })

  it('gives a member nothing when they filter for someone else', async () => {
    seedMemberActions()
    caller = MEMBER
    for (const path of [
      '/v1/admin/audit?actor=owner@example.test',
      '/v1/admin/audit?actor=owner',
      `/v1/admin/audit?actor=${OWNER}`,
      '/v1/admin/audit?project=deleted',
    ]) {
      const { status, body } = await list(path)
      expect(status, path).toBe(200)
      expect(body.data.logs, path).toEqual([])
      expect(body.data.count, path).toBe(0)
    }
    // Their own filter still works.
    expect((await list('/v1/admin/audit?actor=member@')).body.data.logs.map((r) => r.id).sort()).toEqual(['own1', 'own2'])
  })

  it('still shows an owner every row, the member actions included', async () => {
    seedMemberActions()
    const { body } = await list('/v1/admin/audit')
    expect(body.data.scope).toBe('all')
    expect(body.data.logs.map((r) => r.id).sort()).toEqual(['a1', 'a2', 'a3', 'own1', 'own2'])
  })

  it('shows a caller who owns one project and is a member of another everything in the first and only their own rows in the second', async () => {
    db.table('projects').push({ id: P2, name: 'Other', slug: 'other', organization_id: ORG2, owner_id: MIXED, created_at: '2026-01-01' })
    db.table('organization_members').push({ organization_id: ORG, user_id: MIXED, role: 'member', created_at: '2026-01-01' })
    db.table('audit_logs').push(
      { ...row(6), id: 'p2-other', project_id: P2, organization_id: ORG2, actor_id: OWNER },
      { ...row(7), id: 'p-mine', actor_id: MIXED },
    )
    caller = MIXED
    // No project header: the list spans every project the caller can open.
    const res = await app.request('/v1/admin/audit', { headers: { 'content-type': 'application/json' } })
    const body = (await res.json()) as ListBody
    expect(res.status).toBe(200)
    expect(body.data.logs.map((r) => r.id).sort()).toEqual(['p-mine', 'p2-other'])
  })

  it("lists a deleted project's rows for an owner of its organization", async () => {
    const res = await get('/v1/admin/audit?project=deleted')
    const body = (await res.json()) as { data: { logs: Array<{ id: string; project_name: string }> } }
    expect(res.status).toBe(200)
    expect(body.data.logs.map((r) => [r.id, r.project_name])).toEqual([['g1', 'Old app']])
  })
})

// Report 0dd17364: the log printed "Report · 7ee25d2d" where the reader needs the report's title.
describe('GET /v1/admin/audit names the report a row is about', () => {
  const R = (n: number) => `7000000b-0000-4000-8000-00000000000${n}`
  const FIX = '8000000b-0000-4000-8000-000000000001'
  const FIX_ELSEWHERE = '8000000b-0000-4000-8000-000000000002'
  type Named = { id: string; report_id: string | null; report_title: string | null }
  const names = async () => {
    const res = await get('/v1/admin/audit')
    expect(res.status).toBe(200)
    const { data } = (await res.json()) as { data: { logs: Named[] } }
    return Object.fromEntries(data.logs.map((r) => [r.id, [r.report_id, r.report_title]]))
  }
  const seed = (actor: string) => {
    db.table('reports').push(
      { id: R(1), project_id: P, title: null, summary: 'Checkout button does nothing', description: 'long text', restricted_at: null },
      { id: R(2), project_id: P, title: 'Name and address in the text', restricted_at: '2026-12-01T00:00:00Z' },
      { id: R(3), project_id: P2, title: 'A bug of another team', restricted_at: null },
    )
    db.table('fix_attempts').push(
      { id: FIX, project_id: P, report_id: R(1) },
      { id: FIX_ELSEWHERE, project_id: P2, report_id: R(3) },
    )
    const about = (id: string, resource_type: string, resource_id: string | null, metadata: unknown = null) => ({ ...row(8), id, actor_id: actor, resource_type, resource_id, metadata })
    db.table('audit_logs').push(
      about('report', 'report', R(1)),
      about('fix-named', 'fix_attempt', FIX, { report_id: R(1) }),
      about('fix-traced', 'fix_attempt', FIX, { pr_number: 12 }),
      about('restricted', 'report', R(2)),
      about('other-team', 'work_claim', null, { report_id: R(3) }),
      about('fix-other-team', 'fix_attempt', FIX_ELSEWHERE),
      about('deleted', 'report', R(9)),
      about('setting', 'project_settings', P),
    )
  }
  const EXPECTED = {
    report: [R(1), 'Checkout button does nothing'],
    'fix-named': [R(1), 'Checkout button does nothing'],
    'fix-traced': [R(1), 'Checkout button does nothing'],
    // Restricted, another team's, or gone: the id the row already carries, never a title.
    restricted: [R(2), null],
    'other-team': [R(3), null],
    'fix-other-team': [null, null],
    deleted: [R(9), null],
    setting: [null, null],
  }

  it.each([
    ['an owner', OWNER],
    ['a member, on their own rows', MEMBER],
  ])('gives %s the title, and only of a report they may open', async (_who, user) => {
    seed(user)
    caller = user
    expect(await names()).toMatchObject(EXPECTED)
  })

  it('reads the reports once and the fixes once for the whole page', async () => {
    seed(OWNER)
    await names()
    expect(reads.filter((t) => t === 'reports')).toHaveLength(1)
    expect(reads.filter((t) => t === 'fix_attempts')).toHaveLength(1)
  })

  it('still lists the rows, with ids, when the titles cannot be read', async () => {
    seed(OWNER)
    readDown = 'reports'
    expect(await names()).toMatchObject({ report: [R(1), null], 'fix-traced': [R(1), null], setting: [null, null] })
  })
})
