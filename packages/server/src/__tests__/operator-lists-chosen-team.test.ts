/**
 * The lists, counts and sums of the operator pages (Spam & abuse, Compliance, Storage, Drift,
 * Anomalies) cover the apps of the team the console has chosen (X-Mushi-Org-Id). Until 2026-12-24
 * they covered every app the person can open, so an empty workspace showed 24 flagged devices.
 * The real handlers and the real access helpers, on an in-memory db.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [ONE, TWO, EMPTY, APP_1, APP_2] = [id(1), id(2), id(3), id(11), id(12)] as [string, string, string, string, string]
const [PERSON, VIEWER] = [id(21), id(22)] as [string, string]
let db: FakeDb
let user = PERSON

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
const pass = async (c: { set: (k: string, v: unknown) => void; req: { method: string } }, next: () => Promise<void>) => {
  c.set('userId', user)
  c.set('authMethod', 'jwt')
  const { runForRequestMethod } = await import('../../supabase/functions/_shared/request-write-scope.ts')
  await runForRequestMethod(c.req.method, next)
}
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: (c: never, n: never) => pass(c, n), apiKeyAuth: (c: never, n: never) => pass(c, n), adminOrApiKey: () => (c: never, n: never) => pass(c, n) }))
vi.mock('../../supabase/functions/api/middleware/auth.ts', () => ({ requireAuth: (c: never, n: never) => pass(c, n) }))
vi.mock('../../supabase/functions/_shared/ee-gate.ts', () => ({ requireEeLicense: () => async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: vi.fn(async () => {}) }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), resolveActiveEntitlement: async () => null }))
vi.mock('../../supabase/functions/_shared/retention-policy.ts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), resolveProjectRetention: async () => ({ retention_days: 90, plan_id: 'pro', source: 'plan', legal_hold: false }) }))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  app = new Hono()
  ;(await import('../../supabase/functions/api/routes/admin-ops.ts')).registerAdminOpsRoutes(app as never)
  ;(await import('../../supabase/functions/api/routes/drift.ts')).registerDriftRoutes(app as never)
  ;(await import('../../supabase/functions/api/routes/anomalies.ts')).registerAnomaliesRoutes(app as never)
}, 60_000)

const NOW = new Date().toISOString()
/** One row in the first team's app, two in the second's. */
const rows = (over: object) => [APP_1, APP_2, APP_2].map((project_id, i) => ({ id: `${project_id}-${i}`, project_id, created_at: NOW, updated_at: NOW, ...over }))

beforeEach(() => {
  user = PERSON
  db = makeFakeDb({
    organizations: [ONE, TWO, EMPTY].map((o) => ({ id: o, name: o })),
    organization_members: [
      ...[ONE, TWO, EMPTY].map((organization_id) => ({ organization_id, user_id: PERSON, role: 'owner' })),
      ...[ONE, TWO].map((organization_id) => ({ organization_id, user_id: VIEWER, role: 'viewer' })),
    ],
    project_members: [],
    projects: [
      { id: APP_1, name: 'First', slug: 'first', organization_id: ONE, owner_id: PERSON, created_at: '2026-01-01' },
      { id: APP_2, name: 'Second', slug: 'second', organization_id: TWO, owner_id: PERSON, created_at: '2026-01-02' },
    ],
    reporter_devices: rows({ flagged_as_suspicious: true, cross_account_flagged: false, reporter_tokens: [] }),
    anti_gaming_events: rows({ event_type: 'manual_flag' }),
    data_subject_requests: rows({ status: 'pending' }),
    soc2_evidence: rows({ control: 'CC6.1', status: 'pass', generated_at: NOW }),
    project_retention_policies: [APP_1, APP_2].map((project_id) => ({ project_id, legal_hold: true })),
    project_storage_settings: [APP_1, APP_2].map((project_id) => ({ project_id, provider: 's3', health_status: 'healthy', last_health_check_at: NOW })),
    reports: rows({ screenshot_path: 'x.png' }),
    cron_runs: [], audit_logs: [], drift_findings: [], contract_snapshots: [], anomaly_detections: [], metric_series: [],
  })
})

const read = async (path: string, headers: Record<string, string> = {}) => {
  const res = await app.request(path, { headers })
  expect(res.status, path).toBe(200)
  return ((await res.json()) as { data: Record<string, unknown> }).data
}
const team = (org: string) => ({ 'X-Mushi-Org-Id': org })

