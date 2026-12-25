/**
 * FILE: apps/admin/src/components/first-user-test/TestDetail.tsx
 * PURPOSE: The first-time user test in hand: how it ended, what stopped the visitors and the bugs filed for
 *          it, then each visitor's steps. A waiting test can be cancelled; a failed one says why.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  plainRunDetail,
  runHeadline,
  runMark,
  runWord,
  type FreshEyesPersona,
  type FreshEyesRunDetail,
  type FreshEyesRunListItem,
  type FreshEyesRunner,
} from '../../lib/freshEyes'
import { LINK_ACCENT } from '../../lib/chipTone'
import { apiFetch } from '../../lib/supabase'
import { PersonaAvatar } from '../personas/PersonaAvatar'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { Btn, ErrorAlert, Loading, RelativeTime, SegmentedControl } from '../ui'
import { TestSteps } from './TestSteps'

const SEVERITY: Record<'high' | 'medium' | 'low', { status: RunStatus; label: string }> = {
  high: { status: 'failed', label: 'High' },
  medium: { status: 'slow', label: 'Medium' },
  low: { status: 'idle', label: 'Low' },
}

export function TestDetail({ projectId, run, detail, error, onRetry, persona, runner, canCancel, onChanged }: {
  projectId: string
  run: FreshEyesRunListItem
  /** Its steps, screenshots and bugs; null while they are read. */
  detail: FreshEyesRunDetail | null
  error: string | null
  onRetry: () => void
  persona: FreshEyesPersona | null
  runner: FreshEyesRunner | null
  /** Why nothing can be changed here; null when it can. */
  canCancel: boolean
  onChanged: () => void
}) {
  const sessions = detail?.run.timeline ?? []
  const [picked, setPicked] = useState<string | null>(null)
  // The visitor who got stuck is what the test is read for.
  const session = sessions.find((s) => String(s.index) === picked) ?? sessions.find((s) => s.outcome === 'stalled') ?? sessions[0]
  const findings = run.findings ?? []
  const mark = runMark(run)

  return (
    <article className="flex min-w-0 flex-col gap-5" data-testid="fresh-eyes-run">
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <StatusPill status={mark} label={runWord(run)} strike={false} />
          <RelativeTime value={run.started_at} />
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-break-word">{runHeadline(run)}</h3>
        <dl
          // mushi-mushi-allowlist: label column / value column, so the values start at one x
          className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1 text-sm">
          {run.goal ? (
            <>
              <dt className="text-fg-secondary">Goal</dt>
              <dd className="text-fg wrap-break-word">{run.goal}</dd>
            </>
          ) : null}
          {run.start_url ? (
            <>
              <dt className="text-fg-secondary">Starts at</dt>
              <dd className="text-fg wrap-anywhere"><code>{run.start_url}</code></dd>
            </>
          ) : null}
          <dt className="text-fg-secondary">Visitor</dt>
          <dd className="flex min-w-0 items-center gap-2 text-fg" data-testid="fresh-eyes-run-persona">
            {persona ? <PersonaAvatar persona={persona} size="sm" decorative /> : null}
            <span className="min-w-0 wrap-break-word">{persona?.name ?? 'A plain first-time visitor'}{run.dry_run ? ', looking around only' : run.has_account ? ', with a test account' : ', with no account'}</span>
          </dd>
        </dl>
      </header>

      <State projectId={projectId} run={run} started={sessions.length > 0} runner={runner} canCancel={canCancel} onChanged={onChanged} />

      {run.status === 'done' || findings.length > 0 ? (
        <section aria-label="What it found" className="flex flex-col gap-1">
          <h4 className="text-sm font-semibold text-fg">What it found</h4>
          {findings.length === 0 ? (
            <p className="text-sm text-fg-secondary">No problem it could confirm.</p>
          ) : (
            <ul className="flex flex-col">
              {findings.map((f) => (
                <li key={f.fingerprint} className="flex flex-col gap-0.5 border-b border-rule-subtle py-2 text-sm">
                  <span className="text-fg wrap-break-word">{f.summary}</span>
                  <span className="flex flex-wrap items-center gap-x-3 text-fg-secondary">
                    <StatusPill status={SEVERITY[f.severity].status} label={SEVERITY[f.severity].label} />
                    {f.basis === 'measured' ? 'Measured' : `${f.sessions.length} visitors agreed`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {detail && detail.reports.length > 0 ? (
            <p className="flex flex-wrap gap-x-3 gap-y-1 pt-1 text-sm text-fg-secondary">
              Filed as
              {detail.reports.map((r) => (
                <Link key={r.id} className={`${LINK_ACCENT} wrap-break-word`} to={`/reports/${r.id}`}>{r.title}</Link>
              ))}
            </p>
          ) : null}
        </section>
      ) : null}

      {error && !detail ? <ErrorAlert message={`Its steps could not be read: ${error}`} onRetry={onRetry} /> : null}
      {!detail && !error ? <Loading text="Loading its steps…" /> : null}
      {session && detail ? (
        <section aria-label="Step by step" className="flex min-w-0 flex-col gap-3">
          <h4 className="text-sm font-semibold text-fg">Step by step</h4>
          {sessions.length > 1 ? (
            <SegmentedControl
              size="sm"
              wrap
              className="self-start"
              ariaLabel="Visitors"
              value={String(session.index)}
              options={sessions.map((s) => ({ id: String(s.index), label: `Visitor ${s.index}` }))}
              onChange={setPicked}
            />
          ) : null}
          <TestSteps key={session.index} session={session} shots={detail.shots} designedStop={run.dry_run === true && session.stall?.reason === 'signup_wall'} />
        </section>
      ) : null}
    </article>
  )
}

/** What a test that has no result yet, or has none at all, is doing. */
function State({ projectId, run, started, runner, canCancel, onChanged }: { projectId: string; run: FreshEyesRunListItem; started: boolean; runner: FreshEyesRunner | null; canCancel: boolean; onChanged: () => void }) {
  const [cancelling, setCancelling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancel = async () => {
    setCancelling(true)
    setError(null)
    const res = await apiFetch(`/v1/admin/projects/${projectId}/fresh-eyes/${run.local_run_id}/cancel`, { method: 'POST' })
    setCancelling(false)
    if (!res.ok) setError(res.error?.message ?? 'It could not be cancelled.')
    else onChanged()
  }

  if (run.status === 'queued') {
    return (
      <div className="flex flex-col items-start gap-2 text-sm">
        <p className="text-fg" data-testid="fresh-eyes-run-state">
          Waiting for {runner?.hostname ?? 'your computer'} to start it. {runner?.state === 'busy' ? 'It is busy with another job right now.' : 'This usually takes about a minute.'}
        </p>
        {canCancel ? (
          <Btn kind="destructive" glyph="stop" variant="ghost" size="sm" onClick={() => void cancel()} loading={cancelling}>
            Cancel
          </Btn>
        ) : null}
        {error ? <p role="alert" className="text-danger">{error}</p> : null}
      </div>
    )
  }
  if (run.status === 'running' && !started) {
    return <p className="max-w-reading text-sm text-fg" data-testid="fresh-eyes-run-state">Each visitor takes a few minutes. The steps show here when the test ends.</p>
  }
  // The title says why already when a test ended before its first visitor.
  if (!run.detail || plainRunDetail(run.detail) === runHeadline(run)) return null
  return (
    <p className="max-w-reading text-sm text-fg-secondary wrap-break-word" data-testid="fresh-eyes-run-state">
      {run.status === 'failed' ? 'It failed: ' : ''}
      {plainRunDetail(run.detail)}
    </p>
  )
}
