/**
 * FILE: apps/admin/src/components/dlq/QueueStageBreakdown.tsx
 * PURPOSE: Where the jobs are, as one bar per step of the reading: waiting, running, failed, gave up.
 *          All bars share one scale, so a step with ten stopped jobs is ten times as long as a step with
 *          one. Finished jobs are not backlog: they have a number in the key and no bar (the CSV export
 *          keeps them). A state in the key opens its jobs in the list; a step opens the jobs of its
 *          worst state.
 */

import { Section } from '../ui'
import { ChartActionsMenu } from '../ChartActionsMenu'
import { StatusMark } from '../signal/StatusMark'
import { barPct } from '../signal/BarCell'
import { JOB_SIGN, queueStageLabel, queueStatusLabel, STATUS_OPTIONS, type QueueSummary, type StatusFilter } from './types'

const STATUS_ORDER = ['pending', 'running', 'completed', 'failed', 'dead_letter'] as const
const BACKLOG_STATUSES = ['pending', 'running', 'failed', 'dead_letter'] as const

/** Solid bar fills in the console's state colours. */
const STATUS_BAR_CLS: Record<(typeof BACKLOG_STATUSES)[number], string> = {
  pending: 'bg-st-waiting',
  running: 'bg-st-running',
  failed: 'bg-st-slow',
  dead_letter: 'bg-st-failed',
}

/** Unfinished jobs per stage (completed is not backlog). @internal Exported for tests. */
export function stageBacklog(summary: Pick<QueueSummary, 'stages' | 'byStage'>, stage: string): number {
  const b = summary.byStage[stage] ?? {}
  return BACKLOG_STATUSES.reduce((a, st) => a + (b[st] ?? 0), 0)
}

export function QueueStageBreakdown({ summary, lane, selectedStage, onPick }: {
  summary: QueueSummary
  lane: StatusFilter
  selectedStage: string
  /** Show the jobs of this state, in one step or ('') in all of them. */
  onPick: (lane: StatusFilter, stage: string) => void
}) {
  const stages = summary.stages.map((id) => ({ id, by: summary.byStage[id] ?? {}, n: stageBacklog(summary, id) }))
  const max = Math.max(0, ...stages.map((s) => s.n))
  return (
    <Section
      title="Where the jobs are"
      action={
        <ChartActionsMenu
          label="Jobs by step"
          exportFilename={`queue-stage-breakdown-${new Date().toISOString().slice(0, 10)}.csv`}
          onExportCsv={() => [['stage', ...STATUS_ORDER].join(','), ...stages.map((s) => [s.id, ...STATUS_ORDER.map((st) => s.by[st] ?? 0)].join(','))].join('\n')}
          openFilterTo="/queue?status=dead_letter"
          openFilterLabel="Open the jobs that gave up"
        />
      }
    >
      <ul className="flex flex-wrap gap-x-4" data-dav-anchor="dlq:decide" aria-label="Jobs by state" data-testid="stage-bar-key">
        {STATUS_OPTIONS.map((st) => (
          <li key={st}>
            <button
              type="button"
              onClick={() => onPick(st, '')}
              aria-pressed={lane === st}
              className={`inline-flex min-h-6 cursor-pointer items-center gap-1.5 text-sm underline-offset-4 hover:underline max-sm:min-h-10 ${lane === st ? 'font-semibold text-fg underline decoration-2' : 'text-fg-secondary'}`}
            >
              {/* The running sign moves: nothing moves while nothing runs. */}
              <StatusMark status={st === 'running' && !summary.byStatus[st] ? 'idle' : JOB_SIGN[st] ?? 'idle'} />
              {queueStatusLabel(st)}
              <span className="font-semibold tabular-nums text-fg">{(summary.byStatus[st] ?? 0).toLocaleString('en-US')}</span>
            </button>
          </li>
        ))}
      </ul>
      {max === 0 ? null : (
        <ul className="mt-1" aria-label="Unfinished jobs by step">
          {stages.map((s) => {
            const parts = BACKLOG_STATUSES.map((st) => ({ st, n: s.by[st] ?? 0 })).filter((p) => p.n > 0)
            const worst = parts.at(-1)?.st
            const words = parts.map((p) => `${p.n} ${queueStatusLabel(p.st).toLowerCase()}`).join(', ')
            return (
              <li key={s.id}>
                <button
                  type="button"
                  disabled={!worst}
                  onClick={() => worst && onPick(worst, s.id === selectedStage ? '' : s.id)}
                  aria-pressed={selectedStage === s.id}
                  aria-label={`${queueStageLabel(s.id)}: ${words || 'nothing waits'}`}
                  title={words || undefined}
                  className={`flex min-h-7 w-full items-center gap-3 text-left text-sm max-sm:min-h-10 ${worst ? 'cursor-pointer hover:bg-surface-overlay' : ''} ${selectedStage === s.id ? 'font-semibold text-fg' : 'text-fg-secondary'}`}
                >
                  <span className="w-28 shrink-0 truncate">{queueStageLabel(s.id)}</span>
                  {/* No backlog, no bar: a full grey track read as a full bar for 0 (2026-11-18). */}
                  <span className="flex h-3 min-w-0 flex-1 items-center" data-testid={s.n === 0 ? 'stage-bar-empty' : 'stage-bar'}>
                    {s.n === 0 ? null : (
                      <span className="flex h-full min-w-1 origin-left gap-px motion-safe:animate-(--animate-ci-grow-x)" style={{ width: `${barPct(s.n, max)}%` }}>
                        {parts.map((p) => (
                          <span key={p.st} className={`h-full min-w-1 rounded-xs ${STATUS_BAR_CLS[p.st]}`} style={{ flexGrow: p.n, flexBasis: 0 }} data-state={p.st} />
                        ))}
                      </span>
                    )}
                  </span>
                  <span className="w-10 shrink-0 text-right font-semibold tabular-nums text-fg">{s.n}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
}
