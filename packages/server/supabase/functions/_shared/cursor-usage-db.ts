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
 *          Both read the new columns with a fallback, so a database without
 *          migration 20261204620000 behaves as before.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { freshUsage, keyRoom, poolForModel, smoothedRate, storedUsage, type CursorPool, type CursorUsage, type KeyCaps } from './cursor-usage.ts'
import { storeMeasuredShares } from './model-router-meter.ts'

const ulog = log.child('cursor-usage')

const DAY_MS = 86_400_000
const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

/** Cursor's GetCurrentPeriodUsage answer, read defensively (legacy plans send both pools; unified plans one meter). */
export function parseCursorUsage(raw: unknown, at: Date): CursorUsage | null {
  if (!raw || typeof raw !== 'object') return null
  const d = raw as Record<string, unknown>
  const p = (d.planUsage && typeof d.planUsage === 'object' ? d.planUsage : null) as Record<string, unknown> | null
  if (!p) return null
  const first = num(p.autoPercentUsed)
  const other = num(p.apiPercentUsed)
  const total = num(p.totalPercentUsed)
  if (first === null && other === null && total === null) return null
  const s = (d.spendLimitUsage && typeof d.spendLimitUsage === 'object' ? d.spendLimitUsage : null) as Record<string, unknown> | null
  const limit = Math.max(num(s?.individualLimit) ?? 0, num(s?.pooledLimit) ?? 0)
  const spent = Math.max(num(s?.individualUsed) ?? 0, num(s?.totalSpend) ?? 0)
  const reset = num(d.billingCycleEnd)
  const models = Array.isArray(d.autoBucketModels) ? (d.autoBucketModels as unknown[]).filter((m): m is string => typeof m === 'string' && m.length <= 80).slice(0, 200) : null
  const planName = (d.planInfo as { planName?: unknown } | undefined)?.planName ?? d.planName
  return {
    at: at.toISOString(),
    first,
    other,
    total,
    resetAt: reset !== null && reset > 0 ? new Date(reset).toISOString() : null,
    onDemand: s ? { enabled: limit > 0, spentCents: spent } : null,
    firstModels: models && models.length ? models : null,
    plan: typeof planName === 'string' ? planName.slice(0, 40) : null,
  }
}

/** True when on-demand spend went up since the last reading of the same cycle: the account is billing past its plan. */
export function onDemandRose(prev: CursorUsage | null, next: CursorUsage): boolean {
  if (!prev || prev.resetAt !== next.resetAt) return false
  return (next.onDemand?.spentCents ?? 0) > (prev.onDemand?.spentCents ?? 0)
}

export type SpendDownPace = { state: 'go' } | { state: 'at_cap' | 'ahead'; why: string }

/**
 * Spend-down pacing for one account (ADR 0109): stop at its cap; hold a tick
 * when it is using its plan faster than it needs to reach the cap by its
 * reset (1.5× the straight line); otherwise go. No reading: go (the daily
 * count limit and Cursor's refusal still apply, as before).
 */
