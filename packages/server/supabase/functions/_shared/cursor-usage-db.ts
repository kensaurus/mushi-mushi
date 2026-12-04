// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/cursor-usage-db.ts
 * PURPOSE: The Cursor usage meters of the keys in Settings → AI keys (ADR
 *          0109), read and stored:
 *            - refreshCursorUsage: every spend-down tick (pg_cron, every 10
 *              minutes) reads each active Cursor key's meter whose reading is
 *              older than 10 minutes, and stores it in `byok_keys.usage_reading`
 *              (never the key or the token). A key whose on-demand spend rose
 *              since its last reading is set aside until its reset
 *              (`exhausted_until`): it is billing past its plan. A key with
 *              `usage_meter = false` is never read.
 *            - loadKeyCandidates: each key's place (pool tier, priority) and
 *              its last reading, for cursor-keys.ts to order new agents by.
 *          Both read the new columns with a fallback, so a database without
 *          migration 20261204620000 behaves as before.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import { onDemandRose, parseCursorUsage, storedUsage, type CursorUsage, type KeyCandidate } from './cursor-usage.ts'

const ulog = log.child('cursor-usage')
const CURSOR_API = 'https://api2.cursor.sh'
/** A reading younger than this is not read again. */
export const USAGE_REFRESH_MS = 10 * 60_000
/** At most this many keys a tick (Cursor allows 20 calls a minute per user; each read is two calls on that user's key). */
const KEYS_PER_TICK = 40
const CONCURRENCY = 4

type FetchFn = (url: string, init: RequestInit) => Promise<Response>
export type UsageReadError = 'refused' | 'rate_limited' | 'unavailable' | 'unreadable' | 'no_secret'

const missingColumn = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === '42703' || e.code === 'PGRST204' || /column .* does not exist|Could not find the .* column/i.test(e.message ?? ''))

