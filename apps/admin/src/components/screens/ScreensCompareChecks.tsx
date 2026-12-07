/**
 * FILE: apps/admin/src/components/screens/ScreensCompareChecks.tsx
 * PURPOSE: Two past checks side by side (live walk 2026-12-01: you could not
 *          pick two checks and compare them). One table: page | first |
 *          second | move, the older check first. A move smaller than the
 *          review's margin reads "no change"; when both checks show the same
 *          app version, a line says the differences come from the review.
 *          Pages are matched by their address, never their title, and each
 *          row shows the address (owner's re-check 2026-12-01, R13: two rows
 *          were both called "Explore").
 *
 * Data: GET /v1/admin/projects/:pid/ux-scorecard?run=<id>, once per check
 *       (no pictures).
 */

import { Btn, Loading, ScoreBadge } from '../ui'
import { usePageData } from '../../lib/usePageData'
import { compareTwoChecks, COMPARE_MIN_CHANGE, moveLabel, runPlatformLabel, sameAppVersion, screensDate, type UxScorecardData, type UxScorecardRun } from '../../lib/uxScorecard'
import { runBuildLabel } from '../../lib/screensProvenance'

/** "1 Dec 09:53 · 1.117.0 (build 1117)": enough to tell two checks apart. */
function checkName(run: UxScorecardRun): string {
  return [screensDate(run.started_at, { time: true }), runBuildLabel(run), runPlatformLabel(run)].filter(Boolean).join(' · ')
}

/** Pure: the line above the table when the moves cannot come from the app. @internal Exported for tests. */
export function pairNote(a: UxScorecardRun, b: UxScorecardRun): string | null {
  if (sameAppVersion(a, b)) return 'Both checks show the same app version: differences come from the review, not your app.'
  if (!runBuildLabel(a) || !runBuildLabel(b)) return 'One or both checks have no app version, so treat differences as the review’s, not your app’s.'
  return null
}

export function ScreensCompareChecks({ projectId, runs, onClose }: { projectId: string; runs: [UxScorecardRun, UxScorecardRun]; onClose: () => void }) {
  // The older check is "first", whatever order they were ticked in.
  const [first, second] = [...runs].sort((a, b) => a.started_at.localeCompare(b.started_at)) as [UxScorecardRun, UxScorecardRun]
  const base = `/v1/admin/projects/${projectId}/ux-scorecard?run=`
  const a = usePageData<UxScorecardData>(`${base}${encodeURIComponent(first.local_run_id)}`)
  const b = usePageData<UxScorecardData>(`${base}${encodeURIComponent(second.local_run_id)}`)
  const ready = a.data && b.data
  const rows = ready ? compareTwoChecks(a.data!.rows, b.data!.rows) : []
  const moved = rows.filter((r) => r.move === 'better' || r.move === 'worse').length
  // The server's compare rule: the same build, or a build missing on either side, is the review's noise.
  const note = pairNote(first, second)

  return (
    <section className="flex flex-col gap-2 rounded-md border border-edge-subtle bg-surface p-3" aria-label="Two checks compared" data-testid="screens-compare-checks">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-fg">Two checks compared</h2>
          <p className="text-2xs text-fg-muted">
            First: {checkName(first)}. Second: {checkName(second)}.
          </p>
        </div>
        <Btn kind="quiet" variant="ghost" size="sm" onClick={onClose}>Close</Btn>
      </div>
      {note ? (
        <p className="text-xs text-fg-secondary" data-testid="screens-compare-same-version">
          {note}
        </p>
      ) : null}
      {a.error || b.error ? (
        <p className="text-xs text-danger" role="alert">{a.error ?? b.error}</p>
      ) : !ready ? (
        <Loading text="Loading both checks…" />
      ) : rows.length ? (
        <>
          <p className="text-xs text-fg-secondary">
            {moved ? `${moved} of ${rows.length} ${rows.length === 1 ? 'screen' : 'screens'} moved` : `No screen moved by ${COMPARE_MIN_CHANGE} points or more`}. A move of less than {COMPARE_MIN_CHANGE} points is the review's margin, so it shows as no change.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-2xs text-fg-muted">
                <tr>
                  <th scope="col" className="py-1 pr-2 font-medium">Page and address</th>
                  <th scope="col" className="py-1 pr-2 font-medium">First</th>
                  <th scope="col" className="py-1 pr-2 font-medium">Second</th>
                  <th scope="col" className="py-1 font-medium">Move</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className="border-t border-edge-subtle">
                    <td className="max-w-72 py-1 pr-2" data-testid="screens-compare-page">
                      <span className="block truncate text-fg">{r.label}</span>
                      <span className="block truncate font-mono text-2xs text-fg-muted" title={r.key}>{r.key}</span>
                    </td>
                    <td className="py-1 pr-2">{r.first != null ? <ScoreBadge score={r.first} /> : <span className="text-fg-muted">—</span>}</td>
                    <td className="py-1 pr-2">{r.second != null ? <ScoreBadge score={r.second} /> : <span className="text-fg-muted">—</span>}</td>
                    <td className={`py-1 ${r.move === 'better' ? 'text-ok' : r.move === 'worse' ? 'text-danger' : 'text-fg-muted'}`}>{moveLabel(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p className="text-xs text-fg-muted">These two checks have no reviewed screens to compare.</p>
      )}
    </section>
  )
}
