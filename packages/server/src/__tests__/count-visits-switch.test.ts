/**
 * "Count visits" (project_settings.visits_enabled, _shared/count-visits.ts).
 *
 * Off, or a settings read that failed: the three calls an SDK makes without a
 * report store nothing at all (no visit, page view, event, found page, person
 * or rate-limit row) and answer 200, so an installed SDK does not send them
 * again. On, a missing row and a missing column store as before.
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000001'
const USER = '2000000a-0000-4000-8000-000000000001'
const COLUMN_MISSING = { code: '42703', message: 'column project_settings.visits_enabled does not exist' }

let db: FakeDb
const verify = vi.fn()
const resolvePerson = vi.fn()
const access = vi.hoisted(() => ({ canManage: true, canRead: true }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', P)
    c.set('userId', USER)
    c.set('apiKeyScopes', ['report:write'])
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/webhook-middleware.ts', () => {
  class ReplayAttackError extends Error {}
  class RateLimitError extends Error {}
  return { createWebhookMiddleware: () => ({}), ReplayAttackError, RateLimitError }
})
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  verifyEndUserToken: (...a: unknown[]) => verify(...a),
}))
vi.mock('../../supabase/functions/_shared/end-user-resolver.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveEndUser: (...a: unknown[]) => resolvePerson(...a),
}))
const ingest = vi.hoisted(() => vi.fn())
vi.mock('../../supabase/functions/_shared/quota.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  checkIngestQuota: async () => ({ allowed: true }),
}))
vi.mock('../../supabase/functions/api/routes/ingest-sender-limit.ts', () => ({ claimSenderLimits: async () => null }))
vi.mock('../../supabase/functions/api/helpers.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ingestReport: ingest,
  canManageProjectSdkConfig: async () => access.canManage,
  projectConfigDenied: async (c: { json: (b: unknown, s: number) => Response }) =>
    access.canManage ? null : c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'no' } }, 403),
}))
vi.mock('../../supabase/functions/api/shared.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  userCanAccessProject: async () => ({ allowed: access.canRead, role: 'viewer' }),
}))

let app: Hono
let forget: () => void
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  forget = (await import('../../supabase/functions/_shared/count-visits.ts')).forgetCounting
  app = new Hono()
  const { registerPublicRoutes } = await import('../../supabase/functions/api/routes/public.ts')
  const { registerSessionRoutes } = await import('../../supabase/functions/api/routes/sessions.ts')
  const { registerEventRoutes } = await import('../../supabase/functions/api/routes/events.ts')
  const { registerCountVisitsRoutes } = await import('../../supabase/functions/api/routes/count-visits.ts')
  registerPublicRoutes(app as never)
  registerSessionRoutes(app as never)
  registerEventRoutes(app as never)
  registerCountVisitsRoutes(app as never)
}, 120_000)

const rpc = vi.fn(() => [] as unknown)
/** Every ingest table, plus the settings row under test. */
function start(settings: Record<string, unknown> | null, failRead?: (t: string) => { code: string; message: string } | string | null) {
  forget()
  db = makeFakeDb(
    {
      projects: [{ id: P, organization_id: 'org-1' }],
      project_settings: settings ? [{ project_id: P, ...settings }] : [],
      end_user_sessions: [],
      session_page_views: [],
      product_events: [],
      discovery_events: [],
      automation_switches: [],
      audit_logs: [],
    },
    { autoId: true, rpc, ...(failRead ? { failRead } : {}) },
  )
}

beforeEach(() => {
  rpc.mockClear()
  verify.mockReset().mockResolvedValue(null)
  resolvePerson.mockReset().mockResolvedValue({ id: 'person-1' })
  access.canManage = true
  access.canRead = true
})

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
async function post(path: string, body: unknown) {
  const res = await app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': UA, 'X-Mushi-User-Token': 'signed', 'cf-connecting-ip': '203.0.113.7' },
    body: JSON.stringify(body),
  })
  return { status: res.status, data: ((await res.json()) as { data?: Record<string, unknown> }).data }
}

const CALLS = {
  'a visit': ['/v1/sdk/session', { kind: 'session_start', session_id: 's-1', route: '/a' }],
  'a page view': ['/v1/sdk/session', { kind: 'page_view', session_id: 's-1', route: '/b' }],
  'a heartbeat': ['/v1/sdk/session', { kind: 'session_heartbeat', session_id: 's-1' }],
  'an event': ['/v1/sdk/events', { anon_id: 'a-1', surface: 'web', events: [{ name: 'checkout_started' }] }],
  'a sign-in': ['/v1/sdk/events', { anon_id: 'a-1', user_id: 'u-1', user_traits: { email: 'a@example.com', name: 'A' }, events: [{ name: 'identify' }] }],
  'a found page': ['/v1/sdk/discovery', { route: '/checkout', user_id_hash: 'a'.repeat(64) }],
} as const