export function spendDownPace(u: CursorUsage | null, pool: CursorPool, now: Date, caps: KeyCaps = { first: 98, other: 98 }): SpendDownPace {
  const fresh = freshUsage(u, now)
  if (!fresh) return { state: 'go' }
  const r = keyRoom(fresh, pool, caps)
  if (r.state === 'at_cap') return { state: 'at_cap', why: `Its account has used ${Math.round(r.used)}% of its plan (this key stops at ${pool === 'other' ? caps.other : caps.first}%).` }
  if (r.state !== 'room' || !fresh.resetAt || !fresh.prev) return { state: 'go' }
  const left = Date.parse(fresh.resetAt) - now.getTime()
  if (left <= 0) return { state: 'go' }
  // The smoothed rate (smoothedRate); a reading stored before it existed falls back to the last gap.
  const smoothed = r.billed === 'other' ? fresh.rate?.other : fresh.rate?.first
  let rate: number
  if (typeof smoothed === 'number') rate = smoothed
  else {
    const dt = Date.parse(fresh.at) - Date.parse(fresh.prev.at)
    const before = r.billed === 'other' ? fresh.prev.other : fresh.prev.first
    if (dt <= 0 || before === null) return { state: 'go' }
    rate = (r.used - before) / dt
  }
  const target = r.headroom / left
  if (rate > 1.5 * target) {
    const perDay = (n: number) => `${(n * DAY_MS).toFixed(1)} points a day`
    return { state: 'ahead', why: `Its account is spending ${perDay(rate)}; ${perDay(target)} reaches its cap by its reset, so this tick waits.` }
  }
  return { state: 'go' }
}
/**
 * The model spend-down runs on a pool its key's own model does not bill (spendDownPlan). One step
 * below the top effort (2026-12-14, CursorBench 4.1): Grok 4.7 xhigh used about twice the tokens
 * of high for 2.6 points; Opus 5.5 high wrote the widest diffs the fix review held, medium scores
 * 50% on about 70% of the tokens. A held draft spends a place under the ask cap and ships nothing.
 */
export const SPEND_DOWN_POOL_MODEL: Readonly<Record<CursorPool, string>> = {
  first: 'grok-4.7?reasoning_effort=high&context=500k',
  other: 'claude-opus-5-5?effort=medium&context=1m',
}

/**
 * Which pool and model one spend-down tick runs on. Cursor plans have two pools ("Cursor models" and
 * "Other models"); a key's own model bills only one, so the other one expired unspent (2026-12-13:
 * the owner's accounts at 5.6% and 0% Other). With a fresh reading of an account that cannot bill
 * past its plan (on-demand off), the tick takes the pool with more room among those not ahead of
 * pace or at their cap (each pool's cap is the key's own, Settings > AI keys); the key's model on its
 * own pool, SPEND_DOWN_POOL_MODEL on the other. Without such a reading: the key's model, as before.
 */
export function spendDownPlan(
  model: string | null | undefined,
  u: CursorUsage | null,
  now: Date,
  caps: KeyCaps = { first: 98, other: 98 },
): { pace: SpendDownPace; model: string | null; pool: CursorPool } {
  const own = poolForModel(model, u)
  const ownPace = spendDownPace(u, own, now, caps)
  const fresh = freshUsage(u, now)
  if (!fresh || fresh.onDemand?.enabled !== false) return { pace: ownPace, model: model ?? null, pool: own }
  const room = (p: CursorPool) => {
    const used = p === 'first' ? (fresh.first ?? fresh.total) : (fresh.other ?? fresh.total)
    return used === null ? 0 : (p === 'first' ? caps.first : caps.other) - used
  }
  const other: CursorPool = own === 'first' ? 'other' : 'first'
  const options = ([[own, ownPace], [other, spendDownPace(u, other, now, caps)]] as const)
    .filter(([p, pace]) => pace.state === 'go' && room(p) > 0)
    .sort((a, b) => room(b[0]) - room(a[0]))
  const pick = options[0]
  if (!pick) return { pace: ownPace, model: model ?? null, pool: own }
  const [pool, pace] = pick
  return { pace, model: pool === own ? (model ?? null) : SPEND_DOWN_POOL_MODEL[pool], pool }
}

const CURSOR_API = 'https://api2.cursor.sh'
/** A reading younger than this is not read again. */
export const USAGE_REFRESH_MS = 10 * 60_000
/** At most this many keys a tick (Cursor allows 20 calls a minute per user; each read is two calls on that user's key). */
const KEYS_PER_TICK = 40
const CONCURRENCY = 4
/** One read (both calls) gives up after this long. */
const READ_TIMEOUT_MS = 8_000
/**
 * The whole refresh gives up after this long, so it never eats the spend-down
 * tick it runs before: keys not reached are read on the next tick (10 minutes).
 */
