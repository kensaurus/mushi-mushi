/**
 * FILE: apps/admin/src/lib/deployAge.ts
 * PURPOSE: How long ago an app shipped, in one rounding on every page (review r9 NEW 11,
 *          2026-12-11). kensaur.us's deploy of 9 Dec 14:56 read "deployed 2 days ago" on Home
 *          (formatRelative rounds 1.5 days up), "Release age 1d" on Apps (whole days, rounded down)
 *          and "last deploy seen 37 h ago" on Progress (hours). One deploy row, three numbers.
 *
 * The rule: whole units, rounded down, so a number never claims more time than has passed.
 *   - under an hour: minutes ("12m", "12 minutes ago");
 *   - under 48 hours: hours ("37h", "37 hours ago");
 *   - then days ("3d", "3 days ago").
 * `short` is the compact form Apps' cells use beside "Last check-in 9m".
 * `days` is the whole days for a scale (Apps' heat colour), on the same rounding.
 */

export interface DeployAge {
  /** "37h": a table cell. */
  short: string
  /** "37 hours ago": a sentence. */
  words: string
  /** Whole days passed, for a colour scale. */
  days: number
}

const MIN = 60_000

export function deployAge(at: string, now: number): DeployAge | null {
  const t = Date.parse(at)
  if (!Number.isFinite(t)) return null
  const minutes = Math.floor(Math.max(0, now - t) / MIN)
  const days = Math.floor(minutes / (60 * 24))
  if (minutes < 1) return { short: 'now', words: 'just now', days }
  if (minutes < 60) return { short: `${minutes}m`, words: `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`, days }
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return { short: `${hours}h`, words: `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`, days }
  return { short: `${days}d`, words: `${days} days ago`, days }
}
