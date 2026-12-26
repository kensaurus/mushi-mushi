/**
 * FILE: apps/admin/src/lib/answerBars.ts
 * PURPOSE: When an answer of the SQL query page can be drawn: one column of names or days and one column of
 *          amounts from zero up, a few rows, every name once. Anything else stays a table. The bars keep the
 *          answer's own order and drop no row, so the picture never says more than the rows do.
 */

interface AnswerBar {
  label: string
  value: number
}

interface AnswerBars {
  /** The names of the two columns, as the answer has them. */
  labelColumn: string
  valueColumn: string
  bars: AnswerBar[]
  max: number
}

/**
 * More bars than this are slower to read than the table under them.
 * @internal Exported for tests.
 */
export const MAX_ANSWER_BARS = 30

/** A number out of the database is an id or a year as often as an amount; those have no length. */
const NOT_AN_AMOUNT = /(^|_)(id|year|month|week|day|hour|line|port|version)$/i

/** Postgres sends large counts as text. */
function amount(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** "2026-12-25T00:00:00+00:00" is a day; any other time keeps its minutes. */
function name(v: unknown): string | null {
  if (typeof v !== 'string' || v.trim() === '') return null
  const at = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)?$/.exec(v)
  if (!at) return v
  return at[2] === '00:00' ? at[1]! : `${at[1]} ${at[2]}`
}

export function answerBars(rows: readonly unknown[]): AnswerBars | null {
  if (rows.length < 2 || rows.length > MAX_ANSWER_BARS) return null
  const objects = rows.filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null && !Array.isArray(r))
  if (objects.length !== rows.length) return null
  const columns = Object.keys(objects[0]!)
  if (columns.length !== 2 || objects.some((o) => Object.keys(o).length !== 2)) return null

  const isAmount = (c: string) => !NOT_AN_AMOUNT.test(c) && objects.every((o) => amount(o[c]) !== null)
  const valueColumn = columns.filter(isAmount)
  if (valueColumn.length !== 1) return null
  const labelColumn = columns.find((c) => c !== valueColumn[0])!

  const bars: AnswerBar[] = []
  for (const o of objects) {
    const label = name(o[labelColumn])
    if (label === null) return null
    bars.push({ label, value: amount(o[valueColumn[0]!])! })
  }
  if (new Set(bars.map((b) => b.label)).size !== bars.length) return null
  const max = Math.max(...bars.map((b) => b.value))
  return max > 0 ? { labelColumn, valueColumn: valueColumn[0]!, bars, max } : null
}
