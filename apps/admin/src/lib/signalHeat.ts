/**
 * FILE: apps/admin/src/lib/signalHeat.ts
 * PURPOSE: The Signals tab's 30-day strip per screen (owner's North Star UI spec, 2026-12-14,
 *          §3.5, G4, G10, T10). Pure: turns GET /v1/admin/signals/heat (hours, UTC) into one row
 *          per screen of 30 cells in the viewer's own days, and the row's "N of M watched days".
 *
 *          Four cell states, and two of them are the empty ones the spec keeps apart (G4, T10):
 *            not_measured  nothing watched the screen that day (dashed outline, no fill)
 *            zero          watched, and no signal arrived (solid grey)
 *            low           1–2 signals (light amber, outlined)
 *            high          3 or more (dark amber)
 *          Each cell also says its state in words (title), and each row in one sentence for screen
 *          readers, so no state rests on colour alone.
 *
 *          Days, never a percentage (spec §3.5): a row is "N of M watched days" with a signal (r4 P2-11). A guess
 *          that left the Signals list after 14 days still counts its day (G10): the server reads
 *          every guess that arrived, whatever happened to it after (_shared/signal-heat.ts).
 */

/** One screen's hours as the server sends them (_shared/signal-heat.ts HeatRow). */
interface HeatRowData {
  kind: 'screen' | 'code_audit' | 'no_page'
  route: string | null
  measured: string[]
  signals: Array<[string, number]>
}

export interface SignalHeatData {
  windowDays: number
  rows: HeatRowData[]
  moreScreens: number
  capped: boolean
}

export type HeatCellState = 'not_measured' | 'zero' | 'low' | 'high'

/** From this many signals in a day, the cell is dark amber (spec §3.5: "3 or more"). @internal Exported for tests. */
export const HEAT_HIGH_AT = 3

/**
 * A day's state. A signal proves something was looking, so a day with one is amber even when no
 * counted visit started there (a Sentry signal); a day with none is grey only when it was watched.
 * @internal Exported for tests.
 */
export function heatCellState(measured: boolean, signals: number): HeatCellState {
  if (signals >= HEAT_HIGH_AT) return 'high'
  if (signals > 0) return 'low'
  return measured ? 'zero' : 'not_measured'
}

export const HEAT_CELL_WORDS: Record<HeatCellState, string> = {
  not_measured: 'Not measured',
  zero: 'Measured, none',
  low: '1–2 signals',
  high: '3 or more signals',
}

interface HeatCell {
  /** The viewer's day, YYYY-MM-DD. */
  day: string
  state: HeatCellState
  signals: number
}

interface HeatStripRow {
  key: string
  kind: HeatRowData['kind']
  label: string
  cells: HeatCell[]
  /** Days of the window with at least one signal. */
  daysSeen: number
  /** Days of the window something watched the screen. */
  daysMeasured: number
  /**
   * "4 of 6 watched days": days, never a percentage, over the days something watched the screen or a
   * signal arrived (review r4 P2-11: "0 of 30 days" put 24 days nobody watched in the denominator).
   */
  sum: string
  /** The row in one sentence, for screen readers. */
  summary: string
}

const DAY_MS = 86_400_000

/** A moment's day in the viewer's time zone, YYYY-MM-DD. */
function dayKey(t: number, timeZone: string | undefined): string {
  return new Date(t).toLocaleDateString('en-CA', { timeZone })
}

/** The window's days, oldest first, ending today in the viewer's time zone. @internal Exported for tests. */
export function windowDays(now: number, days: number, timeZone?: string): string[] {
  const today = Date.parse(`${dayKey(now, timeZone)}T00:00:00Z`)
  return Array.from({ length: days }, (_, i) => new Date(today - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10))
}

function rowLabel(r: HeatRowData): string {
  // r4 P2-11: Mushi Mushi's own code audit, not CI's code count that Promises' "Predicted" reads.
  if (r.kind === 'code_audit') return "Mushi Mushi's code audit (names files, not screens)"
  if (r.kind === 'no_page') return 'No page given'
  return r.route ?? 'No page given'
}

function dayWord(n: number): string {
  return n === 1 ? 'day' : 'days'
}

/** One row of the strip in the viewer's days. */
function heatStripRow(r: HeatRowData, opts: { now: number; days: number; timeZone?: string }): HeatStripRow {
  const days = windowDays(opts.now, opts.days, opts.timeZone)
  const inWindow = new Set(days)
  const measured = new Set<string>()
  for (const h of r.measured) {
    const t = Date.parse(h)
    if (Number.isFinite(t)) measured.add(dayKey(t, opts.timeZone))
  }
  const signals = new Map<string, number>()
  for (const [h, n] of r.signals) {
    const t = Date.parse(h)
    if (!Number.isFinite(t)) continue
    const d = dayKey(t, opts.timeZone)
    signals.set(d, (signals.get(d) ?? 0) + (Number(n) || 0))
  }
  const cells = days.map((day) => {
    const n = signals.get(day) ?? 0
    return { day, signals: n, state: heatCellState(measured.has(day), n) }
  })
  const daysSeen = cells.filter((c) => c.signals > 0).length
  const daysMeasured = [...measured].filter((d) => inWindow.has(d)).length
  const label = rowLabel(r)
  // r4 P2-11: the denominator is the days anything watched (a measured visit, or a signal's own day).
  const watchedDays = cells.filter((c) => measured.has(c.day) || c.signals > 0).length
  const sum = r.kind === 'screen' ? `${daysSeen} of ${watchedDays} watched ${dayWord(watchedDays)}` : `${daysSeen} ${dayWord(daysSeen)} with a signal`
  const watched = r.kind === 'screen' ? `, watched on ${daysMeasured} ${dayWord(daysMeasured)}` : ', never measured'
  return {
    key: `${r.kind}:${r.route ?? ''}`,
    kind: r.kind,
    label,
    cells,
    daysSeen,
    daysMeasured,
    sum,
    summary: `${label}: signals on ${daysSeen} of the last ${opts.days} days${watched}.`,
  }
}

/** Every row of the answer, in the server's order (most days with a signal first). */
export function heatStripRows(data: SignalHeatData | null | undefined, opts: { now?: number; timeZone?: string } = {}): HeatStripRow[] {
  if (!data) return []
  const now = opts.now ?? Date.now()
  return data.rows.map((r) => heatStripRow(r, { now, days: data.windowDays, timeZone: opts.timeZone }))
}
