/**
 * BL-164: a failed plugin delivery is tried 5 times, 30 s, 2 min, 10 min and 1 h apart. The alert to the
 * operator said "over about 7 hours", from a fifth wait of 6 h that never came.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeDb } from './__stubs__/fake-supabase.ts'

const h = vi.hoisted(() => {
  const state = { db: null as unknown, served: [] as Array<(req: Request) => Promise<Response>>, notices: [] as Array<{ body: string }> }
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined }, serve: (fn: (req: Request) => Promise<Response>) => { state.served.push(fn) } }
  return state
})
vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => h.db }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => h.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), ensureSentry: vi.fn(), withSentry: (_n: string, fn: unknown) => fn }))
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({ startCronRun: async () => ({ finish: async () => {}, fail: async () => {} }) }))
vi.mock('../../supabase/functions/_shared/operator-notify.ts', () => ({ notifyOperator: async (n: { body: string }) => { h.notices.push(n) } }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ postSignedWebhook: async () => ({ status: 'error', httpStatus: 500, durationMs: 5, excerpt: 'down' }) }))

await import('../../supabase/functions/plugin-dispatch-retry/index.ts')
const retry = h.served.pop()!

/** One due row that failed `attempt` times, and what the run makes of it. */
async function after(attempt: number) {
  const row = { id: 1, delivery_id: 'd-1', project_id: 'p-1', plugin_slug: 'zapier', event: 'report.created', attempt, payload: '{}', payload_digest: 'x', status: 'pending', next_retry_at: null as string | null }
  const db = new FakeDb(
    { plugin_dispatch_log: [row], project_plugins: [{ project_id: 'p-1', plugin_slug: 'zapier', plugin_name: 'zapier', webhook_url: 'https://hooks.example.com/x', webhook_secret_vault_ref: 'vault://s' }] },
    { rpc: (fn: string) => (fn === 'vault_lookup' ? 'secret' : fn === 'claim_plugin_dispatch_retries' ? [row] : undefined) } as never,
  )
  h.db = db
  const start = Date.now()
  expect((await retry(new Request('https://x.test', { method: 'POST' }))).status).toBe(200)
  const now = db.table('plugin_dispatch_log')[0]!
  return { status: now.status, attempt: now.attempt, waitMs: now.next_retry_at ? Date.parse(String(now.next_retry_at)) - start : null }
}

beforeEach(() => { h.notices.length = 0; vi.spyOn(Math, 'random').mockReturnValue(0.5) })

describe('plugin-dispatch-retry', () => {
  it('waits 2 min, 10 min and 1 h between its tries, and gives up at the fifth', async () => {
    let total = 30_000
    for (const [attempt, wait] of [[1, 120_000], [2, 600_000], [3, 3_600_000]] as const) {
      const r = await after(attempt)
      expect(r).toMatchObject({ status: 'pending', attempt: attempt + 1 })
      expect(Math.abs(r.waitMs! - wait)).toBeLessThan(5_000)
      total += wait
    }
    expect(h.notices).toEqual([])
    expect(await after(4)).toEqual({ status: 'error', attempt: 5, waitMs: null })
    // The words of the alert match the waits: 72.5 minutes.
    expect(total / 60_000).toBe(72.5)
    expect(h.notices[0]!.body).toContain('tried 5 times over a little more than an hour')
  })
})
