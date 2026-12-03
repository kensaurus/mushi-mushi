/**
 * FILE: apps/admin/src/components/ProjectScopeNotice.tsx
 * PURPOSE: One line at the top of a page that shows one app while the header
 *          says "All apps" (lib/projectScope.ts). The page still renders that
 *          app's data as before; the line only says which app it is and how
 *          to pick another. Never an error, never an empty page. Rendered once
 *          by Layout, so no page has to remember it.
 */

import { useLocation } from 'react-router-dom'
import { useActiveProjectId } from './ProjectSwitcher'
import { useSetupStatus } from '../lib/useSetupStatus'
import { readRememberedProjectName } from '../lib/projectPresence'
import { allAppsSupportFor, requestOpenProjectSwitcher, useProjectScopeMode } from '../lib/projectScope'
import { Callout } from './ui/fields'

/** Views of a one-app page that still show every app. */
const ALL_APPS_HUB_VIEWS: Record<string, readonly string[]> = { '/portfolio': ['apps', 'growth'] }

/** @internal Exported for tests. */
export function isAllAppsHubView(pathname: string, search: string): boolean {
  const views = ALL_APPS_HUB_VIEWS[pathname]
  if (!views) return false
  const view = new URLSearchParams(search).get('view')
  return view != null && views.includes(view)
}

export function ProjectScopeNotice() {
  const { pathname, search } = useLocation()
  const mode = useProjectScopeMode()
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  // 'mixed' (/checks) is not one app either: its cards cover more than the open app.
  if (mode !== 'all' || allAppsSupportFor(pathname, search) !== 'single') return null
  // Hub views that cover every app (fresh-eyes 2026-11-18): Home's Overview lists all apps and
  // Growth is product-wide, so "one app at a time" contradicted the page.
  if (isAllAppsHubView(pathname, search)) return null
  // A team with no app yet, or the first-run screens: there is no app to name.
  // It read "This page shows one app at a time: ." (audit 2026-11-11), and
  // during project creation it named another team's app for a few seconds.
  if (pathname.startsWith('/onboarding')) return null
  if (!setup.loading && setup.data && setup.data.projects.length === 0) return null
  // Whether the line shows is known from the URL and the path, so it renders
  // at first paint; the app's name fills in when setup loads. Returning null
  // until then inserted the line late and pushed the page down 28px
  // (layout shift on /reports and /fixes, mushi-ux audit 2026-10-24).
  // A pulsing empty bar where the name goes left Scheduled tests under All
  // apps with no app named for the whole setup request. Use the name from
  // the last list, and with none yet say one app without a blank slot.
  const liveName = setup.activeProject?.project_name?.trim() || null
  const name = setup.data ? liveName : (liveName ?? readRememberedProjectName(activeProjectId))
  return (
    // A banner, not a footnote (report ee6547f5): the info Callout, so it has
    // an icon, an edge and padding instead of a tinted line (2026-11-27).
    <Callout tone="info" role="status" data-testid="project-scope-notice" className="mb-3 text-xs text-fg-secondary">
      <p className="flex flex-wrap items-center gap-x-1.5">
        <span>
          {name ? (
            <>
              This page shows one app at a time: <span className="font-medium text-fg">{name}</span>.
            </>
          ) : (
            'This page shows one app at a time.'
          )}
        </span>
        <button
          type="button"
          onClick={requestOpenProjectSwitcher}
          className="text-link underline hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 rounded-xs"
        >
          Switch app
        </button>
      </p>
    </Callout>
  )
}
