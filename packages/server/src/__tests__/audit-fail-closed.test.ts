/**
 * FILE: audit-fail-closed.test.ts
 * PURPOSE: Sensitive actions refuse when their audit row cannot be written
 *          (ADR 0090), and write it before the change when it can.
 *
 * Each route runs for real against the fake database; `failWrite` makes the
 * audit_logs insert fail the way PostgREST reports it. Before ADR 0090 these
 * routes changed the key / role / setting / project first and then logged
 * (or did not log at all), so every "refuses" case below failed.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = '5000000a-0000-4000-8000-0000000000a1'
const P = '1000000a-0000-4000-8000-0000000000a1'
const KEY = '2000000a-0000-4000-8000-0000000000a1'
const OWNER = '3000000a-0000-4000-8000-0000000000a1'
const MEMBER = '3000000a-0000-4000-8000-0000000000a2'

let db: FakeDb
let auditDown = false
const reportError = vi.fn()

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError, reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', OWNER)
    c.set('userEmail', 'owner@example.test')
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, requireFeature: () => pass }
})
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: vi.fn(async () => {}) }))

let app: Hono
let required: typeof import('../../supabase/functions/_shared/audit-required.ts')
let audit: typeof import('../../supabase/functions/_shared/audit.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  required = await import('../../supabase/functions/_shared/audit-required.ts')
  audit = await import('../../supabase/functions/_shared/audit.ts')
  const { registerProjectKeysRoutes } = await import('../../supabase/functions/api/routes/project-keys.ts')
  const { registerOrganizationRoutes } = await import('../../supabase/functions/api/routes/organizations.ts')
  const { registerProjectsCrudRoutes } = await import('../../supabase/functions/api/routes/projects-crud.ts')
  app = new Hono()
  registerProjectKeysRoutes(app as never)
  registerOrganizationRoutes(app as never)
  registerProjectsCrudRoutes(app as never)
})

beforeEach(() => {
  auditDown = false
  reportError.mockClear()
  audit.resetAuditWriteFailures()
  db = makeFakeDb(
    {
      projects: [{ id: P, name: 'App', slug: 'app', organization_id: ORG, owner_id: OWNER, created_at: '2026-01-01' }],
      organization_members: [
        { organization_id: ORG, user_id: OWNER, role: 'owner', created_at: '2026-01-01' },
        { organization_id: ORG, user_id: MEMBER, role: 'member', created_at: '2026-01-01' },
      ],
      project_api_keys: [{ id: KEY, project_id: P, key_prefix: 'mushi_abc123', label: 'sdk-ingest', is_active: true, scopes: ['report:write'] }],
      audit_logs: [],
    },
    {
      autoId: true,
      rpc: (fn) => (fn === 'project_access_role' ? 'owner' : null),
      failWrite: (table, op) => (auditDown && table === 'audit_logs' && op === 'insert' ? { code: '57P01', message: 'terminating connection' } : null),
    },
  )
})

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', 'x-mushi-project-id': P, 'user-agent': 'vitest' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, json: (await res.json().catch(() => null)) as { ok: boolean; error?: { code: string; message: string } } | null }
}
const rows = (table: string) => db.table(table) as Array<Record<string, unknown>>

describe('API key mint', () => {
  it('refuses with 503 and mints nothing when the audit row cannot be written', async () => {
    auditDown = true
    const res = await call('POST', `/v1/admin/projects/${P}/keys`, { scopes: ['mcp:read'] })
    expect(res.status).toBe(503)
    expect(res.json?.error?.code).toBe('AUDIT_UNAVAILABLE')
    expect(res.json?.error?.message).toMatch(/^Nothing was changed/)
    expect(rows('project_api_keys')).toHaveLength(1)
    expect(reportError).toHaveBeenCalledTimes(1)
  })

  it('writes the audit row naming the new key before the key exists', async () => {
    const res = await call('POST', `/v1/admin/projects/${P}/keys`, { scopes: ['mcp:read'] })
    expect(res.status).toBe(201)
    const minted = rows('project_api_keys').find((k) => k.id !== KEY)!
    const row = rows('audit_logs').find((a) => a.action === 'api_key.created')!
    expect(row.resource_id).toBe(minted.id)
    expect((row.metadata as { key_prefix: string }).key_prefix).toBe(minted.key_prefix)
    expect(row.user_agent).toBe('vitest')
  })
})

describe('API key revoke', () => {
  it('refuses and leaves the key active when the audit row cannot be written', async () => {
    auditDown = true
    const res = await call('DELETE', `/v1/admin/projects/${P}/keys/${KEY}`)
    expect(res.status).toBe(503)
    expect(rows('project_api_keys')[0]!.is_active).toBe(true)
  })

  it('revokes after recording it', async () => {
    const res = await call('DELETE', `/v1/admin/projects/${P}/keys/${KEY}`)
    expect(res.status).toBe(200)
    expect(rows('project_api_keys')[0]!.is_active).toBe(false)
    expect(rows('audit_logs').map((a) => a.action)).toEqual(['api_key.revoked'])
  })

  it('records the IP the edge saw, never the X-Forwarded-For hop the client wrote', async () => {
    const res = await app.request(`/v1/admin/projects/${P}/keys/${KEY}`, {
      method: 'DELETE',
      headers: { 'x-mushi-project-id': P, 'x-forwarded-for': '203.0.113.9, 198.51.100.7' },
    })
    expect(res.status).toBe(200)
    expect(rows('audit_logs')[0]!.ip_address).toBe('198.51.100.7')
  })
})

describe('member role change', () => {
  it('refuses and keeps the old role when the audit row cannot be written', async () => {
    auditDown = true
    const res = await call('PATCH', `/v1/org/${ORG}/members/${MEMBER}`, { role: 'admin' })
    expect(res.status).toBe(503)
    expect(rows('organization_members').find((m) => m.user_id === MEMBER)!.role).toBe('member')
  })

  it('changes the role after recording the old and new role', async () => {
    const res = await call('PATCH', `/v1/org/${ORG}/members/${MEMBER}`, { role: 'admin' })
    expect(res.status).toBe(200)
    expect(rows('organization_members').find((m) => m.user_id === MEMBER)!.role).toBe('admin')
    expect(rows('audit_logs')[0]!.metadata).toMatchObject({ role: 'admin', previousRole: 'member' })
  })
})

describe('project delete', () => {
  it('refuses and keeps the project when the audit row cannot be written', async () => {
    auditDown = true
    const res = await call('DELETE', `/v1/admin/projects/${P}`, { confirm_slug: 'app' })
    expect(res.status).toBe(503)
    expect(rows('projects')).toHaveLength(1)
  })
})

describe('logAuditRequired', () => {
  it('writes one row per project in a single insert, or none', async () => {
    const entries = ['a', 'b'].map((n) => ({ projectId: `${n}-project`, actorId: OWNER, action: 'api_key.created' as const, resourceType: 'project_api_key' }))
    const out = await required.logAuditRequired(db as never, entries)
    expect(out.ids).toHaveLength(2)
    expect(rows('audit_logs')).toHaveLength(2)

    auditDown = true
    await expect(required.logAuditRequired(db as never, entries)).rejects.toBeInstanceOf(required.AuditWriteError)
    expect(rows('audit_logs')).toHaveLength(2)
  })
})

describe('auditableSettingChanges', () => {
  it('keeps plain values and hides secrets and secret-bearing URLs', () => {
    expect(
      required.auditableSettingChanges({
        slack_channel_id: 'C123',
        sentry_webhook_secret: 'shh',
        slack_webhook_url: 'https://hooks.example/abc',
        sentry_dsn: '',
        stage1_confidence_threshold: 0.7,
      }),
    ).toEqual({
      slack_channel_id: 'C123',
      sentry_webhook_secret: 'set',
      slack_webhook_url: 'set',
      sentry_dsn: 'cleared',
      stage1_confidence_threshold: 0.7,
    })
  })
})

describe('logAudit (non-sensitive) failures are loud, not silent', () => {
  it('counts every failure and reports to Sentry at most once per action per window', async () => {
    auditDown = true
    await audit.logAudit(db as never, P, OWNER, 'report.triaged', 'report', 'r1')
    await audit.logAudit(db as never, P, OWNER, 'report.triaged', 'report', 'r2')
    expect(audit.auditWriteFailureCounts()).toEqual({ 'report.triaged': 2 })
    expect(reportError).toHaveBeenCalledTimes(1)
  })

  it('never throws, even when the client itself throws', async () => {
    const throwing = { from: () => ({ insert: () => Promise.reject(new Error('socket hang up')) }) }
    await expect(audit.logAudit(throwing as never, P, OWNER, 'report.triaged', 'report')).resolves.toBeUndefined()
    expect(audit.auditWriteFailureCounts()['report.triaged']).toBe(1)
  })
})
