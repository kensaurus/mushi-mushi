/**
 * FILE: apps/admin/src/components/iterate/PdcaRunTable.tsx
 * PURPOSE: Runs list with status badges, progress, and row actions.
 */

import { useMediaQuery } from '../../lib/useMediaQuery'
import { Btn, EmptyState, RelativeTime } from '../ui'
import { StatusPill } from '../signal/StatusMark'
import { IconChevronRight } from '../icons'
import { ScoreBar } from './ScoreBar'
import type { PdcaRun } from './types'
import { RUN_STATE, STATUS_LABEL, personaLabel } from './types'

interface Props {
  runs: PdcaRun[]
  projectName: string | null
  onOpen: (run: PdcaRun) => void
  /** Asks for confirmation before aborting (the page owns the dialog). */
  onAbort: (id: string) => void
  onTrigger: (id: string) => void
  /** False for a viewer: rows open, and offer nothing else. */
  mayChange?: boolean
  /** Run ids with a Trigger or Abort request in flight. */
  busyIds?: ReadonlySet<string>
}

function statusBadge(status: PdcaRun['status']) {
  return <StatusPill status={RUN_STATE[status]} label={STATUS_LABEL[status]} />
}

export function PdcaRunTable({ runs, projectName, onOpen, onAbort, onTrigger, busyIds, mayChange = true }: Props) {
  const narrow = useMediaQuery('(max-width: 1023.98px)')
  if (runs.length === 0) {
    return (
      <EmptyState
        title={projectName ? `No improvement runs for ${projectName} yet` : 'No improvement runs yet'}
        description="Start one on New Run: give the page address and who should review it. Each run lists its rounds, their scores and the reviewer's notes."
      />
    )
  }

  // A phone, or a tablet beside the sidebar, has room for the page and its state, not seven columns: the row opens the run, and Trigger and
  // Abort are in the panel it opens (review 2026-12-23: neither could be reached).
  if (narrow) {
    return (
      <ul className="list-none divide-y divide-rule-subtle p-0" aria-label="Improvement runs">
        {runs.map((run) => (
          <li key={run.id}>
            <button
              type="button"
              onClick={() => onOpen(run)}
              className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-sm py-2 text-left hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-sm font-medium wrap-anywhere text-fg">{run.target_url.replace(/^https?:\/\//, '')}</span>
                <span className="flex flex-wrap items-center gap-x-3 text-sm text-fg-secondary tabular-nums">
                  <span>Round {run.current_iteration} of {run.iterations_target}</span>
                  {run.final_score != null ? <ScoreBar score={run.final_score} target={run.target_score} /> : null}
                  <RelativeTime value={run.created_at} />
                </span>
              </span>
              {statusBadge(run.status)}
              <IconChevronRight className="h-4 w-4 shrink-0 text-fg-secondary" />
            </button>
          </li>
        ))}
      </ul>
    )
  }

  return (
    <div className="overflow-x-auto">
      <table className="data-table">
        <thead>
          <tr>
            <th>Page</th>
            <th>State</th>
            <th>Rounds</th>
            <th>Score, with its target</th>
            <th className="hidden 2xl:table-cell">Reviewed as</th>
            <th>Started</th>
            <th className="relative"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr
              key={run.id}
            >
              {/* mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas) */}
              <td className="max-w-[28ch] truncate" title={run.target_url}>
                <button type="button" onClick={() => onOpen(run)} className="max-w-full truncate rounded-xs font-medium text-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">
                  {run.target_url.replace(/^https?:\/\//, '')}
                </button>
              </td>
              <td>{statusBadge(run.status)}</td>
              <td className="whitespace-nowrap tabular-nums text-fg-secondary">
                {run.current_iteration} of {run.iterations_target}
              </td>
              <td>
                {run.final_score == null && (run.status === 'queued' || run.status === 'running') ? null : <ScoreBar score={run.final_score} target={run.target_score} />}
              </td>
              <td className="hidden text-fg-secondary 2xl:table-cell" title={personaLabel(run.persona)}>{personaLabel(run.persona).replace(/ \(.*$/, '')}</td>
              <td className="whitespace-nowrap text-fg-secondary">
                <RelativeTime value={run.created_at} />
              </td>
              <td>
                <div className="flex items-center justify-end gap-1">
                  {mayChange && run.status === 'queued' && (
                    <Btn kind="run" size="sm" variant="ghost" onClick={() => onTrigger(run.id)} disabled={busyIds?.has(run.id)}>
                      Trigger
                    </Btn>
                  )}
                  {mayChange && (run.status === 'queued' || run.status === 'running') && (
                    <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" onClick={() => onAbort(run.id)} disabled={busyIds?.has(run.id)}>
                      Abort
                    </Btn>
                  )}
                  <Btn kind="open" glyph="none" size="sm" variant="ghost" onClick={() => onOpen(run)} aria-label="Open run detail">
                    <IconChevronRight className="h-3 w-3" />
                  </Btn>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
