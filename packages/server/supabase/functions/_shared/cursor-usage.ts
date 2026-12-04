// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/cursor-usage.ts
 * PURPOSE: Which Cursor key a new cloud agent bills, by what each key's
 *          account still has (ADR 0109): the same rules a local worker uses
 *          for its accounts (packages/cli/src/worker/cursor-accounts.ts),
 *          applied to the keys in Settings → AI keys.
 *
 *          - The meter is Cursor's own dashboard call (exchange the user API
 *            key for a token, then GetCurrentPeriodUsage). Cursor does not
 *            document it, so a failed or odd answer is "unknown", never room.
 *          - Order: the owner's (the app's own key before its organization's
 *            and universal keys, ADR 0023/0031, then each key's priority);
 *            keys at the same place go by the earliest reset (unused usage is
 *            lost at the reset), then the most room.
 *          - A key whose pool is at its cap is set aside; with on-demand
 *            billing on the cap drops by a point; a key whose on-demand spend
 *            rose is set aside until its reset (cursor-usage-db.ts marks it).
 *          - A key with no reading comes after every key with room, in the
 *            owner's order (as before ADR 0109): the refusal path
 *            (exhausted_until) still sets it aside when Cursor says it is spent.
 *
 * Pure: no Deno globals, no npm: specifiers, so vitest imports it directly.
 */

export type CursorPool = 'first' | 'other'

/** One meter reading as stored in `byok_keys.usage_reading`. Percents are used percent; null = not sent. */
export interface CursorUsage {
  at: string
  first: number | null
  other: number | null
  total: number | null
  /** When the included usage resets (ISO). */
  resetAt: string | null
  onDemand: { enabled: boolean; spentCents: number } | null
  firstModels: string[] | null
  plan: string | null
  /** The reading before this one in the same cycle (for pacing): when, and the used percents then. */
  prev?: { at: string; first: number | null; other: number | null } | null
}

export const CURSOR_KEY_CAP = 98
/** A reading older than this is unknown. The spend-down cron refreshes them every 10 minutes. */
export const USAGE_STALE_MS = 40 * 60_000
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

/** A stored reading, checked (an older or hand-edited row reads as none). */
export function storedUsage(raw: unknown): CursorUsage | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.at !== 'string' || !Number.isFinite(Date.parse(r.at))) return null
  const od = r.onDemand as { enabled?: unknown; spentCents?: unknown } | null | undefined
  const prev = r.prev as { at?: unknown; first?: unknown; other?: unknown } | null | undefined
  return {
    at: r.at,
    first: num(r.first),
    other: num(r.other),
    total: num(r.total),
    resetAt: typeof r.resetAt === 'string' && Number.isFinite(Date.parse(r.resetAt)) ? r.resetAt : null,
    onDemand: od && typeof od.enabled === 'boolean' ? { enabled: od.enabled, spentCents: num(od.spentCents) ?? 0 } : null,
    firstModels: Array.isArray(r.firstModels) ? (r.firstModels as unknown[]).filter((m): m is string => typeof m === 'string') : null,
    plan: typeof r.plan === 'string' ? r.plan : null,
    prev: prev && typeof prev.at === 'string' ? { at: prev.at, first: num(prev.first), other: num(prev.other) } : null,
  }
}

/** A reading fresh enough to route by. */
export function freshUsage(u: CursorUsage | null, now: Date): CursorUsage | null {
  return u && now.getTime() - Date.parse(u.at) <= USAGE_STALE_MS ? u : null
}

/** The pool a model bills on this account: its own first-party list when read, else Cursor's model families. */
export function poolForModel(model: string | null | undefined, u: CursorUsage | null): CursorPool {
  const m = (model ?? '').trim().toLowerCase()
  if (!m || m === 'auto' || m === 'default') return 'first'
  const list = u?.firstModels?.map((x) => x.toLowerCase())
  if (list) return list.some((x) => x === m || m.startsWith(`${x}-`) || x.startsWith(`${m}-`)) ? 'first' : 'other'
  return /^(?:composer|cursor-|grok-)/.test(m) ? 'first' : 'other'
}

export type KeyRoom =
  | { state: 'room'; headroom: number; billed: CursorPool; used: number }
  | { state: 'at_cap'; used: number }
  | { state: 'unknown' }

