/**
 * FILE: apps/admin/src/components/home/ScreensCard.tsx
 * PURPOSE: Home's one line about Screens: the last check's typical score, how
 *          many screens it looked at, when, and a link (re-check 2026-12-01,
 *          N12: Home said nothing about Screens). It reads the same endpoint
 *          as the Screens page (GET /v1/admin/projects/:id/ux-scorecard), so
 *          the numbers match it. No check yet: no card.
 */

import { Link } from 'react-router-dom'
import { Section } from '../ui'
import { usePageData } from '../../lib/usePageData'
import { consoleDate } from '../../lib/format'
import type { UxScorecardData } from '../../lib/uxScorecard'

/**
 * "Typical score 6/10 on 35 screens · last check 1 Dec 22:07", or null with no finished check.
 * @internal Exported for tests.
 */
export function screensHomeLine(data: Pick<UxScorecardData, 'run' | 'summary'> | null | undefined, now?: Date): string | null {
  const run = data?.run
  if (!run || run.status !== 'done') return null
  const typical = data?.summary?.typical ?? run.counts?.typical ?? null
  const screens = data?.summary?.screens ?? run.saved ?? run.counts?.scored ?? null
  const when = consoleDate(run.finished_at ?? run.started_at, { time: true, now })
  const score = typical == null ? 'Not scored yet' : `Typical score ${typical}/10`
  const on = screens ? ` on ${screens} ${screens === 1 ? 'screen' : 'screens'}` : ''
  return `${score}${on} · last check ${when}`
}

export function ScreensCard({ projectId }: { projectId: string }) {
  // lite=1: the headline check only (its stored typical score and screen count); the full read is for Screens.
  const q = usePageData<UxScorecardData>(`/v1/admin/projects/${projectId}/ux-scorecard?lite=1`)
  const line = screensHomeLine(q.data)
  if (!line) return null
  return (
    <Section
      title="Screens"
      id="home-screens"
      action={
        <Link to="/screens" className="text-2xs text-brand hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
          Open Screens →
        </Link>
      }
    >
      <p className="text-xs text-fg-secondary" data-testid="home-screens-line">
        {line}
      </p>
    </Section>
  )
}
