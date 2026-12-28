/**
 * FILE: apps/admin/src/lib/bugTale.ts
 * PURPOSE: What somebody tried, what should have happened and what happened, from the first read of a bug
 *          (`stage1_classification`). It is model output, so every part is read defensively. Null when there was
 *          no first read: the bug then keeps its own words.
 */

export interface BugTale {
  tried: string | null
  should: string | null
  got: string | null
}

const words = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ') : null)

/** What the server fills in when no model read the bug (stage1-heuristic.ts): nobody tried or expected this. */
const FILLER: ReadonlySet<string> = new Set(['Using the app', 'The action should complete without an error'])
const told = (v: unknown): string | null => { const w = words(v); return w && !FILLER.has(w) ? w : null }

export function bugTale(report: { stage1_classification?: unknown }): BugTale | null {
  const read = report.stage1_classification
  if (!read || typeof read !== 'object') return null
  const { action, expected, actual } = read as Record<string, unknown>
  const tale = { tried: told(action), should: told(expected), got: words(actual) }
  // What it got is then the report's own text, cut: the bug keeps its own words.
  if (!tale.tried && !tale.should && words(expected)) return null
  return tale.tried || tale.should || tale.got ? tale : null
}
