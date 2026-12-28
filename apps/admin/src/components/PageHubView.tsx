/**
 * FILE: apps/admin/src/components/PageHubView.tsx
 * PURPOSE: The view switcher for a page hub (lib/pageHubs.ts): one row of
 *          views under the page title (ADR 0066; it sat above the title
 *          under Plan 021), `?view=` in the URL, gated views hidden unless a
 *          link asks for one: then it says which plan has it.
 */

import { Suspense, type ReactNode } from 'react'
import { Navigate, useLocation, useSearchParams } from 'react-router-dom'
import { Loading, SegmentedControl } from './ui'
import { LockedHubView } from './LockedHubView'
import { PageHeaderTabsProvider } from './PageHeaderTabs'
import { pageFrameForPath, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useEntitlements } from '../lib/useEntitlements'
import { FIXES_HUB, hubRedirectTarget, lockedHubView, resolveHubView, visibleViews, type PageHub } from '../lib/pageHubs'

export function PageHubView({ hub, render }: { hub: PageHub; render: Record<string, () => ReactNode> }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const { pathname, search } = useLocation()
  const entitlements = useEntitlements()
  const views = visibleViews(hub, entitlements)
  const requested = searchParams.get('view')
  // A plan-gated view the link asks for is shown as locked, not swapped for
  // the first view. While entitlements load, every gate reads "no": wait.
  const locked = entitlements.loading ? null : lockedHubView(hub, requested, entitlements)
  const view = locked ? locked.id : resolveHubView(hub, requested, entitlements)
  const options = locked ? hub.views.filter((v) => v === locked || views.includes(v)) : views
  const select = (id: string) => {
    const next = new URLSearchParams(searchParams)
    // One view's filters (Fixes: `status`, `tab`) mean something else in the next.
    for (const key of hub.viewParams ?? []) next.delete(key)
    if (id === hub.views[0].id) next.delete('view')
    else next.set('view', id)
    setSearchParams(next, { replace: true })
  }

  // Underline tabs, like every page's sections (owner 2026-12-06: /fixes still had the boxed
  // track). One row that swipes on a phone.
  const tabs =
    options.length < 2 ? null : (
      <SegmentedControl<string>
        appearance="tabs"
        // Fixes stands on the ground, as Bugs does (ADR 0169).
        className={hub === FIXES_HUB ? 'ground-tabs' : undefined}
        value={view}
        options={options.map((v) => ({ id: v.id, label: v.label }))}
        onChange={select}
        ariaLabel={hub.title}
      />
    )

  // The tabs go to the view's PageHeaderBar, under its title (ADR 0066): the
  // title is the first thing on screen and the tabs read as parts of it.
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col gap-3">
      <PageHeaderTabsProvider tabs={tabs} topLine={hub.viewsOnTop ? TOP_LINE_CLASS[pageFrameForPath(pathname, search)] : undefined}>
        {entitlements.loading && requested && hub.views.some((v) => v.id === requested && v.requiresFeature) ? (
          <Loading text="Loading…" />
        ) : locked ? (
          <LockedHubView view={locked} currentPlan={entitlements.planName} />
        ) : (
          <Suspense fallback={<Loading text="Loading…" />}>{render[view]?.()}</Suspense>
        )}
      </PageHeaderTabsProvider>
    </div>
  )
}

/** A retired route: open its hub view, query and #anchor kept. */
export function HubRedirect({ hub, viewId }: { hub: PageHub; viewId: string }) {
  const { search, hash } = useLocation()
  return <Navigate to={hubRedirectTarget(hub, viewId, search, hash)} replace />
}