const LISTS: Array<[path: string, key: string]> = [
  ['/v1/admin/anti-gaming/devices', 'devices'],
  ['/v1/admin/anti-gaming/events', 'events'],
  ['/v1/admin/compliance/retention', 'policies'],
  ['/v1/admin/compliance/dsars', 'requests'],
  ['/v1/admin/compliance/evidence', 'evidence'],
  ['/v1/admin/retention-status', 'projects'],
  ['/v1/admin/residency', 'projects'],
  ['/v1/admin/storage', 'settings'],
  ['/v1/admin/storage/usage', 'usage'],
]
const appsIn = (data: Record<string, unknown>, key: string) => [...new Set((data[key] as Array<{ project_id?: string; id: string }>).map((r) => r.project_id ?? r.id))].sort()

describe.each(LISTS)('GET %s', (path, key) => {
  it('an empty team gets an empty list, a team its own apps, and no team every app', async () => {
    expect(appsIn(await read(path, team(EMPTY)), key)).toEqual([])
    expect(appsIn(await read(path, team(ONE)), key)).toEqual([APP_1])
    expect(appsIn(await read(path, team(TWO)), key)).toEqual([APP_2])
    expect(appsIn(await read(path), key)).toEqual([APP_1, APP_2])
  })
  it('someone who may only look reads the same', async () => {
    user = VIEWER
    expect(appsIn(await read(path, team(TWO)), key)).toEqual([APP_2])
    expect(appsIn(await read(path), key)).toEqual([APP_1, APP_2])
  })
  it('an app of another team, kept from an earlier choice, does not empty the page', async () => {
    expect(appsIn(await read(path, { ...team(ONE), 'X-Mushi-Project-Id': APP_2 }), key)).toEqual([APP_1])
  })
})

describe('numbers', () => {
  it('the red number on Spam & abuse', async () => {
    const n = async (h?: Record<string, string>) => (await read('/v1/admin/anti-gaming/devices?flagged=true&count_only=1', h)).count
    expect(await n(team(EMPTY))).toBe(0)
    expect(await n(team(ONE))).toBe(1)
    expect(await n(team(TWO))).toBe(2)
    expect(await n()).toBe(3)
  })
  it('the Spam & abuse tiles describe an app of the chosen team', async () => {
    expect(await read('/v1/admin/anti-gaming/stats', team(EMPTY))).toMatchObject({ hasAnyProject: false, projectCount: 0, flaggedDevices: 0 })
    expect(await read('/v1/admin/anti-gaming/stats', team(TWO))).toMatchObject({ projectId: APP_2, projectCount: 1, flaggedDevices: 2 })
    expect(await read('/v1/admin/anti-gaming/stats')).toMatchObject({ projectId: APP_1, projectCount: 2 })
  })
  it('the Compliance and Storage sums', async () => {
    expect(await read('/v1/admin/compliance/stats', team(ONE))).toMatchObject({ projectCount: 1, openDsars: 1, legalHoldCount: 1 })
    expect(await read('/v1/admin/compliance/stats', team(TWO))).toMatchObject({ projectCount: 1, openDsars: 2, legalHoldCount: 1 })
    expect(await read('/v1/admin/compliance/stats')).toMatchObject({ projectCount: 2, openDsars: 3, legalHoldCount: 2 })
    expect(await read('/v1/admin/storage/stats', team(ONE))).toMatchObject({ projectCount: 1 })
    expect(await read('/v1/admin/storage/stats')).toMatchObject({ projectCount: 2 })
  })
  it.each(['/v1/admin/drift/stats', '/v1/admin/anomalies/stats'])('%s: no app in an empty team, and the number of its apps in the others', async (path) => {
    expect(await read(path, team(EMPTY))).toMatchObject({ hasAnyProject: false, projectCount: 0 })
    expect(await read(path, team(TWO))).toMatchObject({ projectId: APP_2, projectCount: 1 })
    expect(await read(path)).toMatchObject({ projectCount: 2 })
  })
})

describe('acting on one named row', () => {
  it('asks for access to its app, not for the chosen team', async () => {
    const flag = (row: string, headers: Record<string, string>) => app.request(`/v1/admin/anti-gaming/devices/${row}/unflag`, { method: 'POST', headers })
    expect((await flag(`${APP_2}-1`, team(ONE))).status).toBe(200)
    user = VIEWER
    expect((await flag(`${APP_2}-2`, team(TWO))).status).toBe(404)
  })
})
