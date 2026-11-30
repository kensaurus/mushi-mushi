/**
 * FILE: apps/admin/src/components/screens/ScreensFailedCheck.tsx
 * PURPOSE: When the newest check on Screens failed or saved no screens, say
 *          so in one line with its reason, and offer one way forward: "Try
 *          again" with the same files when this tab still holds them, else
 *          the drop zone. A failed check is never shown as the latest one
 *          (live 2026-11-30: a refused upload showed as "failed · Screens 0 ·
 *          First check", with no reason and no next step).
 */

import { Btn } from '../ui'
import { formatRelative } from '../ui/metrics'
import type { UxScorecardRun } from '../../lib/uxScorecard'

/** Pure: the newest run, when it failed or saved nothing and is not running. @internal Exported for tests. */
export function failedNewestRun(runs: readonly UxScorecardRun[]): UxScorecardRun | null {
  const newest = runs[0]
  if (!newest || newest.status === 'running' || newest.status === 'queued') return null
  return newest.status === 'failed' || newest.saved === 0 ? newest : null
}

/** Pure: the reason in plain words, without the server's "Start a new upload." tail (the button says it). @internal Exported for tests. */
export function failedReason(run: Pick<UxScorecardRun, 'error' | 'status'>): string {
  const e = run.error?.replace(/\s*(Start a new upload|Retry with runId \S+)\.?\s*$/i, '').trim()
  if (e) return e
  return run.status === 'failed' ? 'It stopped before any screen was saved.' : 'No screens were saved.'
}

export function ScreensFailedCheck({ run, canRetryFiles, onRetry }: { run: UxScorecardRun; canRetryFiles: boolean; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-danger/40 bg-danger-muted/15 px-3 py-2 text-xs" data-testid="screens-failed-check">
      <span className="min-w-0 flex-1 text-fg">
        <span className="font-semibold">Your check from {formatRelative(run.started_at)} did not finish.</span>{' '}
        <span className="text-fg-secondary">{failedReason(run)}</span>
      </span>
      <Btn size="sm" onClick={onRetry}>
        {canRetryFiles ? 'Try again with the same files' : 'Try again'}
      </Btn>
    </div>
  )
}
