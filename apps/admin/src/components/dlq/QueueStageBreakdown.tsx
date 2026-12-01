/**
 * FILE: apps/admin/src/components/dlq/QueueStageBreakdown.tsx
 * PURPOSE: Per-stage backlog bar — one row per pipeline stage showing the
 *          unfinished mix (pending / running / failed / DLQ). Completed jobs
 *          are not backlog, so they are left out of the bar and the count
 *          (the CSV export keeps them). Click a row to scope the page filter.
 */

import { Card } from '../ui'
import { ChartActionsMenu } from '../ChartActionsMenu'
import { queueStageLabel, type QueueSummary } from './types'

interface Props {
  summary: QueueSummary
  selectedStage: string
  onSelect: (stage: string) => void
}

const STATUS_ORDER = ['pending', 'running', 'completed', 'failed', 'dead_letter'] as const
const BACKLOG_STATUSES = ['pending', 'running', 'failed', 'dead_letter'] as const

/** Solid bar fills aligned to CHIP_TONE severity (bg portion only). */
const STATUS_BAR_CLS: Record<(typeof BACKLOG_STATUSES)[number], string> = {
  pending: 'bg-info-muted',
  running: 'bg-brand',
  failed: 'bg-warn-muted',
  dead_letter: 'bg-danger-muted',
}

/** Unfinished jobs per stage (completed is not backlog). @internal Exported for tests. */
export function stageBacklog(summary: Pick<QueueSummary, 'stages' | 'byStage'>, stage: string): number {
  const b = summary.byStage[stage] ?? {}
  return BACKLOG_STATUSES.reduce((a, st) => a + (b[st] ?? 0), 0)
}

export function QueueStageBreakdown({ summary, selectedStage, onSelect }: Props) {
  if (summary.stages.length === 0) return null
  // No backlog anywhere: a card of "0" rows says nothing the queue status does not (2026-11-18).
  if (summary.stages.every((s) => stageBacklog(summary, s) === 0)) return null

  return (
    <Card elevated className="p-3">
      <div className="flex items-baseline justify-between mb-1.5">
        <h3 className="text-2xs text-fg-secondary font-semibold">
          Backlog by stage
        </h3>
        <ChartActionsMenu
          label="Backlog by stage"
          exportFilename={`queue-stage-breakdown-${new Date().toISOString().slice(0, 10)}.csv`}
          onExportCsv={() => {
            const header = ['stage', ...STATUS_ORDER].join(',')
            const rows = summary.stages.map((s) => {
              const b = summary.byStage[s] ?? {}
              return [s, ...STATUS_ORDER.map((st) => b[st] ?? 0)].join(',')
            })
            return [header, ...rows].join('\n')
          }}
          openFilterTo="/queue?status=dead_letter"
          openFilterLabel="Open the jobs that gave up"
        />
      </div>
      <div className="space-y-1.5">
        {summary.stages.map((s) => {
          const breakdown = summary.byStage[s] ?? {}
          const totalForStage = stageBacklog(summary, s)
          return (
            <button
              key={s}
              type="button"
              onClick={() => onSelect(s === selectedStage ? '' : s)}
              // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
              className={`w-full grid grid-cols-[8rem_1fr_5rem] items-center gap-3 px-2 py-1.5 rounded-sm text-left transition-opacity ${
                selectedStage === s ? 'bg-brand/10 ring-1 ring-brand/40' : 'hover:bg-surface-overlay'
              }`}
            >
              <span className="text-xs text-fg-secondary">{queueStageLabel(s)}</span>
              {/* No backlog, no bar: a full grey track read as a full bar for 0 (2026-11-18). */}
              {totalForStage === 0 ? <span aria-hidden className="h-2" data-testid="stage-bar-empty" /> : (
              <div className="flex h-2 rounded-sm overflow-hidden bg-edge-subtle" data-testid="stage-bar">
                {BACKLOG_STATUSES.map((st) => {
                  const v = breakdown[st] ?? 0
                  if (v === 0) return null
                  return (
                    <div
                      key={st}
                      className={STATUS_BAR_CLS[st]}
                      style={{ width: `${(v / totalForStage) * 100}%` }}
                      title={`${st}: ${v}`}
                    />
                  )
                })}
              </div>
              )}
              <span className="text-2xs text-fg-muted text-right tabular-nums">{totalForStage}</span>
            </button>
          )
        })}
      </div>
    </Card>
  )
}
