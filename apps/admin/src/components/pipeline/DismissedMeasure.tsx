/**
 * FILE: apps/admin/src/components/pipeline/DismissedMeasure.tsx
 * PURPOSE: Progress's "Dismissed bugs" card: three figures, never one mixed
 *          percentage (owner's re-check, night of 1 Dec 2026, R7). The goal
 *          line counts only bugs a person dismissed one at a time.
 *          Renders nothing until the server sends the numbers (an older API
 *          has no /v1/admin/bug-trail route).
 */

import { Link } from 'react-router-dom'
import { Section, Tooltip } from '../ui'
import { InfoHint } from '../ui/fields'
import { IconReports } from '../icons'
import { usePageData } from '../../lib/usePageData'
import { dismissedMeasure, type DismissalBreakdown } from '../../lib/dismissedMeasure'

interface Props {
  /** One app; null for every app the caller can open. */
  projectId: string | null
}

export function DismissedMeasure({ projectId }: Props) {
  const path = projectId ? `/v1/admin/bug-trail/dismissals?projectId=${encodeURIComponent(projectId)}` : '/v1/admin/bug-trail/dismissals'
  const { data } = usePageData<DismissalBreakdown>(path, { scope: projectId ? 'project' : 'enumeration' })
  const m = dismissedMeasure(data)
  if (!m) return null
  return (
    <Section title="Dismissed bugs" id="pipeline-dismissed" icon={<IconReports />}>
      <div className="space-y-2 text-xs" data-testid="pipeline-dismissed">
        <p className="text-fg-secondary">
          <Link to="/reports?status=dismissed" className="font-medium text-fg hover:underline">
            {m.headline}
          </Link>
          , in three kinds:
        </p>
        <ul className="space-y-1" data-testid="pipeline-dismissed-lines">
          {m.lines.map((l) => (
            <li key={l.key} className="flex items-baseline gap-2" data-testid={`pipeline-dismissed-${l.key}`}>
              <span className="w-10 shrink-0 text-right font-semibold tabular-nums text-fg">{l.count}</span>
              <Tooltip portal content={l.hint}>
                <span className="cursor-help text-fg-secondary">{l.label}</span>
              </Tooltip>
            </li>
          ))}
        </ul>
        <p className={m.goalMet ? 'text-ok-foreground' : 'text-warn-foreground'} data-testid="pipeline-dismissed-goal">
          <span aria-hidden="true">{m.goalMet ? '● ' : '▲ '}</span>
          {m.goal}
        </p>
        {/* How the old ones were split is read on request (text walls round 3); the chip says some are estimated. */}
        {m.estimateNote && (
          <p className="flex items-center gap-1 text-2xs text-fg-muted" data-testid="pipeline-dismissed-estimate">
            <span className="rounded-sm border border-edge-subtle px-1">some kinds estimated</span>
            <InfoHint content={m.estimateNote} />
          </p>
        )}
      </div>
    </Section>
  )
}
