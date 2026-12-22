/**
 * Every server event says which edge function sent it. Sentry drops a tag named `function` on
 * ingest (reserved in getsentry/relay), so until 2026-12-18 none did; it is sent as `edge_function`.
 */
import { afterEach, expect, it, vi } from 'vitest'

type Event = { tags?: Record<string, unknown> }
const init = vi.hoisted(() => vi.fn())
vi.mock('npm:@sentry/deno@^9', () => ({ init, captureException: vi.fn(), captureMessage: vi.fn(), setTag: vi.fn() }))

afterEach(() => vi.unstubAllGlobals())

it('sends the function name under a tag Sentry keeps', async () => {
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'SENTRY_DSN_SERVER' ? 'https://a@o1.ingest.sentry.io/1' : undefined) } })
  const { ensureSentry } = await import('../../supabase/functions/_shared/sentry.ts')
  ensureSentry('stripe-webhooks')
  const options = init.mock.calls[0][0] as { initialScope: { tags: Record<string, string> }; beforeSend: (e: Event) => Event }
  expect(options.beforeSend({ tags: { ...options.initialScope.tags, scope: 'mushi' } }).tags).toEqual({ scope: 'mushi', edge_function: 'stripe-webhooks' })
  expect(options.beforeSend({}).tags).toBeUndefined()
})
