/**
 * "Your reports" belong to a person, not to a browser. SDKs before the
 * sign-out fix keep one reporter token through a sign-out, so on a shared
 * browser the token alone would open the last person's reports, replies and
 * screenshots. The rule lives in api/routes/reporter-own.ts; here the inbox
 * routes run for real on a fake database.
 */
import { createHmac } from 'node:crypto'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const P = '1000000c-0000-4000-8000-000000000000'
const T = 'rk1_' + 'a'.repeat(64)
/** Sorts before the other ids. */
const REPORT_A = '0a000000-0000-4000-8000-000000000001'
const T_NEW = 'rk1_' + 'b'.repeat(64)
const T_OTHER = 'rk1_' + 'c'.repeat(64)
const A = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f'
const B = '4f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f'
const NAMED = '5f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f'

let db: FakeDb
let tokenHash = T

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  apiKeyAuth: async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('projectId', P)
    await next()
  },
}))
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({ getStorageAdapter: async () => ({}), getStorageSettings: async () => null }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/api/routes/reporter-auth.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), resolveReporterAuth: async () => ({ ok: true, tokenHash }) }))
// A token verifies as `ok:<person>`; the expired ones below go through the real signature check.
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  verifyEndUserToken: async (_db: unknown, _p: string, raw: string) => (raw.startsWith('ok:') ? { endUserId: raw.slice(3), externalUserId: 'x', organizationId: 'o' } : null),
}))

const SECRET = 'identity-secret-for-tests' // gitleaks:allow
const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url')
/** An identity token that expired `ago` seconds ago, signed with `key`. */
function expired(sub: string, { ago = 600, key = SECRET, projectId = P } = {}): string {
  const body = `${b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64(JSON.stringify({ sub, projectId, exp: Math.floor(Date.now() / 1000) - ago }))}`
  return `${body}.${b64(createHmac('sha256', key).update(body).digest())}`
}

let app: Hono
let own: typeof import('../../supabase/functions/api/routes/reporter-own.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  own = await import('../../supabase/functions/api/routes/reporter-own.ts')
  const { registerReporterInboxRoutes } = await import('../../supabase/functions/api/routes/reporter-inbox.ts')
  app = new Hono()
  registerReporterInboxRoutes(app as never, async () => ({ ok: true, tokenHash }))
  const { registerPublicRoutes } = await import('../../supabase/functions/api/routes/public.ts')
  registerPublicRoutes(app as never)
})

const report = (id: string, token: string, person: string | null, extra: Row = {}): Row => ({
  id, project_id: P, status: 'classified', title: `Report ${id}`, reporter_token_hash: token, end_user_id: person, created_at: `2026-12-0${id.length}T00:00:00Z`, ...extra,
})
const note = (id: string, reportId: string, token: string): Row => ({
  id, project_id: P, report_id: reportId, reporter_token_hash: token, status: 'sent', notification_type: 'comment_reply', payload: { message: `about ${reportId}` }, read_at: null, created_at: '2026-12-05T00:00:00Z',
})

beforeEach(() => {
  tokenHash = T
  db = makeFakeDb({
    end_users: [
      { id: A, external_user_id: 'person-a', jwt_verified_at: '2026-12-01T00:00:00Z' },
      { id: B, external_user_id: 'person-b', jwt_verified_at: '2026-12-01T00:00:00Z' },
      { id: NAMED, external_user_id: 'named-only', jwt_verified_at: null },
    ],
    reports: [report(REPORT_A, T, A), report('anon', T, null), report('named', T, NAMED), report('b-phone', T_OTHER, B)],
    reporter_report_follows: [],
    reporter_notifications: [note('n-a', REPORT_A, T), note('n-anon', 'anon', T), note('n-b', 'b-phone', T_OTHER)],
    report_comments: [],
    project_settings: [{ project_id: P, assistant_identity_secret_ref: 'vault://s1' }],
  })
  ;(db as unknown as { rpc: unknown }).rpc = async (fn: string) => (fn === 'vault_get_secret' ? { data: SECRET, error: null } : { data: null, error: null })
})

const call = async (path: string, identity?: string, method = 'GET') => {
  const res = await app.request(path, { method, headers: identity ? { 'X-Mushi-User-Token': identity } : {} })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}
const listed = async (identity?: string) => ((await call('/v1/reporter/reports', identity)).json.data.reports as Array<{ id: string }>).map((r) => r.id).sort()

