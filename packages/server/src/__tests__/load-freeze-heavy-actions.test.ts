/**
 * G-1 (2026-12-06): while the operator's platform load freeze is on, heavy manual actions answer
 * 423 LOAD_FROZEN and start nothing. Here: the gate itself and "Retry indexing now"
 * (POST /v1/admin/projects/:id/codebase/sweep). The scan, the security check and the queue
 * re-runs are covered in ai-scan-record, security-check and queue-stats-truth.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => currentDb }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: vi.fn(),
  callerProjectIds: vi.fn(),
  resolveOwnedProject: vi.fn(),
  callerCanAccessProject: async () => ({ allowed: true, role: 'owner' }),
}))

let currentDb: unknown = null
let frozen: boolean | 'error' = false
const fetched: string[] = []

/** automation_switches answers the freeze; project_repos an enabled index that last ran long ago. */
function fakeDb() {
  return {
    from(table: string) {
      const chain: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'is', 'order', 'limit', 'update', 'insert']) chain[m] = () => chain
      chain.maybeSingle = async () => {
        if (table === 'automation_switches') return frozen === 'error' ? { data: null, error: { message: 'down' } } : { data: { load_frozen: frozen }, error: null }
        if (table === 'project_repos') return { data: { indexing_enabled: true, last_index_attempt_at: '2026-01-01T00:00:00Z' }, error: null }
        return { data: null, error: null }
      }
      chain.single = chain.maybeSingle
      chain.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok)
      return chain
    },
  }
}

type Routes = typeof import('../../supabase/functions/api/routes/project-codebase.ts')
let routes: Routes
let gate: typeof import('../../supabase/functions/_shared/load-freeze-gate.ts')
let resetFreezeCache: () => void

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://example.test' : k === 'SUPABASE_SERVICE_ROLE_KEY' ? 'service' : undefined) } }
  routes = await import('../../supabase/functions/api/routes/project-codebase.ts')
  gate = await import('../../supabase/functions/_shared/load-freeze-gate.ts')
  resetFreezeCache = (await import('../../supabase/functions/_shared/health-signals.ts')).resetHealthSignalsCache
})

beforeEach(() => {
  frozen = false
  currentDb = fakeDb()
  fetched.length = 0
  resetFreezeCache()
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { fetched.push(String(url)); return new Response('{}', { status: 202 }) }))
})

type Handler = (c: Ctx, next?: () => Promise<void>) => Promise<unknown> | unknown
interface Ctx {
  req: { param: (k: string) => string | undefined; json: () => Promise<unknown>; header: () => undefined; query: () => undefined }
  get: (k: string) => unknown
  json: (body: Record<string, unknown>, status?: number) => { body: Record<string, unknown>; status: number }
}

const ctx = (): Ctx => ({
  req: { param: (k) => (k === 'id' ? 'p1' : undefined), json: async () => ({}), header: () => undefined, query: () => undefined },
  get: (k) => (k === 'userId' ? 'user-a' : undefined),
  json: (body, status = 200) => ({ body, status }),
})

async function sweep() {
  let found: Handler[] | null = null
  const app = {
    post: (p: string, ...h: Handler[]) => { if (p === '/v1/admin/projects/:id/codebase/sweep') found = h },
    get: () => {}, put: () => {}, patch: () => {}, delete: () => {},
  }
  routes.registerProjectCodebaseRoutes(app as never)
  if (!found) throw new Error('sweep route not registered')
  const handlers = found as Handler[]
  const c = ctx()
  let result: unknown
  const run = async (i: number): Promise<void> => {
    if (i === handlers.length - 1) { result = await handlers[i](c); return }
    await handlers[i](c, () => run(i + 1))
  }
  await run(0)
  return result as { body: { ok: boolean; error?: { code: string; message: string } }; status: number }
}

describe('the load-freeze gate', () => {
  it('refuses with 423 only when the freeze reads on; off or unknown lets the action through', async () => {
    const c = ctx() as never
    const on = (await gate.loadFreezeRefusal(c, async () => true)) as unknown as { body: { error: { code: string; message: string } }; status: number }
    expect(on.status).toBe(423)
    expect(on.body.error.code).toBe('LOAD_FROZEN')
    expect(on.body.error.message.startsWith(gate.LOAD_FROZEN_MESSAGE)).toBe(true)
    expect(await gate.loadFreezeRefusal(c, async () => false)).toBeNull()
    expect(await gate.loadFreezeRefusal(c, async () => null)).toBeNull()
    expect(await gate.loadFreezeRefusal(c, async () => { throw new Error('down') })).toBeNull()
  })
})

describe('POST /v1/admin/projects/:id/codebase/sweep (Retry indexing now)', () => {
  it('is refused under the load freeze and starts no sweep', async () => {
    frozen = true
    const res = await sweep()
    expect(res.status).toBe(423)
    expect(res.body.error?.code).toBe('LOAD_FROZEN')
    expect(fetched).toEqual([])
  })

  it('starts the sweep when the freeze is off, and when the switch cannot be read', async () => {
    const res = await sweep()
    expect(res.status).toBe(202)
    expect(fetched.some((u) => u.includes('/functions/v1/'))).toBe(true)
    resetFreezeCache()
    fetched.length = 0
    frozen = 'error'
    expect((await sweep()).status).toBe(202)
  })
})
