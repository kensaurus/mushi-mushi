/**
 * FILE: apps/admin/src/components/onboarding/TimeToFirstDiagnosisCard.tsx
 * PURPOSE: Verify-tab card for the time from making a key to the first
 *          plain-English diagnosis. Target is under 2 minutes.
 *
 * OVERVIEW:
 * - A real report shows the elapsed time, via setupRail's formatter (past a
 *   day it reads as days). Once that report has arrived the number is
 *   history: a slow first install stays neutral, never an info or amber
 *   warning (round-3 review, 2026-11-19).
 * - A diagnosed test or seed report, and nothing from the app yet, says the
 *   pipeline works and points at the SDK (report 9b7624e6). Another test
 *   report does not start the clock.
 * - Otherwise it waits. The read refetches when a test report is sent or a
 *   report row changes (useTimeToFirstDiagnosis), so this wait ends once that
 *   test report is classified.
 *
 * DEPENDENCIES:
 * - useTimeToFirstDiagnosis, formatDiagnosisDuration, Card, Btn
 */

import { InfoHint } from '../ui'
import { LINK_ACCENT } from '../../lib/chipTone'
import { formatDiagnosisDuration } from '../../lib/setupRail'
import { useTimeToFirstDiagnosis } from '../../lib/useTimeToFirstDiagnosis'

export function TimeToFirstDiagnosisCard({ hasApiKey, onOpenSdk }: { hasApiKey: boolean; /** Left out once the report button is live. */ onOpenSdk?: () => void }) {
  const { data, loading } = useTimeToFirstDiagnosis()
  if (!hasApiKey || loading) return null

  const ms = data?.ms ?? null
  const TARGET_MS = 2 * 60 * 1000

  if (ms != null) {
    const underTarget = ms <= TARGET_MS
    return (
      // Once the first report has arrived this is history, and nothing can change it: a slow first
      // install stays neutral, never an amber warning (round-3 review, 2026-11-19). A duration, not an
      // age: "First report in your queue: 150 d" read as a second, different age (outside review §4.11).
      <p className="text-xs text-fg-secondary" data-testid="ttfd-measured">
        Time from your key to the first diagnosis:{' '}
        <span className="font-semibold tabular-nums text-fg">{formatDiagnosisDuration(ms)}</span>
        {underTarget ? ', under the 2-minute target' : ' (target: under 2 minutes)'}
      </p>
    )
  }

  // Only test or seed reports so far: the pipeline works, and the clock is
  // still waiting on the app (report 9b7624e6). Sending another test report
  // never clears this line, so it points at the report button instead.
  if (data?.testDiagnosisAt) {
    return (
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-fg-secondary" data-testid="ttfd-test-only">
        <span>Your test bug got its plain-English read. Next, report one from the app itself.</span>
        {onOpenSdk ? <button type="button" onClick={onOpenSdk} className={LINK_ACCENT}>Add the report button</button> : null}
        <InfoHint content="The 2-minute clock starts with the first report from your app." />
      </div>
    )
  }

  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-fg-secondary" data-testid="ttfd-waiting">
      Waiting on the first report from your app.
      <InfoHint content="Target: a plain-English read in under 2 minutes from making the key." />
    </p>
  )
}
