/**
 * The daily store pass of recipe-collector: every app with a store connection is read each day.
 * Before it, stores were read inside the project loop, whose time budget does not reach every app
 * each day, so an app stayed "In review" for days after its release.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const calls = vi.hoisted(() => ({ order: [] as string[], fail: '', signals: [] as unknown[], clock: 0 }))
let db: ReturnType<typeof makeFakeDb>
let handler: (req: Request) => Promise<Response>

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_n: string, h: unknown) => h, reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/design-plane.ts', () => ({ refreshRecipeSnapshot: async () => ({ ok: false, state: 'x', reason: 'x' }), designScanDue: vi.fn(), runDesignDeviance: vi.fn() }))
vi.mock('../../supabase/functions/_shared/recipe-phase2.ts', () => ({ collectOrgPortfolio: vi.fn(), collectProjectPhase2: async (_db: unknown, id: string) => { calls.order.push(`project:${id}`); return { gates: [] } } }))
vi.mock('../../supabase/functions/_shared/llm-cost-reconcile.ts', () => ({ GAP_ALERT_PCT: 5, reconcileLlmCosts: async () => [], repriceTransientInvocations: async () => null }))
vi.mock('../../supabase/functions/_shared/ops-events.ts', () => ({ emitOpsEvent: vi.fn() }))
vi.mock('../../supabase/functions/_shared/connectors/runtime.ts', () => ({
  liveRuntimeDeps: { fetch: async (_u: string, init?: RequestInit) => { calls.signals.push(init?.signal); return new Response() }, now: () => new Date() },
  loadConnectorEntries: async (_db: unknown, id: string, deps: { fetch: (u: string) => Promise<Response> }, _m: unknown, kinds?: string[]) => (kinds ?? ['github']).map((kind) => ({ connector: { kind }, id, deps })),
  runConnector: async (_db: unknown, e: { connector: { kind: string }; id: string; deps: { fetch: (u: string) => Promise<Response> } }) => {
    await e.deps.fetch('https://store.test')
    if (calls.clock) vi.setSystemTime(Date.now() + calls.clock)
    if (e.id === calls.fail) throw new Error('boom')
    calls.order.push(`${e.connector.kind}:${e.id}`)
    return { status: 'connected' }
  },
}))

beforeEach(async () => {
  calls.order = []
  calls.fail = ''
  calls.signals = []
  calls.clock = 0
  db = makeFakeDb({
    project_repos: [{ project_id: 'a', is_primary: true }],
    connector_bindings: [
      { project_id: 'a', connector_instances: { kind: 'app_store_connect' } },
      { project_id: 'b', connector_instances: { kind: 'play_console' } },
      { project_id: 'c', connector_instances: { kind: 'play_console' } },
      { project_id: 'pay', connector_instances: { kind: 'stripe' } },
    ],
    connector_instances: [],
    connector_snapshots: [
      { project_id: 'a', kind: 'app_store_connect', is_current: true, observed_at: '2026-10-19T03:35:00Z' },
      { project_id: 'c', kind: 'play_console', is_current: true, observed_at: '2026-10-15T03:35:00Z' },
    ],
  } as never)
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined }, serve: (h: typeof handler) => { handler = h } }
  vi.resetModules()
  await import('../../supabase/functions/recipe-collector/index.ts')
})

const run = (body: unknown = {}) => handler(new Request('https://x.test', { method: 'POST', body: JSON.stringify(body) }))

describe('recipe-collector store pass', () => {
  it('reads both stores of every connected app before the project loop, oldest reading first', async () => {
    const res = await run()
    expect(res.status).toBe(200)
    const firstProject = calls.order.findIndex((x) => x.startsWith('project:'))
    const stores = calls.order.slice(0, firstProject)
    expect(new Set(stores.map((x) => x.split(':')[1]))).toEqual(new Set(['a', 'b', 'c']))
    expect(stores.every((x) => /^(app_store_connect|play_console):/.test(x))).toBe(true)
    expect((await res.json()).data.stores).toEqual({ apps: 3, read: 3 })
  })

  it('goes on with the next app when one fails, and skips the pass for a single-app run', async () => {
    calls.fail = 'b'
    expect((await (await run()).json()).data.stores).toEqual({ apps: 3, read: 2 })
    calls.order = []
    await run({ projectId: '1000000a-0000-4000-8000-000000000000' })
    expect(calls.order.filter((x) => !x.startsWith('project:'))).toEqual([])
  })

  it('starts with the oldest reading and stops at its time budget', async () => {
    const { readStores } = await import('../../supabase/functions/_shared/store-snapshots.ts')
    expect(await readStores(db as never, { workers: 1 })).toEqual({ apps: 3, read: 3 })
    expect([...new Set(calls.order.map((x) => x.split(':')[1]))]).toEqual(['b', 'c', 'a'])
    expect(await readStores(db as never, { budgetMs: -1 })).toEqual({ apps: 3, read: 0 })
  })

  // The platform answers 504 after 150 s without a response, and a store call has no limit of its own.
  it('gives every store call a time limit, and counts the pass in the time of the project loop', async () => {
    await run()
    expect(calls.signals.length).toBeGreaterThan(0)
    expect(calls.signals.every((s) => s instanceof AbortSignal)).toBe(true)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      calls.order = []
      calls.clock = 61_000
      await run()
      expect(calls.order.some((x) => x.startsWith('project:'))).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
