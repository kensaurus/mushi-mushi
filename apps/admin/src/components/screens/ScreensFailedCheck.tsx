/**
 * FILE: apps/admin/src/components/screens/ScreensFailedCheck.tsx
 * PURPOSE: When the newest check on Screens failed or saved no screens, say
 *          so in one line with its reason, and offer one way forward that
 *          really retries (live walk 2026-12-01: "Try again" only switched
 *          tabs): a site check runs again with its address and size; an
 *          upload goes again with the same files when this tab still holds
 *          them, else the folder picker opens. A failed check is never shown as the latest one
 *          (live 2026-11-30: a refused upload showed as "failed · Screens 0 ·
 *          First check", with no reason and no next step).
 */

import { Btn } from '../ui'
import { screensDate, type UxScorecardRun } from '../../lib/uxScorecard'

/** Pure: the newest run, when it failed or saved nothing and is not running. @internal Exported for tests. */
export function failedNewestRun(runs: readonly UxScorecardRun[]): UxScorecardRun | null {
  const newest = runs[0]
  if (!newest || newest.status === 'running' || newest.status === 'queued') return null
  return newest.status === 'failed' || newest.saved === 0 ? newest : null
}

type RetryKind = 'site' | 'capture' | 'files' | 'pick'

/**
 * Pure: how "Try again" retries this run. A phone capture on the person's computer is captured again
 * (2026-12-05: one that failed on the emulator offered "Choose the screenshots again"). @internal Exported for tests.
 */
export function failedRetryKind(run: Pick<UxScorecardRun, 'start_url' | 'detail' | 'capture_source'> & Partial<Pick<UxScorecardRun, 'appCapture'>>, hasFiles: boolean): RetryKind {
  if (run.start_url && /^Check my site/i.test(run.detail ?? '')) return 'site'
  if (run.appCapture) return 'capture'
  return hasFiles ? 'files' : 'pick'
}

/** Pure: a site check's screen size, from the device it recorded. @internal Exported for tests. */
export function siteRetryViewport(run: Pick<UxScorecardRun, 'device' | 'detail'>): 'phone' | 'desktop' {
  return run.device === 'Computer size' || /viewport 1440x/i.test(run.detail ?? '') ? 'desktop' : 'phone'
}

const RETRY_LABEL: Record<RetryKind, string> = {
  site: 'Check the site again',
  capture: 'Capture again',
  files: 'Try again with the same files',
  pick: 'Choose the screenshots again',
}

/**
 * Pure: the line's opening words. A website check Firecrawl stopped (out of credits, a refused key)
 * did not run: it says so, never "did not finish" or failed (completion review 2026-12-14, G5).
 * @internal Exported for tests.
 */
export function failedHeadline(run: Pick<UxScorecardRun, 'started_at' | 'siteCheck'>): string {
  const when = screensDate(run.started_at, { time: true })
  return run.siteCheck?.didNotRun ? `Your check from ${when} did not run.` : `Your check from ${when} did not finish.`
}

/** Pure: the reason in plain words, without the server's "Start a new upload." tail (the button says it). Past checks says it too. */
export function failedReason(run: Pick<UxScorecardRun, 'error' | 'status'> & Partial<Pick<UxScorecardRun, 'siteCheck'>>): string {
  if (run.siteCheck?.didNotRun) return run.siteCheck.didNotRun
  const e = run.error?.replace(/\s*(Start a new upload|Retry with runId \S+)\.?\s*$/i, '').trim()
  if (e) return e
  return run.status === 'failed' ? 'It stopped before any screen was saved.' : 'No screens were saved.'
}

export function ScreensFailedCheck({ run, kind, onRetry }: { run: UxScorecardRun; kind: RetryKind; onRetry: (() => void) | null }) {
  return (
    // A check that did not run is a notice, not a failure: amber, not red.
    <div
      role="alert"
      className={`flex flex-wrap items-center gap-3 rounded-card border px-4 py-3 text-sm ${run.siteCheck?.didNotRun ? 'border-warn/40 bg-warn-muted' : 'border-danger/40 bg-danger-muted/15'}`}
      data-testid="screens-failed-check"
      data-outcome={run.siteCheck?.didNotRun ? 'did_not_run' : 'failed'}
    >
      <span className="min-w-0 flex-1 text-fg">
        <span className="font-semibold">{failedHeadline(run)}</span>{' '}
        <span className="text-fg-secondary">{failedReason(run)}</span>
      </span>
      {onRetry ? (
        <Btn kind="run" glyph="refresh" size="sm" onClick={onRetry} data-testid="screens-failed-retry">
          {RETRY_LABEL[kind]}
        </Btn>
      ) : null}
    </div>
  )
}
