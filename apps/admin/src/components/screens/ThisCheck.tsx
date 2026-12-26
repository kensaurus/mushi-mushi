/**
 * FILE: apps/admin/src/components/screens/ThisCheck.tsx
 * PURPOSE: Screens → This check: which check it is, what it covered and how it compares; its pictures to
 *          download.
 */

import { afterDeployOf, runProvenance } from '../../lib/screensProvenance'
import { PAGES_KNOWN_HINT, runStateWord, screensDate, type compareSummary, type UxScorecardData, type UxScorecardRun } from '../../lib/uxScorecard'
import { ScoreHistogram } from '../charts/ScoreHistogram'
import { ScreensCoverage } from './ScreensCoverage'
import { ScreensDownload } from './ScreensDownload'

export function ThisCheck({ projectId, run, appName, pagesLine, compare, compared, oldRule, scores, accuracy, outOfDate, downloadLabel, zipping, canDownload, onDownload }: {
  projectId: string
  run: UxScorecardRun
  appName: string
  pagesLine: string | null
  compare: NonNullable<UxScorecardData['compare']> | null
  compared: ReturnType<typeof compareSummary> | null
  oldRule?: boolean
  /** The score of each screen that counts. */
  scores: number[]
  /** How many of the findings a person marked were real. */
  accuracy: { value: string; detail: string }
  outOfDate: boolean
  downloadLabel: string
  /** "3/25" while the pictures are being packed. */
  zipping: string | null
  canDownload: boolean
  onDownload: () => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {/* Which check this is, whole (it was one line cut at the edge). */}
      <p
        className="text-sm text-fg-secondary wrap-break-word"
        title={[`Check from ${screensDate(run.started_at, { time: true })}`, afterDeployOf(run.detail), runProvenance(run, appName), pagesLine, run.status !== 'done' ? runStateWord(run) : null].filter(Boolean).join(' · ')}
        data-testid="screens-check-line"
      >
        <span className="font-medium text-fg">Check from {screensDate(run.started_at, { time: true })}</span>
        {afterDeployOf(run.detail) ? ` · ${afterDeployOf(run.detail)}` : ''} · {runProvenance(run, appName)}
        {pagesLine ? (
          <>
            {' · '}
            <span title={run.siteCheck ? PAGES_KNOWN_HINT : undefined} data-testid="screens-coverage">{pagesLine}</span>
          </>
        ) : ''}
        {run.status !== 'done' ? ` · ${runStateWord(run)}` : ''}
        {run.partial ? ` · partial (${run.saved ?? 0} ${run.saved === 1 ? 'screen' : 'screens'})` : ''}
      </p>
      {compare && compared && compare.compared > 0 ? (
        <p className="text-sm text-fg-secondary" data-testid="screens-compare">
          Compared {compare.compared} {compare.compared === 1 ? 'screen' : 'screens'} with the check on {screensDate(compare.at, { time: true })}. {compared.text}.
        </p>
      ) : null}
      {oldRule ? <p className="text-sm text-fg-secondary">Some screens were scored with the old rule and show their first score.</p> : null}
      <p className="text-sm text-fg-secondary" data-testid="screens-accuracy">
        Marked findings that were real: <span className="font-semibold tabular-nums text-fg">{accuracy.value}</span>. {accuracy.detail}.
      </p>
      <ScreensDownload
        label={downloadLabel}
        busy={zipping}
        disabled={!canDownload}
        onDownload={onDownload}
      />
      {scores.length > 1 ? (
        // The bar above the list carries the three bands and their counts; this is each score on its own.
        <figure className="max-w-md" data-testid="screens-score-spread">
          <figcaption className="text-sm text-fg-secondary">Screens by score{outOfDate ? `, ${screensDate(run.started_at)}` : ''}</figcaption>
          <ScoreHistogram scores={scores} label="Screens by score" />
        </figure>
      ) : null}
      {/* ADR 0137: how much of the app the newest explore run reached; nothing while the flag is off. */}
      <ScreensCoverage projectId={projectId} />
    </div>
  )
}