/** One meter read on one user API key. The key goes only to Cursor; nothing of it is logged. */
export async function readCursorUsage(key: string, o: { fetch?: FetchFn; now?: () => Date } = {}): Promise<{ ok: true; usage: CursorUsage } | { ok: false; error: UsageReadError }> {
  const f = o.fetch ?? fetch
  const now = o.now ?? (() => new Date())
  const signal = AbortSignal.timeout(20_000)
  try {
    const ex = await f(`${CURSOR_API}/auth/exchange_user_api_key`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: '{}', signal })
    if (ex.status === 401 || ex.status === 403) return { ok: false, error: 'refused' }
    if (ex.status === 429) return { ok: false, error: 'rate_limited' }
    if (ex.status !== 200) return { ok: false, error: 'unavailable' }
    const token = ((await ex.json()) as { accessToken?: unknown })?.accessToken
    if (typeof token !== 'string' || !token) return { ok: false, error: 'unreadable' }
    const r = await f(`${CURSOR_API}/aiserver.v1.DashboardService/GetCurrentPeriodUsage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', Authorization: `Bearer ${token}` },
      body: '{}',
      signal,
    })
    if (r.status === 401 || r.status === 403) return { ok: false, error: 'refused' }
    if (r.status === 429) return { ok: false, error: 'rate_limited' }
    if (r.status !== 200) return { ok: false, error: 'unavailable' }
    const usage = parseCursorUsage(await r.json(), now())
    return usage ? { ok: true, usage } : { ok: false, error: 'unreadable' }
  } catch {
    return { ok: false, error: 'unavailable' }
  }
}

interface MeterRow {
  id: string
  vault_secret_id: string | null
  usage_reading: unknown
  usage_read_at: string | null
}

/** Read the meters that are due. Returns what it did, for the tick's log line. */
export async function refreshCursorUsage(db: SupabaseClient, o: { fetch?: FetchFn; now?: Date } = {}): Promise<{ read: number; failed: number; onDemand: string[]; skipped?: string }> {
  const now = o.now ?? new Date()
  const { data, error } = await db
    .from('byok_keys')
    .select('id, vault_secret_id, usage_reading, usage_read_at')
    .eq('provider_slug', 'cursor')
    .eq('status', 'active')
    .eq('usage_meter', true)
    .limit(500)
  if (error) return { read: 0, failed: 0, onDemand: [], skipped: missingColumn(error) ? 'migration not applied' : error.message }
  const due = ((data ?? []) as MeterRow[])
    .filter((r) => !r.usage_read_at || now.getTime() - Date.parse(r.usage_read_at) >= USAGE_REFRESH_MS)
    .sort((a, b) => (a.usage_read_at ?? '').localeCompare(b.usage_read_at ?? ''))
    .slice(0, KEYS_PER_TICK)
  let read = 0
  let failed = 0
  const onDemand: string[] = []
  const one = async (row: MeterRow): Promise<void> => {
    const { data: secret } = row.vault_secret_id ? await db.rpc('vault_get_secret', { secret_id: row.vault_secret_id }) : { data: null }
    const r = typeof secret === 'string' && secret ? await readCursorUsage(secret, { ...(o.fetch ? { fetch: o.fetch } : {}), now: () => now }) : ({ ok: false, error: 'no_secret' } as const)
    if (!r.ok) {
      failed++
      await db.from('byok_keys').update({ usage_read_at: now.toISOString(), usage_read_error: r.error }).eq('id', row.id)
      return
    }
    read++
    const before = storedUsage(row.usage_reading)
    const usage: CursorUsage = { ...r.usage, prev: before && before.resetAt === r.usage.resetAt ? { at: before.at, first: before.first, other: before.other } : null }
    const patch: Record<string, unknown> = { usage_reading: usage, usage_read_at: now.toISOString(), usage_read_error: null }
    if (onDemandRose(before, usage)) {
      // Billing past the plan: no new agent on it until it resets.
      onDemand.push(row.id)
      patch.exhausted_until = usage.resetAt ?? new Date(now.getTime() + 6 * 3_600_000).toISOString()
      patch.last_error = 'Its Cursor account started billing on-demand usage, so Mushi Mushi starts no new agent on it until its usage resets.'
    }
    const { error: upErr } = await db.from('byok_keys').update(patch).eq('id', row.id)
    if (upErr) ulog.warn('usage reading not stored', { keyId: row.id, err: upErr.message })
  }
  for (let i = 0; i < due.length; i += CONCURRENCY) await Promise.all(due.slice(i, i + CONCURRENCY).map(one))
  if (due.length) ulog.info('cursor-usage.refreshed', { read, failed, onDemand: onDemand.length })
  return { read, failed, onDemand }
}

/**
 * Each key's place in the owner's order and its last reading: the app's own
 * keys (tier 0) before its organization's (1) and universal keys (2), then
 * each key's priority. Keys the read cannot see keep their order at the end.
 */
export async function loadKeyCandidates(db: SupabaseClient, keyIds: readonly string[]): Promise<KeyCandidate[]> {
  if (!keyIds.length) return []
  const read = (cols: string) => db.from('byok_keys').select(cols).in('id', [...keyIds])
  let res = await read('id, priority, project_id, organization_id, usage_reading')
  if (missingColumn(res.error)) res = await read('id, priority, project_id, organization_id')
  const rows = new Map(((res.error ? [] : (res.data ?? [])) as unknown as Array<{ id: string; priority?: number | null; project_id?: string | null; organization_id?: string | null; usage_reading?: unknown }>).map((r) => [r.id, r]))
  return keyIds.map((id, i) => {
    const r = rows.get(id)
    if (!r) return { keyId: id, place: [9, i] as [number, number], usage: null }
    const tier = r.project_id ? 0 : r.organization_id ? 1 : 2
    return { keyId: id, place: [tier, typeof r.priority === 'number' ? r.priority : 100 + i] as [number, number], usage: storedUsage(r.usage_reading) }
  })
}
