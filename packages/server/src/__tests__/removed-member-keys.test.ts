/**
 * FILE: removed-member-keys.test.ts
 * PURPOSE: MB-106 (lead, 2026-12-07). After someone is removed from a team, each kind of key they
 *          held is compared with a stranger's on every single-app route, reads and writes, through
 *          the real middleware: an app key and an editor (MCP) sign-in key they made, and their
 *          account key. The app's SDK key, now acting as the team's owner, still sends reports.
 *
 * The database side (which keys are revoked or handed on, in the delete's transaction) is proved on
 * Postgres in team-removal-takes-access.runtime.test.ts; here the fake database holds the state that
 * trigger leaves, and the clock is moved past the documented bound: a worker keeps a key row and an
 * API key's allowed answer for 30 s (2 s for a write scope).
 *
 * The routes are found, not listed: a new single-app route is covered the day it is added.
 */
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.stubGlobal('Deno', { env: { get: () => undefined }, serve: () => {} })
const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db, getUserClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {}, reportMessage: () => {}, sentryHonoErrorHandler: () => new Response('error', { status: 500 }) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const l of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[l] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/webhook-middleware.ts', () => new Proxy({ __esModule: true } as Record<string, unknown>, {
  has: () => true,
  get: (t, k) => (k === 'then' ? undefined : k in t ? t[k as string] : () => async (_c: unknown, next?: () => Promise<void>) => next?.()),
}))

const ROUTES = resolve(__dirname, '../../supabase/functions/api/routes')
const ORG = '0000000a-0000-4000-8000-000000000000'
const APP = '1000000a-0000-4000-8000-000000000000'
const LEAVER = 'aaaaaaaa-0000-4000-8000-00000000000a'
const OWNER = 'cccccccc-0000-4000-8000-00000000000c'
const STRANGER = 'bbbbbbbb-0000-4000-8000-00000000000b'

const RAW = {
  app: 'mushi_leaverappkey000000000000000a',
  oauth: 'mushi_leaveroauthkey0000000000000b',
  account: 'mushi_leaveraccountkey00000000000c',
  sdk: 'mushi_appsdkkey00000000000000000000d',
  strangerAccount: 'mushi_strangeraccountkey000000000e',
  unknown: 'mushi_nobodyeverhadthiskey0000000f',
  mixed: 'mushi_leavermixedkey00000000000001',
}
const KEY_ID = {
  app: '9000000a-0000-4000-8000-00000000000a',
  oauth: '9000000a-0000-4000-8000-00000000000b',
  account: '9000000a-0000-4000-8000-00000000000c',
  sdk: '9000000a-0000-4000-8000-00000000000d',
  strangerAccount: '9000000a-0000-4000-8000-00000000000e',
  mixed: '9000000a-0000-4000-8000-000000000010',
}

let app: Hono
let hash: Record<keyof typeof RAW, string>
const unloaded: string[] = []
let clock = Date.parse('2026-12-08T00:00:00Z')

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(clock)
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  const { hashApiKey } = await import('../../supabase/functions/_shared/api-key-mint.ts')
  hash = Object.fromEntries(await Promise.all(Object.entries(RAW).map(async ([k, v]) => [k, await hashApiKey(v)]))) as typeof hash
  app = new Hono()
  app.onError((err, c) => c.json({ ok: false, error: { code: 'THREW', message: String(err) } }, 500))
  for (const file of readdirSync(ROUTES).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
    try {
      const mod = (await import(resolve(ROUTES, file))) as Record<string, unknown>
      for (const [name, register] of Object.entries(mod)) if (/^register.*Routes$/.test(name) && (register as { length: number }).length < 2) (register as (a: Hono) => void)(app)
    } catch (err) {
      unloaded.push(`${file}: ${String(err).slice(0, 120)}`)
    }
  }
}, 120_000)
afterAll(() => vi.useRealTimers())

/** Past every kept answer: a key row (30 s) and an API key's allowed answer (30 s). */
function later() {
  clock += 31_000
  vi.setSystemTime(clock)
}

