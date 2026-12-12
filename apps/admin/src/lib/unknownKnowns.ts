/**
 * FILE: apps/admin/src/lib/unknownKnowns.ts
 * PURPOSE: The weekly "things the code lives with" counts on Code size (owner's review r7 Q10: the
 *          unknown-knowns result belongs in the console, not only in the CI log). CI posts one
 *          code_health.unknown_knowns point per kind (scripts/unknown-knowns.mjs --metrics); this
 *          turns the series into rows in plain words with the change since the previous count.
 */

export interface UnknownKnownPoint {
  ts: string
  value: number
}

export interface UnknownKnownRow {
  kind: string
  label: string
  value: number
  /** Change since the count before it; null when this is the first count. */
  change: number | null
  at: string
}

/** The kinds in the order the script counts them (scripts/unknown-knowns.mjs COUNTERS). */
const KINDS: ReadonlyArray<readonly [string, string]> = [
  ['emptyCatch', 'Errors caught and dropped'],
  ['skippedTests', 'Tests skipped'],
  ['eslintDisable', 'Lint rules switched off by hand'],
  ['tsSuppress', 'Type errors silenced'],
  ['todo', 'TODO and FIXME notes'],
  ['knownIssue', 'Lines in the docs that say "known issue"'],
]

/** One row per kind that has a count (its newest count), in a fixed order; kinds the script does not know come last. */
export function unknownKnownRows(series: Record<string, UnknownKnownPoint[]> | undefined | null): UnknownKnownRow[] {
  if (!series) return []
  const known = new Map(KINDS)
  const order = [...KINDS.map(([k]) => k), ...Object.keys(series).filter((k) => !known.has(k)).sort()]
  const rows: UnknownKnownRow[] = []
  for (const kind of order) {
    const points = [...(series[kind] ?? [])].sort((a, b) => a.ts.localeCompare(b.ts))
    const last = points.at(-1)
    if (!last) continue
    const prev = points.at(-2)
    rows.push({ kind, label: known.get(kind) ?? kind, value: last.value, change: prev ? last.value - prev.value : null, at: last.ts })
  }
  return rows
}

/** "+3", "−2", "no change", or null for a first count. */
export function changeWords(change: number | null): string | null {
  if (change == null) return null
  if (change === 0) return 'no change'
  return change > 0 ? `+${change}` : `−${Math.abs(change)}`
}
