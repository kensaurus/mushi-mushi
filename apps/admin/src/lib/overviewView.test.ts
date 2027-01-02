/**
 * Overview card states (round-2 sweep 2026-11-18): one name and one colour per
 * state. "Silent" (amber) and "Quiet" (grey) read as the same state, and an
 * open-bug count was painted amber like a warning.
 */
import { describe, expect, it } from 'vitest'
import { HEALTH_BADGE_TONE, healthBadgeLabel, healthToneFor, sessionDayBars, sessionsLine, splitBySessions } from './overviewView'

const RECENT = new Date().toISOString()
const card = (over: Partial<Parameters<typeof healthToneFor>[0]> = {}) => ({
  critical_reports: 0,
  open_reports: 0,
  sessions_7d: 10,
  last_seen_at: RECENT,
  ...over,
})

describe('Overview card states', () => {
  it('names a stopped SDK apart from an app nobody used this week', () => {
    const stopped = card({ last_seen_at: '2026-01-01T00:00:00Z', sessions_7d: 0 })
    expect(healthToneFor(stopped)).toBe('silent')
    expect(healthBadgeLabel(stopped, 'silent')).toBe('SDK stopped')
    expect(HEALTH_BADGE_TONE.silent).toBe('warn')

    const quiet = card({ sessions_7d: 0 })
    expect(healthToneFor(quiet)).toBe('quiet')
    // "No sessions this week" is said once, in the stats row: no badge.
    expect(healthBadgeLabel(quiet, 'quiet')).toBeNull()
  })

  it('shows an open-bug count as a neutral count, critical stays red', () => {
    const busy = card({ open_reports: 49 })
    expect(healthToneFor(busy)).toBe('warn')
    expect(healthToneFor(card({ open_reports: 1 }))).toBe('warn')
    expect(healthBadgeLabel(busy, 'warn')).toBe('49 open')
    expect(HEALTH_BADGE_TONE.warn).toBe('neutral')
    expect(HEALTH_BADGE_TONE.critical).toBe('danger')
  })
})

describe('splitBySessions (round-3 sweep)', () => {
  it('moves apps with no sessions this week to one list and keeps the order', () => {
    const cards = [card({ sessions_7d: 0, critical_reports: 2 }), card({ sessions_7d: 5 }), card({ sessions_7d: 0 })]
    const { active, idle } = splitBySessions(cards)
    expect(active).toEqual([cards[1]])
    expect(idle).toEqual([cards[0], cards[2]])
  })
})

// Screens check 2026-12-04: a green "Healthy" above "Recipe · Needs attention" on the same card.
describe('Healthy beside the recipe', () => {
  it('is not said when the recipe needs attention or has an error', () => {
    const c = card()
    expect(healthBadgeLabel(c, 'ok')).toBe('OK')
    expect(healthBadgeLabel(c, 'ok', 'ok')).toBe('OK')
    expect(healthBadgeLabel(c, 'ok', 'drift')).toBeNull()
    expect(healthBadgeLabel(c, 'ok', 'error')).toBeNull()
    // A real problem badge still shows whatever the recipe says.
    expect(healthBadgeLabel(card({ critical_reports: 1 }), 'critical', 'drift')).toBe('1 critical')
  })
})

describe('review r8 #13: one session count, said with its window', () => {
  it('the card says "this week" and calls device keys devices, as User activity does', () => {
    expect(sessionsLine(941, 74)).toEqual({ sessions: '941 sessions this week', devices: '74 devices' })
    expect(sessionsLine(1, 1)).toEqual({ sessions: '1 session this week', devices: '1 device' })
  })

  it('the bars count sessions a day and add up to the week; an older RPC draws devices, named so', () => {
    const week = [3, 5, 8, 13, 21, 34, 55].map((n, i) => ({ day: `2026-12-0${i + 5}`, sessions: n, dau: 1 }))
    const bars = sessionDayBars(week)
    expect(bars).toEqual({ values: [3, 5, 8, 13, 21, 34, 55], unit: 'sessions' })
    expect(bars.values.reduce((a, b) => a + b, 0)).toBe(139)
    expect(sessionDayBars([{ day: '2026-12-05', dau: 4 }])).toEqual({ values: [4], unit: 'devices' })
  })
})