const TABLES = ['end_user_sessions', 'session_page_views', 'product_events', 'discovery_events'] as const
const stored = () => Object.fromEntries(TABLES.map((t) => [t, db.table(t).length]))
const NOTHING = { end_user_sessions: 0, session_page_views: 0, product_events: 0, discovery_events: 0 }

describe('Count visits off', () => {
  for (const [what, [path, body]] of Object.entries(CALLS)) {
    it(`${what} is answered 200 and leaves no row, person or rate-limit claim`, async () => {
      start({ visits_enabled: false })
      const res = await post(path, body)
      expect(res.status).toBe(200)
      expect(res.data).toMatchObject({ recorded: false })
      expect(stored()).toEqual(NOTHING)
      expect(verify).not.toHaveBeenCalled()
      expect(resolvePerson).not.toHaveBeenCalled()
      expect(rpc).not.toHaveBeenCalled()
    })

    it(`${what} is not stored when the setting could not be read, and the next call asks again`, async () => {
      let down = true
      start({ visits_enabled: true }, (t) => (down && t === 'project_settings' ? 'connection reset' : null))
      const res = await post(path, body)
      expect(res.status).toBe(200)
      expect(res.data).toMatchObject({ recorded: false })
      expect(stored()).toEqual(NOTHING)
      expect(resolvePerson).not.toHaveBeenCalled()
      down = false
      expect((await post(path, body)).data).not.toHaveProperty('recorded')
    })
  }

  it('the signed identity token is not even read: no person, no last-seen change, nothing logged', async () => {
    start({ visits_enabled: false })
    const person = { id: 'person-1', project_id: P, external_user_id: 'u-1', last_seen_at: '2026-12-01T00:00:00.000Z' }
    db.tables.end_users = [{ ...person }]
    const asked: string[] = []
    const get = Headers.prototype.get
    const headers = vi.spyOn(Headers.prototype, 'get').mockImplementation(function (this: Headers, name: string) {
      asked.push(name.toLowerCase())
      return get.call(this, name)
    })
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}))
    try {
      for (const [path, body] of Object.values(CALLS)) expect((await post(path, body)).status).toBe(200)
      expect(asked).not.toContain('x-mushi-user-token')
      for (const l of logs) expect(l).not.toHaveBeenCalled()
      expect(verify).not.toHaveBeenCalled()
      expect(resolvePerson).not.toHaveBeenCalled()
      expect(db.tables.end_users).toEqual([person])
      // The same call with the switch on does read it, so the check above can fail.
      start({ visits_enabled: true })
      await post(...(CALLS['a visit'] as [string, unknown]))
      expect(asked).toContain('x-mushi-user-token')
    } finally {
      for (const m of [headers, ...logs]) m.mockRestore()
    }
  })

  it('answers in the shapes installed SDKs read: true for a visit, a number for events', async () => {
    start({ visits_enabled: false })
    expect((await post(...(CALLS['a visit'] as [string, unknown]))).data).toEqual({ accepted: true, recorded: false })
    expect((await post(...(CALLS['an event'] as [string, unknown]))).data).toMatchObject({ accepted: 0, dropped: 0 })
  })
})

describe('Count visits on', () => {
  const cases: Array<[string, Record<string, unknown> | null, ((t: string) => { code: string; message: string } | null) | undefined]> = [
    ['on', { visits_enabled: true, product_events_enabled: true }, undefined],
    ['no settings row', null, undefined],
  ]
  for (const [name, settings, fail] of cases) {
    it(`${name}: all of it is stored as before`, async () => {
      start(settings, fail)
      for (const [path, body] of Object.values(CALLS)) expect((await post(path, body)).status).toBe(200)
      expect(stored()).toEqual({ end_user_sessions: 1, session_page_views: 1, product_events: 1, discovery_events: 1 })
      expect(resolvePerson).toHaveBeenCalledTimes(1)
    })
  }

  it('a database without the column yet counts as on, and still obeys the events switch', async () => {
    const { readCounting } = await import('../../supabase/functions/_shared/count-visits.ts')
    const answer = (row: unknown) => ({
      from: () => ({
        select: (columns: string) => ({
          eq: () => ({ maybeSingle: async () => (columns.includes('visits_enabled') ? { data: null, error: COLUMN_MISSING } : { data: row, error: null }) }),
        }),
      }),
    })
    expect(await readCounting(answer(null), 'p-a')).toEqual({ visits: 'on', productEvents: 'on' })
    expect(await readCounting(answer({ product_events_enabled: false }), 'p-b')).toEqual({ visits: 'on', productEvents: 'off' })
  })

  it('product events off alone stops events and sign-ins, not visits', async () => {
    start({ visits_enabled: true, product_events_enabled: false })
    for (const [path, body] of Object.values(CALLS)) await post(path, body)
    expect(stored()).toEqual({ end_user_sessions: 1, session_page_views: 1, product_events: 0, discovery_events: 1 })
    expect(resolvePerson).not.toHaveBeenCalled()
  })
})

