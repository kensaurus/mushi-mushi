/**
 * FILE: packages/server/supabase/functions/_shared/db-memory-alert.ts
 * PURPOSE: Warn the operator before the database host runs out of memory.
 *
 *   On a Supabase-hosted project the database VM also runs PostgREST, Auth and
 *   Storage. When its RAM and swap fill, every request hangs and the platform
 *   restarts the VM. The project's metrics endpoint
 *   (`/customer/v1/privileged/metrics`, Prometheus text, service-role basic
 *   auth) shows the memory left. The 5-minute ops sweep reads it and raises:
 *
 *     warn    memory available under WARN_AVAILABLE_PCT of RAM
 *     urgent  memory available under URGENT_AVAILABLE_PCT, or swap nearly full
 *             while memory available is under SWAP_FULL_AVAILABLE_PCT
 *
 *   Swap alone is not a signal: cold pages fill it on an idle host.
 *   Thresholds come from the 2026-12-05 outage, where available memory fell
 *   to 14% about 13 minutes before the freeze and to 6% about 3 minutes before it.
 *
 *   Delivery goes through notifyOperator (the Ops hub when MUSHI_OPS_KEY is set: one thread,
 *   deduplicated per level per half hour, urgent escalates when nobody acknowledges).
 *   A host without the endpoint (self-hosted Postgres) answers 404: the check
 *   skips silently. Errors never break the sweep.
 */

import type { NotifyArgs } from './operator-notify.ts'

export const WARN_AVAILABLE_PCT = 15
export const URGENT_AVAILABLE_PCT = 8
export const SWAP_FULL_PCT = 98
export const SWAP_FULL_AVAILABLE_PCT = 12
const BUCKET_MS = 30 * 60_000

export interface DbMemory {
  totalBytes: number
  availableBytes: number
  swapTotalBytes: number
  swapFreeBytes: number
  backends: number | null
}

export type DbMemoryLevel = 'ok' | 'warn' | 'urgent'

/** The first sample of a gauge in Prometheus text (labels ignored), or null. */
function gauge(text: string, name: string): number | null {
  const re = new RegExp(`^${name}(?:\\{[^}]*\\})?\\s+([0-9.eE+-]+)`, 'm')
  const m = re.exec(text)
  if (!m) return null
  const v = Number(m[1])
  return Number.isFinite(v) ? v : null
}

/** Parse the memory gauges; null when the text is not a node-exporter dump. */
export function parseDbMemory(text: string): DbMemory | null {
  const totalBytes = gauge(text, 'node_memory_MemTotal_bytes')
  const availableBytes = gauge(text, 'node_memory_MemAvailable_bytes')
  if (!totalBytes || availableBytes === null) return null
  return {
    totalBytes,
    availableBytes,
    swapTotalBytes: gauge(text, 'node_memory_SwapTotal_bytes') ?? 0,
    swapFreeBytes: gauge(text, 'node_memory_SwapFree_bytes') ?? 0,
    backends: gauge(text, 'pg_stat_database_num_backends'),
  }
}

export function availablePct(m: DbMemory): number {
  return (m.availableBytes / m.totalBytes) * 100
}

export function swapUsedPct(m: DbMemory): number {
  return m.swapTotalBytes > 0 ? ((m.swapTotalBytes - m.swapFreeBytes) / m.swapTotalBytes) * 100 : 0
}

export function dbMemoryLevel(m: DbMemory): DbMemoryLevel {
  const avail = availablePct(m)
  if (avail < URGENT_AVAILABLE_PCT) return 'urgent'
  if (swapUsedPct(m) >= SWAP_FULL_PCT && avail < SWAP_FULL_AVAILABLE_PCT) return 'urgent'
  if (avail < WARN_AVAILABLE_PCT) return 'warn'
  return 'ok'
}

const toMb = (b: number) => Math.round(b / 1048576)
const mb = (b: number) => `${toMb(b)} MB`

/** One reading as the sweep logs it (msg db.memory.sample): numbers and the level, nothing else. */
function dbMemorySample(m: DbMemory) {
  return {
    total_mb: toMb(m.totalBytes),
    available_mb: toMb(m.availableBytes),
    swap_total_mb: toMb(m.swapTotalBytes),
    swap_used_mb: toMb(m.swapTotalBytes - m.swapFreeBytes),
    backends: m.backends,
    level: dbMemoryLevel(m),
  }
}

