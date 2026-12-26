/**
 * FILE: apps/admin/src/lib/spanScale.ts
 * PURPOSE: Puts things with a first and a last day on one time line, so a mistake that has come back for
 *          months stands beside one that was seen for two days. Shares of the width only (0 to 100); it knows
 *          nothing of what happened between the two days, because the data does not say it.
 */

export interface Span {
  first: string
  last: string
}

export interface SpanScale {
  /** The oldest first day and the end of the line, in ms. */
  from: number
  to: number
}

const ms = (iso: string) => new Date(iso).getTime()

/** One line for all of them, ending now. Null when no span has two readable days. */
export function spanScale(spans: readonly Span[], now: number): SpanScale | null {
  const firsts = spans.filter((s) => Number.isFinite(ms(s.first)) && Number.isFinite(ms(s.last))).map((s) => ms(s.first))
  if (firsts.length === 0) return null
  const from = Math.min(...firsts)
  return from < now ? { from, to: now } : null
}

/** Where a span stands on the line, in percent. A span of one day keeps its place and has no width. */
export function spanPlace(span: Span, scale: SpanScale): { left: number; width: number } | null {
  const [a, b] = [ms(span.first), ms(span.last)]
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  const share = (t: number) => Math.min(100, Math.max(0, ((t - scale.from) / (scale.to - scale.from)) * 100))
  const left = share(Math.min(a, b))
  return { left, width: share(Math.max(a, b)) - left }
}
