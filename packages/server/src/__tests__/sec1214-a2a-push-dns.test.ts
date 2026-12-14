/**
 * FILE: packages/server/src/__tests__/sec1214-a2a-push-dns.test.ts
 * PURPOSE: An A2A push goes out through publicFetch (a2a-push-notify), so a
 *          public-looking hostname that resolves to a private or metadata
 *          address is refused, a redirect is never followed, and the A2A
 *          media type is kept.
 *
 * Security pass 2026-12-14: the push URL was checked by hostname only, so a
 * name resolving to an internal address was posted to, and the answer's
 * first bytes were stored for the project to read.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_n: string, h: unknown) => h }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))

const TASK = '00000000-0000-4000-8000-000000000001'
const deliveries: Array<Record<string, unknown>> = []
let pushUrl = 'https://agent.example.com/push'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'eq']) chain[m] = () => chain
    chain.single = async () => ({
      data: {
        id: TASK,
        project_id: 'proj-1',
        report_id: null,
        status: 'completed',
        skill: null,
        fix_attempt_id: null,
        pr_url: null,
        error: null,
        created_at: '2026-12-14T00:00:00Z',
        started_at: null,
        finished_at: null,
        inventory_action_node_id: null,
        push_notification_config: { url: pushUrl, token: 'push-secret-token-value' },
      },
      error: null,
    })
    return {
      from: () => ({
        ...chain,
        insert: async (row: Record<string, unknown>) => {
          deliveries.push(row)
          return { error: null }
        },
      }),
      rpc: async () => ({ data: null, error: null }),
    }
  },
}))

let dnsAnswer: string[] = ['93.184.216.34']
const sent: Array<{ url: string; contentType: string | null }> = []
let reply: () => Response = () => new Response('accepted', { status: 200 })

vi.stubGlobal('Deno', {
  env: { get: () => undefined },
  serve: () => {},
  resolveDns: async (_host: string, type: string) => (type === 'A' ? dnsAnswer : []),
})
vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
  sent.push({ url: String(input), contentType: new Headers(init?.headers).get('content-type') })
  return reply()
})

const { handle } = await import('../../supabase/functions/a2a-push-notify/index.ts')

const push = () => handle(new Request('https://x/a2a-push-notify', { method: 'POST', body: JSON.stringify({ taskId: TASK }) }))

beforeEach(() => {
  deliveries.length = 0
  sent.length = 0
  dnsAnswer = ['93.184.216.34']
  pushUrl = 'https://agent.example.com/push'
  reply = () => new Response('accepted', { status: 200 })
})

describe('a2a-push-notify delivery', () => {
  it('refuses a public hostname that resolves to a metadata address, and stores no answer', async () => {
    dnsAnswer = ['169.254.169.254']
    const res = await push()
    expect(sent).toEqual([])
    expect(await res.json()).toMatchObject({ ok: false })
    expect(deliveries[0]).toMatchObject({ status: 'error', http_status: null })
  })

  it('does not follow a redirect', async () => {
    reply = () => new Response(null, { status: 307, headers: { location: 'https://10.0.0.1/' } })
    await push()
    expect(sent.map((s) => s.url)).toEqual(['https://agent.example.com/push'])
    expect(deliveries[0]).toMatchObject({ status: 'error' })
  })

  it('delivers to a public address with the A2A media type', async () => {
    const res = await push()
    expect(await res.json()).toMatchObject({ ok: true, httpStatus: 200 })
    expect(sent).toEqual([{ url: 'https://agent.example.com/push', contentType: 'application/a2a+json' }])
  })
})
