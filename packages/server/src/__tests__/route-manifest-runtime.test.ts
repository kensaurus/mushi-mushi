/**
 * FILE: packages/server/src/__tests__/route-manifest-runtime.test.ts
 * PURPOSE: Deny by default, proven on the real apps (OWASP A01). Loads each api function's
 *          index.ts (api, api-ext, api-loop, api-more, api-repo, api-work) as it is deployed, reads every
 *          route and middleware Hono registered (`app.routes`), and fails when one is missing
 *          from the generated route manifest (scripts/gen-route-manifest.mjs) or from the key
 *          list the function's route guard checks (_shared/route-guard.ts). The text scan that
 *          builds the manifest has blind spots; this test is the check that does not. A route
 *          the guard does not know would answer 404 in production, so this test also keeps the
 *          guard from refusing a real route.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { routeGuard, routeKeyOf, unpackRouteKeys } from '../../supabase/functions/_shared/route-guard.ts'

const FUNCTIONS = ['api', 'api-ext', 'api-loop', 'api-more', 'api-repo', 'api-work'] as const
type Fn = (typeof FUNCTIONS)[number]
/** The functions that carry the route guard (scripts/lib/route-manifest.mjs GUARDED_FUNCTIONS). */
const GUARDED: readonly Fn[] = ['api', 'api-ext', 'api-loop', 'api-more', 'api-repo', 'api-work']

/**
 * Every Hono app made while an index.ts loads. `basePath()` clones an app but shares its routes and
 * router, so the instance an index makes with `new Hono()` holds every route it registers.
 */
const created = vi.hoisted(() => [] as Array<{ routes: Array<{ method: string; path: string }> }>)
vi.mock('hono', async (importOriginal) => {
  const actual = await importOriginal<typeof import('hono')>()
  class RecordedHono extends actual.Hono {
    constructor(...args: ConstructorParameters<typeof actual.Hono>) {
      super(...args)
      created.push(this as never)
    }
  }
  return { ...actual, Hono: RecordedHono }
})

vi.mock('../../supabase/functions/_shared/sentry.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, ensureSentry: () => {}, reportError: vi.fn(), reportMessage: vi.fn() }
})

const ROOT = resolve(__dirname, '../../../..')
const registered = new Map<Fn, Set<string>>()
const guardKeys = new Map<Fn, Set<string>>()
const apps = new Map<Fn, Hono>()
const loadFailures: string[] = []

interface ManifestEntry { method: string; path: string; functions: Fn[]; kind: string }
const manifest = JSON.parse(readFileSync(resolve(ROOT, 'docs/api-route-manifest.generated.json'), 'utf8')) as { routes: ManifestEntry[] }
const declaredFor = (fn: Fn) => new Set(manifest.routes.filter((r) => r.functions.includes(fn)).map((r) => `${r.method} ${r.path}`))

beforeAll(async () => {
  const env: Record<string, string> = {}
  ;(globalThis as { Deno?: unknown }).Deno = {
    env: { get: (k: string) => env[k], toObject: () => ({ ...env }), has: (k: string) => k in env },
    serve: () => ({ finished: Promise.resolve(), shutdown: async () => {} }),
  }
  ;(globalThis as { EdgeRuntime?: unknown }).EdgeRuntime = { waitUntil: () => {} }
  for (const fn of FUNCTIONS) {
    const from = created.length
    try {
      await import(resolve(__dirname, `../../supabase/functions/${fn}/index.ts`))
      if (GUARDED.includes(fn)) {
        const keys = (await import(resolve(__dirname, `../../supabase/functions/${fn}/route-keys.generated.ts`))) as { ROUTE_KEYS: string }
        guardKeys.set(fn, unpackRouteKeys(keys.ROUTE_KEYS))
      }
      // The function's app: the one made while its index loaded whose routes carry its base path.
      const app = created
        .slice(from)
        .filter((a) => a.routes.some((r) => r.path.startsWith(`/${fn}/`)))
        .sort((a, b) => b.routes.length - a.routes.length)[0] as unknown as Hono | undefined
      if (!app) throw new Error(`no Hono app with base path /${fn} was made`)
      apps.set(fn, app)
      registered.set(fn, new Set(app.routes.map((r) => routeKeyOf(`/${fn}`, r.method, r.path))))
    } catch (err) {
      loadFailures.push(`${fn}: ${String(err).slice(0, 200)}`)
    }
  }
}, 300_000)

