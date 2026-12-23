/**
 * FILE: packages/server/supabase/functions/_shared/count-visits.ts
 * PURPOSE: The per-app switch "Count visits" (project_settings.visits_enabled),
 *          as the public SDK routes read it before they store anything.
 *
 * Off covers the calls an SDK makes without a report: /v1/sdk/session (visits
 * and page views), /v1/sdk/events (product events, identify) and
 * /v1/sdk/discovery (pages found while people browse). The server refuses
 * them, because an installed app may be old or may never fetch the SDK config.
 * Reports, "Your reports" and rewards do not read it.
 *
 * Three answers, not two: a read that failed is 'unread', and the routes store
 * nothing then. It is never kept, so the next call asks again. A missing row
 * or a missing column (a self-host that has not run migration 20261223110000)
 * is on, as before the switch existed.
 */

import { log } from './logger.ts'

export type CountVisits = 'on' | 'off' | 'unread'

export interface CountingSettings {
  visits: CountVisits
  /** project_settings.product_events_enabled, the narrower switch of /v1/sdk/events. */
  productEvents: CountVisits
}

interface ReadResult {
  data: unknown
  error: { code?: string; message?: string } | null
}

/** The part of the Supabase client this file uses. */
interface SettingsDb {
  from(table: string): {
    select(columns: string): { eq(column: string, value: string): { maybeSingle(): PromiseLike<ReadResult> } }
  }
}

/** A change in the console reaches every API instance within this time. */
export const COUNTING_TTL_MS = 60_000
const MAX_CACHED = 2_000
const cache = new Map<string, { value: CountingSettings; at: number }>()

/** After a save, and between tests. */
export function forgetCounting(projectId?: string): void {
  if (projectId) cache.delete(projectId)
  else cache.clear()
}

/** True when the error says `visits_enabled` does not exist yet. */
export function isMissingVisitsColumn(error: ReadResult['error']): boolean {
  return (error?.code === '42703' || error?.code === 'PGRST204') && String(error.message ?? '').includes('visits_enabled')
}

/** Nothing is stored for this call, so it must be findable: the project's last four characters and the code only. */
function unread(projectId: string, code: string): CountingSettings {
  log.warn('count visits: setting not read, nothing stored', { project: projectId.slice(-4), code })
  return { visits: 'unread', productEvents: 'unread' }
}

export async function readCounting(db: unknown, projectId: string, now = Date.now()): Promise<CountingSettings> {
  const cached = cache.get(projectId)
  if (cached && now - cached.at < COUNTING_TTL_MS) return cached.value
  const read = (columns: string) => (db as SettingsDb).from('project_settings').select(columns).eq('project_id', projectId).maybeSingle()
  let res: ReadResult
  try {
    res = await read('visits_enabled, product_events_enabled')
    if (isMissingVisitsColumn(res.error)) res = await read('product_events_enabled')
  } catch (err) {
    return unread(projectId, err instanceof Error ? err.name : 'unknown')
  }
  if (res.error) return unread(projectId, res.error.code ?? 'unknown')
  const row = res.data as { visits_enabled?: boolean | null; product_events_enabled?: boolean | null } | null
  const value: CountingSettings = {
    visits: row?.visits_enabled === false ? 'off' : 'on',
    productEvents: row?.product_events_enabled === false ? 'off' : 'on',
  }
  if (cache.size >= MAX_CACHED) cache.clear()
  cache.set(projectId, { value, at: now })
  return value
}

/** What an SDK route answers when it stored nothing on purpose: a 200, so no installed SDK sends it again. */
export const NOT_RECORDED = { accepted: true, recorded: false } as const

interface SettingsListDb {
  from(table: string): { select(columns: string): { in(column: string, values: string[]): PromiseLike<ReadResult> } }
}

interface SwitchRow {
  project_id: string
  visits_enabled?: boolean | null
  product_events_enabled?: boolean | null
}

async function projectsOff(
  db: unknown,
  projectIds: readonly string[],
  isOff: (row: SwitchRow) => boolean,
): Promise<{ off: Set<string>; error: ReadResult['error'] }> {
  const read = (columns: string) => (db as SettingsListDb).from('project_settings').select(columns).in('project_id', [...projectIds])
  let res = await read('project_id, visits_enabled, product_events_enabled')
  if (isMissingVisitsColumn(res.error)) res = await read('project_id, product_events_enabled')
  if (res.error) return { off: new Set(), error: res.error }
  return { off: new Set(((res.data ?? []) as SwitchRow[]).filter(isOff).map((r) => r.project_id)), error: null }
}

/**
 * The projects that store no product events (either switch off), for pages that
 * would else draw zeros. `error` when the settings could not be read.
 */
export function projectsWithoutEvents(db: unknown, projectIds: readonly string[]): Promise<{ off: Set<string>; error: ReadResult['error'] }> {
  return projectsOff(db, projectIds, (r) => r.visits_enabled === false || r.product_events_enabled === false)
}

/**
 * The projects whose visits are switched off, for the console's session counts.
 * A read that fails names none and is logged: a page must not claim a switch it
 * has not read. Never throws.
 */
export async function projectsWithoutVisits(db: unknown, projectIds: readonly string[]): Promise<Set<string>> {
  if (projectIds.length === 0) return new Set()
  try {
    const { off, error } = await projectsOff(db, projectIds, (r) => r.visits_enabled === false)
    if (error) log.warn('count visits: settings not read for a page', { code: error.code ?? 'unknown' })
    return off
  } catch (err) {
    log.warn('count visits: settings not read for a page', { code: err instanceof Error ? err.name : 'unknown' })
    return new Set()
  }
}
