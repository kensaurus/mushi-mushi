/**
 * POST /v1/sdk/session writes.
 *
 * - page_view_count follows the stored pages, not the number in the request: a
 *   client counts from 1 again after a full page load and used to write that over
 *   the visit's count.
 * - A full page load sends session_start again with the same session_id. That page
 *   is stored like any other page change (some native shells, and links no router
 *   handles, load the document anew).
 * - end_user_id was never written, so the activity RPCs read every session as
 *   anonymous (live: 0 of 32k sessions identified). A verified
 *   X-Mushi-User-Token now links the session on session_start / page_view.
 * - user_id_hash is not stored; the web SDK sends a raw `sub` there, which
 *   must not 422 the event.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const SESSION = 'sess-1'
const END_USER = '7000000a-0000-4000-8000-000000000000'

let fake: ReturnType<typeof makeFakeDb>
const verify = vi.fn()

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => fake }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  apiKeyAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', PROJECT)
    await next()
  },
}))
vi.mock('../../supabase/functions/api/routes/ingest-budget.ts', () => ({
  claimIngestBudget: async () => 'ok',
  clientIp: () => null,
}))
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', () => ({
  MUSHI_USER_TOKEN_HEADER: 'X-Mushi-User-Token',
  verifyEndUserToken: (...args: unknown[]) => verify(...args),
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  const { registerSessionRoutes } = await import('../../supabase/functions/api/routes/sessions.ts')
  app = new Hono()
  registerSessionRoutes(app as never)
})

beforeEach(() => {
  verify.mockReset()
  verify.mockResolvedValue(null)
  fake = makeFakeDb({
    end_user_sessions: [{ project_id: PROJECT, session_id: SESSION, page_view_count: 7, end_user_id: null }],
    session_page_views: [],
  })
})

async function send(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return app.request('/v1/sdk/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0', ...headers },
    body: JSON.stringify({ session_id: SESSION, ...body }),
  })
}

function row() {
  return (fake as unknown as { tables: Record<string, Array<Record<string, unknown>>> }).tables.end_user_sessions[0]!
}

describe('POST /v1/sdk/session page_view_count', () => {
  for (const kind of ['session_heartbeat', 'session_end', 'page_view']) {
    it(`${kind} without a count keeps the stored count`, async () => {
      const res = await send({ kind, route: '/a' })
      expect(res.status).toBe(200)
      expect(row().page_view_count).toBe(7)
    })
  }

  it('a client that counts from 1 again after a page load does not lower the count', async () => {
    for (const kind of ['session_heartbeat', 'session_end']) {
      await send({ kind, route: '/a', page_view_count: 1 })
      expect(row().page_view_count).toBe(7)
    }
  })
})

describe('POST /v1/sdk/session full page loads in one visit', () => {
  const T0 = Date.parse('2026-12-24T01:00:00Z')
  const at = (s: number) => new Date(T0 + s * 1000).toISOString()
  const tables = () => (fake as unknown as { tables: Record<string, Array<Record<string, unknown>>> }).tables
  const visit = () => tables().end_user_sessions.find((s) => s.session_id === 'tab')!
  const pages = () => tables().session_page_views.map((v) => v.route)
  /** What the SDK sends when a document loads: always session_start, always count 1. */
  const load = (route: string, s: number, more: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    send({ session_id: 'tab', kind: 'session_start', route, ts: at(s), page_view_count: 1, ...more }, headers)

  it('stores each page a full load opens, and counts it', async () => {
    await load('/dashboard', 0)
    await load('/reports?id=3#top', 10)
    await load('/fixes', 20)
    expect(pages()).toEqual(['/reports', '/fixes'])
    expect(visit()).toMatchObject({ entry_route: '/dashboard', started_at: at(0), last_seen_at: at(20), page_view_count: 3 })
  })

  it('counts loads and page changes inside a page together', async () => {
    await load('/a', 0)
    await send({ session_id: 'tab', kind: 'page_view', route: '/b', ts: at(5), page_view_count: 2 })
    await load('/c', 10)
    await send({ session_id: 'tab', kind: 'page_view', route: '/d', ts: at(15), page_view_count: 2 })
    await send({ session_id: 'tab', kind: 'session_heartbeat', route: '/d', ts: at(75), page_view_count: 2 })
    expect(pages()).toEqual(['/b', '/c', '/d'])
    expect(visit()).toMatchObject({ page_view_count: 4, last_seen_at: at(75) })
  })

  it('a reload is the same page', async () => {
    await load('/a', 0)
    await load('/a', 10)
    await load('/b', 20)
    await load('/b', 30)
    expect(pages()).toEqual(['/b'])
    expect(visit()).toMatchObject({ page_view_count: 2, last_seen_at: at(30) })
  })

  it('a start that is sent twice, or arrives late, adds nothing', async () => {
    await load('/a', 0)
    await load('/a', 0)
    await send({ session_id: 'tab', kind: 'page_view', route: '/b', ts: at(5) })
    await load('/a', 0)
    expect(pages()).toEqual(['/b'])
    expect(visit()).toMatchObject({ page_view_count: 2, last_seen_at: at(5) })
  })

  it('keeps what the first load stored: person, device, first page and rage clicks', async () => {
    verify.mockResolvedValue({ endUserId: END_USER, externalUserId: 'u1', organizationId: 'o1' })
    await load('/a', 0, { rage_clicks: 0 }, { 'X-Mushi-User-Token': 'tok' })
    await send({ session_id: 'tab', kind: 'session_end', ts: at(5), rage_clicks: 3 })
    await load('/b', 10, { rage_clicks: 0 })
    expect(visit()).toMatchObject({ end_user_id: END_USER, entry_route: '/a', rage_clicks: 3 })
  })

  it('links the person who signed in between two loads, and never replaces one', async () => {
    await load('/login', 0)
    expect(visit().end_user_id ?? null).toBeNull()
    verify.mockResolvedValue({ endUserId: END_USER, externalUserId: 'u1', organizationId: 'o1' })
    await load('/home', 10, {}, { 'X-Mushi-User-Token': 'tok' })
    expect(visit().end_user_id).toBe(END_USER)
    verify.mockResolvedValue({ endUserId: 'someone-else', externalUserId: 'u2', organizationId: 'o1' })
    await load('/next', 20, {}, { 'X-Mushi-User-Token': 'tok2' })
    expect(visit().end_user_id).toBe(END_USER)
  })

  it('stores no page for a test browser', async () => {
    const bot = { user_agent: 'Mozilla/5.0 HeadlessChrome/159.0' }
    await load('/a', 0, bot)
    await load('/b', 10, bot)
    expect(pages()).toEqual([])
    expect(visit()).toMatchObject({ is_bot: true, page_view_count: 1 })
  })

  it('a start without a route stores no page', async () => {
    await load('/a', 0)
    await send({ session_id: 'tab', kind: 'session_start', ts: at(10) })
    expect(pages()).toEqual([])
    expect(visit()).toMatchObject({ page_view_count: 1, last_seen_at: at(10) })
  })
})

