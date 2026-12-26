/**
 * FILE: apps/admin/src/components/first-user-test/TryLines.tsx
 * PURPOSE: The picture of a first-time user test: each visitor's try on one line, every step as long as it
 *          took (app wait and reading), all on one scale, ending at the goal or where the visitor stopped.
 *          Pressing a line shows that visitor's steps below.
 */

import { formatSeconds, stepSeconds, tryEnd, type FreshEyesSession } from '../../lib/freshEyes'
import { StatusMark } from '../signal/StatusMark'

export function TryLines({ sessions, lookAround, picked, onPick }: {
  sessions: readonly FreshEyesSession[]
  /** A look around ends at the sign-up page on purpose. */
  lookAround: boolean
  picked: number
  onPick: (index: number) => void
}) {
  const total = (s: FreshEyesSession) => s.steps.reduce((sum, st) => sum + stepSeconds(st), 0)
  const longest = Math.max(1, ...sessions.map(total))
  return (
    <ul aria-label="Tries" className="-mx-2 flex flex-col" data-testid="fresh-eyes-tries">
      {sessions.map((s) => {
        const end = tryEnd(s, lookAround)
        return (
          <li key={s.index}>
            <button
              type="button"
              aria-pressed={s.index === picked}
              onClick={() => onPick(s.index)}
              className="group flex w-full flex-col gap-1.5 rounded-md px-2 py-2 text-left text-sm hover:bg-surface-overlay/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 aria-pressed:bg-surface-overlay"
            >
              <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="text-fg group-aria-pressed:font-semibold">Visitor {s.index}</span>
                <span className="text-fg-secondary tabular-nums">{end.words}</span>
              </span>
              <span className="flex w-full items-center gap-1.5" aria-hidden="true">
                <span className="flex h-3 min-w-0 gap-0.5" style={{ width: `${(total(s) / longest) * 100}%` }} data-testid="fresh-eyes-try">
                  {s.steps.map((st, i) => (
                    <span
                      key={`${st.n}-${i}`}
                      title={`${st.action}: ${formatSeconds(stepSeconds(st))}`}
                      className={`h-full min-w-0.5 rounded-xs ${end.status === 'failed' && i === s.steps.length - 1 ? 'bg-st-failed' : 'ci-heat-4'}`}
                      style={{ flex: `${stepSeconds(st)} 0 0px` }}
                    />
                  ))}
                </span>
                <StatusMark status={end.status} label={end.words} />
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
