/**
 * FILE: apps/admin/src/components/screens/ScreensScoreTheRest.tsx
 * PURPOSE: A check whose AI budget ran out before every screen was scored
 *          (g17, hhtp 2026-12-05: the budget held for 1 screen, the capture
 *          took 25, and 23 came back as raw 402s). This line says how many
 *          screens the budget covered and offers "Score the rest", which holds
 *          more budget only when the person presses it, at most the cost it
 *          names.
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { scoreTheRest, scoreTheRestUsd, type UploadProgress } from '../../lib/screens'

/** @internal Exported for tests only. Pure: the line for a check whose budget ran out. */
export function budgetLeftLine(left: number, covered: number): string {
  return `${left} ${left === 1 ? 'screen was' : 'screens were'} not scored: the AI budget held for this check covered ${covered} ${covered === 1 ? 'screen' : 'screens'}.`
}

/** @internal Exported for tests only. Pure: the button, with the most it can spend. */
export function scoreTheRestLabel(left: number): string {
  return `Score the rest (${left} ${left === 1 ? 'screen' : 'screens'}, up to $${scoreTheRestUsd(left).toFixed(2)})`
}

export function ScreensScoreTheRest({
  projectId,
  runId,
  appName,
  left,
  covered,
  onDone,
}: {
  projectId: string
  runId: string
  appName: string
  left: number
  covered: number
  onDone: () => void
}) {
  const [progress, setProgress] = useState<UploadProgress | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await scoreTheRest(projectId, runId, appName, setProgress)
      const closing = r.errors.find((e) => e.startsWith('closing'))
      if (closing) setError(`The screens were scored, but the check did not close (${closing.replace(/^closing: /, '')}). Try again.`)
      else if (r.errors.length) setError(r.errors.slice(0, 3).join(' '))
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The rest was not scored. Try again.')
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  return (
    <div className="flex flex-col gap-1 border-l-2 border-warn py-0.5 pl-3" role="status" data-testid="screens-budget-left">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg">
        <span className="font-medium">
          {progress ? (progress.step === 'grouping' || progress.step === 'done' ? 'Writing the summary… keep this page open.' : `Scoring ${progress.done} of ${progress.total} · keep this page open.`) : budgetLeftLine(left, covered)}
        </span>
        <Btn size="sm" variant="primary" onClick={() => void run()} disabled={busy} data-testid="screens-score-the-rest">
          {busy ? 'Scoring…' : scoreTheRestLabel(left)}
        </Btn>
      </p>
      <p className="text-xs text-fg-secondary">It holds more of this app&apos;s monthly AI budget for these screens only, and gives back what it does not use.</p>
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
