import { consoleDate } from './format'
/**
 * FILE: apps/admin/src/lib/creditPlan.ts
 * PURPOSE: The arithmetic behind /credits ("Spend credits"): how many days a
 *          key's credits have left, and how much of a Firecrawl balance the
 *          site watches will use before it resets, so the page can say what
 *          would go unused. Pure, so the page and its tests share it.
 */

const DAY_MS = 86_400_000

/** Whole days from `now` until `until` (rounded up); null when unknown, 0 once past. */
function daysLeft(until: string | null | undefined, now: Date): number | null {
  if (!until) return null
  const t = Date.parse(until)
  if (!Number.isFinite(t)) return null
  return Math.max(0, Math.ceil((t - now.getTime()) / DAY_MS))
}

/**
 * Whole hours left, rounded the way the server's worker flag says them (durationText: minutes
 * rounded, then hours floored), so a card and the flag above it give the same number
 * (2026-11-19: "expires in 32 h" in the flag beside "2 days" on the card).
 */
function hoursLeft(until: string | null | undefined, now: Date): number | null {
  if (!until) return null
  const t = Date.parse(until)
  if (!Number.isFinite(t)) return null
  return Math.max(0, Math.floor(Math.round((t - now.getTime()) / 60_000) / 60))
}

/**
 * How long a person really has: whole hours under two days, else the whole days that are left. Rounding up
 * said "3 days" for two days and a few hours (2027-01-02). Null when unknown; 0 h once past.
 */
export function timeLeft(until: string | null | undefined, now: Date): TimeLeft | null {
  const hours = hoursLeft(until, now)
  if (hours == null) return null
  return hours < 48 ? { n: hours, unit: hours <= 1 ? 'hour' : 'hours' } : { n: Math.floor(hours / 24), unit: 'days' }
}

export interface TimeLeft {
  n: number
  unit: 'hour' | 'hours' | 'days'
}

/** "47 hours", "5 days", "under 1 hour". */
export const timeLeftWords = (t: TimeLeft): string => (t.n === 0 ? 'under 1 hour' : `${t.n} ${t.unit}`)

/**
 * "crsr_7cb4a9e...e96d" → "crsr_…e96d": the long hint wrapped mid-key in the card title
 * (2026-11-19). Hints in another shape are kept.
 */
export function shortKeyHint(hint: string): string {
  const m = /^([A-Za-z]+_)[A-Za-z0-9]*(?:\.\.\.|…)([A-Za-z0-9]{2,6})$/.exec(hint.trim())
  return m ? `${m[1]}…${m[2]}` : hint
}

export interface WatchCost {
  status: string
  page_limit: number
  /** Firecrawl's own estimate for the monitor; null before it gave one. */
  estimated_credits_per_month: number | null
}

/**
 * Credits a day across the active watches. Firecrawl's estimate when it gave
 * one, else the upper bound the watch card quotes (2 credits a page a day).
 */
function watchCreditsPerDay(watches: WatchCost[]): number {
  return watches
    .filter((w) => w.status === 'active')
    .reduce((sum, w) => sum + (w.estimated_credits_per_month ?? w.page_limit * 60) / 30, 0)
}

export interface AuditCost {
  enabled: boolean
  page_limit: number
  cadence_days: number
  /** Credits the last run used (Firecrawl's count), when known. */
  last_summary?: { credits?: number | null; pages?: number } | null
}

/**
 * Credits a day across enabled site audits (ADR 0040): one credit a page per
 * run plus the map call, spread over the cadence. The last run's real count
 * when there is one, else the page limit.
 */
function auditCreditsPerDay(audits: AuditCost[]): number {
  return audits
    .filter((a) => a.enabled)
    .reduce((sum, a) => sum + ((a.last_summary?.credits ?? a.page_limit) + 1) / Math.max(1, a.cadence_days), 0)
}

/** A search rank check reads 20 results (2 credits per 10) per keyword, weekly. */
const RANK_CREDITS_PER_KEYWORD_WEEK = 4

export interface FirecrawlPace {
  perDay: number
  days: number | null
  /** What the watches will use before the reset; null when the reset date is unknown. */
  projected: number | null
  /** Credits left over at the reset at this pace; null when unknown. */
  unused: number | null
}

export function firecrawlPace(input: {
  remaining: number | null
  periodEnd: string | null
  watches: WatchCost[]
  audits?: AuditCost[]
  rankKeywords?: number
  now: Date
}): FirecrawlPace {
  const perDay =
    watchCreditsPerDay(input.watches) + auditCreditsPerDay(input.audits ?? []) + ((input.rankKeywords ?? 0) * RANK_CREDITS_PER_KEYWORD_WEEK) / 7
  const days = daysLeft(input.periodEnd, input.now)
  const projected = days == null ? null : Math.round(perDay * days)
  const unused = projected == null || input.remaining == null ? null : Math.max(0, input.remaining - projected)
  return { perDay, days, projected, unused }
}

