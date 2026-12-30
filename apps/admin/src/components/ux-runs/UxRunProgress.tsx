/**
 * FILE: apps/admin/src/components/ux-runs/UxRunProgress.tsx
 * PURPOSE: What the open run did, in one line, with one mark per screen that
 *          opens it. While it runs: its phase, what it is doing now (the
 *          screen and attempt) and how many screens are finished. Then the
 *          agent, model, skill and branch it runs with, and the page's first
 *          action (`children`). Fed by the run row, which the
 *          CLI updates as it goes and at least every 30 s while the agent
 *          works (Realtime reloads the page). A run that stops checking in
 *          is called out, so a dead run never looks live.
 */

import type { ReactNode } from 'react'
import { StateMarks } from '../signal/StateMarks'
import { Callout, RelativeTime } from '../ui'
import { useNow } from '../../lib/useNow'
import {
  sortSurfaces,
  UX_PHASE_LABEL,
  uxDuration,
  uxQuietWords,
  uxRunQuietMinutes,
  uxRunSentence,
  uxShownRun,
  type UxRunListItem,
  type UxSurfaceRow,
  type UxSurfaceStatus,
} from '../../lib/uxRuns'
import { screenMark, UxRunState } from './UxScreenState'

const FINISHED: UxSurfaceStatus[] = ['accepted', 'reverted', 'skipped', 'regressed', 'blocked']

export function UxRunProgress({ run, surfaces, onOpen, children }: { run: UxRunListItem; surfaces: UxSurfaceRow[]; onOpen: (surfaceKey: string) => void; children?: ReactNode }) {
  const total = surfaces.length
  const counts: Partial<Record<UxSurfaceStatus, number>> = {}
  // `surfaces` come as the page shows them: what an ended run left behind is "Not finished".
  for (const s of surfaces) counts[s.status] = (counts[s.status] ?? 0) + 1
  const done = FINISHED.reduce((n, st) => n + (counts[st] ?? 0), 0)
  const phase = run.phase ?? (run.status === 'running' ? 'working' : run.status === 'failed' ? 'failed' : 'done')
  const checking = run.status === 'running' && phase !== 'done' && phase !== 'failed'
  const nowMs = useNow(1000, checking)
  const quiet = uxRunQuietMinutes(run, nowMs)
  const shown = uxShownRun(run, nowMs)
  const live = checking && shown === 'running'
  const current = run.current_surface ? surfaces.find((s) => s.surface_key === run.current_surface) : null
  const now = live
    ? current && run.current_attempt
      ? `${current.label}, attempt ${run.current_attempt}`
      : run.phase_detail
    : null
  const step = live && current ? run.current_progress : null
  const who = [run.agent + (run.model ? ` · ${run.model}` : ''), run.skill ? `skill ${run.skill}` : null, run.branch ? `${run.branch}${run.base_ref ? ` (from ${run.base_ref})` : ''}` : null]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4" data-testid="ux-run-lead">
      <div className="flex min-w-0 flex-1 basis-80 flex-col gap-2 text-sm">
        <h2 className="text-lg leading-7 font-semibold text-fg text-pretty">{uxRunSentence({ status: shown, counts })}</h2>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-fg-secondary" aria-live="polite">
          <UxRunState status={shown} label={live ? (UX_PHASE_LABEL[phase] ?? phase) : undefined} />
          {now ? <span>{now}</span> : null}
          {live ? <span className="tabular-nums">{total ? `${done} of ${total} screens done` : 'Mapping screens…'}</span> : <RelativeTime value={run.finished_at ?? (quiet > 0 ? run.updated_at : run.started_at)} />}
        </p>
        {step ? (
          <p className="min-w-0 text-fg-secondary">
            <span className="block truncate">
              {uxDuration(nowMs - Date.parse(step.started_at))}
              {step.timeout_ms ? ` of ${uxDuration(step.timeout_ms)}` : ''}
              {' · '}
              {step.steps ? `${step.steps} step${step.steps === 1 ? '' : 's'}` : 'Reading the brief'}
              {step.last_step ? ` · ${step.last_step}` : null}
            </span>
            {step.files.length > 0 ? (
              <span className="block truncate" title={step.files.join('\n')}>
                Changed so far: {step.files.slice(0, 6).join(', ')}
                {step.files.length > 6 ? ` +${step.files.length - 6} more` : ''}
              </span>
            ) : null}
          </p>
        ) : null}
        {quiet > 0 ? (
          <Callout tone="warn">
            No update for {uxQuietWords(quiet)}. The run may have stopped. Press Resume in the studio (<code className="font-mono">mushi ux ui</code>), or run{' '}
            <code className="font-mono">mushi ux run --resume {run.local_run_id}</code>: it carries on from the first unfinished screen.
          </Callout>
        ) : null}
        {run.error ? <Callout tone="danger">{run.error.split('\n')[0]}</Callout> : null}
        {children}
        <p className="text-fg-secondary wrap-anywhere">{who}</p>
      </div>
      <StateMarks label="Screens of this run" marks={sortSurfaces(surfaces).map((s) => screenMark(s.id, s.label, s.status, () => onOpen(s.surface_key)))} className="max-w-md" />
    </div>
  )
}