/** Room left in the pool a run bills; a full first-party pool spills into Other. On-demand on: the cap drops a point. */
export function keyRoom(u: CursorUsage | null, pool: CursorPool, cap = CURSOR_KEY_CAP): KeyRoom {
  if (!u) return { state: 'unknown' }
  const c = cap - (u.onDemand?.enabled ? 1 : 0)
  const first = u.first ?? u.total
  const other = u.other ?? u.total
  if (pool === 'first' && first !== null) {
    if (first < c) return { state: 'room', headroom: c - first, billed: 'first', used: first }
    if (other !== null && other < c) return { state: 'room', headroom: c - other, billed: 'other', used: other }
    return { state: 'at_cap', used: first }
  }
  if (pool === 'other' && other !== null) return other < c ? { state: 'room', headroom: c - other, billed: 'other', used: other } : { state: 'at_cap', used: other }
  return { state: 'unknown' }
}

/** True when on-demand spend went up since the last reading of the same cycle: the account is billing past its plan. */
export function onDemandRose(prev: CursorUsage | null, next: CursorUsage): boolean {
  if (!prev || prev.resetAt !== next.resetAt) return false
  return (next.onDemand?.spentCents ?? 0) > (prev.onDemand?.spentCents ?? 0)
}

/** One key that may serve the app, in the owner's order: `place` is (pool tier, priority), lower first. */
export interface KeyCandidate {
  keyId: string
  place: [number, number]
  usage: CursorUsage | null
}

/**
 * The keys in the order a new agent tries them, and the ones set aside with
 * why. Keys with room first (owner's place, then earliest reset, then most
 * room), then keys with no reading in the owner's order.
 */
export function orderCursorKeys(cands: readonly KeyCandidate[], model: string | null | undefined, now: Date): { order: string[]; setAside: Map<string, string> } {
  const setAside = new Map<string, string>()
  const room: Array<{ c: KeyCandidate; headroom: number; reset: number }> = []
  const unknown: KeyCandidate[] = []
  for (const c of cands) {
    const u = freshUsage(c.usage, now)
    const r = keyRoom(u, poolForModel(model, u))
    if (r.state === 'room') room.push({ c, headroom: r.headroom, reset: u?.resetAt ? Date.parse(u.resetAt) : Infinity })
    else if (r.state === 'at_cap') setAside.set(c.keyId, `its account has used ${Math.round(r.used)}% of its plan`)
    else unknown.push(c)
  }
  const place = (a: KeyCandidate, b: KeyCandidate) => a.place[0] - b.place[0] || a.place[1] - b.place[1]
  room.sort((a, b) => place(a.c, b.c) || a.reset - b.reset || b.headroom - a.headroom || a.c.keyId.localeCompare(b.c.keyId))
  unknown.sort(place)
  return { order: [...room.map((x) => x.c.keyId), ...unknown.map((c) => c.keyId)], setAside }
}

/** Spend-down's end of window for a key: the date its owner typed, else its account's own reset from the meter. */
export function creditsEndFor(creditsExpireAt: string | null | undefined, u: CursorUsage | null): string | null {
  if (creditsExpireAt) return creditsExpireAt
  return u?.resetAt ?? null
}

export type SpendDownPace = { state: 'go' } | { state: 'at_cap' | 'ahead'; why: string }

/**
 * Spend-down pacing for one account (ADR 0109): stop at its cap; hold a tick
 * when it is using its plan faster than it needs to reach the cap by its
 * reset (1.5× the straight line); otherwise go. No reading: go (the daily
 * count limit and Cursor's refusal still apply, as before).
 */
export function spendDownPace(u: CursorUsage | null, pool: CursorPool, now: Date, cap = CURSOR_KEY_CAP): SpendDownPace {
  const fresh = freshUsage(u, now)
  if (!fresh) return { state: 'go' }
  const r = keyRoom(fresh, pool, cap)
  if (r.state === 'at_cap') return { state: 'at_cap', why: `Its account has used ${Math.round(r.used)}% of its plan (spend-down stops at ${cap}%).` }
  if (r.state !== 'room' || !fresh.resetAt || !fresh.prev) return { state: 'go' }
  const left = Date.parse(fresh.resetAt) - now.getTime()
  const dt = Date.parse(fresh.at) - Date.parse(fresh.prev.at)
  const before = r.billed === 'other' ? fresh.prev.other : fresh.prev.first
  if (left <= 0 || dt <= 0 || before === null) return { state: 'go' }
  const rate = (r.used - before) / dt
  const target = r.headroom / left
  if (rate > 1.5 * target) {
    const perDay = (n: number) => `${(n * DAY_MS).toFixed(1)} points a day`
    return { state: 'ahead', why: `Its account is spending ${perDay(rate)}; ${perDay(target)} reaches its cap by its reset, so this tick waits.` }
  }
  return { state: 'go' }
}