describe('POST /v1/sdk/session identity', () => {
  it('a verified token links the session on page_view', async () => {
    verify.mockResolvedValue({ endUserId: END_USER, externalUserId: 'u1', organizationId: 'o1' })
    await send({ kind: 'page_view', route: '/a' }, { 'X-Mushi-User-Token': 'tok' })
    expect(verify).toHaveBeenCalledWith(fake, PROJECT, 'tok')
    expect(row().end_user_id).toBe(END_USER)
  })

  it('an already identified session does not verify again on page_view', async () => {
    row().end_user_id = END_USER
    await send({ kind: 'page_view', route: '/b' }, { 'X-Mushi-User-Token': 'tok' })
    expect(verify).not.toHaveBeenCalled()
    expect(row().end_user_id).toBe(END_USER)
  })

  it('session_start verifies and stores end_user_id on a new session', async () => {
    verify.mockResolvedValue({ endUserId: END_USER, externalUserId: 'u1', organizationId: 'o1' })
    await send({ session_id: 'sess-2', kind: 'session_start', route: '/' }, { 'X-Mushi-User-Token': 'tok' })
    const sessions = (fake as unknown as { tables: Record<string, Array<Record<string, unknown>>> }).tables.end_user_sessions
    expect(sessions.find((s) => s.session_id === 'sess-2')?.end_user_id).toBe(END_USER)
  })

  it('heartbeats do not verify (Vault read per minute per tab)', async () => {
    await send({ kind: 'session_heartbeat' }, { 'X-Mushi-User-Token': 'tok' })
    expect(verify).not.toHaveBeenCalled()
  })

  it('a failed verification still writes the event, anonymously', async () => {
    verify.mockRejectedValue(new Error('vault down'))
    const res = await send({ kind: 'page_view', route: '/b' }, { 'X-Mushi-User-Token': 'tok' })
    expect(res.status).toBe(200)
    expect(row().end_user_id).toBeNull()
  })
})

describe('POST /v1/sdk/session user_id_hash', () => {
  it('a raw user id is accepted, not rejected with a 422', async () => {
    const res = await send({ kind: 'session_heartbeat', user_id_hash: 'user_42@example.com' })
    expect(res.status).toBe(200)
  })
})

