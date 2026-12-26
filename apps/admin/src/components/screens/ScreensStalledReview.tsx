/**
 * FILE: apps/admin/src/components/screens/ScreensStalledReview.tsx
 * PURPOSE: A folder's check that nobody is left to finish (P-UP1, live
 *          2026-12-05: it read "checking now" for good, its budget held).
 *          The server reviews a folder once it has arrived, so for its
 *          uploads this is one that was never started: its page closed while
 *          the pictures were being sent, or the start did not get through.
 *          Start the review if they all arrived, or stop it. A check sent by a terminal, or before 2026-12-22, is reviewed
 *          by its sender: it can be finished here, or stopped with the
 *          screens already reviewed.
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { useEntitlements } from '../../lib/useEntitlements'
import { finishUploadReview, startUploadReview, stopServerReview, stopUploadReview, type UploadProgress } from '../../lib/screens'

/** @internal Exported for tests only. Pure: the line for a review that lost its page. */
export function stalledReviewLine(u: { scored: number; total: number; by?: 'server' | 'page' }): string {
  if (u.by === 'server') return 'Its review never started: the page closed, or the server could not be reached.'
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
  upload: { scored: number; total: number; by?: 'server' | 'page' }
  onChanged: (runId: string, finished: boolean) => void
}) {
  const [progress, setProgress] = useState<UploadProgress | null>(null)
  const [busy, setBusy] = useState<'finish' | 'stop' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { canEditProject } = useEntitlements()

  const finish = async () => {
    setBusy('finish')
    setError(null)
    try {
      if (upload.by === 'server') {
        const started = await startUploadReview(projectId, runId)
        if (!started.ok) setError(started.message)
        // Not finished yet: the page reloads and its running line follows the review.
        else onChanged(runId, false)
        return
      }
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
    const r = upload.by === 'server' ? await stopServerReview(projectId, runId) : await stopUploadReview(projectId, runId, startedAt)
    setBusy(null)
    if (!r.ok) return setError(r.message)
    onChanged(runId, false)
  }

  return (
    <div className="flex w-full flex-col gap-1.5 border-t border-edge-subtle pt-2" data-testid="screens-stalled-review">
      <p className="text-sm text-fg-secondary" role="status">
        {progress ? finishingLine(progress) : stalledReviewLine(upload)}
      </p>
      {canEditProject ? <div className="flex flex-wrap items-center gap-2">
        <Btn kind="run" size="sm" variant="primary" onClick={() => void finish()} loading={busy === 'finish'} disabled={!!busy} data-testid="screens-stalled-finish">
          {upload.by === 'server' ? (busy === 'finish' ? 'Starting…' : 'Start the review') : busy === 'finish' ? 'Finishing…' : `Finish the review (${upload.total - upload.scored} left)`}
        </Btn>
        <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" onClick={() => void stop()} disabled={!!busy} data-testid="screens-stalled-stop">
          {busy === 'stop' ? 'Stopping…' : upload.scored ? `Stop it with ${upload.scored} reviewed` : 'Stop it'}
        </Btn>
      </div> : null}
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
