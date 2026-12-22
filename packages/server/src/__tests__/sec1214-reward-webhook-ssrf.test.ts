/**
 * FILE: packages/server/src/__tests__/sec1214-reward-webhook-ssrf.test.ts
 * PURPOSE: Reward webhooks reach only public https hosts. The URL is checked
 *          when it is saved (api/routes/rewards.ts webhookCreateSchema) and
 *          again on every delivery (_shared/reward-webhooks.ts through
 *          publicFetch, which never follows a redirect for a POST).
 *
 * Security pass 2026-12-14: delivery used a plain fetch that followed
 * redirects, and the save checked only the https prefix, so an org admin's
 * webhook could reach private, loopback or cloud metadata addresses.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))

vi.stubGlobal('Deno', { env: { get: () => undefined, toObject: () => ({}) } })

const { webhookCreateSchema } = await import('../../supabase/functions/api/routes/rewards.ts')
const { dispatchRewardWebhook } = await import('../../supabase/functions/_shared/reward-webhooks.ts')

function fakeDb(url: string) {
  const updates: unknown[] = []
  const chain: Record<string, unknown> = {}
  let table = ''
  for (const m of ['select', 'eq']) chain[m] = () => chain
  chain.maybeSingle = async () => ({ data: { vault_secret_id: 'vs-1' }, error: null })
  chain.update = (v: unknown) => {
    updates.push(v)
    return chain
  }
  chain.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(
      table === 'reward_webhooks' && updates.length === 0
        ? { data: [{ id: 'wh-1', url, events: ['*'] }], error: null }
        : { data: null, error: null },
    ).then(resolve)
  return {
    db: {
      from: (t: string) => {
        table = t
        return chain
      },
      rpc: async () => ({ data: 'whsec-test-secret-value', error: null }),
    },
    updates,
  }
}

const fetchCalls: string[] = []
let answer: () => Response = () => new Response('ok', { status: 200 })

beforeEach(() => {
  fetchCalls.length = 0
  answer = () => new Response('ok', { status: 200 })
  vi.stubGlobal('fetch', async (input: string | URL) => {
    fetchCalls.push(String(input))
    return answer()
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.stubGlobal('Deno', { env: { get: () => undefined, toObject: () => ({}) } })
})

describe('saving a reward webhook URL', () => {
  it.each([
    'https://169.254.169.254/latest/meta-data/',
    'https://localhost/hook',
    'https://10.0.0.5/hook',
    'https://user:pass@hooks.example.com/hook',
    'http://hooks.example.com/hook',
  ])('refuses %s', (url) => {
    expect(webhookCreateSchema.safeParse({ url }).success).toBe(false)
  })

  it('accepts a public https URL', () => {
    expect(webhookCreateSchema.safeParse({ url: 'https://hooks.example.com/mushi' }).success).toBe(true)
  })
})

describe('delivering a reward webhook', () => {
  const event = { event: 'reward.tier_changed', organizationId: 'org-1' } as never

  it('never sends to a private address saved before the save-time check', async () => {
    const { db } = fakeDb('https://169.254.169.254/latest/meta-data/')
    const [delivery] = await dispatchRewardWebhook(db as never, 'org-1', event)
    expect(fetchCalls).toEqual([])
    expect(delivery).toMatchObject({ status: 0 })
  })

  it('does not follow a redirect', async () => {
    const { db } = fakeDb('https://hooks.example.com/mushi')
    answer = () => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/' } })
    const [delivery] = await dispatchRewardWebhook(db as never, 'org-1', event)
    expect(fetchCalls).toEqual(['https://hooks.example.com/mushi'])
    expect(delivery).toMatchObject({ status: 0 })
  })

  it('still delivers to a public host, signed', async () => {
    const { db } = fakeDb('https://hooks.example.com/mushi')
    const [delivery] = await dispatchRewardWebhook(db as never, 'org-1', event)
    expect(fetchCalls).toEqual(['https://hooks.example.com/mushi'])
    expect(delivery).toMatchObject({ status: 200 })
  })
})