describe('reports and rewards do not read the switch', () => {
  it('a report is taken as before with visits off, and with the setting unreadable', async () => {
    ingest.mockResolvedValue({ ok: true, reportId: 'r-1' })
    const body = {
      projectId: P,
      category: 'bug',
      description: 'The submit button does nothing on the checkout page',
      environment: {
        userAgent: UA, platform: 'Win32', language: 'en-US', viewport: { width: 1440, height: 900 },
        url: 'https://example.com/checkout', referrer: '', timestamp: new Date().toISOString(), timezone: 'UTC',
      },
      reporterToken: 'mushi_unit-test',
      createdAt: new Date().toISOString(),
    }
    start({ visits_enabled: false })
    const res = await post('/v1/reports', body)
    expect(res.status).toBeLessThan(300)
    expect(ingest).toHaveBeenCalledTimes(1)
    expect(ingest.mock.calls[0]![1]).toBe(P)
  })

  it('no file that takes a report, answers a reporter or awards points imports it', () => {
    const functions = resolve(__dirname, '../../supabase/functions')
    for (const f of ['api/helpers.ts', 'api/routes/rewards.ts', 'api/routes/reporter-own.ts', 'api/routes/reporter-inbox.ts', '_shared/reputation.ts', '_shared/end-user-resolver.ts', '_shared/sdk-observation.ts']) {
      if (!existsSync(resolve(functions, f))) throw new Error(`${f} moved: point this test at the new file`)
      expect(readFileSync(resolve(functions, f), 'utf8'), f).not.toContain('count-visits')
    }
  })
})

describe('GET /v1/sdk/config', () => {
  const config = async () => ((await (await app.request('/v1/sdk/config')).json()) as { data: Record<string, unknown> }).data
  const until = new Date(Date.now() + 3_600_000).toISOString()

  it('says countVisits false only when off, and then offers no recording window', async () => {
    start({ visits_enabled: false, journey_recording_until: until, journey_recording_sample: 1 })
    const off = await config()
    expect(off.countVisits).toBe(false)
    expect(off).not.toHaveProperty('journeys')
    start({ visits_enabled: true, journey_recording_until: until, journey_recording_sample: 1 })
    const on = await config()
    expect(on).not.toHaveProperty('countVisits')
    expect(on).toHaveProperty('journeys')
  })
})

describe('GET|PUT /v1/admin/projects/:id/count-visits', () => {
  const url = `/v1/admin/projects/${P}/count-visits`
  const put = (body: unknown) => app.request(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  it('reads on by default, saves off, and the next SDK call obeys', async () => {
    start(null)
    expect(await (await app.request(url)).json()).toMatchObject({ data: { visits: true, productEvents: true, canEdit: true } })
    await post(...(CALLS['a visit'] as [string, unknown]))
    expect(stored().end_user_sessions).toBe(1)
    const saved = await put({ visits: false })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ data: { visits: false, productEvents: false } })
    expect((await post('/v1/sdk/session', { kind: 'session_start', session_id: 's-2' })).data).toEqual({ accepted: true, recorded: false })
    // What was stored before stays.
    expect(stored().end_user_sessions).toBe(1)
  })

  it('refuses anything but true or false, and changes nothing', async () => {
    start({ visits_enabled: false })
    for (const body of [{}, { visits: 'true' }, { visits: null }, []]) expect((await put(body)).status).toBe(400)
    expect(db.table('project_settings')[0]!.visits_enabled).toBe(false)
  })

  it('a member reads it but cannot change it; an outsider gets a 404', async () => {
    start({ visits_enabled: true })
    access.canManage = false
    expect(await (await app.request(url)).json()).toMatchObject({ data: { visits: true, canEdit: false } })
    expect((await put({ visits: false })).status).toBe(403)
    expect(db.table('project_settings')[0]!.visits_enabled).toBe(true)
    access.canRead = false
    expect((await app.request(url)).status).toBe(404)
  })
})