describe('whose reports the inbox shows on a shared browser', () => {
  it('the person signed in: their own, on this browser and their phone, plus what nobody is linked to here', async () => {
    expect(await listed(`ok:${A}`)).toEqual([REPORT_A, 'anon'])
    expect(await listed(`ok:${B}`)).toEqual(['anon', 'b-phone'])
  })

  it('after a sign-out: never the last person\'s reports', async () => {
    expect(await listed()).toEqual(['anon', 'named'])
    expect((await call(`/v1/reporter/reports/${REPORT_A}`)).status).toBe(404)
    expect((await call(`/v1/reporter/reports/${REPORT_A}`, `ok:${B}`)).status).toBe(404)
    expect((await call(`/v1/reporter/reports/${REPORT_A}`, `ok:${A}`)).status).toBe(200)
  })

  it('an app that only names its users keeps its list', async () => {
    expect(await listed()).toContain('named')
  })

  it('a forged, foreign or long expired identity opens nothing', async () => {
    const unsigned = `h.${b64(JSON.stringify({ sub: 'person-a' }))}.s`
    for (const bad of [unsigned, expired('person-a', { key: 'guess' }), expired('person-a', { projectId: 'another-app' }), expired('person-a', { ago: 25 * 3600 })]) {
      expect(await listed(bad)).toEqual(['anon', 'named'])
      expect((await call(`/v1/reporter/reports/${REPORT_A}`, bad)).status).toBe(404)
    }
  })

  it('an app with no identity secret keeps its list: another app of the organization verified the person', async () => {
    db.table('project_settings')[0]!.assistant_identity_secret_ref = null
    expect(await listed()).toEqual([REPORT_A, 'anon', 'named'])
  })

  it('a genuine identity that just expired keeps its own person\'s reports on this browser, and nobody else\'s', async () => {
    expect(await listed(expired('person-a'))).toEqual([REPORT_A, 'anon', 'named'])
    expect(await listed(expired('person-b'))).toEqual(['anon', 'named'])
    expect(await listed('not-a-token')).toEqual(['anon', 'named'])
  })

  it('signing in again after a new token still finds the earlier reports, their updates and the reply thread', async () => {
    tokenHash = T_NEW
    expect(await listed()).toEqual([])
    expect(await listed(`ok:${A}`)).toEqual([REPORT_A])
    expect((await call('/v1/reporter/updates', `ok:${A}`)).json.data).toMatchObject({ unread_total: 1, latest: [{ report_id: REPORT_A }] })
    expect((await call(`/v1/reporter/reports/${REPORT_A}/read`, `ok:${A}`, 'POST')).json.data.unread_total).toBe(0)
  })
})

describe('whose updates it shows', () => {
  it('the badge and the preview leave out the last person\'s updates', async () => {
    const out = (await call('/v1/reporter/updates')).json.data
    expect(out.unread_total).toBe(1)
    expect(out.latest.map((l: { report_id: string }) => l.report_id)).toEqual(['anon'])
    expect((await call('/v1/reporter/updates', `ok:${A}`)).json.data.unread_total).toBe(2)
  })

  it('"mark all read" leaves the last person\'s updates unread', async () => {
    expect((await call('/v1/reporter/notifications/read-all', undefined, 'POST')).status).toBe(200)
    const unread = db.table('reporter_notifications').filter((n) => !n.read_at).map((n) => n.id)
    expect(unread).toEqual(['n-a', 'n-b'])
  })

  it('a followed report is shown under the follower\'s own id', async () => {
    db.table('reports').push(report('canon', T_OTHER, B))
    db.table('reporter_report_follows').push({ project_id: P, report_id: 'canon', source_report_id: 'anon', reporter_token_hash: T })
    db.table('reporter_notifications').push(note('n-canon', 'canon', T), note('n-canon-b', 'canon', T_OTHER))
    const out = (await call('/v1/reporter/updates')).json.data
    expect(out.unread_total).toBe(2)
    expect(new Set(out.latest.map((l: { report_id: string }) => l.report_id))).toEqual(new Set(['anon']))
  })
})

