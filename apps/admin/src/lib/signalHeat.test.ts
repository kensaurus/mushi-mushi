/**
 * The Signals tab's 30-day strip per screen (owner's North Star UI spec, 2026-12-14, §3.5, G4,
 * G10, T10): four cell states, a not-measured day never reads as a measured zero, the right edge
 * counts days of 30 (never a percentage), and a signal that left the list after 14 days keeps its
 * day.
 */
import { describe, expect, it } from 'vitest'
import { HEAT_CELL_WORDS, HEAT_HIGH_AT, heatCellState, heatStripRows, windowDays, type SignalHeatData } from './signalHeat'

const NOW = Date.parse('2026-12-14T12:00:00Z')
const hoursAgo = (h: number) => new Date(Math.floor((NOW - h * 3_600_000) / 3_600_000) * 3_600_000).toISOString()
const daysAgo = (d: number) => hoursAgo(d * 24)

describe('heatCellState', () => {
  it('four states: not measured, measured and none, 1–2, 3 or more', () => {
    expect(heatCellState(false, 0)).toBe('not_measured')
    expect(heatCellState(true, 0)).toBe('zero')
    expect(heatCellState(true, 1)).toBe('low')
    expect(heatCellState(true, 2)).toBe('low')
    expect(heatCellState(true, HEAT_HIGH_AT)).toBe('high')
    expect(heatCellState(true, 9)).toBe('high')
  })

  it('a day nobody watched is never "measured, none" (G4, T10)', () => {
    expect(heatCellState(false, 0)).not.toBe(heatCellState(true, 0))
    expect(HEAT_CELL_WORDS.not_measured).not.toBe(HEAT_CELL_WORDS.zero)
  })

  it('a signal proves something was looking: amber even with no counted visit (a Sentry signal)', () => {
    expect(heatCellState(false, 1)).toBe('low')
    expect(heatCellState(false, 4)).toBe('high')
  })
})

describe('windowDays', () => {
  it('30 days ending today, in the viewer time zone', () => {
    const days = windowDays(NOW, 30, 'UTC')
    expect(days).toHaveLength(30)
    expect(days[0]).toBe('2026-11-15')
    expect(days.at(-1)).toBe('2026-12-14')
    // 12:00 UTC on 14 Dec is already 15 Dec in Auckland.
    expect(windowDays(NOW, 30, 'Pacific/Auckland').at(-1)).toBe('2026-12-15')
  })
})

describe('heatStripRows', () => {
  const heat = (rows: SignalHeatData['rows']): SignalHeatData => ({ windowDays: 30, rows, moreScreens: 0, capped: false })

  it('counts days with a signal over 30 days, rows that left the 14-day list included (G10)', () => {
    // Signals 25, 20 and 16 days ago left the Signals list (14 days); the one 2 days ago is still on it.
    const [row] = heatStripRows(
      heat([{ kind: 'screen', route: '/practice', measured: [daysAgo(25), daysAgo(3)], signals: [[daysAgo(25), 1], [daysAgo(20), 2], [daysAgo(16), 3], [daysAgo(2), 1]] }]),
      { now: NOW, timeZone: 'UTC' },
    )
    expect(row!.daysSeen).toBe(4)
    expect(row!.sum).toBe('4 of 5 watched days')
    expect(row!.cells.filter((c) => c.signals > 0).map((c) => c.day)).toEqual(['2026-11-19', '2026-11-24', '2026-11-28', '2026-12-12'])
    expect(row!.cells.find((c) => c.day === '2026-11-28')!.state).toBe('high')
  })

  it('days, never a percentage; a day before the window does not count', () => {
    const [row] = heatStripRows(heat([{ kind: 'screen', route: '/fixes', measured: [daysAgo(1)], signals: [[daysAgo(31), 5], [daysAgo(1), 1]] }]), { now: NOW, timeZone: 'UTC' })
    expect(row!.daysSeen).toBe(1)
    expect(row!.sum).toBe('1 of 1 watched day')
    expect(`${row!.sum} ${row!.summary}`).not.toMatch(/%|percent/i)
  })

  it('separates the days nobody watched from the quiet days that were watched', () => {
    const [row] = heatStripRows(heat([{ kind: 'screen', route: '/fixes', measured: [daysAgo(2), daysAgo(1), hoursAgo(1)], signals: [] }]), { now: NOW, timeZone: 'UTC' })
    const states = row!.cells.map((c) => c.state)
    expect(states.filter((s) => s === 'zero')).toHaveLength(3)
    expect(states.filter((s) => s === 'not_measured')).toHaveLength(27)
    expect(row!.daysMeasured).toBe(3)
    // r4 P2-11: the 27 days nobody watched are not in the count.
    expect(row!.sum).toBe('0 of 3 watched days')
    expect(row!.summary).toBe('/fixes: signals on 0 of the last 30 days, watched on 3 days.')
  })

  it('counts days in the viewer time zone, as "Keeps coming back" does', () => {
    // 23:30 UTC on 13 Dec and 00:30 UTC on 14 Dec: two UTC days, one day in New York.
    const signals: Array<[string, number]> = [['2026-12-13T23:00:00.000Z', 1], ['2026-12-14T00:00:00.000Z', 1]]
    expect(heatStripRows(heat([{ kind: 'screen', route: '/a', measured: [], signals }]), { now: NOW, timeZone: 'UTC' })[0]!.daysSeen).toBe(2)
    expect(heatStripRows(heat([{ kind: 'screen', route: '/a', measured: [], signals }]), { now: NOW, timeZone: 'America/New_York' })[0]!.daysSeen).toBe(1)
  })

  it('names the rows that are not screens, and says they are never measured', () => {
    const rows = heatStripRows(heat([{ kind: 'code_audit', route: null, measured: [], signals: [[daysAgo(4), 2]] }]), { now: NOW, timeZone: 'UTC' })
    expect(rows[0]!.label).toBe("Mushi Mushi's code audit (names files, not screens)")
    expect(rows[0]!.summary).toContain('never measured')
    expect(rows[0]!.cells.filter((c) => c.state === 'zero')).toHaveLength(0)
  })

  it('nothing to draw for an answer that could not be read', () => {
    expect(heatStripRows(null)).toEqual([])
  })
})
