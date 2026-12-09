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
import { selectedTeamEntitlement } from '../lib/accountPlan'
import { useEntitlements } from '../lib/useEntitlements'
import { useActiveOrgId } from './OrgSwitcher'
import { TeamPlanError, TeamPlanNextStep } from './TeamPlanNextStep'
import { hubRedirectTarget, lockedHubView, resolveHubView, visibleViews, type HubViewer, type PageHub } from '../lib/pageHubs'

export function PageHubView({ hub, render }: { hub: PageHub; render: Record<string, () => ReactNode> }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const entitlements = useEntitlements()
  const activeOrgId = useActiveOrgId()
  // Locks name the selected team's entitlement. A response for another team
  // does not open the feature or say that team's plan.
  const agreement = selectedTeamEntitlement(entitlements, activeOrgId)
  const viewer: HubViewer = agreement === 'match'
    ? entitlements
    : { isOperator: entitlements.isOperator, isSuperAdmin: false, has: () => false }
  const views = visibleViews(hub, viewer)
  const requested = searchParams.get('view')
  const gatedRequest = Boolean(requested && hub.views.some((v) => v.id === requested && v.requiresFeature))
  // A plan-gated view the link asks for is shown as locked, not swapped for
  // the first view. While this team's entitlement loads, every gate reads "no": wait.
  const locked = agreement === 'match' && !entitlements.loading ? lockedHubView(hub, requested, viewer) : null
  const view = locked ? locked.id : resolveHubView(hub, requested, viewer)
  const requestedView = hub.views.find((v) => v.id === requested)
  const options = locked
    ? hub.views.filter((v) => v === locked || views.includes(v))
    : agreement !== 'match' && requestedView?.requiresFeature
      ? hub.views.filter((v) => v === requestedView || views.includes(v))
      : views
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
        value={view}
        options={options.map((v) => ({ id: v.id, label: v.label }))}
        onChange={select}
        ariaLabel={hub.title}
      />
    )

  // The tabs go to the view's PageHeaderBar, under its title (ADR 0066): the
  // title is the first thing on screen and the tabs read as parts of it.
  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <PageHeaderTabsProvider tabs={tabs}>
        {agreement === 'pending' && gatedRequest ? (
          <Loading text="Loading…" />
        ) : agreement === 'error' && gatedRequest ? (
          <TeamPlanError onRetry={entitlements.reload} />
        ) : agreement === 'other' && gatedRequest ? (
          <TeamPlanNextStep organizationId={entitlements.organizationId} />
        ) : locked ? (
          <LockedHubView view={locked} currentPlan={entitlements.planName} />
        ) : (
          <Suspense fallback={<Loading text="Loading…" />}>{render[view]?.()}</Suspense>
        )}
      </PageHeaderTabsProvider>
    </div>
  )
}

/** A retired route: open its hub view, query kept. */
export function HubRedirect({ hub, viewId }: { hub: PageHub; viewId: string }) {
  const { search } = useLocation()
  return <Navigate to={hubRedirectTarget(hub, viewId, search)} replace />
}