describe('what counts as unread', () => {
  const auto = ['classified', 'points_awarded', 'duplicate_linked']
  const unread = async () => ({
    updates: (await call('/v1/reporter/updates')).json.data,
    row: ((await call('/v1/reporter/reports')).json.data.reports as Array<{ id: string; unread_count: number }>).find((r) => r.id === 'anon')!.unread_count,
  })

  it('automatic acknowledgements alone give no notice and no badge', async () => {
    const table = db.table('reporter_notifications')
    table.splice(0, table.length, ...auto.map((notification_type, i) => ({ ...note(`n-auto-${i}`, 'anon', T), notification_type })))
    expect(await unread()).toMatchObject({ updates: { unread_total: 0, latest: [] }, row: 0 })
  })

  it('a person\'s answer counts once, and is what the notice shows', async () => {
    db.table('reporter_notifications').push(...auto.map((notification_type, i) => ({ ...note(`n-auto-${i}`, 'anon', T), notification_type, created_at: '2026-12-06T00:00:00Z' })))
    expect(await unread()).toMatchObject({ updates: { unread_total: 1, latest: [{ report_id: 'anon', kind: 'comment' }] }, row: 1 })
  })

  it('three newer status changes do not push a person\'s answer out', async () => {
    db.table('reporter_notifications').push(...['merged', 'fixed', 'released'].map((notification_type, i) => ({ ...note(`n-later-${i}`, 'anon', T), notification_type, created_at: `2026-12-07T0${i}:00:00Z` })))
    const { updates } = await unread()
    expect(updates.unread_total).toBe(4)
    expect(updates.latest.map((l: { kind: string }) => l.kind)).toEqual(['comment', 'released', 'fixed'])
  })

  it('the question whether a fix works is not pushed out either', async () => {
    db.table('reporter_notifications').push(
      { ...note('n-ask', 'anon', T), notification_type: 'fixed', created_at: '2026-12-06T00:00:00Z' },
      ...[1, 2, 3].map((i) => ({ ...note(`n-merged-${i}`, 'anon', T), notification_type: 'merged', created_at: `2026-12-07T0${i}:00:00Z` })),
    )
    expect((await unread()).updates.latest.map((l: { kind: string }) => l.kind)).toEqual(['comment', 'fixed', 'merged'])
  })

  it('a fix is still news, and opening one report leaves only the news of the others', async () => {
    db.table('reporter_notifications').push({ ...note('n-fixed', 'anon', T), notification_type: 'fixed' }, { ...note('n-auto', 'anon', T), notification_type: 'classified' })
    expect((await unread()).row).toBe(2)
    // n-anon and n-fixed; not n-auto.
    expect((await call(`/v1/reporter/reports/${REPORT_A}/read`, `ok:${A}`, 'POST')).json.data.unread_total).toBe(2)
  })
})

describe('GET /v1/notifications names only the caller\'s own reports', () => {
  const notices = async () => (await call('/v1/notifications')).json.data.notifications as Array<{ id: string; report_id: string; payload: Row }>

  it('an update of a followed report carries the follower\'s own report id', async () => {
    db.table('reports').push(report('canon', T_OTHER, B))
    db.table('reporter_report_follows').push({ project_id: P, report_id: 'canon', source_report_id: 'anon', reporter_token_hash: T })
    db.table('reporter_notifications').push({ ...note('n-followed', 'canon', T), notification_type: 'fixed', payload: { message: 'Fixed', reportId: 'canon' } })
    const list = await notices()
    expect(list.find((n) => n.id === 'n-followed')).toMatchObject({ report_id: 'anon', payload: { reportId: 'anon' } })
    expect(JSON.stringify(list)).not.toContain('canon"')
  })

  it('the notice about a duplicate does not say which report it was joined to', async () => {
    db.table('reporter_notifications').push({ ...note('n-dup', 'anon', T), notification_type: 'duplicate_linked', payload: { message: 'Joined', reportId: 'anon', canonicalReportId: 'someone-elses' } })
    const list = await notices()
    expect(list.map((n) => n.id)).toContain('n-dup')
    expect(JSON.stringify(list)).not.toContain('someone-elses')
  })
})

describe('one report, for a reply or a reopen', () => {
  it('opens for its person from another device, with the thread\'s own key', async () => {
    const { report: row } = await own.ownReport(db as never, { projectId: P, tokenHash: T_NEW, endUserId: A, expiredSub: null }, P, REPORT_A)
    expect(row).toMatchObject({ id: REPORT_A, reporter_token_hash: T })
  })

  it('does not open for the next person, or for a token of another browser', async () => {
    expect((await own.ownReport(db as never, { projectId: P, tokenHash: T, endUserId: null, expiredSub: null }, P, REPORT_A)).report).toBeNull()
    expect((await own.ownReport(db as never, { projectId: P, tokenHash: T, endUserId: B, expiredSub: null }, P, REPORT_A)).report).toBeNull()
    expect((await own.ownReport(db as never, { projectId: P, tokenHash: T_NEW, endUserId: null, expiredSub: 'person-a' }, P, REPORT_A)).report).toBeNull()
  })
})

