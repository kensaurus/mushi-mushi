/**
 * FILE: db-memory-alert.test.ts
 * PURPOSE: The ops sweep warns before the database host runs out of memory.
 *          Fixtures are the readings around the 2026-12-05 outage (2 GB host,
 *          1 GB swap): idle at noon was fine; 14% available warned ~13 minutes
 *          before the freeze; 6% available was urgent. A full swap on an idle
 *          host is NOT an alert (cold pages fill it).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const logged = vi.hoisted(() => [] as Array<[string, unknown]>)
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: (msg: string, meta?: unknown) => { logged.push([msg, meta]) }, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => null }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/operator-notify.ts', () => ({ notifyOperator: async () => 0 }))

const { checkDbMemory, dbMemoryLevel, dbMemoryNotice, parseDbMemory, readProjectMetrics } = await import(
  '../../supabase/functions/_shared/db-memory-alert.ts'
)
const { runOpsSweep } = await import('../../supabase/functions/api/routes/ops-sweep.ts')

const GiB = 1024 ** 3
const TOTAL = 1.92 * GiB
const SWAP = 1 * GiB

/** Prometheus text as the metrics endpoint serves it (labels included). */
function metrics(availPct: number, swapUsedPct: number, backends = 40): string {
  const l = '{supabase_project_ref="ref",service_type="db"}'
  return [
    '# HELP node_memory_MemTotal_bytes Memory information field MemTotal_bytes.',
    '# TYPE node_memory_MemTotal_bytes gauge',
    `node_memory_MemTotal_bytes${l} ${TOTAL.toExponential()}`,
    `node_memory_MemAvailable_bytes${l} ${((TOTAL * availPct) / 100).toExponential()}`,
    `node_memory_SwapTotal_bytes${l} ${SWAP.toExponential()}`,
    `node_memory_SwapFree_bytes${l} ${((SWAP * (100 - swapUsedPct)) / 100).toExponential()}`,
    `pg_stat_database_num_backends{service_type="postgresql"} ${backends}`,
  ].join('\n')
}

const at = new Date('2026-12-05T12:16:00Z')

describe('levels from the 2026-12-05 readings', () => {
  it('idle noon (33% available, swap 72%) is fine', () => {
    expect(dbMemoryLevel(parseDbMemory(metrics(33, 72))!)).toBe('ok')
  })
  it('a full swap on a host with memory to spare is fine', () => {
    expect(dbMemoryLevel(parseDbMemory(metrics(16, 99))!)).toBe('ok')
  })
  it('14% available (12:16, 13 minutes before the freeze) warns', () => {
    expect(dbMemoryLevel(parseDbMemory(metrics(14, 76))!)).toBe('warn')
  })
  it('6% available (12:26) is urgent', () => {
    expect(dbMemoryLevel(parseDbMemory(metrics(6, 100))!)).toBe('urgent')
  })
  it('swap full with 11% available is urgent', () => {
    expect(dbMemoryLevel(parseDbMemory(metrics(11, 99))!)).toBe('urgent')
  })
})

describe('the notice', () => {
  it('goes to #alerts in one thread, deduplicated per level per half hour', () => {
    const n = dbMemoryNotice(parseDbMemory(metrics(6, 100, 45))!, at)!
    expect(n).toMatchObject({ level: 'urgent', category: 'alerts', kind: 'db.memory.urgent', threadKey: 'db-memory' })
    expect(n.dedupeKey).toBe(dbMemoryNotice(parseDbMemory(metrics(5, 100))!, new Date('2026-12-05T12:29:00Z'))!.dedupeKey)
    expect(n.dedupeKey).not.toBe(dbMemoryNotice(parseDbMemory(metrics(5, 100))!, new Date('2026-12-05T12:31:00Z'))!.dedupeKey)
    expect(n.fields?.map((f) => f.label)).toEqual(['Memory available', 'Swap used', 'Database connections'])
    expect(n.fields?.[0].value).toContain('(6%)')
  })
  it('says nothing when memory is fine', () => {
    expect(dbMemoryNotice(parseDbMemory(metrics(40, 50))!, at)).toBeNull()
  })
  it('ignores text that is not a metrics dump', () => {
    expect(parseDbMemory('<html>not found</html>')).toBeNull()
  })
})