/** The team before (`member`) and after the removal trigger ran (`removed`). */
function seed(when: 'member' | 'removed'): FakeDb {
  const removed = when === 'removed'
  const role = (user: unknown) => (user === OWNER ? 'owner' : user === LEAVER && !removed ? 'admin' : null)
  const userOf = (args: Record<string, unknown>) => args.p_user_id ?? args.p_user ?? args.user_id
  const key = (id: string, h: string, row: Record<string, unknown>) => ({
    id, key_hash: h, key_prefix: h.slice(0, 12), is_active: true, is_org_scoped: false, allowed_project_ids: null,
    expires_at: null, last_seen_origin: null, browser_seen_at: null, label: id, projects: { name: 'Secret app' }, ...row,
  })
  const db = makeFakeDb(
    {
      organizations: [{ id: ORG, name: 'Acme', slug: 'acme', owner_id: OWNER }],
      organization_members: [
        { organization_id: ORG, user_id: OWNER, role: 'owner' },
        ...(removed ? [] : [{ organization_id: ORG, user_id: LEAVER, role: 'admin' }]),
      ],
      // The leaver created the app; the trigger hands it to the team's owner.
      projects: [{ id: APP, name: 'Secret app', slug: 'secret', organization_id: ORG, owner_id: removed ? OWNER : LEAVER, created_at: '2026-12-01T00:00:00Z' }],
      project_members: [],
      project_settings: [{ project_id: APP }],
      project_api_keys: [
        // Made by the leaver, doing more than reports: revoked by the trigger.
        key(KEY_ID.app, hash.app, { project_id: APP, owner_user_id: removed ? OWNER : LEAVER, scopes: ['mcp:read', 'mcp:write'], is_active: !removed }),
        key(KEY_ID.oauth, hash.oauth, { project_id: APP, owner_user_id: removed ? OWNER : LEAVER, scopes: ['mcp:read'], expires_at: '2026-12-31T00:00:00Z', is_active: !removed }),
        // Their account key for every app: not revoked, it acts as them and they lost the team.
        key(KEY_ID.account, hash.account, { project_id: null, is_org_scoped: true, owner_user_id: LEAVER, scopes: ['mcp:read', 'mcp:write'], projects: null }),
        // The app's SDK key: handed to the team's owner, still active.
        key(KEY_ID.sdk, hash.sdk, { project_id: APP, owner_user_id: removed ? OWNER : LEAVER, scopes: ['report:write'] }),
        // Made by the leaver, sending reports and more: narrowed to report:write and handed on.
        key(KEY_ID.mixed, hash.mixed, { project_id: APP, owner_user_id: removed ? OWNER : LEAVER, scopes: removed ? ['report:write'] : ['report:write', 'mcp:read', 'mcp:write'] }),
        key(KEY_ID.strangerAccount, hash.strangerAccount, { project_id: null, is_org_scoped: true, owner_user_id: STRANGER, scopes: ['mcp:read', 'mcp:write'], projects: null }),
      ],
      reports: [],
    },
    {
      autoId: true,
      rpc: (fn, args) => {
        if (fn === 'project_access_role') return role(userOf(args))
        if (fn === 'project_access_roles') return (args.p_project_ids as string[]).map((project_id) => ({ project_id, role: role(userOf(args)) }))
        if (fn === 'mushi_accessible_project_ids') return role(userOf(args)) ? [APP] : []
        return null
      },
    },
  )
  state.db = db
  return db
}

type Answer = { status: number; text: string }
async function call(method: string, path: string, raw: string): Promise<Answer> {
  const res = await app.request(path, {
    method,
    headers: { 'X-Mushi-Api-Key': raw, 'X-Mushi-Project-Id': APP, 'content-type': 'application/json' },
    ...(method === 'GET' ? {} : { body: '{}' }),
  })
  if (!res?.headers) return { status: 0, text: 'context' }
  return { status: res.status, text: res.headers.get('content-type')?.includes('event-stream') ? '' : await res.text() }
}
const plain = (a: Answer) => `${a.status} ${a.text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T').replace(/"(requestId|request_id)":"[^"]*"/g, '')}`