/** "about 1,000 a day · about 11,000 before Nov 3 · about 53,000 would go unused" */
export function paceLine(pace: FirecrawlPace, periodEnd: string | null): string {
  const n = (v: number) => Math.round(v).toLocaleString()
  if (pace.perDay === 0) return 'Nothing is watched, audited or rank-checked, so nothing is spent.'
  const parts = [`Watches, audits and rank checks use about ${n(pace.perDay)} a day`]
  if (pace.projected != null && periodEnd) parts.push(`about ${n(pace.projected)} before ${shortDate(periodEnd)}`)
  if (pace.unused != null) parts.push(pace.unused > 0 ? `about ${n(pace.unused)} would go unused` : 'the balance runs out first')
  return `${parts.join(' · ')}.`
}

function shortDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : consoleDate(d, { timeZone: 'UTC' })
}

/** "4 Jan 16:38" in the reader's own time, or "the end of 4 Jan" when only a day was typed (kept as its last second, UTC). */
function endWords(iso: string): string {
  return iso.slice(11, 16) === '23:59' ? `the end of ${shortDate(iso)}` : consoleDate(iso, { time: true })
}

/**
 * When a Cursor key's credit ends: the server's date, which rolls one typed for a past month to
 * Cursor's own reset, else the typed one. On 2026-12-20 a key being spent read "until 21 Nov" here
 * and "Credits ended" on Spend credits. Null when no date was typed.
 */
export function creditsEnd(k: { creditsExpireAt: string | null; creditsEndAt?: string | null }): string | null {
  return k.creditsExpireAt ? (k.creditsEndAt ?? k.creditsExpireAt) : null
}

/** The Cursor key fields the countdown reads (a subset of SpendDownKeyStatus). */
export interface CountdownCursorKey {
  id: string
  label: string | null
  keyHint: string | null
  enabled: boolean
  creditsExpireAt: string | null
  /** Absent from a server older than this console. */
  creditsEndAt?: string | null
  dailyLimit: number
  dispatchedToday: number
  state: string
  scoreboard?: { days: number; totals: { runs: number } } | null
}

/**
 * A Cursor key whose credit end date has passed. That is about its free
 * credits, not the key: the key itself can still work (Integrations checks it).
 */
function cursorCreditsEnded(k: Pick<CountdownCursorKey, 'creditsExpireAt' | 'creditsEndAt' | 'state'>, now: Date): boolean {
  if (k.state === 'expired') return true
  return Boolean(creditsEnd(k)) && daysLeft(creditsEnd(k), now) === 0
}

/**
 * The one sentence Spend credits and Integrations both show when some Cursor
 * keys' credits ended (live walk 2026-12-01: Spend credits listed two keys
 * "Expired" while Integrations said Cursor "Working"; both were right, and
 * nothing said so). Null when no key's credits ended.
 */
export function cursorCreditsEndedNote(
  keys: ReadonlyArray<Pick<CountdownCursorKey, 'creditsExpireAt' | 'creditsEndAt' | 'state'> & { status?: string | null }>,
  now: Date,
): string | null {
  const ended = keys.filter((k) => cursorCreditsEnded(k, now)).length
  if (ended === 0) return null
  const current = keys.filter((k) => !cursorCreditsEnded(k, now) && k.state !== 'key_unusable' && (k.status ?? 'active') === 'active').length
  const which = ended === 1 ? '1 old Cursor key' : `${ended} old Cursor keys`
  return current > 0
    ? `The free credits on ${which} ended. The current key works, so fixes still run.`
    : `The free credits on ${which} ended. A key can keep working after its credits end; Integrations shows whether it does.`
}

/** One key's countdown card on /credits: time left, and what is used vs left. */
export interface CreditCountdown {
  id: string
  provider: 'cursor' | 'firecrawl'
  name: string
  /** Calendar days it still touches, rounded up: 0 once past. For the sums; a person reads `left`. */
  daysLeft: number
  /** "32 h" under two days, like the worker flag; then whole days. */
  left: TimeLeft
  /** "4 Jan 16:38", "the end of 4 Jan", or for Firecrawl "31 Oct" */
  date: string
  verb: 'expires' | 'resets'
  /** The bar: how much of `of` is used. Cursor counts today's fixes against the daily limit. */
  used: number
  of: number | null
  usedLine: string
  /** The bar's label when it differs from usedLine. */
  meterLabel?: string
  leftLine: string
  /** A Cursor key with an expiry date and spend-down off: its credits are not fixing bugs. */
  idle: boolean
  tone: 'ok' | 'warn' | 'danger' | 'neutral'
  /** Firecrawl only: the day the balance runs out at today's pace, when that is before the reset. */
  runsOut?: string | null
}

function n(v: number): string {
  return Math.round(v).toLocaleString()
}

/**
 * Every key with a date its credits lapse, soonest first. Cursor shares no
 * balance (ADR 0028: count, not dollars), so a Cursor card counts fixes:
 * sent today against the daily limit, and how many more the limit allows
 * before the date. Firecrawl reports a real balance.
 */
