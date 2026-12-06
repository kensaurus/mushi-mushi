/**
 * GET /health carries the two load signals the e2e production guard reads
 * (determinism T1): loadFreeze (the operator's platform load freeze) and
 * dbMemory (the database memory level). Pinned here:
 *   - /health and /v1/health answer both fields next to status 'ok';
 *   - a signal that cannot be read is null, never a guess;
 *   - each signal is cached 60 s per isolate, and a slow read never holds
 *     /health past the 2 s wait;
 *   - the memory reading is shared and read at most once a minute.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})
const freezeRow = vi.hoisted(() => ({ current: { data: null as unknown, error: null as unknown } }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => ({
    from: () => {
      const chain = { select: () => chain, is: () => chain, maybeSingle: async () => freezeRow.current }
      return chain
    },
  }),
}))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {}, reportMessage: () => {} }))

import { healthSignals, resetHealthSignalsCache } from '../../supabase/functions/_shared/health-signals.ts'
import { cachedDbMemoryLevel, resetDbMemoryCache } from '../../supabase/functions/_shared/db-memory-alert.ts'

const GIB = 1024 ** 3
const metrics = (availGib: number) =>
  [
    `node_memory_MemTotal_bytes ${2 * GIB}`,
    `node_memory_MemAvailable_bytes ${availGib * GIB}`,
    `node_memory_SwapTotal_bytes ${1 * GIB}`,
    `node_memory_SwapFree_bytes ${1 * GIB}`,
  ].join('\n')

afterEach(() => {
  resetHealthSignalsCache()
  resetDbMemoryCache()
  freezeRow.current = { data: null, error: null }
})

describe('healthSignals', () => {
  it('reads both signals; unknown is null, never a guess', async () => {
    expect(await healthSignals({ readFreeze: async () => false, readMemory: async () => 'ok' })).toEqual({ loadFreeze: false, dbMemory: 'ok' })
    resetHealthSignalsCache()
    expect(await healthSignals({ readFreeze: async () => null, readMemory: async () => null })).toEqual({ loadFreeze: null, dbMemory: null })
    resetHealthSignalsCache()
    expect(await healthSignals({ readFreeze: async () => { throw new Error('down') }, readMemory: async () => { throw new Error('down') } })).toEqual({ loadFreeze: null, dbMemory: null })
  })

  it('a slow read is null after the wait, so /health never hangs on the database', async () => {
    const slow = () => new Promise<boolean>((r) => setTimeout(() => r(true), 500))
    const started = Date.now()
    expect(await healthSignals({ readFreeze: slow, readMemory: async () => 'ok', waitMs: 20 })).toEqual({ loadFreeze: null, dbMemory: 'ok' })
    expect(Date.now() - started).toBeLessThan(400)
  })

  it('caches the freeze for 60 s; an unknown answer is asked again', async () => {
    const readFreeze = vi.fn(async () => true)
    const readMemory = async () => 'ok' as const
    await healthSignals({ now: 0, readFreeze, readMemory })
    await healthSignals({ now: 59_000, readFreeze, readMemory })
    expect(readFreeze).toHaveBeenCalledTimes(1)
    await healthSignals({ now: 61_000, readFreeze, readMemory })
    expect(readFreeze).toHaveBeenCalledTimes(2)
    resetHealthSignalsCache()
    const unknown = vi.fn(async () => null)
    await healthSignals({ now: 0, readFreeze: unknown, readMemory })
    await healthSignals({ now: 1_000, readFreeze: unknown, readMemory })
    expect(unknown).toHaveBeenCalledTimes(2)
  })

  it('reads the platform row: no row is not frozen, a read error is unknown', async () => {
    expect((await healthSignals({ readMemory: async () => 'ok' })).loadFreeze).toBe(false)
    resetHealthSignalsCache()
    freezeRow.current = { data: { load_frozen: true }, error: null }
    expect((await healthSignals({ readMemory: async () => 'ok' })).loadFreeze).toBe(true)
    resetHealthSignalsCache()
    freezeRow.current = { data: null, error: { message: 'column automation_switches.load_frozen does not exist' } }
    expect((await healthSignals({ readMemory: async () => 'ok' })).loadFreeze).toBeNull()
  })
})

describe('cachedDbMemoryLevel', () => {
  it('reads the level once a minute; a failed read is unknown (null)', async () => {
    const read = vi.fn(async () => metrics(0.2)) // 10% available -> warn
    expect(await cachedDbMemoryLevel({ now: 0, read })).toBe('warn')
    expect(await cachedDbMemoryLevel({ now: 30_000, read })).toBe('warn')
    expect(read).toHaveBeenCalledTimes(1)
    expect(await cachedDbMemoryLevel({ now: 61_000, read: async () => metrics(1) })).toBe('ok')
    resetDbMemoryCache()
    expect(await cachedDbMemoryLevel({ now: 0, read: async () => null })).toBeNull()
    resetDbMemoryCache()
    expect(await cachedDbMemoryLevel({ now: 0, read: async () => { throw new Error('timeout') } })).toBeNull()
  })

  it('wait:false answers at once with the last level and refreshes behind it', async () => {
    let release: (v: string) => void = () => {}
    const read = () => new Promise<string>((r) => { release = r })
    expect(await cachedDbMemoryLevel({ now: 0, read, wait: false })).toBeNull()
    release(metrics(1))
    await new Promise((r) => setTimeout(r, 0))
    expect(await cachedDbMemoryLevel({ now: 1_000, read, wait: false })).toBe('ok')
  })
})

describe('GET /health', () => {
  let app: Hono
  beforeAll(async () => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
    const discovery = await import('../../supabase/functions/api/routes/discovery.ts')
    app = new Hono()
    discovery.registerPreRegionDiscoveryRoutes(app as never)
  })

  it('answers status ok with loadFreeze and dbMemory, on both paths', async () => {
    freezeRow.current = { data: { load_frozen: true }, error: null }
    for (const path of ['/health', '/v1/health']) {
      resetHealthSignalsCache()
      const res = await app.request(path)
      expect(res.status).toBe(200)
      const body = (await res.json()) as Record<string, unknown>
      expect(body.status).toBe('ok')
      expect(body.loadFreeze).toBe(true)
      // No SUPABASE_URL in this isolate: the metrics endpoint cannot be read.
      expect(body).toHaveProperty('dbMemory', null)
    }
  })
})
