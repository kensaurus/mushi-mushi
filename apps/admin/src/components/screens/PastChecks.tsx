/**
 * FILE: apps/admin/src/components/screens/PastChecks.tsx
 * PURPOSE: Screens → Past checks: every check of this app, to open one or to compare two.
 */

import { useState } from 'react'
import { pagesKnownLine, runInProgress, runStateWord, screensDate, type UxScorecardRun } from '../../lib/uxScorecard'
import { checkDifferences } from '../../lib/screensProvenance'
import { Sign } from '../signal/Sign'
import { StatusPill } from '../signal/StatusMark'
import { Badge, Btn, Card } from '../ui'
import { CheckBands } from './CheckBands'
import { ScreensCompareChecks } from './ScreensCompareChecks'
import { failedReason } from './ScreensFailedCheck'
import { ScreensStalledReview } from './ScreensStalledReview'

/** A check that can be compared: finished, with screens. */
function comparable(r: UxScorecardRun): boolean {
  return r.status === 'done' && (r.saved ?? r.counts?.pages ?? 0) > 0
}

/**
 * Every past check, each told apart by its date and time, what differs from
 * the others and its score (live walk 2026-12-01: rows read the same except their age).
 * Tick two to compare them side by side.
 */
export function PastChecks({
  projectId,
  runs,
  current,
  appName,
  onOpen,
  onStalledChanged,
}: {
  projectId: string
  runs: readonly UxScorecardRun[]
  current: string
  appName: string
  onOpen: (id: string) => void
  /** A folder review that lost its page was finished (open it), or started on the server or stopped (reload). */
  onStalledChanged: (id: string, finished: boolean) => void
}) {
  const [ticked, setTicked] = useState<string[]>([])
  const [comparing, setComparing] = useState<[UxScorecardRun, UxScorecardRun] | null>(null)
  // A third tick replaces the oldest of the two.
  const tick = (id: string) => setTicked((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id].slice(-2)))
  const { same, own } = checkDifferences(runs)
  const pair = ticked.map((id) => runs.find((r) => r.local_run_id === id)).filter((r): r is UxScorecardRun => !!r)
  return (
    <Card className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Btn kind="open" size="sm" variant="ghost" disabled={pair.length !== 2} onClick={() => pair.length === 2 && setComparing([pair[0]!, pair[1]!])} data-testid="screens-compare-two">
          Compare
        </Btn>
        <span className="text-sm text-fg-secondary">{pair.length === 2 ? 'Compare the two ticked checks, screen by screen.' : `Tick two checks to compare (${pair.length} of 2 ticked).`}</span>
        <span className="ml-auto flex flex-wrap items-center gap-x-3 text-sm text-fg-secondary" aria-hidden="true">
          <span><Sign char="▲" className="text-danger" /> need work</span>
          <span><Sign char="◆" className="text-warn" /> OK with problems</span>
          <span><Sign char="●" className="text-ok" /> good</span>
        </span>
      </div>
      {same.length > 0 ? <p className="text-sm text-fg-secondary" data-testid="screens-checks-same">{`The same in every check: ${same.join(' · ')}`}</p> : null}
      {comparing ? <ScreensCompareChecks key={comparing.map((r) => r.local_run_id).join('|')} projectId={projectId} runs={comparing} onClose={() => setComparing(null)} /> : null}
      <ol className="panel-bleed divide-y divide-rule-subtle border-t border-rule-subtle" data-testid="screens-checks">
        {runs.map((r) => {
          // ADR 0133 / P2-12: a past check says how its screens spread over the bands, never one typical number.
          const bands = r.counts?.bands ?? null
          const shown = r.local_run_id === current
          const canTick = comparable(r)
          const failed = r.status === 'failed' && !r.siteCheck?.didNotRun
          const facts = [failed ? failedReason(r) : r.siteCheck?.didNotRun, ...(own.get(r.local_run_id) ?? []), pagesKnownLine(r)].filter(Boolean).join(' · ')
          const screensSaved = r.saved ?? r.counts?.pages ?? 0
          return (
            <li key={r.local_run_id} className={`flex flex-wrap items-center gap-3 px-4 py-2 ${shown ? 'row-chosen' : 'hover:bg-surface-hover'}`}>
              <input
                type="checkbox"
                checked={ticked.includes(r.local_run_id)}
                disabled={!canTick}
                onChange={() => tick(r.local_run_id)}
                aria-label={`Select: compare the check from ${screensDate(r.started_at, { time: true })}`}
                title={canTick ? undefined : 'Only a finished check with screens can be compared'}
              />
              <span className="flex min-w-0 grow basis-48 flex-wrap items-baseline gap-x-3 sm:flex-nowrap">
                <span className="shrink-0 text-sm font-medium text-fg">{screensDate(r.started_at, { time: true })}</span>
                {facts ? <span className={`min-w-0 text-sm ${failed ? 'text-fg' : 'truncate text-fg-muted'}`} title={facts}>{facts}</span> : null}
              </span>
              {/* What was saved, not what was sent: a refused upload of 24 saved 0. */}
              {screensSaved > 0 || !failed ? (
                <span className="text-sm text-fg-secondary">
                  {r.partial ? 'partial (' : ''}
                  {screensSaved} {screensSaved === 1 ? 'screen' : 'screens'}
                  {r.partial ? ')' : ''}
                </span>
              ) : null}
              {bands ? (
                <CheckBands bands={bands} />
              ) : r.upload?.stalled ? (
                <Badge tone="warn">review stopped</Badge>
              ) : failed ? (
                <StatusPill status="failed" />
              ) : r.status !== 'done' ? (
                <Badge tone="neutral">{r.upload?.sending ? 'receiving pictures' : runInProgress(r) ? 'checking now' : runStateWord(r)}</Badge>
              ) : null}
              {shown ? (
                <span className="flex w-20 justify-end"><Badge tone="brand">Showing</Badge></span>
              ) : (
                <span className="flex w-20 justify-end">
                  <Btn kind="open" variant="ghost" size="sm" onClick={() => onOpen(r.local_run_id)}>
                    Open
                  </Btn>
                </span>
              )}
              {r.upload?.stalled ? (
                <ScreensStalledReview projectId={projectId} runId={r.local_run_id} startedAt={r.started_at} appName={appName} upload={r.upload} onChanged={onStalledChanged} />
              ) : null}
            </li>
          )
        })}
      </ol>
    </Card>
  )
}