const REFRESH_DEADLINE_MS = 25_000

type FetchFn = (url: string, init: RequestInit) => Promise<Response>
export type UsageReadError = 'refused' | 'rate_limited' | 'unavailable' | 'unreadable' | 'no_secret'

const missingColumn = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === '42703' || e.code === 'PGRST204' || /column .* does not exist|Could not find the .* column/i.test(e.message ?? ''))

/** One meter read on one user API key. The key goes only to Cursor; nothing of it is logged. */
export async function readCursorUsage(key: string, o: { fetch?: FetchFn; now?: () => Date; timeoutMs?: number } = {}): Promise<{ ok: true; usage: CursorUsage } | { ok: false; error: UsageReadError }> {
  const f = o.fetch ?? fetch
  const now = o.now ?? (() => new Date())
  const signal = AbortSignal.timeout(o.timeoutMs ?? READ_TIMEOUT_MS)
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
  usage_cap_first?: unknown
  usage_cap_other?: unknown
}

/** Read the meters that are due. Returns what it did, for the tick's log line. */
export async function refreshCursorUsage(
  db: SupabaseClient,
  o: { fetch?: FetchFn; now?: Date; timeoutMs?: number; deadlineMs?: number } = {},
): Promise<{ read: number; failed: number; onDemand: string[]; deferred?: number; skipped?: string }> {
  const now = o.now ?? new Date()
  const started = Date.now()
  const deadline = o.deadlineMs ?? REFRESH_DEADLINE_MS
  const { data, error } = await db
    .from('byok_keys')
    .select('id, vault_secret_id, usage_reading, usage_read_at, usage_cap_first, usage_cap_other')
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
    const r = typeof secret === 'string' && secret ? await readCursorUsage(secret, { ...(o.fetch ? { fetch: o.fetch } : {}), now: () => now, timeoutMs: o.timeoutMs ?? READ_TIMEOUT_MS }) : ({ ok: false, error: 'no_secret' } as const)
    if (!r.ok) {
      failed++
      await db.from('byok_keys').update({ usage_read_at: now.toISOString(), usage_read_error: r.error }).eq('id', row.id)
      return
    }
    read++
    const before = storedUsage(row.usage_reading)
    const usage: CursorUsage = { ...r.usage, prev: before && before.resetAt === r.usage.resetAt ? { at: before.at, first: before.first, other: before.other } : null }
    usage.rate = smoothedRate(before, usage)
    const patch: Record<string, unknown> = { usage_reading: usage, usage_read_at: now.toISOString(), usage_read_error: null }
    if (onDemandRose(before, usage)) {
      // Billing past the plan: no new agent on it until it resets.
      onDemand.push(row.id)
      patch.exhausted_until = usage.resetAt ?? new Date(now.getTime() + 6 * 3_600_000).toISOString()
      patch.last_error = 'Its Cursor account started billing on-demand usage, so Mushi Mushi starts no new agent on it until its usage resets.'
    }
    const { error: upErr } = await db.from('byok_keys').update(patch).eq('id', row.id)
    if (upErr) ulog.warn('usage reading not stored', { keyId: row.id, err: errorForLog(upErr) })
    // The role router's measured cost (ADR 0140): routed runs that ended since the last reading
    // share its rise. Best effort; before the router's migration it finds nothing.
    else await storeMeasuredShares(db, row.id, before, usage, row).catch(() => 0)
  }
  let deferred = 0
  for (let i = 0; i < due.length; i += CONCURRENCY) {
    // The first batch always runs, so every tick reads something however slow the start was.
    if (i > 0 && Date.now() - started >= deadline) {
      deferred = due.length - i
      break
    }
    await Promise.all(due.slice(i, i + CONCURRENCY).map(one))
  }
  if (due.length) ulog.info('cursor-usage.refreshed', { read, failed, onDemand: onDemand.length, deferred })
  return { read, failed, onDemand, ...(deferred ? { deferred } : {}) }
}
