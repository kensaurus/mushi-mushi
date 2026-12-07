/**
 * FILE: apps/admin/src/components/screens/ScreensStalledReview.tsx
 * PURPOSE: A folder's review runs in the console page that uploaded it. When
 *          that page closed part way, the check used to read "checking now"
 *          for good, with no way out and its budget held (P-UP1, live
 *          2026-12-05: stopped at 3 of 10). This line says what happened and
 *          offers the two ways out: finish the review here, or stop it with
 *          the screens already reviewed.
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { finishUploadReview, stopUploadReview, type UploadProgress } from '../../lib/screens'

/** @internal Exported for tests only. Pure: the line for a review that lost its page. */
export function stalledReviewLine(u: { scored: number; total: number }): string {
  return `Its review stopped at ${u.scored} of ${u.total} ${u.total === 1 ? 'screen' : 'screens'}: the page that started it was closed.`
}

/** @internal Exported for tests only. Pure: the line while this page finishes it. */
export function finishingLine(p: UploadProgress): string {
  if (p.step === 'grouping' || p.step === 'done') return 'Writing the summary… keep this page open.'
  return `Reviewing ${p.done} of ${p.total} · keep this page open.`
}

export function ScreensStalledReview({
  projectId,
  runId,
  startedAt,
  appName,
  upload,
  onChanged,
}: {
  projectId: string
  runId: string
  startedAt: string
  appName: string
  upload: { scored: number; total: number }
  onChanged: (runId: string, finished: boolean) => void
}) {
  const [progress, setProgress] = useState<UploadProgress | null>(null)
  const [busy, setBusy] = useState<'finish' | 'stop' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const finish = async () => {
    setBusy('finish')
    setError(null)
    try {
      const r = await finishUploadReview(projectId, runId, appName, setProgress)
      const closing = r.errors.find((e) => e.startsWith('closing'))
      if (closing) setError(`The review finished, but the check did not close (${closing.replace(/^closing: /, '')}). Try again.`)
      else onChanged(runId, true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The review did not finish. Try again.')
    } finally {
      setBusy(null)
      setProgress(null)
    }
  }

  const stop = async () => {
    setBusy('stop')
    setError(null)
    const r = await stopUploadReview(projectId, runId, startedAt)
    setBusy(null)
    if (!r.ok) return setError(r.message)
    onChanged(runId, false)
  }

  return (
    <div className="flex w-full flex-col gap-1.5 border-t border-edge-subtle pt-2" data-testid="screens-stalled-review">
      <p className="text-sm text-fg-secondary" role="status">
        {progress ? finishingLine(progress) : stalledReviewLine(upload)}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Btn kind="run" size="sm" variant="primary" onClick={() => void finish()} disabled={!!busy} data-testid="screens-stalled-finish">
          {busy === 'finish' ? 'Finishing…' : `Finish the review (${upload.total - upload.scored} left)`}
        </Btn>
        <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" onClick={() => void stop()} disabled={!!busy} data-testid="screens-stalled-stop">
          {busy === 'stop' ? 'Stopping…' : upload.scored ? `Stop it with ${upload.scored} reviewed` : 'Stop it'}
        </Btn>
      </div>
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
