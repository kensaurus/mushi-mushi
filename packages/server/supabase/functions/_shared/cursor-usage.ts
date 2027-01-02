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
 *            keys at the same place take turns (the one that paid longest ago
 *            goes next, #1417), then the earliest reset (unused usage is lost
 *            at the reset), then the most room.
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
  /** The reading before this one in the same cycle: when, and the used percents then. */
  prev?: { at: string; first: number | null; other: number | null } | null
  /**
   * How fast each pool is being used, in percent per millisecond, smoothed over about
   * PACE_SMOOTH_MS (smoothedRate). Cursor bills a run when it ends, so one run landing in a
   * 10-minute gap read as the day's rate and held spend-down back (2026-12-19: 44.9 points a
   * day from one 20-minute gap; 19 over the 70 minutes around it).
   */
  rate?: { first: number | null; other: number | null } | null
}

/** The span the pacing rate remembers: a reading's weight halves in about 2 hours. */
export const PACE_SMOOTH_MS = 3 * 3_600_000

/**
 * The smoothed use rate after a new reading (exponential moving average over PACE_SMOOTH_MS).
 * A new cycle, or no earlier reading, starts again from nothing; the first gap seeds it.
 */
export function smoothedRate(before: CursorUsage | null, next: CursorUsage): CursorUsage['rate'] {
  if (!before || before.resetAt !== next.resetAt) return null
  const dt = Date.parse(next.at) - Date.parse(before.at)
  if (!(dt > 0)) return before.rate ?? null
  const weight = 1 - Math.exp(-dt / PACE_SMOOTH_MS)
  const one = (now: number | null, then: number | null, old: number | null | undefined): number | null => {
    if (now === null || then === null) return old ?? null
    const step = Math.max(0, now - then) / dt
    return old === null || old === undefined ? step : weight * step + (1 - weight) * old
  }
  return { first: one(next.first, before.first, before.rate?.first), other: one(next.other, before.other, before.rate?.other) }
}

export const CURSOR_KEY_CAP = 98
/** A reading older than this is unknown. The spend-down cron refreshes them every 10 minutes. */
export const USAGE_STALE_MS = 40 * 60_000

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

/** A stored reading, checked (an older or hand-edited row reads as none). */
export function storedUsage(raw: unknown): CursorUsage | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.at !== 'string' || !Number.isFinite(Date.parse(r.at))) return null
  const od = r.onDemand as { enabled?: unknown; spentCents?: unknown } | null | undefined
  const prev = r.prev as { at?: unknown; first?: unknown; other?: unknown } | null | undefined
  const rate = r.rate as { first?: unknown; other?: unknown } | null | undefined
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
    rate: rate && typeof rate === 'object' ? { first: num(rate.first), other: num(rate.other) } : null,
  }
}

/** A reading fresh enough to route by. */
export function freshUsage(u: CursorUsage | null, now: Date): CursorUsage | null {
  return u && now.getTime() - Date.parse(u.at) <= USAGE_STALE_MS ? u : null
}

/** The pool a model bills on this account: its own first-party list when read, else Cursor's model families. */
export function poolForModel(model: string | null | undefined, u: CursorUsage | null): CursorPool {
  // A saved model may carry params ("grok-4.7?reasoning_effort=xhigh", parseCursorModelSpec): the id bills.
  const m = (model ?? '').split('?')[0]!.trim().toLowerCase()
  if (!m || m === 'auto' || m === 'default') return 'first'
  const list = u?.firstModels?.map((x) => x.toLowerCase())
  if (list) return list.some((x) => x === m || m.startsWith(`${x}-`) || x.startsWith(`${m}-`)) ? 'first' : 'other'
  return /^(?:composer|cursor-|grok-)/.test(m) ? 'first' : 'other'
}

export type KeyRoom =
  | { state: 'room'; headroom: number; billed: CursorPool; used: number }
  | { state: 'at_cap'; used: number }
  | { state: 'unknown' }

/** Where a key stops taking new work, per pool (used percent); set per key in Settings > AI keys. */
export interface KeyCaps {
  first: number
  other: number
}

