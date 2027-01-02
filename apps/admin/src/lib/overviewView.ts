/**
 * FILE: apps/admin/src/lib/overviewView.ts
 * PURPOSE: Home → Overview card states: which state a project card is in,
 *          its badge word and colour, and the order cards sort in. Pure, so
 *          the page's states are tested without rendering it.
 */

import type { BadgeTone } from '../components/ui'
import { heartbeatStateFromTimestamp } from './heartbeat'

/** The counts a card's state is read from (the portfolio RPC row). */
export interface OverviewCardCounts {
  critical_reports: number
  open_reports: number
  sessions_7d: number
  /** `undefined` = an older RPC without the column; `null` = never seen. */
  last_seen_at?: string | null
  /** "Count visits" is off for the app: its session count says nothing. Absent on an older server. */
  visits_off?: boolean
}

export type HealthTone = 'critical' | 'not-connected' | 'silent' | 'warn' | 'quiet' | 'ok'

/**
 * A project with no heartbeat used to fall through to `ok` and render a green
 * "Healthy" badge — the never-connected case looked identical to the perfectly
 * healthy one. Connectivity is now checked before the quiet-and-fine path.
 *
 * Critical reports still outrank connectivity: a project with live critical
 * bugs is the more urgent thing to say, and reports only exist if something
 * connected at some point anyway.
 */
export function healthToneFor(card: OverviewCardCounts): HealthTone {
  if (card.critical_reports > 0) return 'critical'

  const heartbeat = heartbeatStateFromTimestamp(card.last_seen_at)
  if (heartbeat === 'never') return 'not-connected'
  if (heartbeat === 'dead') return 'silent'

  // One open bug is enough: under six, the card stood green "OK" or said nothing beside it.
  if (card.open_reports > 0) return 'warn'
  // No user sessions this week is not evidence of health: a project nobody
  // used for 7 days rendered the same green "Healthy" as a busy one.
  // With "Count visits" off nobody counted, so there is nothing to call healthy either.
  if (card.visits_off || card.sessions_7d === 0) return 'quiet'
  return 'ok'
}

export const HEALTH_RANK: Record<HealthTone, number> = {
  critical: 0,
  'not-connected': 1,
  silent: 2,
  warn: 3,
  quiet: 4,
  ok: 5,
}

/**
 * One name and one colour per state (round-2 sweep 2026-11-18). "Silent"
 * (amber) and "Quiet" (grey) read as the same thing; an open-bug count in
 * amber read as a warning. Now: a stopped SDK is the only amber, a count is
 * neutral, and "no sessions" is said once, in the card's stats row, so the
 * quiet card carries no badge.
 */
export const HEALTH_BADGE_TONE: Record<HealthTone, BadgeTone> = {
  critical: 'danger',
  'not-connected': 'neutral',
  silent: 'warn',
  warn: 'neutral',
  quiet: 'neutral',
  ok: 'ok',
}

/**
 * `null` = no badge (the stats row says it). `recipe`: the app's worst recipe
 * state. "Healthy" is never said beside a recipe that needs attention or has
 * an error (Screens check 2026-12-04: a green "Healthy" sat above "Recipe ·
 * Needs attention" on the same card): the card then shows no health word and
 * the recipe line says what is wrong.
 */
export function healthBadgeLabel(
  card: Pick<OverviewCardCounts, 'critical_reports' | 'open_reports'>,
  tone: HealthTone,
  recipe: 'ok' | 'drift' | 'unknown' | 'not_connected' | 'error' | null = null,
): string | null {
  if (tone === 'ok' && (recipe === 'drift' || recipe === 'error')) return null
  switch (tone) {
    case 'critical':
      return `${card.critical_reports} critical`
    case 'not-connected':
      return 'Not connected'
    case 'silent':
      return 'SDK stopped'
    case 'warn':
      return `${card.open_reports} open`
    case 'quiet':
      return null
    case 'ok':
      return 'OK'
  }
}

/**
 * Cards with sessions this week, and the ones without. Four full cards each
 * saying "No sessions this week" left ~70 px of empty space apiece (round-3
 * sweep 2026-11-19); the quiet ones now share one list, still in rank order.
 * Apps with "Count visits" off are a list of their own: nobody counted, which
 * is not "no sessions".
 */
export function splitBySessions<T extends Pick<OverviewCardCounts, 'sessions_7d' | 'visits_off'>>(cards: readonly T[]): { active: T[]; idle: T[]; off: T[] } {
  const active: T[] = []
  const idle: T[] = []
  const off: T[] = []
  for (const c of cards) (c.visits_off ? off : c.sessions_7d > 0 ? active : idle).push(c)
  return { active, idle, off }
}

/** One day of a card's sparkline (org_portfolio_summary dau_spark). */
export interface SessionDayPoint {
  day: string
  /** App sessions that UTC day (migration 20261216211000); absent from an older RPC. */
  sessions?: number
  /** Distinct devices that day. */
  dau: number
}

/**
 * The card's "Sessions a day" bars. Review r8 #13: the bars counted devices (dau) under a
 * "Sessions a day" label, over a rolling 168 hours that spans 8 day buckets. With the new RPC
 * they count sessions per day over this week's 7 days and add up to the card's session count.
 * An older RPC sends devices only: then the bars say devices.
 */
export function sessionDayBars(spark: readonly SessionDayPoint[]): { values: number[]; unit: 'sessions' | 'devices' } {
  const sessions = spark.length > 0 && spark.every((p) => typeof p.sessions === 'number')
  return { values: spark.map((p) => (sessions ? p.sessions! : p.dau)), unit: sessions ? 'sessions' : 'devices' }
}

/**
 * "941 sessions this week · 74 devices": the window said, and devices called devices, as User
 * activity calls them (users_7d counts distinct device keys, not people; review r8 #13).
 */
export function sessionsLine(sessions7d: number, devices7d: number): { sessions: string; devices: string } {
  const n = (v: number, one: string, many: string) => `${v.toLocaleString('en-US')} ${v === 1 ? one : many}`
  return { sessions: `${n(sessions7d, 'session', 'sessions')} this week`, devices: n(devices7d, 'device', 'devices') }
}
