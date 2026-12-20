/**
 * FILE: security-fix-state-list.test.ts
 * PURPOSE: Each of Home's security rows and the Bugs list it opens count the same findings (review
 *          2026-12-18 J2: "Merge the security fixes that are ready · 3 fixes" opened all 32 open findings,
 *          and the 20 high-severity ones nobody had started were on no row). The count comes from
 *          GET …/security-line, the list from GET /v1/admin/reports?risk_kind=security&fix_state=…; both
 *          read through loadSecurityFindings + securityFixStates.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000e-0000-4000-8000-000000000011'
const ORG = '9000000e-0000-4000-8000-000000000011'
const USER = '3000000e-0000-4000-8000-000000000011'
let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass, apiKeyAuth: pass }
})

const id = (n: number) => `2000000e-0000-4000-8000-${String(n).padStart(12, '0')}`
const finding = (n: number, severity: string, over: Record<string, unknown> = {}) => ({
  id: id(n), project_id: P, source: 'security_check', lane: 'bug', status: 'classified', severity,
  description: `finding ${n}`, custom_metadata: null, created_at: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(), ...over,
})
// Two fixes written (low, medium), one being written, five high and one medium nobody started, one held.
const REPORTS = [
  finding(1, 'low', { status: 'fixing' }),
  finding(2, 'medium', { status: 'fixing' }),
  finding(3, 'high', { status: 'fixing' }),
  ...[4, 5, 6, 7, 8].map((n) => finding(n, 'high')),
  finding(9, 'medium'),
  finding(10, 'high', { custom_metadata: { security_check: { later: { until: '2999-01-01', reason: 'Security: ships by hand.', at: null } } } }),
  // Not a security finding: never in any list.
  { ...finding(11, 'high'), source: 'widget' },
]
const ATTEMPTS = [
  { report_id: id(1), status: 'completed', pr_state: 'open', merged_at: null, live_at: null },
  { report_id: id(2), status: 'completed', pr_state: 'draft', merged_at: null, live_at: null },
  { report_id: id(3), status: 'running', pr_state: null, merged_at: null, live_at: null },
]

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno = {
    env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://x.supabase.co' : k === 'SUPABASE_SERVICE_ROLE_KEY' ? 'srk' : undefined) },
  }
  const { registerReportsRoutes } = await import('../../supabase/functions/api/routes/reports.ts')
  const { registerSecurityLineRoute } = await import('../../supabase/functions/api/routes/security-line.ts')
  app = new Hono()
  registerReportsRoutes(app as never)
  registerSecurityLineRoute(app as never)
})

function seed() {
  db = makeFakeDb({
    organization_members: [{ user_id: USER, organization_id: ORG, role: 'owner' }],
    project_members: [],
    projects: [{ id: P, name: 'App', organization_id: ORG, owner_id: USER, created_at: '2020-01-01T00:00:00.000Z' }],
    reports: REPORTS,
    fix_attempts: ATTEMPTS,
  })
  db.rpc = ((fn: string) => {
    const result = { data: fn === 'project_access_role' ? 'owner' : null, error: null }
    return Object.assign(Promise.resolve(result), { maybeSingle: () => Promise.resolve(result) })
  }) as never
}

async function list(query: string): Promise<{ status: number; ids: string[] }> {
  seed()
  const res = await app.request(`/v1/admin/reports?${query}&limit=50`, { headers: { 'X-Mushi-Project-Id': P } })
  const json = (await res.json()) as { ok: boolean; data?: { reports: Array<{ id: string }> } }
  return { status: res.status, ids: (json.data?.reports ?? []).map((r) => r.id).sort() }
}

async function line(): Promise<Record<string, number>> {
  seed()
  const res = await app.request(`/v1/admin/projects/${P}/security-line`)
  return ((await res.json()) as { data: Record<string, number> }).data
}

describe('a Home security row and the list it opens', () => {
  it('"fixes ready to merge" lists exactly the written fixes it counts', async () => {
    const counted = await line()
    const listed = await list('risk_kind=security&status=unresolved&fix_state=fix_waiting')
    expect(listed.status).toBe(200)
    expect(listed.ids).toEqual([id(1), id(2)])
    expect(listed.ids).toHaveLength(counted.fixWaiting!)
  })

  it('"high-severity nobody started" lists exactly those, not the held one, not the one being written', async () => {
    const counted = await line()
    const listed = await list('risk_kind=security&status=unresolved&fix_state=not_started&severity=high')
    expect(listed.ids).toEqual([4, 5, 6, 7, 8].map(id))
    expect(listed.ids).toHaveLength(counted.notStartedHigh!)
    expect(counted.notStarted).toBe(6)
  })

  it('every state together is every open finding, each once', async () => {
    const counted = await line()
    const all: string[] = []
    for (const state of ['waiting_for_release', 'fix_waiting', 'being_fixed', 'held', 'not_started']) all.push(...(await list(`risk_kind=security&status=unresolved&fix_state=${state}`)).ids)
    expect(all).toHaveLength(counted.open!)
    expect(new Set(all).size).toBe(counted.open)
  })

  it('refuses an unknown state, and a state without risk_kind=security', async () => {
    expect((await list('risk_kind=security&fix_state=ready')).status).toBe(400)
    expect((await list('fix_state=fix_waiting')).status).toBe(400)
  })
})
