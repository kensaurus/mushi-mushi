/**
 * The suite's `test`: Playwright's, plus a guard that keeps runs against the
 * live console read-only.
 *
 * Every POST/PUT/PATCH/DELETE from the browser to the Supabase backend
 * (`/functions/v1/…`, `/rest/v1/…`, `/storage/v1/…`) is aborted unless a spec
 * stubbed it with `page.route` first (page routes run before this context
 * route). Sign-in (`/auth/v1/…`) is not touched. An aborted write to the
 * console API (`/v1/admin/…`) or to a table (`/rest/v1/…`) fails the test:
 * either the spec forgot a stub, or a confirm dialog stopped asking and a
 * click went straight through. Other writes (the console's own bug widget
 * reporting a session) are dropped quietly.
 *
 * Set E2E_ALLOW_WRITES=1 to turn the guard off, for a seeded local stack only:
 * it is refused (the run stops) when any backend URL is not localhost. Direct
 * `request` calls are not covered; the specs that make writing calls skip
 * unless E2E_ALLOW_WRITES=1, or write as the e2e writer (writer.ts) to its one
 * project.
 *
 * Against the live backend the same route also applies live-guard.ts: each
 * browser request to Supabase spends from the run's request budget (paced),
 * edge function calls run in the database's region, and a real 5xx stops the
 * run. Before each test the backend is probed; once the run is aborted, every
 * later test fails before it opens a page.
 */
import { test as base, expect, type BrowserContext } from '@playwright/test'
import { FUNCTION_REGION, abortReason, isLive, noteBackendStatus, probeBackend, takeToken } from './live-guard'

export { expect }

const LOCAL_HOST = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/

function localStackOnly(): boolean {
  if (process.env.E2E_ALLOW_WRITES !== '1') return false
  // Some specs fall back to the live project URL when this is unset.
  if (!process.env.VITE_SUPABASE_URL) {
    throw new Error('E2E_ALLOW_WRITES=1 needs VITE_SUPABASE_URL set to the local stack')
  }
  const urls = ['SUPABASE_URL', 'VITE_SUPABASE_URL', 'MUSHI_API_URL', 'MUSHI_API_ENDPOINT', 'MUSHI_ADMIN_URL']
    .map((name) => [name, process.env[name]] as const)
    .filter(([, value]) => !!value)
  const remote = urls.filter(([, value]) => !LOCAL_HOST.test(value!)).map(([name]) => name)
  if (remote.length > 0) {
    throw new Error(`E2E_ALLOW_WRITES=1 is for a local stack only; not local: ${remote.join(', ')}`)
  }
  return true
}

export const ALLOW_WRITES = localStackOnly()

const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const BACKEND = /^https:\/\/[^/]+\.supabase\.co\/(functions|rest|storage|auth)\/v1\//
const WRITE_GUARDED = /^\/(functions|rest|storage)\/v1\//
const MUST_STUB = /\/functions\/v1\/[^/]+\/v1\/admin\/|\/rest\/v1\//

/**
 * Guard a browser context: block unstubbed writes (unless ALLOW_WRITES) and, on a live backend,
 * pace, pin and watch every request. Returns the blocked writes, for the caller to assert on.
 */
export async function armContext(context: BrowserContext): Promise<string[]> {
  const blocked: string[] = []
  const continued = new WeakSet<object>()
  await context.route(BACKEND, async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (!ALLOW_WRITES && WRITE.has(req.method()) && WRITE_GUARDED.test(path)) {
      if (MUST_STUB.test(path)) blocked.push(`${req.method()} ${path}`)
      return route.abort('blockedbyclient')
    }
    if (!isLive()) return route.fallback()
    try {
      await takeToken()
    } catch {
      return route.abort('blockedbyclient')
    }
    continued.add(req)
    const headers = path.startsWith('/functions/v1/') ? { ...req.headers(), 'x-region': FUNCTION_REGION } : undefined
    return route.fallback(headers ? { headers } : undefined)
  })
  if (isLive()) {
    context.on('response', (res) => {
      if (continued.has(res.request())) noteBackendStatus(res.status(), new URL(res.url()).pathname)
    })
  }
  return blocked
}

export const test = base.extend<{ liveWriteGuard: void }>({
  liveWriteGuard: [
    async ({ context, request }, use) => {
      if (isLive()) {
        const stopped = abortReason()
        if (stopped) throw new Error(`live guard: run aborted earlier: ${stopped}`)
        await probeBackend(request)
        const now = abortReason()
        if (now) throw new Error(`live guard: run aborted: ${now}`)
      }
      const blocked = await armContext(context)
      await use()
      expect(blocked, 'writes to the live backend were blocked; stub them with page.route').toEqual([])
    },
    { auto: true },
  ],
})