describe('checkDbMemory', () => {
  it('notifies once for a low reading and skips when there is no reading', async () => {
    const notify = vi.fn(async () => 1)
    expect(await checkDbMemory(at, async () => metrics(14, 80), notify)).toBe('warn')
    expect(notify).toHaveBeenCalledTimes(1)
    expect(await checkDbMemory(at, async () => null, notify)).toBe('skipped')
    expect(await checkDbMemory(at, async () => metrics(40, 50), notify)).toBe('ok')
    expect(notify).toHaveBeenCalledTimes(1)
  })
})

describe('readProjectMetrics', () => {
  afterEach(() => {
    delete (globalThis as { Deno?: unknown }).Deno
  })
  const withEnv = (vars: Record<string, string>) => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (n: string) => vars[n] } }
  }
  it('reads the project endpoint with service-role basic auth', async () => {
    withEnv({ SUPABASE_URL: 'https://ref.supabase.co/', SUPABASE_SERVICE_ROLE_KEY: 'k' })
    const fetchImpl = vi.fn(async () => new Response('node_memory_MemTotal_bytes 1', { status: 200 }))
    expect(await readProjectMetrics(fetchImpl as unknown as typeof fetch)).toBe('node_memory_MemTotal_bytes 1')
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://ref.supabase.co/customer/v1/privileged/metrics')
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${btoa('service_role:k')}`)
  })
  it('is null off Supabase hosting (404), without env, or when fetch throws', async () => {
    withEnv({ SUPABASE_URL: 'https://self.example', SUPABASE_SERVICE_ROLE_KEY: 'k' })
    expect(await readProjectMetrics((async () => new Response('', { status: 404 })) as unknown as typeof fetch)).toBeNull()
    expect(await readProjectMetrics((async () => { throw new Error('down') }) as unknown as typeof fetch)).toBeNull()
    withEnv({})
    expect(await readProjectMetrics()).toBeNull()
  })
})

describe('the 5-minute ops sweep runs the check every time', () => {
  /** A database with no Slack workspaces: only the memory check can notify. */
  const db = {
    from: () => {
      const q = { select: () => q, eq: () => q, lt: () => q, gte: () => q, limit: async () => ({ data: [], error: null }) }
      return q
    },
    rpc: async () => ({ data: null, error: null }),
  }
  it('alerts at minute 16 (not only on the hourly pass)', async () => {
    const notified: Array<Record<string, unknown>> = []
    const out = await runOpsSweep(db as never, {
      now: () => at,
      readMetrics: async () => metrics(6, 100),
      notify: async (a) => (notified.push(a as unknown as Record<string, unknown>), 1),
    })
    expect(out.dbMemory).toBe('urgent')
    expect(notified).toHaveLength(1)
    expect(notified[0]).toMatchObject({ kind: 'db.memory.urgent', level: 'urgent' })
  })
  it('logs one db.memory.sample line per successful reading, ok or not', async () => {
    const run = async (text: string) => {
      logged.length = 0
      await runOpsSweep(db as never, { now: () => at, readMetrics: async () => text, notify: async () => 1 })
      return logged.filter(([msg]) => msg === 'db.memory.sample')
    }
    expect(await run(metrics(40, 50, 32))).toEqual([
      ['db.memory.sample', { total_mb: 1966, available_mb: 786, swap_total_mb: 1024, swap_used_mb: 512, backends: 32, level: 'ok' }],
    ])
    expect(await run(metrics(6, 100, 45))).toEqual([
      ['db.memory.sample', { total_mb: 1966, available_mb: 118, swap_total_mb: 1024, swap_used_mb: 1024, backends: 45, level: 'urgent' }],
    ])
  })
  it('logs no sample when the reading is skipped or fails', async () => {
    logged.length = 0
    await runOpsSweep(db as never, { now: () => at, readMetrics: async () => null })
    await runOpsSweep(db as never, { now: () => at, readMetrics: async () => '<html>not found</html>' })
    await runOpsSweep(db as never, { now: () => at, readMetrics: async () => { throw new Error('boom') } })
    expect(logged.filter(([msg]) => msg === 'db.memory.sample')).toEqual([])
  })
  it('a failing reader never breaks the sweep', async () => {
    const out = await runOpsSweep(db as never, { now: () => at, readMetrics: async () => { throw new Error('boom') } })
    expect(out.dbMemory).toBe('skipped')
  })
})
