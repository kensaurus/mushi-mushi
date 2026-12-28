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

export function bugTale(report: { stage1_classification?: unknown }): BugTale | null {
  const read = report.stage1_classification
  if (!read || typeof read !== 'object') return null
  const { action, expected, actual } = read as Record<string, unknown>
  const tale = { tried: words(action), should: words(expected), got: words(actual) }
  return tale.tried || tale.should || tale.got ? tale : null
}
