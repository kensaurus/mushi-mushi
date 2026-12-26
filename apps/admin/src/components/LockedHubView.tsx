/**
 * FILE: apps/admin/src/components/LockedHubView.tsx
 * PURPOSE: A hub view the plan does not include (Single sign-on, Compliance,
 *          …) says so: "Available on <plan>" with a link to the plans. Before,
 *          `/team?view=sso` silently rendered Members and the palette entry
 *          looked broken (console journeys 2026-10-27).
 */

import { PageFirstStep } from './ui'
import { PageHeaderBar } from './PageHeaderBar'
import { usePageData } from '../lib/usePageData'
import type { BillingResponse } from './billing/types'
import { cheapestPlanWith } from '../lib/upgradeTarget'
import type { HubView } from '../lib/pageHubs'

/** The plans tab of Billing, a view of Team (`/billing` redirects there). */
const PLANS_HREF = '/team?view=billing&tab=plans'

export function LockedHubView({ view, currentPlan }: { view: HubView; currentPlan: string }) {
  const billing = usePageData<BillingResponse>('/v1/admin/billing')
  const plan = view.requiresFeature ? cheapestPlanWith(billing.data?.plans, view.requiresFeature) : null
  const planName = plan?.display_name ?? 'a higher plan'
  return (
    <div data-testid="locked-hub-view" data-first-section="">
      {/* The top line holds the hub's views and the page's own title. */}
      <PageHeaderBar title={view.label} />
      <PageFirstStep
        title={`${view.label} is available on ${planName}`}
        // The title names the plan; "Enterprise includes compliance" said it again (2026-11-19).
        sentence={`${currentPlan ? `You are on ${currentPlan}.` : ''}${plan ? '' : ' See which plan includes it.'}`.trim()}
        action={{ label: 'See plans', to: PLANS_HREF }}
        marksPageEmpty={false}
        data-testid="locked-hub-view-card"
      />
    </div>
  )
}
