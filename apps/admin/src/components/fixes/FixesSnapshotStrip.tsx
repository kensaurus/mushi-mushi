/**
 * FIXES STATUS: one line, and only what the page does not say below it: how many
 * reports auto-fix stopped on (from /v1/admin/fixes/stats, linked to their list).
 * What is ready has its block and what runs its filter, so with nothing stopped
 * there is no line at all. "Stopped" is Home's (lib/countDefinitions.ts).
 */

import { Link } from 'react-router-dom'
import { PageStatus } from '../ui'
import { StatusGlyph } from '../signal/StatusGlyph'
import { usePageData } from '../../lib/usePageData'
import type { FixesStats } from './FixesStatsTypes'
import { stoppedTitle } from '../../lib/countDefinitions'
import { fixesLinks } from '../../lib/statCardLinks'

interface Props {
  stats: FixesStats
  /**
   * In-flight reports, the same number as the tab title and the In flight
   * card. When omitted, stats are `inProgress` plus dispatches that have no
   * attempt yet.
   */
  inFlight?: number
}

const runningOf = (stats: FixesStats, inFlight?: number) => inFlight ?? stats.inProgress + stats.inflightDispatches
const noneYet = (stats: FixesStats, inFlight?: number) => stats.totalAttempts === 0 && runningOf(stats, inFlight) === 0

/** Whether the line has anything to say: the page leaves its place out otherwise. */
export function fixesStripHasNews(stats: FixesStats, inFlight?: number): boolean {
  return stats.failed > 0 || noneYet(stats, inFlight)
}

/** Open bugs, for the "no fixes yet" line (total only; one row fetched). */
const OPEN_BUGS_PATH = '/v1/admin/reports?status=open&sort=created_at&dir=desc&limit=1'

/**
 * @internal Exported for tests.
 * No fix has run: an off mark, never a green "ok" dot, and the bugs that wait
 * for one. "● No fixes in the last 30 days." in green while 4 bugs waited read
 * as all clear (fresh-eyes sweep 2026-11-18).
 */
function NoFixesLine({ openBugs }: { openBugs: number | null }) {
  return (
    <div
      role="status"
      aria-label="Fixes status"
      className="layout-section flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-secondary"
      data-testid="fixes-none-yet"
    >
      <StatusGlyph tone="off" />
      <span>No fixes in the last 30 days.</span>
      {openBugs != null && openBugs > 0 && (
        <Link to="/reports?status=open&sort=severity&dir=desc" className="whitespace-nowrap font-medium text-link hover:underline">
          {/* The Open chip's rows: "open bugs" everywhere, "waiting for a fix" is Pipeline's Triaged stage (2026-12-01). */}
          {openBugs} open {openBugs === 1 ? 'bug' : 'bugs'}
        </Link>
      )}
    </div>
  )
}

export function FixesSnapshotStrip({ stats, inFlight }: Props) {
  const none = noneYet(stats, inFlight)
  const open = usePageData<{ total?: number }>(none ? OPEN_BUGS_PATH : null)
  if (none) return <NoFixesLine openBugs={open.data?.total ?? null} />
  if (stats.failed === 0) return null
  return (
    <PageStatus
      ariaLabel="Fixes status"
      tone="danger"
      // Its window said, because the Stopped tab below counts only the attempts loaded (live walk 2026-12-01: 226 vs 96).
      sentence={
        <>
          <Link to={fixesLinks.failed} className="font-medium text-fg underline-offset-2 hover:underline">
            {stoppedTitle(stats.failed)} in the last 30 days
          </Link>
          .
        </>
      }
      // No freshness here: the page header shows the same "updated" time.
    />
  )
}