describe('POST /v1/sdk/session client time', () => {
  const pageViews = () => (fake as unknown as { tables: Record<string, Array<Record<string, unknown>>> }).tables.session_page_views

  it('keeps a client time that is not ahead of the server', async () => {
    const ts = new Date(Date.now() - 30_000).toISOString()
    await send({ kind: 'page_view', route: '/a', ts })
    expect(pageViews()[0]!.ts).toBe(ts)
  })

  it('replaces a client time weeks in the future with the server time', async () => {
    const before = Date.now()
    await send({ kind: 'page_view', route: '/a', ts: new Date(before + 20 * 86_400_000).toISOString() })
    const stored = Date.parse(String(pageViews()[0]!.ts))
    expect(stored).toBeGreaterThanOrEqual(before)
    expect(stored).toBeLessThan(before + 60_000)
  })
})

describe('POST /v1/sdk/session rage_clicks (D26)', () => {
  const sessions = () => (fake as unknown as { tables: Record<string, Array<Record<string, unknown>>> }).tables.end_user_sessions

  it('session_start with 0 marks a session that counts rage clicks; without it the column stays unset', async () => {
    await send({ session_id: 'sess-new', kind: 'session_start', route: '/', rage_clicks: 0 })
    await send({ session_id: 'sess-old', kind: 'session_start', route: '/' })
    expect(sessions().find((s) => s.session_id === 'sess-new')?.rage_clicks).toBe(0)
    expect(sessions().find((s) => s.session_id === 'sess-old')).not.toHaveProperty('rage_clicks')
  })

  it('heartbeat and session_end write the running total; an event without it keeps the stored one', async () => {
    await send({ kind: 'session_heartbeat', rage_clicks: 2 })
    expect(row().rage_clicks).toBe(2)
    await send({ kind: 'session_end', rage_clicks: 5 })
    expect(row().rage_clicks).toBe(5)
    await send({ kind: 'session_heartbeat' })
    expect(row().rage_clicks).toBe(5)
  })

  for (const bad of [-1, 1.5, 10_001, '3']) {
    it(`rejects rage_clicks ${JSON.stringify(bad)} with a 422`, async () => {
      const res = await send({ kind: 'session_end', rage_clicks: bad })
      expect(res.status).toBe(422)
    })
  }

  it('writes the session without the count while the column does not exist yet', async () => {
    let calls = 0
    fake = makeFakeDb(
      { end_user_sessions: [{ project_id: PROJECT, session_id: SESSION, page_view_count: 7, end_user_id: null }], session_page_views: [] },
      {
        failWrite: (table) =>
          table === 'end_user_sessions' && calls++ === 0
            ? { code: 'PGRST204', message: "Could not find the 'rage_clicks' column of 'end_user_sessions' in the schema cache" }
            : null,
      },
    )
    const res = await send({ kind: 'session_end', rage_clicks: 4 })
    expect(res.status).toBe(200)
    expect(calls).toBe(2)
    expect(row().ended_at).toBeTruthy()
    expect(row()).not.toHaveProperty('rage_clicks')
  })
})

describe('POST /v1/sdk/session page vitals (N2)', () => {
  it('stores the three numbers on heartbeat and session_end', async () => {
    await send({ kind: 'session_heartbeat', lcp_ms: 1800, cls: 0.02 })
    await send({ kind: 'session_end', lcp_ms: 1800, cls: 0.12, inp_ms: 240 })
    expect(row()).toMatchObject({ lcp_ms: 1800, cls: 0.12, inp_ms: 240 })
  })

  it('drops a value that is not a measurement and keeps the event', async () => {
    const res = await send({ kind: 'session_end', lcp_ms: 9_000_000, cls: -1, inp_ms: 'x', rage_clicks: 2 })
    expect(res.status).toBe(200)
    expect(row()).toMatchObject({ rage_clicks: 2 })
    for (const key of ['lcp_ms', 'cls', 'inp_ms']) expect(row()).not.toHaveProperty(key)
    expect(row().ended_at).toBeTruthy()
  })

  it('keeps the rage count when only the vitals columns are missing', async () => {
    let calls = 0
    fake = makeFakeDb(
      { end_user_sessions: [{ project_id: PROJECT, session_id: SESSION, page_view_count: 7, end_user_id: null }], session_page_views: [] },
      {
        failWrite: (table) =>
          table === 'end_user_sessions' && calls++ === 0
            ? { code: 'PGRST204', message: "Could not find the 'inp_ms' column of 'end_user_sessions' in the schema cache" }
            : null,
      },
    )
    const res = await send({ kind: 'session_end', rage_clicks: 4, inp_ms: 90 })
    expect(res.status).toBe(200)
    expect(row()).toMatchObject({ rage_clicks: 4 })
    expect(row()).not.toHaveProperty('inp_ms')
  })
})