describe('route manifest covers every registered route (runtime)', () => {
  it('every api function loads', () => {
    expect(loadFailures).toEqual([])
    for (const fn of FUNCTIONS) expect(registered.get(fn)?.size ?? 0, fn).toBeGreaterThan(20)
  })

  it('no registered route or middleware is missing from the manifest', () => {
    const missing: string[] = []
    for (const fn of FUNCTIONS) {
      const declared = declaredFor(fn)
      for (const key of registered.get(fn) ?? []) if (!declared.has(key)) missing.push(`${fn}: ${key}`)
    }
    const total = FUNCTIONS.reduce((n, fn) => n + (registered.get(fn)?.size ?? 0), 0)
    console.info(`[route-manifest-runtime] ${total} registered (method, path) pairs; ${missing.length} not in the manifest`)
    expect(missing).toEqual([])
  })

  it("the route guard knows every route its function serves (it never refuses a real route)", () => {
    const refused: string[] = []
    for (const fn of GUARDED) {
      const keys = guardKeys.get(fn) ?? new Set()
      for (const key of registered.get(fn) ?? []) {
        if (key.startsWith('ALL ')) continue
        if (!keys.has(key)) refused.push(`${fn}: ${key}`)
      }
    }
    expect(refused).toEqual([])
  })

  it('the manifest names no route a function does not register (no stale entries)', () => {
    const stale: string[] = []
    for (const fn of FUNCTIONS) {
      const live = registered.get(fn) ?? new Set()
      for (const key of declaredFor(fn)) if (!live.has(key)) stale.push(`${fn}: ${key}`)
    }
    expect(stale).toEqual([])
  })

  it('each guarded function wires the guard first, and the list matches GUARDED_FUNCTIONS', async () => {
    const { GUARDED_FUNCTIONS } = (await import(resolve(ROOT, 'scripts/lib/route-manifest.mjs'))) as { GUARDED_FUNCTIONS: string[] }
    expect([...GUARDED_FUNCTIONS].sort()).toEqual([...GUARDED].sort())
    for (const fn of FUNCTIONS) {
      const index = readFileSync(resolve(__dirname, `../../supabase/functions/${fn}/index.ts`), 'utf8')
      expect(index.includes(`routeGuard('/${fn}', ROUTE_KEYS)`), fn).toBe(GUARDED.includes(fn))
    }
  })

  it('a declared route still reaches its handler through the deployed api app', async () => {
    const res = await apps.get('api')!.request('http://local/api/health')
    expect(res.status).toBe(200)
  })
})

describe('route guard (deny by default)', () => {
  /** A small app shaped like an api function: guard first, then routes. */
  function guarded(declared: string[]) {
    const app = new Hono().basePath('/api')
    // The packed form route-keys.generated.ts holds (front-coded, each path sharing nothing here).
    const packed = declared.flatMap((k) => [`!${k.split(' ')[0]}`, `A${k.split(' ')[1]}`]).join('\n')
    app.use('*', routeGuard('/api', packed))
    app.get('/v1/declared/:id', (c) => c.json({ ok: true, id: c.req.param('id') }))
    app.post('/v1/undeclared', (c) => c.json({ ok: true, leaked: 'tenant data' }))
    return app
  }

  it('serves a declared route', async () => {
    const res = await guarded(['GET /v1/declared/:id']).request('/api/v1/declared/7')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, id: '7' })
  })

  it('refuses a registered route that is not declared, before its handler runs', async () => {
    const res = await guarded(['GET /v1/declared/:id']).request('/api/v1/undeclared', { method: 'POST' })
    expect(res.status).toBe(404)
    expect(await res.text()).not.toContain('tenant data')
  })

  it('a HEAD request is checked as the GET route Hono runs for it', async () => {
    expect((await guarded(['GET /v1/declared/:id']).request('/api/v1/declared/7', { method: 'HEAD' })).status).toBe(200)
    expect((await guarded([]).request('/api/v1/declared/7', { method: 'HEAD' })).status).toBe(404)
  })

  it('an unknown path stays a plain 404 (nothing matched, nothing to refuse)', async () => {
    expect((await guarded(['GET /v1/declared/:id']).request('/api/v1/nowhere')).status).toBe(404)
  })

  // The guard must fail on the bug it is for: the same app with the guard's list emptied (the
  // code as it was before the manifest) serves the undeclared route.
  it('control: without the guard the undeclared route answers with its data', async () => {
    const app = new Hono().basePath('/api')
    app.post('/v1/undeclared', (c) => c.json({ ok: true, leaked: 'tenant data' }))
    const res = await app.request('/api/v1/undeclared', { method: 'POST' })
    expect(res.status).toBe(200)
  })

  it('unpacks exactly the keys the generator packs', async () => {
    const { packKeys } = (await import(resolve(ROOT, 'scripts/lib/route-manifest.mjs'))) as { packKeys: (k: string[]) => string }
    const keys = ['GET /v1/a', 'POST /v1/admin/projects/:id/x', 'DELETE /v1/b/:id', 'GET /v1/a/:id{[^:]+}:cancel']
    expect([...unpackRouteKeys(packKeys(keys))].sort()).toEqual([...keys].sort())
  })
})
