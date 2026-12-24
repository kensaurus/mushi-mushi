/**
 * FILE: apps/admin/src/components/first-user-test/ComputerLine.tsx
 * PURPOSE: The user's computer, which runs the tests: ready, or what stops it with the one command that
 *          fixes it (2026-11-19: an offline computer blocked Run now with nothing to press).
 */

import { runnerFix, runnerMark, runnerMessage, type FreshEyesRunner } from '../../lib/freshEyes'
import { WorkerUpdateHint } from '../pipeline/WorkerUpdateHint'
import { StatusPill } from '../signal/StatusMark'
import { Btn, CodeValue } from '../ui'

export function ComputerLine({ runner }: { runner: FreshEyesRunner | null | undefined }) {
  const mark = runnerMark(runner)
  const message = runnerMessage(runner)
  if (message.canRun) return <StatusPill status={mark.status} label={mark.label} />
  const fix = runnerFix(runner)
  return (
    <div className="flex min-w-0 flex-col items-start gap-2 text-sm text-fg" data-testid="fresh-eyes-computer">
      <StatusPill status={mark.status} label={mark.label} />
      <p className="max-w-reading" data-testid="fresh-eyes-runner">{message.text}</p>
      {runner?.state === 'outdated' ? (
        // A block of its own: the command, how to update a Linux service, and the docs.
        <WorkerUpdateHint platform={runner.platform} testId="fresh-eyes-update" />
      ) : fix ? (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-fg-secondary" data-testid="fresh-eyes-fix">
          <CodeValue inline value={fix.command} />
          {fix.after}
        </span>
      ) : null}
      <Btn kind="open" size="sm" variant="ghost" to="/pipeline?tab=workers">
        Open Workers
      </Btn>
    </div>
  )
}
