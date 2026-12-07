/**
 * FILE: removed-member-next-request.test.ts
 * PURPOSE: Removing a member takes effect on their next console request (lead 2026-12-07). Every
 *          GET route that names an app, Home included, is called through the real middleware and
 *          the real access check: allowed, then removed, then refused, on one warm worker. Until
 *          then `projectAccessCache` let a removed member read an app for up to 30 s.
 *
 * The routes are found, not listed: a new single-app route is covered the day it is added.
 */
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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

// Webhook receivers only; its jsr: import does not resolve under vitest.
vi.mock('../../supabase/functions/_shared/webhook-middleware.ts', () => new Proxy({ __esModule: true } as Record<string, unknown>, {
  has: () => true,
  get: (t, k) => (k === 'then' ? undefined : k in t ? t[k as string] : () => async (_c: unknown, next?: () => Promise<void>) => next?.()),
}))

const ROUTES = resolve(__dirname, '../../supabase/functions/api/routes')
const ORG = '0000000a-0000-4000-8000-000000000000'
const APP = '1000000a-0000-4000-8000-000000000000'
const APP2 = '2000000a-0000-4000-8000-000000000000'
const USER = 'aaaaaaaa-0000-4000-8000-00000000000a'

let app: Hono
let db: FakeDb
let member = true
const STRANGER = 'bbbbbbbb-0000-4000-8000-00000000000b'
let caller = USER
const unloaded: string[] = []

beforeAll(async () => {
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  app = new Hono()
  app.onError((err, c) => c.json({ ok: false, error: { code: 'THREW', message: String(err) } }, 500))
  for (const file of readdirSync(ROUTES).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
    try {
      const mod = (await import(resolve(ROUTES, file))) as Record<string, unknown>
      // Two required arguments: a part its parent module registers with its own deps.
      for (const [name, register] of Object.entries(mod)) if (/^register.*Routes$/.test(name) && (register as { length: number }).length < 2) (register as (a: Hono) => void)(app)
    } catch (err) {
      unloaded.push(`${file}: ${String(err).slice(0, 120)}`)
    }
  }
}, 120_000)

beforeEach(() => {
  member = true
  caller = USER
  db = makeFakeDb(
    {
      organizations: [{ id: ORG, name: 'Acme', slug: 'acme' }],
      organization_members: [{ organization_id: ORG, user_id: USER, role: 'owner' }],
      projects: [APP, APP2].map((id) => ({ id, name: 'Secret app', slug: 'secret', organization_id: ORG, owner_id: 'someone-else', created_at: '2026-12-01T00:00:00Z' })),
      project_members: [],
      project_settings: [APP, APP2].map((project_id) => ({ project_id })),
    },
    {
      rpc: (fn, args) => {
        if (fn === 'project_access_role') return member ? 'owner' : null
        if (fn === 'project_access_roles') return (args.p_project_ids as string[]).map((project_id) => ({ project_id, role: member ? 'owner' : null }))
        if (fn === 'mushi_accessible_project_ids') return member ? [APP, APP2] : []
        return null
      },
    },
  )
  ;(db as unknown as { auth: unknown }).auth = { getClaims: async () => ({ data: { claims: { role: 'authenticated', sub: caller, email: 'x@example.test', aal: 'aal2' } }, error: null }) }
  state.db = db
})

function remove() {
  member = false
  db.tables.organization_members = []
}
const HEADERS = { Authorization: 'Bearer session', 'X-Mushi-Org-Id': ORG, 'X-Mushi-Project-Id': APP }
/** "All apps" in the switcher: no app header. */
const ALL_APPS = { Authorization: 'Bearer session' }
const get = async (path: string, headers: Record<string, string> = HEADERS) => {
  const res = await app.request(path, { headers })
  if (!res?.headers) return { status: 0, text: "context" }
  return { status: res.status, text: res.headers.get('content-type')?.includes('event-stream') ? '' : await res.text() }
}
type Answer = Awaited<ReturnType<typeof get>>
const plain = (a: Answer) => `${a.status} ${a.text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T').replace(/"(requestId|request_id)":"[^"]*"/g, '')}`
const same = (a: Answer, b: Answer) => plain(a) === plain(b)
/** GET routes whose only parameter is the app. */
const singleApp = () =>
  [...new Set(app.routes.filter((r) => r.method === 'GET' && /^\/v1\/admin\/projects\/:\w+(\/[\w-]+)+$/.test(r.path)).map((r) => r.path))].sort()

/** GET routes with no parameter: they take the app from the switcher, or list every app. */
const switcherPages = () => [...new Set(app.routes.filter((r) => r.method === 'GET' && /^\/v1\/admin\/[\w/-]+$/.test(r.path)).map((r) => r.path))].sort()

describe('a member removed from the team', () => {
  it('is refused by every single-app page on the next request, Home included', async () => {
    expect(unloaded).toEqual([])
    const paths = singleApp()
    expect(paths.length).toBeGreaterThan(40)
    expect(paths).toContain('/v1/admin/projects/:id/home')
    const stillOpen: string[] = []
    const neverOpen: string[] = []
    for (const path of paths) {
      const url = `${path.replace(/:\w+/, APP)}?trace_id=t1`
      // The yardstick: what a person who was never in the team gets (some routes refuse, some answer empty).
      member = false
      db.tables.organization_members = []
      caller = STRANGER
      const stranger = await get(url)
      caller = USER
      member = true
      db.tables.organization_members = [{ organization_id: ORG, user_id: USER, role: 'owner' }]
      const before = await get(url)
      remove()
      const after = await get(url)
      if (same(before, stranger)) neverOpen.push(`${path} ${plain(before).slice(0, 130)}`)
      if (!same(after, stranger)) stillOpen.push(`${path}: ${after.status} ${after.text.slice(0, 80)} | stranger ${stranger.status} ${stranger.text.slice(0, 80)}`)
    }
    expect(stillOpen).toEqual([])
    // A route that was never open proves nothing: give it what it needs to open.
    expect(neverOpen).toEqual([])
  }, 120_000)

  it('gets nothing of the app from any other console page that takes the app from the switcher', async () => {
    const paths = switcherPages()
    expect(paths.length).toBeGreaterThan(150)
    const leaks: string[] = []
    for (const path of paths) {
      member = true
      db.tables.organization_members = [{ organization_id: ORG, user_id: USER, role: 'owner' }]
      const url = `${path}?project_id=${APP}&projectId=${APP}`
      await get(url)
      remove()
      if ((await get(url)).text.includes('Secret app')) leaks.push(path)
    }
    expect(leaks).toEqual([])
  }, 120_000)

  it('costs at most one access lookup per request, for a list of apps too', async () => {
    const many: string[] = []
    let checked = 0
    let forSeveral = 0
    const pages: Array<[string, Record<string, string>]> = [...singleApp().map((p) => p.replace(/:\w+/, APP)), ...switcherPages()].map((p) => [p, HEADERS])
    for (const [path, headers] of [...pages, ...switcherPages().map((p): [string, Record<string, string>] => [p, ALL_APPS])]) {
      db.rpcCalls.length = 0
      await get(path, headers)
      const lookups = db.rpcCalls.filter((c) => c.fn.startsWith('project_access_role')).map((c) => JSON.stringify(c.args))
      if (lookups.length) checked++
      if (lookups.length > 1) many.push(`${path}: ${lookups.join(', ')}`)
      if (lookups[0]?.includes(APP) && lookups[0].includes(APP2)) forSeveral++
    }
    expect(checked).toBeGreaterThan(70)
    expect(forSeveral).toBeGreaterThan(0)
    expect(many).toEqual([])
  }, 120_000)
})