describe('the candidate filter', () => {
  it('matches the verified person, or the token on a report nobody is linked to', () => {
    expect(own.ownReportsOrFilter({ tokenHash: T, endUserId: A })).toBe(`end_user_id.eq.${A},and(reporter_token_hash.eq.${T},end_user_id.is.null)`)
    expect(own.ownReportsOrFilter({ tokenHash: T, endUserId: null })).toBeNull()
  })

  it('is never built from a value that could break out of it', () => {
    expect(own.ownReportsOrFilter({ tokenHash: T, endUserId: `${A}),reporter_token_hash.neq.x` })).toBeNull()
    expect(own.ownReportsOrFilter({ tokenHash: 'x,end_user_id.neq.0', endUserId: A })).toBeNull()
  })
})

describe('"Your reports" and the feed count the same unread updates (BL-436)', () => {
  const REPORT_2 = '0a000000-0000-4000-8000-000000000002'
  const STRANGERS = '0b000000-0000-4000-8000-000000000001'
  const follow = (source: string, token: string, reportId: string): Row => ({ project_id: P, report_id: reportId, source_report_id: source, reporter_token_hash: token })
  /** The rows with a number, and the feed's total: published SDKs add the rows up themselves. */
  const counts = async () => {
    const rows = (await call('/v1/reporter/reports', `ok:${A}`)).json.data.reports as Array<{ id: string; unread_count: number; last_event_preview: string | null }>
    const feed = (await call('/v1/reporter/updates', `ok:${A}`)).json.data as { unread_total: number }
    return { rows: Object.fromEntries(rows.filter((r) => r.unread_count).map((r) => [r.id, r.unread_count])), sum: rows.reduce((n, r) => n + r.unread_count, 0), feed: feed.unread_total, all: rows }
  }
  const seed = (reports: Row[], follows: Row[], notes: Row[]) => {
    db.table('reports').splice(0, Infinity, ...reports)
    db.table('reporter_report_follows').push(...follows)
    db.table('reporter_notifications').splice(0, Infinity, ...notes)
  }

  it('a phone and a laptop report follow the same report: each update on the row of its own device', async () => {
    seed(
      [report(REPORT_A, T, A), report(REPORT_2, T_NEW, A), report(STRANGERS, T_OTHER, B)],
      [follow(REPORT_A, T, STRANGERS), follow(REPORT_2, T_NEW, STRANGERS)],
      [note('n-1', STRANGERS, T), note('n-2', STRANGERS, T_NEW)],
    )
    const { rows, sum, feed, all } = await counts()
    expect(rows).toEqual({ [REPORT_A]: 1, [REPORT_2]: 1 })
    expect([sum, feed]).toEqual([2, 2])
    expect(all.every((r) => r.last_event_preview)).toBe(true)
    // Opening one takes its number away, and only its own.
    expect((await call(`/v1/reporter/reports/${REPORT_A}/read`, `ok:${A}`, 'POST')).json.data.unread_total).toBe(1)
    expect((await counts()).rows).toEqual({ [REPORT_2]: 1 })
  })

  it('one report of the person follows another one of theirs', async () => {
    seed([report(REPORT_A, T, A), report(REPORT_2, T_NEW, A)], [follow(REPORT_2, T_NEW, REPORT_A)], [note('n-1', REPORT_A, T), note('n-2', REPORT_A, T_NEW)])
    const { rows, sum, feed } = await counts()
    expect(rows).toEqual({ [REPORT_A]: 1, [REPORT_2]: 1 })
    expect([sum, feed]).toEqual([2, 2])
  })

  it('two reports from one device follow the same report: one of them has the number', async () => {
    seed([report(REPORT_A, T, A), report(REPORT_2, T, A), report(STRANGERS, T_OTHER, B)], [follow(REPORT_A, T, STRANGERS), follow(REPORT_2, T, STRANGERS)], [note('n-1', STRANGERS, T)])
    const { sum, feed } = await counts()
    expect([sum, feed]).toEqual([1, 1])
  })
})
