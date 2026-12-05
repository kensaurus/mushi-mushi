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
 * Set E2E_ALLOW_WRITES=1 to turn the guard off, for a seeded local stack only.
 * Direct `request` calls are not covered; the specs that make writing calls
 * skip unless E2E_ALLOW_WRITES=1.
 */
import { test as base, expect } from '@playwright/test'

export { expect }

export const ALLOW_WRITES = process.env.E2E_ALLOW_WRITES === '1'

const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const BACKEND = /^https:\/\/[^/]+\.supabase\.co\/(functions|rest|storage)\/v1\//
const MUST_STUB = /\/functions\/v1\/[^/]+\/v1\/admin\/|\/rest\/v1\//

export const test = base.extend<{ liveWriteGuard: void }>({
  liveWriteGuard: [
    async ({ context }, use) => {
      if (ALLOW_WRITES) {
        await use()
        return
      }
      const blocked: string[] = []
      await context.route(BACKEND, async (route) => {
        const req = route.request()
        if (!WRITE.has(req.method())) return route.fallback()
        const path = new URL(req.url()).pathname
        if (MUST_STUB.test(path)) blocked.push(`${req.method()} ${path}`)
        await route.abort('blockedbyclient')
      })
      await use()
      expect(blocked, 'writes to the live backend were blocked; stub them with page.route').toEqual([])
    },
    { auto: true },
  ],
})