/** A key's caps from its row: null columns take the default. */
export function capsOf(row: { usage_cap_first?: unknown; usage_cap_other?: unknown } | null | undefined): KeyCaps {
  const cap = (v: unknown) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN)
  const ok = (n: number) => Number.isFinite(n) && n >= 50 && n <= 100
  const f = cap(row?.usage_cap_first)
  const o = cap(row?.usage_cap_other)
  return { first: ok(f) ? f : CURSOR_KEY_CAP, other: ok(o) ? o : CURSOR_KEY_CAP }
}

/** Room left in the pool a run bills; a full first-party pool spills into Other. On-demand on: each cap drops a point. */
export function keyRoom(u: CursorUsage | null, pool: CursorPool, caps: KeyCaps = { first: CURSOR_KEY_CAP, other: CURSOR_KEY_CAP }): KeyRoom {
  if (!u) return { state: 'unknown' }
  const margin = u.onDemand?.enabled ? 1 : 0
  const cf = caps.first - margin
  const co = caps.other - margin
  const first = u.first ?? u.total
  const other = u.other ?? u.total
  if (pool === 'first' && first !== null) {
    if (first < cf) return { state: 'room', headroom: cf - first, billed: 'first', used: first }
    if (other !== null && other < co) return { state: 'room', headroom: co - other, billed: 'other', used: other }
    return { state: 'at_cap', used: first }
  }
  if (pool === 'other' && other !== null) return other < co ? { state: 'room', headroom: co - other, billed: 'other', used: other } : { state: 'at_cap', used: other }
  return { state: 'unknown' }
}

/**
 * The Cursor pool is past its cap but not used up: Cursor still bills it (it turns to the other pool
 * only at 100%), so a run counted on keyRoom's spill goes past the cap. 2026-12-16: six asks took a
 * key from 98.2 to 99.9 against its 97 while its other pool did not move.
 */
export function pastCapNotFull(u: CursorUsage | null, pool: CursorPool, caps: KeyCaps): boolean {
  const first = u?.first ?? u?.total ?? null
  return pool === 'first' && first !== null && first < 100 && first >= caps.first - (u?.onDemand?.enabled ? 1 : 0)
}

/**
 * Has this key reached the caps saved for it, for a run on `model`? Its Cursor pool pays until it is
 * used up, so a run never counts on the other pool before that. No reading, or no saved cap: no.
 */
export function pastSavedCap(row: { usage_reading?: unknown; usage_cap_first?: unknown; usage_cap_other?: unknown }, model: string | null, now: Date): boolean {
  if (row.usage_cap_first == null && row.usage_cap_other == null) return false
  const usage = freshUsage(storedUsage(row.usage_reading), now)
  const pool = poolForModel(model, usage)
  return keyRoom(usage, pool, capsOf(row)).state === 'at_cap' || pastCapNotFull(usage, pool, capsOf(row))
}

/** One key that may serve the app, in the owner's order: `place` is (pool tier, priority), lower first. */
export interface KeyCandidate {
  keyId: string
  place: [number, number]
  usage: CursorUsage | null
  /** The key's own caps (default 98 each). */
  caps?: KeyCaps
  /** When this key last paid for a cloud agent (`byok_keys.last_used_at`); null or absent = never. */
  lastPaidAt?: string | null
}

/**
 * The keys in the order a new agent tries them, and the ones set aside with
 * why. Keys with room first (owner's place, then whose turn it is, then
 * earliest reset, then most room), then keys with no reading (owner's place,
 * then whose turn it is). Turns never cross a place: an app's own key keeps
 * paying before its organization's, and an order someone set still wins.
 */
