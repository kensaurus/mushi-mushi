/**
 * FILE: apps/admin/src/components/first-user-test/TestSteps.tsx
 * PURPOSE: One visitor's way through the app: how it ended, where the time went, and every step with its
 *          screenshot, what the visitor did, and how long the app made them wait and read. The step where
 *          the visitor got stuck shows its screen large.
 */

import { pluralize } from '../../lib/format'
import { formatSeconds, STALL_LABEL, stepNotes, type FreshEyesSession, type FreshEyesStep } from '../../lib/freshEyes'
import { StatusMark, StatusPill } from '../signal/StatusMark'

/** App wait (dark; amber when it hit the 20 s limit) and reading (light), on the visit's own scale. */
function StepTime({ step, maxMs }: { step: FreshEyesStep; maxMs: number }) {
  const share = (ms: number) => `${Math.max(0, Math.min(100, (ms / maxMs) * 100))}%`
  return (
    <span className="flex w-full min-w-0 flex-col gap-1 @lg:w-36 @lg:shrink-0">
      <span className="text-sm whitespace-nowrap tabular-nums text-fg">
        {formatSeconds(step.app_ms / 1000)} wait{step.read_ms > 0 ? `, ${formatSeconds(step.read_ms / 1000)} read` : ''}
      </span>
      <span className="flex h-1.5 w-full overflow-hidden rounded-full bg-surface-overlay" aria-hidden="true">
        <span className={`h-full ${step.capped ? 'bg-st-slow' : 'ci-heat-5'}`} style={{ width: share(step.app_ms) }} />
        <span className="h-full ci-heat-2" style={{ width: share(step.read_ms) }} />
      </span>
    </span>
  )
}

function Step({ step, shot, maxMs, end }: { step: FreshEyesStep; shot: string | undefined; maxMs: number; end: 'stuck' | 'reached' | null }) {
  const notes = stepNotes(step)
  const picture = (size: string) => (
    <a href={shot} target="_blank" rel="noreferrer" aria-label={`Screenshot of step ${step.n}, in a new tab`} className={`block shrink-0 rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 ${size}`}>
      <img src={shot} alt={`Step ${step.n}: ${step.screen}`} loading="lazy" className="aspect-[8/5] w-full rounded-xs border border-edge-subtle object-cover object-top" />
    </a>
  )
  return (
    <li className={`flex min-w-0 gap-3 border-b border-l-2 border-b-rule-subtle py-2.5 pl-2.5 last:border-b-0 ${end === 'stuck' ? 'border-l-st-failed' : 'border-l-transparent'}`} data-stalled={end === 'stuck' || undefined}>
      <span className="w-5 shrink-0 text-right text-sm leading-6 tabular-nums text-fg-muted">{step.n}</span>
      {shot && end !== 'stuck' ? picture('w-20 @lg:w-28') : null}
      <div className="flex min-w-0 flex-1 flex-col gap-x-4 gap-y-1.5 @lg:flex-row">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">
          <span className="font-medium text-fg wrap-break-word">{step.action}</span>
          <code className="text-fg-secondary wrap-anywhere">{step.screen}</code>
          {end ? <StatusPill status={end === 'stuck' ? 'failed' : 'passed'} label={end === 'stuck' ? 'Got stuck here' : 'Goal reached'} /> : null}
          {notes.map((note) => (
            <span key={note} className="text-fg-secondary wrap-break-word">{note}</span>
          ))}
          {shot && end === 'stuck' ? picture('mt-1 w-full max-w-md') : null}
        </div>
        <StepTime step={step} maxMs={maxMs} />
      </div>
    </li>
  )
}

export function TestSteps({ session, shots, designedStop }: { session: FreshEyesSession; shots: Record<string, string>; /** A look around ends at the sign-up page on purpose. */ designedStop: boolean }) {
  const maxMs = Math.max(1, ...session.steps.map((s) => s.app_ms + s.read_ms))
  const reached = session.outcome === 'reached'
  const steps = session.steps.length - 1
  const last = session.steps.length - 1
  return (
    <div className="@container flex min-w-0 flex-col gap-2" data-testid="fresh-eyes-timeline">
      <p className="flex items-start gap-2 text-sm font-medium text-fg">
        <StatusMark status={reached ? 'passed' : designedStop ? 'idle' : 'failed'} label={reached ? 'Reached the goal' : designedStop ? 'Ended at sign-up' : 'Got stuck'} className="mt-0.5" />
        <span className="min-w-0 wrap-break-word">
          {reached ? (
            <>
              Reached the goal in {steps} {pluralize(steps, 'step')}, {session.ttfv_seconds == null ? 'but one wait hit the 20 s limit, so the time is not measured' : `${formatSeconds(session.ttfv_seconds)} to first value`}.
            </>
          ) : designedStop ? (
            <>Ended at the sign-up page (<code>{session.stall?.screen}</code>), as far as looking around goes.</>
          ) : (
            <>{STALL_LABEL[session.stall?.reason ?? 'out_of_steps']} at <code>{session.stall?.screen}</code>, step {session.stall?.step}.</>
          )}
        </span>
      </p>
      {session.stall?.detail ? <p className="max-w-reading pl-5 text-sm text-fg-secondary">{session.stall.detail}</p> : null}
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-5 text-sm text-fg-secondary" title={`The model's own thinking time (${formatSeconds(session.model_seconds)}) is not counted.`}>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-3 rounded-xs ci-heat-5" aria-hidden="true" />
          Waited for the app <span className="font-medium tabular-nums text-fg">{formatSeconds(session.app_seconds)}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-3 rounded-xs ci-heat-2" aria-hidden="true" />
          Read <span className="font-medium tabular-nums text-fg">{formatSeconds(session.read_seconds)}</span>
        </span>
        {session.backtracks > 0 ? <span>Went back {session.backtracks} {pluralize(session.backtracks, 'time')}</span> : null}
      </p>
      <ol aria-label="Steps the visitor took" className="flex flex-col border-t border-rule-subtle" data-testid="fresh-eyes-steps">
        {session.steps.map((step, i) => (
          <Step
            key={`${step.n}-${i}`}
            step={step}
            shot={step.shot ? shots[step.shot] : undefined}
            maxMs={maxMs}
            end={i !== last ? null : reached ? 'reached' : !designedStop && session.stall?.step === step.n ? 'stuck' : null}
          />
        ))}
      </ol>
    </div>
  )
}
