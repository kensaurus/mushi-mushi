/**
 * FILE: apps/admin/src/components/reports/BugSourceBar.tsx
 * PURPOSE: Where the listed bugs came from, as one stacked bar with a legend: reported by people,
 *          from Sentry, from checks and backlog, from alarms and setup tasks, test. It replaced the
 *          sentence "Of the 47 bugs listed: 6 reported by people · 1 from Sentry · 40 from checks
 *          and backlog" in the page subtitle (owner 2026-12-08: "text wall"). People lead because
 *          Fix first ranks what people ran into first (lib/fixFirst.ts).
 */

import { StackedShareBar, type ShareSegment } from '../charts/StackedShareBar'
import { bugsSourceLine } from '../../lib/reportsListFilters'

/** @internal Exported for tests. */
export function bugSourceSegments(bySourceKind: Record<string, number>): ShareSegment[] {
  const n = (k: string) => bySourceKind[k] ?? 0
  const segments: ShareSegment[] = [
    { key: 'user', label: 'People', value: n('user'), barClass: 'bg-info', textClass: 'text-info', glyph: '●' },
    { key: 'sentry', label: 'Sentry', value: n('sentry'), barClass: 'bg-warn', textClass: 'text-warn', glyph: '■' },
    { key: 'check', label: 'Checks and backlog', value: n('check') + n('backlog'), barClass: 'bg-fg-secondary', textClass: 'text-fg-secondary', glyph: '▲' },
  ]
  const other = n('alarm') + n('task')
  if (other > 0) segments.push({ key: 'other', label: 'Alarms and setup', value: other, barClass: 'bg-edge', textClass: 'text-fg-muted', glyph: '◆' })
  if (n('test') > 0) segments.push({ key: 'test', label: 'Test', value: n('test'), barClass: 'bg-surface-overlay', textClass: 'text-fg-faint', glyph: '○' })
  return segments
}

export function BugSourceBar({ bySourceKind }: { bySourceKind: Record<string, number> | null | undefined }) {
  // Null before the counts load, from an older API, or with nothing listed.
  const line = bugsSourceLine(bySourceKind)
  if (!bySourceKind || !line) return null
  return (
    <div className="flex min-w-56 max-w-md flex-1 items-start gap-2 text-2xs" data-testid="bug-source-bar">
      <span className="shrink-0 pt-px text-fg-secondary">From</span>
      <StackedShareBar segments={bugSourceSegments(bySourceKind)} ariaLabel="Where the listed bugs came from" className="min-w-0 flex-1" />
    </div>
  )
}
