/**
 * FILE: packages/server/supabase/functions/_shared/store-snapshots.ts
 * PURPOSE: Read App Store Connect and Google Play for every connected app, each day.
 *
 * recipe-collector's project loop has a time budget and does not reach every app each day, so a
 * store reading could be days old. A store read is a few small, free calls, so all of them run
 * first, oldest reading first.
 */

import type { getServiceClient } from './db.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { liveRuntimeDeps, loadConnectorEntries, runConnector } from './connectors/runtime.ts'
import { STORE_KINDS, storeConnections } from './store-versions.ts'

type Db = ReturnType<typeof getServiceClient>
const slog = log.child('store-snapshots')

/** A read that started just before the budget ended gets this long to finish. */
const GRACE_MS = 10_000

/**
 * Stops starting apps after `budgetMs`; the rest have the oldest readings and come first the next
 * day. Every call ends at the budget plus the grace: one that hangs must not hold up the collector.
 */
export async function readStores(db: Db, { budgetMs = 20_000, workers = 3 } = {}): Promise<{ apps: number; read: number }> {
  const t0 = Date.now()
  const { connected, error } = await storeConnections(db)
  if (error) slog.error('store connections not read', { err: errorForLog(error) })
  const ids = [...new Set(connected.map((c) => c.projectId))]
  if (!ids.length) return { apps: 0, read: 0 }
  const { data } = await db.from('connector_snapshots').select('project_id, observed_at').in('project_id', ids).in('kind', [...STORE_KINDS]).eq('is_current', true)
  const age = (id: string) => Math.min(...((data ?? []) as Array<{ project_id: string; observed_at: string }>).filter((s) => s.project_id === id).map((s) => Date.parse(s.observed_at)), Infinity)
  // Never read (Infinity) goes first.
  const queue = ids.map((id) => ({ id, at: age(id) })).sort((a, b) => (a.at === Infinity ? 0 : a.at) - (b.at === Infinity ? 0 : b.at))
  const signal = AbortSignal.timeout(Math.max(0, budgetMs) + GRACE_MS)
  const deps = { ...liveRuntimeDeps, fetch: (url: string, init?: RequestInit) => liveRuntimeDeps.fetch(url, { ...init, signal }) }
  let read = 0
  const worker = async () => {
    while (queue.length && Date.now() - t0 <= budgetMs) {
      const { id } = queue.shift()!
      try {
        for (const entry of await loadConnectorEntries(db, id, deps, null, STORE_KINDS)) await runConnector(db, entry, null)
        read++
      } catch (err) {
        slog.error('stores not read', { projectId: id, err: errorForLog(err) })
      }
    }
  }
  await Promise.all(Array.from({ length: workers }, worker))
  if (queue.length) slog.warn('store read budget reached; the rest are first the next day', { left: queue.length })
  return { apps: ids.length, read }
}
