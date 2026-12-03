/**
 * When Cursor refuses an app's Integrations key (401/403: revoked or deleted),
 * every path that starts a Cursor agent goes once more on the key the app's
 * fixes use without it, as the cloud dispatch does (cursor-keys.ts
 * onCursorKey). Before, the marketplace plugin path and review follow-ups
 * failed every time on a dead key while the pool held a working one.
 */
import { describe, expect, it, vi } from 'vitest'
import { createFakeDb } from './__stubs__/fake-query-recorder.ts'

const mocks = vi.hoisted(() => ({
  resolveLlmKey: vi.fn(async (): Promise<unknown> => null),
  resolveLlmKeys: vi.fn(async (): Promise<unknown[]> => []),
}))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[level] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/byok.ts', () => ({
  resolveLlmKey: (...args: unknown[]) => mocks.resolveLlmKey(...(args as [])),
  resolveLlmKeys: (...args: unknown[]) => mocks.resolveLlmKeys(...(args as [])),
}))

const { onCursorKey } = await import('../../supabase/functions/_shared/cursor-keys.ts')
const { createOnPluginCursorKey } = await import('../../supabase/functions/_shared/plugins.ts')
const { CursorApiError } = await import('../../supabase/functions/_shared/cursor-cloud.ts')

const refused = () => new CursorApiError(401, 'unauthorized', 'Invalid API key')
const legacy = { key: 'crsr_old', keyId: null, source: 'legacy' as const }
const pool = { key: 'crsr_pool', keyId: 'pool-1', source: 'pool' as const }

describe('onCursorKey', () => {
  it('a refused Integrations key: once more on the next key, which is named', async () => {
    const seen: string[] = []
    const done = await onCursorKey(async ({ skipLegacy }) => (skipLegacy ? pool : legacy), async (k) => {
      seen.push(k.key)
      if (k.key === 'crsr_old') throw refused()
      return 'ok'
    })
    expect(seen).toEqual(['crsr_old', 'crsr_pool'])
    expect(done).toEqual({ value: 'ok', key: pool, legacyRefused: true })
  })

  it('a working Integrations key is used as is', async () => {
    const done = await onCursorKey(async ({ skipLegacy }) => (skipLegacy ? pool : legacy), async (k) => k.key)
    expect(done).toEqual({ value: 'crsr_old', key: legacy, legacyRefused: false })
  })

  it('keeps every other error, and a refused pool key, as the error', async () => {
    const limit = new CursorApiError(400, 'usage_limit_exceeded', 'On-demand usage is required.')
    await expect(onCursorKey(async () => legacy, async () => { throw limit })).rejects.toBe(limit)
    const pick = vi.fn(async () => pool)
    await expect(onCursorKey(pick, async () => { throw refused() })).rejects.toThrow(/Cursor API 401/)
    expect(pick).toHaveBeenCalledTimes(1)
  })

  it('with no other key the refusal stands; with no key at all the answer is null', async () => {
    await expect(onCursorKey(async ({ skipLegacy }) => (skipLegacy ? null : legacy), async () => { throw refused() })).rejects.toThrow(/Cursor API 401/)
    expect(await onCursorKey(async () => null, async () => 'never')).toBeNull()
  })
})

describe('marketplace plugin dispatch (plugins.ts)', () => {
  const { db } = createFakeDb(() => ({ data: null }))

  it("starts the agent on the pool when Cursor refuses the app's Integrations key, and answers the key that started it", async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_pool', source: 'byok', hint: 'pool', keyId: 'pool-1', shared: true })
    const seen: string[] = []
    const out = await createOnPluginCursorKey(db as never, 'p1', { apiKey: 'crsr_old', fromPlugin: false, repoUrl: 'https://github.com/o/r' }, async (key) => {
      seen.push(key)
      if (key === 'crsr_old') throw refused()
      return { agent: { id: 'bc-1' } }
    })
    expect(seen).toEqual(['crsr_old', 'crsr_pool'])
    expect(out).toEqual({ value: { agent: { id: 'bc-1' } }, apiKey: 'crsr_pool' })
  })

  it("never swaps the plugin's own key", async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_pool', source: 'byok', hint: 'pool', keyId: 'pool-1', shared: true })
    const create = vi.fn(async () => { throw refused() })
    await expect(createOnPluginCursorKey(db as never, 'p1', { apiKey: 'crsr_plugin', fromPlugin: true, repoUrl: 'https://github.com/o/r' }, create)).rejects.toThrow(/Cursor API 401/)
    expect(create).toHaveBeenCalledTimes(1)
  })
})
