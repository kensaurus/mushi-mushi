import { usePageData } from '../../lib/usePageData'
import { withAgentNames } from '../../lib/fixAgentName'
import { EmptyState, RelativeTime, Badge } from '../ui'
import type { UnifiedTimelineEntry, UnifiedTimelineLane } from './types'
import { groupTimelineCi } from '../../lib/timelineCi'

const LANE_LABEL: Record<UnifiedTimelineLane, string> = {
  report: 'report',
  reporter_comment: 'reporter',
  admin_comment: 'team',
  fix: 'fix',
  qa: 'qa',
  skill_pipeline: 'pipeline',
  ask_mushi: 'ask',
  pipeline: 'triage',
}

interface UnifiedTimelineResponse {
  report_id: string
  timeline: UnifiedTimelineEntry[]
}

export function UnifiedTimelineCard({ reportId }: { reportId: string }) {
  const path = `/v1/admin/reports/${reportId}/timeline`
  const { data, loading, error } = usePageData<UnifiedTimelineResponse>(path, { deps: [reportId] })

  if (loading) {
    return <div className="text-xs text-fg-muted italic">Loading unified timeline…</div>
  }

  if (error) {
    return (
      <EmptyState
        title="Timeline unavailable"
        description={error}
      />
    )
  }

  const timeline = data?.timeline ?? []
  // Only "Report submitted": its text repeats the description and the
  // header's "Reported …" (R2 sweep 2026-11-18, a big card with one line).
  if (timeline.length === 1 && timeline[0].lane === 'report') {
    return (
      <p className="text-xs text-fg-muted" data-testid="unified-timeline-only-report">
        Only the report so far. Comments, fix events, QA runs and pipeline steps appear here as they happen.
      </p>
    )
  }
  if (timeline.length === 0) {
    return (
      <EmptyState
        title="No unified timeline"
        description="Comments, fix events, QA runs, and pipeline steps will appear here as the report progresses."
      />
    )
  }

  return (
    // Scrollable, so it takes keyboard focus (axe scrollable-region-focusable).
    <ol
      tabIndex={0}
      aria-label="Unified timeline"
      className="relative ml-1 max-h-72 overflow-y-auto border-l border-edge-subtle pl-3 pr-1 space-y-1.5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40"
    >
      {groupTimelineCi(timeline).map((item) =>
        item.type === 'ci' ? (
          // Review r4 P2-10c: every CI event in one line; the rows one click away.
          <li key={`ci-${item.entries[0]!.id}`} className="relative py-0.5" data-testid="timeline-ci-summary">
            <details>
              <summary className={`cursor-pointer text-2xs font-medium ${item.failed ? 'text-warn-foreground' : 'text-fg'}`}>
                <span aria-hidden>{item.failed ? '◷ ' : '✓ '}</span>
                {item.line}
              </summary>
              <ul className="mt-1 space-y-0.5 pl-2 text-3xs text-fg-secondary">
                {item.entries.map((c) => (
                  <li key={c.id}>
                    <RelativeTime value={c.at} /> · {c.title}
                  </li>
                ))}
              </ul>
            </details>
          </li>
        ) : (
          <TimelineEntryRow key={item.entry.id} entry={item.entry} />
        ),
      )}
    </ol>
  )
}

function TimelineEntryRow({ entry }: { entry: UnifiedTimelineEntry }) {
  return (
        <li className="relative py-0.5">
          <span
            aria-hidden
            // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
            className="absolute -left-[14px] top-[0.45rem] size-1.5 rounded-full ring-2 ring-surface bg-brand"
          />
          <div className="flex items-start gap-1.5 min-w-0">
            <time
              // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
              className="shrink-0 w-[5.5rem] text-3xs tabular-nums text-fg-faint leading-snug"
              title={entry.at}
            >
              <RelativeTime value={entry.at} />
            </time>
            <Badge className="shrink-0" data-testid={`timeline-lane-${entry.lane}`}>
              {LANE_LABEL[entry.lane]}
            </Badge>
            <div className="min-w-0 flex-1">
              <div className="text-2xs font-medium text-fg leading-snug wrap-anywhere">
                {withAgentNames(entry.title)}
                {/* A triage job's title already says its state ("Quick check failed"). */}
                {entry.status && entry.lane !== 'pipeline' ? (
                  <span className="ml-1 text-fg-muted font-normal">· {entry.status}</span>
                ) : null}
              </div>
              {entry.body ? (
                // A triage job's body is the plain line, then the raw error: the line shows, the raw text is the tooltip.
                <p className="text-3xs text-fg-secondary leading-snug wrap-anywhere mt-0.5" title={entry.lane === 'pipeline' ? entry.body : undefined}>
                  {truncate(entry.lane === 'pipeline' ? entry.body.split('\n')[0]! : entry.body, 160)}
                </p>
              ) : null}
            </div>
          </div>
        </li>
  )
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}
