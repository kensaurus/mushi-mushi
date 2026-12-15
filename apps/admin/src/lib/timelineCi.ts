/**
 * FILE: apps/admin/src/lib/timelineCi.ts
 * PURPOSE: The bug page's timeline groups its CI events into one line (owner's review r4,
 *          2026-12-15, P2-10c): about 100 "CI success" rows pushed everything else out of the card.
 *          The line says how many results and how they ended ("48 CI results: 46 success, 1 cancelled,
 *          1 failure"); the rows stay one click away.
 */

import type { UnifiedTimelineEntry } from '../components/report-detail/types'

const isCi = (e: Pick<UnifiedTimelineEntry, 'lane' | 'kind'>) => e.lane === 'fix' && (e.kind === 'ci_started' || e.kind === 'ci_resolved')

export type TimelineItem = { type: 'entry'; entry: UnifiedTimelineEntry } | { type: 'ci'; entries: UnifiedTimelineEntry[]; line: string; failed: boolean }

const TIMES = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`)

/**
 * "12 checks × 4 rounds, all passed" or "12 checks × 4 rounds, all passed but Build & Test cancelled
 * once" (the review's own wording). A check is named by the event's detail (the check's name, as the
 * fix graph folds them, lib/ciEventFold.ts); a round is one result of a check.
 * @internal Exported for tests.
 */
export function ciSummary(entries: readonly Pick<UnifiedTimelineEntry, 'kind' | 'title' | 'status' | 'body'>[]): { line: string; failed: boolean } {
  const resolved = entries.filter((e) => e.kind === 'ci_resolved')
  const byCheck = new Map<string, Array<Pick<UnifiedTimelineEntry, 'title' | 'status'>>>()
  for (const e of resolved) {
    const name = e.body?.trim() || 'CI'
    byCheck.set(name, [...(byCheck.get(name) ?? []), e])
  }
  const checks = byCheck.size
  const rounds = Math.max(0, ...[...byCheck.values()].map((v) => v.length))
  const misses: string[] = []
  for (const [name, results] of byCheck) {
    const words = new Map<string, number>()
    for (const r of results) {
      if (r.status !== 'fail') continue
      const w = r.title.replace(/^CI\s+/i, '').trim() || 'failed'
      words.set(w, (words.get(w) ?? 0) + 1)
    }
    for (const [w, n] of words) misses.push(`${name} ${w} ${TIMES(n)}`)
  }
  const running = entries.length - resolved.length
  const head = checks === 0 ? 'CI started' : `${checks} ${checks === 1 ? 'check' : 'checks'} × ${rounds} ${rounds === 1 ? 'round' : 'rounds'}`
  const verdict = checks === 0 ? '' : misses.length === 0 ? ', all passed' : `, all passed but ${misses.slice(0, 3).join(', ')}${misses.length > 3 ? ` and ${misses.length - 3} more` : ''}`
  return { line: `${head}${verdict}${running > 0 && checks > 0 ? ` · ${running} started` : ''}`, failed: misses.length > 0 }
}

/** The timeline with every CI event folded into one item where the first one stood. Fewer than 3: left as they are. */
export function groupTimelineCi(timeline: readonly UnifiedTimelineEntry[]): TimelineItem[] {
  const ci = timeline.filter(isCi)
  if (ci.length < 3) return timeline.map((entry) => ({ type: 'entry', entry }))
  const out: TimelineItem[] = []
  let placed = false
  for (const entry of timeline) {
    if (!isCi(entry)) {
      out.push({ type: 'entry', entry })
      continue
    }
    if (placed) continue
    placed = true
    out.push({ type: 'ci', entries: ci, ...ciSummary(ci) })
  }
  return out
}
