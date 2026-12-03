/**
 * FILE: apps/admin/src/components/DogfoodNarrativeBanner.tsx
 * PURPOSE: One-sentence narrative banner that ties the Reports inbox to
 * the user's actual project Today
 *          glot-it components surface as raw strings — there's no story
 *          connecting "these reports" to "your project."
 *
 *          Renders something like:
 *            "The most reported area is `next`: 6 reports in the last 14 days.
 *             1 fix already merged and 2 more drafted."
 *          with the area name as a code chip (it is often a package name,
 *          and "next is your most fragile area" read as broken; 2026-11-18).
 *          The drafted and merged counts are that component's open and
 *          merged PRs, not the project's fix-attempt total.
 *
 *          The phrasing template lives in `lib/copy.ts` so future projects
 *          (not just the glot-it dogfood) inherit the same voice.
 *
 *          `inline`: one muted line with no box or icon, for the line under
 *          Fix first on Bugs (ADR 0081, 2026-12-02: it was a card of its own
 *          between Fix first and the list).
 *
 *          Hidden in advanced mode (power users get the dense /reports
 *          table without preamble) and on first-load while data hydrates.
 */

import { Link } from 'react-router-dom'
import { usePageData } from '../lib/usePageData'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useActiveProjectId } from './ProjectSwitcher'
import { useAdminMode } from '../lib/mode'
import type { DashboardData } from './dashboard/types'
import { renderDogfoodNarrative } from '../lib/copy'
import { CHIP_TONE } from '../lib/chipTone'

/** @internal Exported for tests. The fewest reports that make "most bugs come from X" true. */
const MIN_REPORTS_FOR_CLAIM = 2

export function DogfoodNarrativeBanner({ inline = false }: { inline?: boolean } = {}) {
  const { isAdvanced } = useAdminMode()
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  // Reuses /v1/admin/dashboard which is already cached by /. and refreshes
  // every page load. No new BE work — just a second consumer.
  const dashboardQuery = usePageData<DashboardData>('/v1/admin/dashboard')

  if (isAdvanced) return null
  // Keep the banner's box while its data loads: inserting it after first
  // paint pushed the filters and the list down (the largest layout shift on
  // /reports, mushi-ux audit 2026-10-24). It still collapses in the rare
  // case it turns out empty (no reports, no top component).
  if (setup.loading || dashboardQuery.loading) {
    if (inline) return <span aria-hidden="true" data-testid="narrative-placeholder" className="inline-block h-4 w-64 max-w-full rounded-sm bg-surface-overlay motion-safe:animate-pulse" />
    return <div aria-hidden="true" data-testid="narrative-placeholder" className="mb-3 h-36 sm:h-12.5 rounded-md border border-chrome-border bg-chrome/50 motion-safe:animate-pulse" />
  }
  if (!setup.activeProject) return null
  // No bugs yet → the rest of the inbox UI is already empty-state, no
  // need to also surface a narrative banner.
  if ((setup.activeProject.report_count ?? 0) === 0) return null

  const top = dashboardQuery.data?.topComponents?.[0]
  if (!top) return null
  // "Most bugs come from minimatch: 1 report" is not a pattern; the claim
  // needs at least two reports behind it (fresh-eyes sweep 2026-11-18).
  if (top.count < MIN_REPORTS_FOR_CLAIM) return null

  const projectName = setup.activeProject.project_name
  // Area-scoped. Project fix_count is every attempt in the app; subtracting
  // merged attempts printed the inbox report total as "N more drafted".
  const draftedFixes = top.draftedFixes ?? 0
  const mergedFixes = top.mergedFixes ?? 0

  const narrative = renderDogfoodNarrative({
    projectName,
    component: top.component,
    componentReports: top.count,
    draftedFixes,
    mergedFixes,
  })

  const seeItsBugs = `/reports?component=${encodeURIComponent(top.component)}&status=new&sort=severity&dir=desc`
  if (inline) {
    return (
      // One line from sm up: the sentence is cut at the edge (whole on hover), the link stays.
      <div role="note" aria-label="Where most bugs come from" className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-fg-muted sm:flex-nowrap">
        <p className="min-w-0 leading-snug sm:truncate" title={`${narrative.lead} ${narrative.component}: ${narrative.rest}`} data-testid="narrative-sentence">
          {narrative.lead}{' '}
          <code className="font-mono text-2xs font-semibold text-fg-secondary">{narrative.component}</code>
          : {narrative.rest}
        </p>
        <Link
          to={seeItsBugs}
          className="inline-flex min-h-8 shrink-0 items-center gap-1 font-medium text-fg-secondary underline decoration-edge underline-offset-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:min-h-10"
        >
          See its bugs <span aria-hidden="true">→</span>
        </Link>
      </div>
    )
  }

  return (
    <aside
      role="complementary"
      aria-label="Project narrative"
      className="mb-3 flex items-center gap-3 rounded-md border border-chrome-border bg-chrome px-3 py-2.5 motion-safe:animate-mushi-fade-in"
    >
      <span
        aria-hidden="true"
        className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${CHIP_TONE.info} text-sm`}
        title="Where most bugs come from"
      >
        ◆
      </span>
      <p className="flex-1 min-w-0 text-xs text-fg-secondary leading-snug" data-testid="narrative-sentence">
        {narrative.lead}{' '}
        <code className="rounded-sm border border-edge-subtle bg-surface-overlay px-1 font-mono text-2xs font-semibold text-fg">{narrative.component}</code>
        : {narrative.rest}
      </p>
      <Link
        to={seeItsBugs}
        // A quiet link: "Open the worst" on Fix first above is the page's one
        // main button; two red buttons with one label went to different places.
        className="shrink-0 text-xs font-medium text-fg-secondary underline decoration-edge underline-offset-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
      >
        See its bugs <span aria-hidden="true">→</span>
      </Link>
    </aside>
  )
}
