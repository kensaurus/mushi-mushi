/**
 * FILE: packages/server/supabase/functions/_shared/health-signals.ts
 * PURPOSE: The two load signals GET /health adds to its liveness answer:
 *
 *            loadFreeze  the operator's platform load freeze (automation_switches.load_frozen,
 *                        set and lifted in Health > Safety stops with a reason);
 *            dbMemory    the database host's memory level (ok | warn | urgent).
 *
 *          The e2e suite reads them before it runs against production
 *          (examples/e2e-dogfood/tests/prod-guard.ts): it runs only when loadFreeze
 *          is false and dbMemory is 'ok'.
 *
 *          /health stays a liveness ping: `status` is 'ok' whatever these say.
 *          Each signal is cached 60 s per isolate (one primary-key read of the
 *          platform switch row, one HTTPS metrics read) and each read is time-boxed,
 *          so a slow database never slows /health. A signal that cannot be read is
 *          null, never a guess: the e2e guard refuses on null.
 */

import { getServiceClient } from './db.ts'
import { cachedDbMemoryLevel, type DbMemoryLevel } from './db-memory-alert.ts'

export const HEALTH_SIGNAL_CACHE_MS = 60_000
/** The most /health waits for a signal it has to read. */
export const HEALTH_SIGNAL_WAIT_MS = 2_000

export interface HealthSignals {
  loadFreeze: boolean | null
  dbMemory: DbMemoryLevel | null
}

type FreezeReader = () => Promise<boolean | null>

let freezeCache: { value: boolean | null; at: number } | null = null

/** The platform row's load_frozen; no platform row = not frozen; any error = null. */
export async function readLoadFreeze(): Promise<boolean | null> {
  try {
    const { data, error } = await getServiceClient()
      .from('automation_switches')
      .select('load_frozen')
      .is('project_id', null)
      .maybeSingle()
    if (error) return null
    return Boolean((data as { load_frozen?: boolean } | null)?.load_frozen)
  } catch {
    return null
  }
}

function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms)
  })
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer))
}

/** Both signals, cached 60 s per isolate; a read that fails or runs past the wait is null. */
export async function healthSignals(
  deps: { now?: number; readFreeze?: FreezeReader; readMemory?: () => Promise<DbMemoryLevel | null>; waitMs?: number } = {},
): Promise<HealthSignals> {
  const now = deps.now ?? Date.now()
  const waitMs = deps.waitMs ?? HEALTH_SIGNAL_WAIT_MS
  const freeze = async (): Promise<boolean | null> => {
    if (freezeCache && now - freezeCache.at < HEALTH_SIGNAL_CACHE_MS) return freezeCache.value
    const value = await within((deps.readFreeze ?? readLoadFreeze)().catch(() => null), waitMs, null)
    // An unknown answer is not cached: the next /health asks again.
    if (value !== null) freezeCache = { value, at: now }
    return value
  }
  const memory = (deps.readMemory ?? (() => cachedDbMemoryLevel()))
  const [loadFreeze, dbMemory] = await Promise.all([freeze(), within(memory().catch(() => null), waitMs, null)])
  return { loadFreeze, dbMemory }
}

/** After the operator changes the freeze: this isolate's next /health reads it again. */
export function resetHealthSignalsCache(): void {
  freezeCache = null
}