export function orderCursorKeys(cands: readonly KeyCandidate[], model: string | null | undefined, now: Date): { order: string[]; setAside: Map<string, string> } {
  const setAside = new Map<string, string>()
  const room: Array<{ c: KeyCandidate; headroom: number; reset: number; past: boolean }> = []
  const unknown: KeyCandidate[] = []
  for (const c of cands) {
    const u = freshUsage(c.usage, now)
    const pool = poolForModel(model, u)
    const r = keyRoom(u, pool, c.caps)
    if (r.state === 'room') room.push({ c, headroom: r.headroom, reset: u?.resetAt ? Date.parse(u.resetAt) : Infinity, past: pastCapNotFull(u, pool, c.caps ?? { first: CURSOR_KEY_CAP, other: CURSOR_KEY_CAP }) })
    else if (r.state === 'at_cap') setAside.set(c.keyId, `its account has used ${Math.round(r.used)}% of its plan`)
    else unknown.push(c)
  }
  const place = (a: KeyCandidate, b: KeyCandidate) => a.place[0] - b.place[0] || a.place[1] - b.place[1]
  const turn = (c: KeyCandidate) => (c.lastPaidAt && Number.isFinite(Date.parse(c.lastPaidAt)) ? Date.parse(c.lastPaidAt) : 0)
  // Two keys with no reset date compare as Infinity - Infinity (NaN), which falls through to the next rule.
  // A key past its cap pays only when no other key has room.
  room.sort((a, b) => Number(a.past) - Number(b.past) || place(a.c, b.c) || turn(a.c) - turn(b.c) || a.reset - b.reset || b.headroom - a.headroom || a.c.keyId.localeCompare(b.c.keyId))
  unknown.sort((a, b) => place(a, b) || turn(a) - turn(b))
  return { order: [...room.map((x) => x.c.keyId), ...unknown.map((c) => c.keyId)], setAside }
}

/**
 * Spend-down's end of window for a key: the date its owner typed, else its account's own reset from
 * the meter. A typed date that has passed while the meter shows a later reset was last cycle's: the
 * meter's reset is the end now. Cursor plans reset monthly, and on 2026-12-13 both of the owner's
 * keys still carried 11-19 / 11-21, so spend-down read "expired" with most of a cycle unspent.
 */
export function creditsEndFor(creditsExpireAt: string | null | undefined, u: CursorUsage | null, now: Date = new Date()): string | null {
  const reset = u?.resetAt ?? null
  if (!creditsExpireAt) return reset
  const typed = Date.parse(creditsExpireAt)
  if (reset && Number.isFinite(typed) && typed <= now.getTime() && Date.parse(reset) > typed) return reset
  return creditsExpireAt
}

/**
 * The same end, as a person reads it. A typed date is kept as the last second of that day (UTC), and the
 * meter knows the time: when both name one day, the meter's reset is the end. A key that ended within two days
 * read "3 days" (2027-01-02). For words only: spend-down keeps creditsEndFor, so an old reading never stops it.
 */
export function creditsEndShown(creditsExpireAt: string | null | undefined, u: CursorUsage | null, now: Date = new Date()): string | null {
  const end = creditsEndFor(creditsExpireAt, u, now)
  const reset = Date.parse(u?.resetAt ?? '')
  const at = Date.parse(end ?? '')
  const sameDay = reset > now.getTime() && reset < at && new Date(reset).toISOString().slice(0, 10) === new Date(at).toISOString().slice(0, 10)
  return sameDay ? u!.resetAt : end
}

/** What a key's usage settings may change to; a message says what is wrong. */
export interface UsageSettings {
  on?: boolean
  capFirst?: number | null
  capOther?: number | null
  reason?: string
}

/**
 * The body of PUT /v1/admin/byok/keys/:keyId/usage-meter, checked:
 * at least one setting; caps 50..100 (null = the default 98); turning the
 * meter on needs a reason of at least 5 characters, kept in the audit row
 * (the meter is off by default, ADR 0109).
 */
export function parseUsageSettings(raw: unknown): { ok: true; value: UsageSettings } | { ok: false; message: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'Send { on?, capFirst?, capOther?, reason? }.' }
  const b = raw as Record<string, unknown>
  const out: UsageSettings = {}
  if (b.on !== undefined) {
    if (typeof b.on !== 'boolean') return { ok: false, message: 'on must be true or false.' }
    out.on = b.on
  }
  for (const k of ['capFirst', 'capOther'] as const) {
    if (b[k] === undefined) continue
    const v = b[k]
    if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v < 50 || v > 100)) return { ok: false, message: 'Stop at a used percent from 50 to 100, or leave it empty for 98.' }
    out[k] = v === null ? null : Math.round((v as number) * 10) / 10
  }
  if (out.on === undefined && out.capFirst === undefined && out.capOther === undefined) return { ok: false, message: 'Change at least one setting.' }
  const reason = typeof b.reason === 'string' ? b.reason.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300) : ''
  if (out.on === true && reason.length < 5) return { ok: false, message: 'Say in a few words why Mushi Mushi may read the usage of this account. It goes in the audit log.' }
  if (reason) out.reason = reason
  return { ok: true, value: out }
}