/** Every route whose only parameter is the app, for these methods. */
const singleApp = (methods: string[]) =>
  [...new Set(app.routes.filter((r) => methods.includes(r.method) && /^\/v1\/admin\/projects\/:\w+(\/[\w-]+)*$/.test(r.path)).map((r) => `${r.method} ${r.path}`))].sort()

/**
 * Each route: the stranger's answer, the leaver's key before the removal (on a fresh team), then
 * after it (on a fresh team, past the kept answers). Returns the routes the key opened before and the
 * routes where it still differs from the stranger after.
 */
async function walk(kind: 'app' | 'oauth' | 'account' | 'mixed', methods: string[]) {
  // A narrowed key must answer exactly as the app's own report-only SDK key does.
  const yardstick = kind === 'account' ? RAW.strangerAccount : kind === 'mixed' ? RAW.sdk : RAW.unknown
  const opened: string[] = []
  const stillOpen: string[] = []
  for (const route of singleApp(methods)) {
    const [method, path] = route.split(' ') as [string, string]
    const url = `${path.replace(/:\w+/, APP)}?trace_id=t1`
    seed('removed')
    later()
    const stranger = await call(method, url, yardstick)
    seed('member')
    later()
    const before = await call(method, url, RAW[kind])
    seed('removed')
    later()
    const after = await call(method, url, RAW[kind])
    if (plain(before) !== plain(stranger)) opened.push(route)
    if (plain(after) !== plain(stranger)) stillOpen.push(`${route}: ${after.status} ${after.text.slice(0, 90)} | stranger ${stranger.status} ${stranger.text.slice(0, 60)}`)
  }
  return { opened, stillOpen }
}

describe('keys of someone removed from the team, against a stranger', () => {
  it('loads every route module', () => {
    expect(unloaded).toEqual([])
  })

  for (const kind of ['app', 'oauth', 'account', 'mixed'] as const) {
    it(`${kind} key: every single-app read answers as a stranger's`, async () => {
      const { opened, stillOpen } = await walk(kind, ['GET'])
      expect(stillOpen).toEqual([])
      // A key that opened nothing proves nothing.
      expect(opened.length).toBeGreaterThan(kind === 'oauth' ? 5 : 10)
    }, 300_000)

    it(`${kind} key: every single-app write answers as a stranger's`, async () => {
      const { opened, stillOpen } = await walk(kind, ['POST', 'PUT', 'PATCH', 'DELETE'])
      expect(stillOpen).toEqual([])
      expect(opened.length).toBeGreaterThan(kind === 'oauth' ? 0 : 5)
    }, 300_000)
  }

  it("the app's SDK key, now acting as the team's owner, still sends reports", async () => {
    const body = JSON.stringify({
      projectId: APP,
      reporterToken: 'reporter-token-0001',
      createdAt: '2026-12-08T00:00:00Z',
      category: 'bug',
      description: 'The checkout button does nothing when tapped twice',
      environment: {
        userAgent: 'Mozilla/5.0', platform: 'web', language: 'en', viewport: { width: 390, height: 844 },
        url: 'https://shop.example/checkout', referrer: '', timestamp: '2026-12-08T00:00:00Z', timezone: 'UTC',
      },
    })
    const send = async () => {
      const res = await app.request('/v1/reports', { method: 'POST', headers: { 'X-Mushi-Api-Key': RAW.sdk, 'content-type': 'application/json' }, body })
      return { status: res.status, text: await res.text() }
    }
    seed('member')
    later()
    const before = await send()
    seed('removed')
    later()
    const after = await send()
    const refused = (seed('removed'), later(), await app.request('/v1/reports', { method: 'POST', headers: { 'X-Mushi-Api-Key': RAW.unknown, 'content-type': 'application/json' }, body }))
    expect(after.status).toBe(before.status)
    // The key they made that also sent reports still does, narrowed to that alone.
    const mixed = await app.request('/v1/reports', { method: 'POST', headers: { 'X-Mushi-Api-Key': RAW.mixed, 'content-type': 'application/json' }, body })
    expect(mixed.status).toBe(after.status)
    expect(after.status, after.text.slice(0, 200)).toBeLessThan(300)
    expect(refused.status).toBe(401)
  }, 60_000)
})
