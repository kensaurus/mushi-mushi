/**
 * FILE: apps/admin/src/components/iterate/PdcaRunDrawer.tsx
 * PURPOSE: Run detail drawer with iteration timeline, critique panel, and export CTA.
 */

import { useEffect, useRef, useState } from 'react'
import { Btn, RelativeTime } from '../ui'
import { Drawer } from '../Drawer'
import { ScoreBar } from './ScoreBar'
import type { PdcaIteration, PdcaRun } from './types'
import { RoundColumns } from './RoundColumns'
import { RUN_STATE, STATUS_LABEL, personaLabel } from './types'
import { StatusPill } from '../signal/StatusMark'
import { LIVE_RUN_POLL_MS, tabVisible } from '../../lib/useFocusRefresh'

interface Props {
  run: PdcaRun
  open: boolean
  onClose: () => void
  /** Asks for confirmation before aborting (the page owns the dialog). */
  onAbort: (id: string) => void
  onTrigger: (id: string) => void
  onRefresh: () => void
  /** True while a Trigger or Abort for this run is in flight. */
  busy?: boolean
  /** False for a viewer, who reads the run. */
  mayChange?: boolean
}

function statusBadge(status: PdcaRun['status']) {
  return <StatusPill status={RUN_STATE[status]} label={STATUS_LABEL[status]} />
}

export function PdcaRunDrawer({ run, open, onClose, onAbort, onTrigger, onRefresh, busy = false, mayChange = true }: Props) {
  const iterations = run.iterations ?? []
  const [activeIter, setActiveIter] = useState<PdcaIteration | null>(iterations.at(-1) ?? null)

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  useEffect(() => {
    if (run.status === 'running' || run.status === 'queued') {
      pollRef.current = setInterval(() => {
        if (tabVisible()) onRefresh()
      }, LIVE_RUN_POLL_MS)
    }
    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current)
        pollRef.current = null
      }
    }
  }, [run.status, onRefresh])

  useEffect(() => {
    if (iterations.length > 0) setActiveIter(iterations.at(-1)!)
  }, [iterations.length, iterations])

  return (
    <Drawer padded open={open} onClose={onClose} title={`Run: ${run.target_url}`} width="lg">
      <div className="space-y-5 pb-8">
        <div className="flex flex-wrap items-center gap-3">
          {statusBadge(run.status)}
          <span className="text-xs text-fg-muted">
            Round {run.current_iteration} of {run.iterations_target}
          </span>
          {run.final_score != null && (
            <ScoreBar score={run.final_score} target={run.target_score} />
          )}
          {mayChange && run.status === 'queued' && (
            <Btn kind="run" size="sm" variant="primary" onClick={() => onTrigger(run.id)} disabled={busy} loading={busy}>
              Trigger now
            </Btn>
          )}
          {mayChange && (run.status === 'queued' || run.status === 'running') && (
            <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" onClick={() => onAbort(run.id)} disabled={busy}>
              Abort
            </Btn>
          )}
          {(run.status === 'running' || run.status === 'queued') && (
            <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh}>
              Refresh
            </Btn>
          )}
        </div>

        <RoundColumns rounds={iterations} planned={run.iterations_target} target={run.target_score} current={activeIter?.id ?? null} onPick={setActiveIter} />

        {iterations.length === 0 ? (
          <p className="text-sm text-fg-secondary">
            {run.status === 'queued' ? 'Waiting to start. Trigger now starts the first round.' : 'No rounds recorded yet.'}
          </p>
        ) : null}

        {activeIter && (
          <section className="space-y-2 border-t border-rule-subtle pt-4 text-sm">
            <h3 className="flex flex-wrap items-baseline gap-x-3 font-semibold text-fg">
              Round {activeIter.iteration_n}
              <span className="font-normal text-fg-secondary tabular-nums">
                {(activeIter.ms_elapsed / 1000).toFixed(1)} s · {activeIter.model_cost_usd == null ? 'no price on record' : `$${Number(activeIter.model_cost_usd).toFixed(4)}`}
              </span>
            </h3>
            {Object.keys(activeIter.score_breakdown).length > 0 && (
              <ul className="space-y-1">
                {Object.entries(activeIter.score_breakdown).map(([dim, val]) => (
                  <li key={dim} className="flex items-center gap-2">
                    <span className="w-40 truncate text-fg-secondary first-letter:uppercase">{dim.replace(/_/g, ' ')}</span>
                    <ScoreBar score={val} />
                  </li>
                ))}
              </ul>
            )}
            {activeIter.critique_text && <p className="max-w-prose leading-relaxed whitespace-pre-line text-fg">{activeIter.critique_text}</p>}
          </section>
        )}

        <div className="space-y-1 border-t border-rule-subtle pt-4 text-sm text-fg-secondary">
          <div className="flex gap-2">
            <span className="w-28 shrink-0">Goal</span>
            <span className="text-fg">{run.goal}</span>
          </div>
          <div className="flex gap-2">
            <span className="w-28 shrink-0">Drafted by</span>
            <span>{run.primary_model}</span>
          </div>
          <div className="flex gap-2">
            <span className="w-28 shrink-0">Scored by</span>
            <span>{run.judge_model}</span>
          </div>
          <div className="flex gap-2">
            <span className="w-28 shrink-0">Reviewed as</span>
            <span title={run.persona}>{personaLabel(run.persona)}</span>
          </div>
          <div className="flex gap-2">
            <span className="w-28 shrink-0">Target score</span>
            <span>{Math.round(run.target_score * 100)}%</span>
          </div>
          {run.started_at && (
            <div className="flex gap-2">
              <span className="w-28 shrink-0">Started</span>
              <RelativeTime value={run.started_at} />
            </div>
          )}
          {run.finished_at && (
            <div className="flex gap-2">
              <span className="w-28 shrink-0">Finished</span>
              <RelativeTime value={run.finished_at} />
            </div>
          )}
        </div>

        {run.status === 'succeeded' && iterations.length > 0 && (
          <div className="border-t border-rule-subtle pt-4">
            <p className="text-sm text-fg-secondary">Paste the reviews of all rounds into a pull request or an issue.</p>
            <Btn kind="bring" glyph="copy"
              size="sm"
              variant="ghost"
              className="mt-2"
              onClick={() => {
                const text = iterations
                  .map(
                    (i) =>
                      `**Iteration ${i.iteration_n}** (score ${i.score?.toFixed(2) ?? '?'})\n${i.critique_text ?? ''}`,
                  )
                  .join('\n\n---\n\n')
                void navigator.clipboard.writeText(text)
              }}
            >
              Copy all reviews
            </Btn>
          </div>
        )}
      </div>
    </Drawer>
  )
}
