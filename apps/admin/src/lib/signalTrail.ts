/**
 * FILE: apps/admin/src/lib/signalTrail.ts
 * PURPOSE: Where the Signals tab's guesses went (owner's re-check, night of
 *          1 Dec 2026, R8). glot.it had rage-click guesses in the morning and
 *          "No signals" at night, with nothing saying why: a person promoted
 *          one and dismissed eight, and the daily expiry took 134 code-audit
 *          guesses past their 14 days. One line per day:
 *          "143 left on 1 Dec: 1 promoted, 8 dismissed, 134 past their 14 days".
 *
 * Server: GET /v1/admin/bug-trail/signals sends counts per hour (UTC), so
 * the days here are the viewer's own.
 */

export interface SignalTrailHour {
  hour: string
  promoted: number
  dismissed: number
  cleared: number
  expired: number
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/**
 * One line per day a guess left, newest first, at most `max` days. Each says
 * how many left and how: promoted to a bug, dismissed by a person, cleared by
 * Mushi's own clean-up (duplicates, the open cap), or past their 14 days.
 */
export function signalTrailLines(hours: readonly SignalTrailHour[] | null | undefined, opts: { timeZone?: string; max?: number } = {}): string[] {
  if (!hours || hours.length === 0) return []
  const days = new Map<string, { label: string; t: number; promoted: number; dismissed: number; cleared: number; expired: number }>()
  for (const h of hours) {
    const d = new Date(h.hour)
    if (Number.isNaN(d.getTime())) continue
    const label = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: opts.timeZone })
    const key = d.toLocaleDateString('en-CA', { timeZone: opts.timeZone })
    const day = days.get(key) ?? { label, t: d.getTime(), promoted: 0, dismissed: 0, cleared: 0, expired: 0 }
    day.promoted += h.promoted
    day.dismissed += h.dismissed
    day.cleared += h.cleared
    day.expired += h.expired
    day.t = Math.max(day.t, d.getTime())
    days.set(key, day)
  }
  return [...days.values()]
    .sort((a, b) => b.t - a.t)
    .map((d) => {
      const total = d.promoted + d.dismissed + d.cleared + d.expired
      if (total === 0) return null
      const parts: string[] = []
      if (d.promoted) parts.push(`${d.promoted} promoted to a bug`)
      if (d.dismissed) parts.push(`${d.dismissed} dismissed`)
      if (d.cleared) parts.push(`${d.cleared} cleared by Mushi Mushi's clean-up`)
      if (d.expired) parts.push(`${d.expired} past their 14 days with no decision`)
      return `${plural(total, 'signal', 'signals')} left on ${d.label}: ${parts.join(', ')}.`
    })
    .filter((l): l is string => l !== null)
    .slice(0, opts.max ?? 5)
}