export function creditCountdowns(input: {
  cursorKeys: readonly CountdownCursorKey[]
  firecrawl: { remaining: number | null; limit: number | null; periodEnd: string | null } | null
  /**
   * Set when the fix agents are out of credits (lib/agentCredits.ts). Then a
   * Cursor card says so instead of "Room for up to 440 more fixes", and no
   * key reads as idle: spend-down cannot spend credits that are gone
   * (console audit 2026-11-11).
   */
  outOfCredits?: { backAt: string | null } | null
  /**
   * What the watches, audits and rank checks use (firecrawlPace, the pace line lower on the page).
   * When the balance runs out before the reset, the Firecrawl card says when, in amber: it showed
   * a green bar and "credits left until the reset" above "the balance runs out first" (scorecard C4).
   */
  firecrawlPace?: Pick<FirecrawlPace, 'perDay' | 'unused'> | null
  now: Date
}): CreditCountdown[] {
  const out: CreditCountdown[] = []
  for (const k of input.cursorKeys) {
    const end = creditsEnd(k)
    const days = daysLeft(end, input.now)
    if (days == null || !end) continue
    const expired = days === 0 || k.state === 'expired'
    if (input.outOfCredits && !expired) {
      out.push({
        id: k.id,
        provider: 'cursor',
        name: `Cursor${k.label ? ` · ${k.label}` : ''}${k.keyHint ? ` (${shortKeyHint(k.keyHint)})` : ''}`,
        daysLeft: days,
        left: timeLeft(end, input.now)!,
        date: shortDate(end),
        verb: 'resets',
        used: 0,
        of: null,
        usedLine: 'Out of credits: Cursor refused the last fix runs.',
        leftLine: `No fix can start on this key until ${endWords(end)}.`,
        idle: false,
        tone: 'danger',
      })
      continue
    }
    const idle = !expired && !k.enabled
    const week = k.scoreboard && k.scoreboard.totals.runs > 0 ? ` · ${n(k.scoreboard.totals.runs)} in the last ${k.scoreboard.days} days` : ''
    const room = Math.max(0, k.dailyLimit * days - k.dispatchedToday)
    out.push({
      id: k.id,
      provider: 'cursor',
      name: `Cursor${k.label ? ` · ${k.label}` : ''}${k.keyHint ? ` (${shortKeyHint(k.keyHint)})` : ''}`,
      daysLeft: days,
      left: timeLeft(end, input.now)!,
      date: endWords(end),
      verb: 'expires',
      used: k.dispatchedToday,
      of: k.dailyLimit,
      usedLine: `${n(k.dispatchedToday)} of ${n(k.dailyLimit)} fixes sent today${week}`,
      // Spend-down off is said once, by the status line's nudge (2026-11-19: four times on the
      // page), so an idle card adds no line of its own.
      leftLine: expired
        ? 'These credits have ended. The key itself may still work.'
        : idle
          ? ''
          : `Room for up to ${n(room)} more fixes before they expire.`,
      idle,
      tone: expired ? 'neutral' : idle ? (days <= 3 ? 'danger' : 'warn') : 'ok',
    })
  }
  const fc = input.firecrawl
  const fcDays = daysLeft(fc?.periodEnd, input.now)
  if (fc && fc.periodEnd && fcDays != null && fc.remaining != null) {
    const used = fc.limit != null ? Math.max(0, fc.limit - fc.remaining) : 0
    const pace = input.firecrawlPace
    const short = pace != null && pace.unused === 0 && pace.perDay > 0
    const runsOut = short ? shortDate(new Date(input.now.getTime() + (fc.remaining / pace.perDay) * DAY_MS).toISOString()) : null
    out.push({
      id: 'firecrawl',
      provider: 'firecrawl',
      name: 'Firecrawl',
      daysLeft: fcDays,
      left: timeLeft(fc.periodEnd, input.now)!,
      date: shortDate(fc.periodEnd),
      verb: 'resets',
      used,
      of: fc.limit,
      // One credits line: "37,044 of 100,000 used" and "62,956 left" said the same fact twice.
      // The balance stays; the bar keeps the used count as its label.
      usedLine: `${n(fc.remaining)} credits left until the reset.`,
      meterLabel: fc.limit != null ? `${n(used)} of ${n(fc.limit)} credits used` : undefined,
      leftLine: runsOut ? `At about ${n(pace!.perDay)} a day, they run out about ${runsOut}, before the reset.` : '',
      idle: false,
      tone: runsOut ? 'warn' : 'ok',
      runsOut,
    })
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft)
}

/** "expires 28 Oct (5 days)", "expires 4 Jan (47 h)", "expired", or null without a date. */
export function expiryLabel(until: string | null | undefined, now: Date, verb = 'expires'): string | null {
  const days = daysLeft(until, now)
  if (days == null || !until) return null
  if (days === 0) return verb === 'expires' ? 'expired' : `${verb} today`
  return `${verb} ${shortDate(until)} (${timeLeftWords(timeLeft(until, now)!)})`
}