/** The notice for a level, or null when memory is fine. */
export function dbMemoryNotice(m: DbMemory, now: Date): NotifyArgs | null {
  const level = dbMemoryLevel(m)
  if (level === 'ok') return null
  const avail = availablePct(m)
  const bucket = Math.floor(now.getTime() / BUCKET_MS)
  const fields = [
    { label: 'Memory available', value: `${mb(m.availableBytes)} of ${mb(m.totalBytes)} (${avail.toFixed(0)}%)` },
    { label: 'Swap used', value: `${swapUsedPct(m).toFixed(0)}% of ${mb(m.swapTotalBytes)}` },
  ]
  if (m.backends !== null) fields.push({ label: 'Database connections', value: String(m.backends) })
  return {
    title: level === 'urgent' ? 'Database is about to run out of memory' : 'Database memory is running low',
    body:
      level === 'urgent'
        ? 'When memory runs out, every API request hangs and the database host restarts. Cut load now (stop test runs, close polling consoles) or raise the compute size.'
        : 'Memory is below the safe margin. If load keeps rising, API requests will slow and then hang.',
    level,
    category: 'alerts',
    kind: `db.memory.${level}`,
    threadKey: 'db-memory',
    dedupeKey: `db-memory:${level}:${bucket}`,
    fields,
  }
}

/** Reads this project's metrics endpoint; null on any failure or off Supabase hosting. */
export async function readProjectMetrics(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  try {
    const env = (globalThis as { Deno?: { env: { get(n: string): string | undefined } } }).Deno?.env
    const url = env?.get('SUPABASE_URL')
    const key = env?.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!url || !key) return null
    const res = await fetchImpl(`${url.replace(/\/+$/, '')}/customer/v1/privileged/metrics`, {
      headers: { Authorization: `Basic ${btoa(`service_role:${key}`)}` },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return null
    return await res.text()
  } catch {
    return null
  }
}

/**
 * One check: returns the level it found (or 'skipped' when there is no reading). `onSample` gets
 * every successful reading, before any notice goes out.
 */
export async function checkDbMemory(
  now: Date,
  readMetrics: () => Promise<string | null>,
  notify: (args: NotifyArgs) => Promise<number>,
  onSample?: (sample: ReturnType<typeof dbMemorySample>) => void,
): Promise<DbMemoryLevel | 'skipped'> {
  const text = await readMetrics()
  const m = text ? parseDbMemory(text) : null
  if (!m) return 'skipped'
  onSample?.(dbMemorySample(m))
  const notice = dbMemoryNotice(m, now)
  if (notice) await notify(notice)
  return dbMemoryLevel(m)
}

/** How long a memory reading is reused per isolate (T1 /health, T2 request bucket). */
export const DB_MEMORY_CACHE_MS = 60_000

let memoryCache: { level: DbMemoryLevel | null; at: number } | null = null
let memoryInflight: Promise<DbMemoryLevel | null> | null = null

/**
 * The database memory level, read at most once a minute per isolate (one HTTPS
 * call to the metrics endpoint, no Postgres query). null = unknown: the read
 * failed or this host has no endpoint. Callers choose what unknown means:
 * the e2e production guard refuses on it, the request bucket treats it as ok.
 *
 * With `wait: false` a stale or missing reading never delays the caller: the
 * last level (or null) comes back at once and one refresh runs behind it.
 */
export async function cachedDbMemoryLevel(
  opts: { now?: number; read?: () => Promise<string | null>; wait?: boolean } = {},
): Promise<DbMemoryLevel | null> {
  const now = opts.now ?? Date.now()
  if (memoryCache && now - memoryCache.at < DB_MEMORY_CACHE_MS) return memoryCache.level
  if (!memoryInflight) {
    const read = opts.read ?? (() => readProjectMetrics())
    memoryInflight = (async () => {
      let level: DbMemoryLevel | null = null
      try {
        const text = await read()
        const m = text ? parseDbMemory(text) : null
        level = m ? dbMemoryLevel(m) : null
      } catch {
        level = null
      }
      memoryCache = { level, at: opts.now ?? Date.now() }
      return level
    })().finally(() => {
      memoryInflight = null
    })
  }
  if (opts.wait === false) return memoryCache?.level ?? null
  return await memoryInflight
}

/** Tests: forget the cached reading. */
export function resetDbMemoryCache(): void {
  memoryCache = null
  memoryInflight = null
}
