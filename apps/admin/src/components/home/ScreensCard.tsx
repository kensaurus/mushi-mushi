/**
 * FILE: apps/admin/src/components/home/ScreensCard.tsx
 * PURPOSE: Home's one line about Screens: how the last check's screens did
 *          (the spread over the bands, never one typical number: ADR 0133,
 *          review P2-12), how many screens it looked at, when, and a link (re-check 2026-12-01,
 *          N12: Home said nothing about Screens). It reads the same endpoint
 *          as the Screens page (GET /v1/admin/projects/:id/ux-scorecard), so
 *          the numbers match it. No check yet: no card.
 */

import { Link } from 'react-router-dom'
import { Section } from '../ui'
import { usePageData } from '../../lib/usePageData'
import { consoleDate } from '../../lib/format'
import { screensBandsLine, type UxScorecardData } from '../../lib/uxScorecard'

/**
 * "0 need work · 14 OK with problems · 21 good, 35 screens · last check 1 Dec 22:07", or null with no
 * finished check. A check stored before its band counts were kept says only its screens.
 * @internal Exported for tests.
 */
export function screensHomeLine(data: Pick<UxScorecardData, 'run' | 'summary'> | null | undefined, now?: Date): string | null {
  const run = data?.run
  if (!run || run.status !== 'done') return null
  const bands = data?.summary?.bands ?? run.counts?.bands ?? null
  const screens = data?.summary?.screens ?? run.saved ?? run.counts?.scored ?? null
  // The time that names a check is when it started: Screens says "Check from 5 Dec 13:31".
  // Home read the finish ("last check 5 Dec 13:39") for the same check (walk r8 #46).
  const when = consoleDate(run.started_at ?? run.finished_at, { time: true, now })
  const count = screens ? `${screens} ${screens === 1 ? 'screen' : 'screens'}` : null
  const lead = bands ? [screensBandsLine(bands), count].filter(Boolean).join(', ') : (count ?? 'Not scored yet')
  return `${lead} · last check ${when}`
}

export function ScreensCard({ projectId }: { projectId: string }) {
  // lite=1: the headline check only (its stored band counts and screen count); the full read is for Screens.
  const q = usePageData<UxScorecardData>(`/v1/admin/projects/${projectId}/ux-scorecard?lite=1`)
  const line = screensHomeLine(q.data)
  if (!line) return null
  return (
    <Section
      title="Screens"
      id="home-screens"
      action={
        <Link to="/screens" className="text-2xs text-accent-foreground hover:text-accent underline underline-offset-2 max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
          Open Screens →
        </Link>
      }
    >
      <p className="text-sm text-fg-secondary" data-testid="home-screens-line">
        {line}
      </p>
    </Section>
  )
}
