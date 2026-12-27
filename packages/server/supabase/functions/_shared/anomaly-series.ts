/**
 * One metric can hold several series, told apart by `dimension` (a page, a kind of count).
 * Read as one line, the ordinary distance between them looks like a sudden jump.
 */

export interface SeriesRow {
  metric_name: string
  dimension: string | null
  ts: string
  value: number
  release_id: string | null
  created_at: string
}

export interface Series {
  metricName: string
  points: SeriesRow[]
}

/** The rows as one series per metric and dimension, each in the order it came. */
export function splitSeries(rows: readonly SeriesRow[]): Series[] {
  const byPart = new Map<string, Series>()
  for (const row of rows) {
    const key = JSON.stringify([row.metric_name, row.dimension])
    const series = byPart.get(key) ?? { metricName: row.metric_name, points: [] }
    series.points.push(row)
    byPart.set(key, series)
  }
  return [...byPart.values()]
}

/** False when nothing arrived since the last find: the same numbers must not be raised twice. */
export function hasNewSince(points: readonly SeriesRow[], lastFoundAt: string | null): boolean {
  if (!lastFoundAt) return true
  const found = Date.parse(lastFoundAt)
  return points.some((p) => Date.parse(p.created_at) > found)
}
