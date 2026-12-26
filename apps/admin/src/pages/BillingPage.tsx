/**
 * FILE: apps/admin/src/pages/BillingPage.tsx
 * PURPOSE: v4.2 — first-class billing surface for the Mushi Cloud
 *          product. Replaces the old "go to Stripe and squint" workflow
 *          with a real plan + usage + invoices view.
 *
 *          Summary has one panel per team (lib/billingTeams.ts): the plan with its price and its
 *          buttons (Upgrade → Stripe Checkout, Change plan → prorated switch, Manage → Stripe portal),
 *          this period's use, the spend cap, the team's apps and its invoices.
 *
 *          Reads /v1/admin/billing (aggregate across owned projects) and
 *          /v1/admin/billing/invoices?project_id=… per project.
 *          Mutates via /billing/checkout and /billing/portal which return
 *          Stripe-hosted URLs we redirect to.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import { useToast } from '../lib/toast'
import { useAuth } from '../lib/auth'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useSetupStatus } from '../lib/useSetupStatus'
import { usePageCopy } from '../lib/copy'
import { describeBillingError } from '../lib/billingErrors'
import { usePublishPageContext } from '../lib/pageContext'
import { useRealtimeReload } from '../lib/realtime'
import { trackAdHoc } from '../lib/track'
import { billingTeams, type BillingTeam } from '../lib/billingTeams'
import { hasSpendCapField } from '../lib/diagnosisAllowance'
import { ADMIN_ONLY_HINT, GUEST_ROLE, mayManageActiveOrg } from '../lib/orgPermissions'
import { checkoutOutcome, withoutCheckoutMarker, type CheckoutOutcome } from '../lib/billingFunnel'
import { BillingStatusBanner, billingNotice } from '../components/billing/BillingStatusBanner'
import { CheckoutReturnNotice } from '../components/billing/CheckoutReturnNotice'
import { SellerNote } from '../components/billing/SellerNote'
import { BillingSnapshotStrip } from '../components/billing/BillingSnapshotStrip'
import { BillingSeatFaqCallout } from '../components/billing/BillingSeatFaqCallout'
import { PAID_PLAN_IDS, useActivePlan } from '../lib/useActivePlan'
import { useActiveOrgId } from '../components/OrgSwitcher'
import { EMPTY_MEMBERS_STATS, type MembersStats } from '../components/members/types'
import {
  EMPTY_BILLING_STATS,
  type BillingStats,
  type BillingTabId,
  type BillingResponse,
  type Invoice,
} from '../components/billing/types'
import { SPEND_CAP_ID } from '../components/billing/BillingPredictabilityControls'
import { BillingOverviewPanel, type TeamRoles } from '../components/billing/BillingOverviewPanel'
import { BillingSupportPanel } from '../components/billing/BillingSupportPanel'
import { ChangePlanDialog, type ChangePlanTarget } from '../components/billing/ChangePlanDialog'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PanelGroup } from '../components/ui/page-layout'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { Card, EmptyState, SegmentedControl } from '../components/ui'
import { NumbersUnread } from '../components/ui/numbers-unread'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { PlanComparisonTable } from '../components/billing/PlanComparisonTable'
import { PageLoadError } from '../components/PageLoadError'

const BILLING_TABS: Array<{ id: BillingTabId; label: string; description: string }> = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Active project plan, usage bar, invoices, and quota health for this period.',
  },
  {
    id: 'plans',
    label: 'Plans',
    description: 'Compare Free, Builder, Studio and Enterprise side by side: apps, diagnoses and what each includes.',
  },
  {
    id: 'support',
    label: 'Support',
    description: 'Open a billing ticket or email the team — how soon we reply depends on the plan.',
  },
]

function isBillingTabId(value: string | null): value is BillingTabId {
  return BILLING_TABS.some((t) => t.id === value)
}

export function BillingPage() {
  const copy = usePageCopy('/billing')
  const toast = useToast()
  const { user } = useAuth()
  const activeProjectId = useActiveProjectId()
  const [searchParams, setSearchParams] = useSearchParams()

  const param = searchParams.get('tab')
  const activeTab: BillingTabId = isBillingTabId(param) ? param : 'overview'
  const activeTabMeta = BILLING_TABS.find((t) => t.id === activeTab) ?? BILLING_TABS[0]

  const billingQuery = usePageData<BillingResponse>('/v1/admin/billing')
  const statsQuery = usePageData<BillingStats>('/v1/admin/billing/stats')
  const activeOrgId = useActiveOrgId()
  const membersStatsQuery = usePageData<MembersStats>(
    activeOrgId ? `/v1/org/${activeOrgId}/members/stats` : null,
  )
  const { plan: activePlan } = useActivePlan()
  const membersStats = membersStatsQuery.data ?? EMPTY_MEMBERS_STATS
  // The one seat limit on the page: the Seats meter and the plan's "Seats"
  // entitlement both read it (the billing tier omits seat_limit).
  const seatLimit = membersStats.seatLimit ?? activePlan?.seatLimit ?? null
  const billing = billingQuery.data
  const stats = statsQuery.data ?? EMPTY_BILLING_STATS
  // Read or not: the empty default reads as an answer ("no app yet", "no payment failed").
  const statsRead = statsQuery.data != null
  const projects = billing?.projects ?? []
  const activeProject = useMemo(
    () => projects.find(p => p.project_id === activeProjectId) ?? projects[0] ?? null,
    [projects, activeProjectId],
  )
  const activeTierId = activeProject?.tier?.id ?? 'free_cloud'
  const teams = useMemo(() => billingTeams(projects, activeProject?.project_id ?? null), [projects, activeProject])
  // The role in each team, not only the open one: the list can hold apps of several.
  const orgsQuery = usePageData<{ organizations: Array<{ id: string; name: string; role: string }> }>('/v1/org', { scope: 'none' })
  const roles: TeamRoles = useMemo(
    () => new Map((orgsQuery.data?.organizations ?? []).map((o) => [o.id, { name: o.name, role: o.role }])),
    [orgsQuery.data],
  )
  const openRole = (activeProject?.organization_id && roles.get(activeProject.organization_id)?.role) || null
  const isGuest = openRole === GUEST_ROLE
  const canManage = mayManageActiveOrg(openRole)
  // Apps this team watches: the plan's headline limit (docs/plan-pricing.md).
  const teamAppCount = useMemo(() => {
    const orgId = activeProject?.organization_id
    if (!activeProject) return 0
    return orgId ? projects.filter((p) => p.organization_id === orgId).length : 1
  }, [projects, activeProject])
  // Setup status drives the connectivity diagnostic empty state below the
  // active project's billing card. We only need it when the active project
  // has zero reports this period — otherwise React skips the render and
  // the hook just sits on its cache.
  const setup = useSetupStatus(activeProjectId)

  // usePageData answers with a new object on every render; only its `reload` is stable. Depending on
  // the objects gave reloadAll a new identity on every render, and so the checkout effect below.
  const { reload: reloadBilling } = billingQuery
  const { reload: reloadStats } = statsQuery
  const { reload: reloadMembers } = membersStatsQuery
  const reloadAll = useCallback(() => {
    reloadBilling()
    reloadStats()
    reloadMembers()
  }, [reloadBilling, reloadStats, reloadMembers])

  useRealtimeReload(['usage_events', 'billing_subscriptions'], reloadAll)

  // The 60-day price test (lib/billingFunnel.ts): the Plans tab shown, and a
  // Stripe Checkout return, each counted once.
  useEffect(() => {
    if (activeTab === 'plans') trackAdHoc('pricing_viewed', { surface: 'console_plans' })
  }, [activeTab])
  const checkoutParam = searchParams.get('checkout')
  // Each return is handled once. This effect used to re-run on every render until the URL was clean,
  // and its own reload re-rendered the page: /billing/success froze the tab right after paying
  // (2026-12-18, BillingPage.checkoutReturn.test.tsx).
  const returnHandled = useRef(false)
  // What happened at Stripe stays on the page until it is closed (review 2026-12-18: a toast that
  // faded in seconds, and nothing at all after leaving checkout).
  const [checkoutReturn, setCheckoutReturn] = useState<CheckoutOutcome | null>(null)
  useEffect(() => {
    const outcome = checkoutOutcome(checkoutParam)
    if (!outcome) {
      returnHandled.current = false
      return
    }
    if (returnHandled.current) return
    returnHandled.current = true
    // The marker goes first, so nothing below can count this return twice.
    setSearchParams((prev) => withoutCheckoutMarker(prev), { replace: true })
    // Stripe redirects before its webhook lands, so the notice says what is true now and names the
    // plan once it is on. No reload here: the page has only just read everything, and the realtime
    // reload on billing_subscriptions refreshes it when the webhook lands.
    setCheckoutReturn(outcome)
    if (outcome === 'success') trackAdHoc('checkout_completed', { surface: 'console' })
  }, [checkoutParam, setSearchParams])

  const setActiveTab = useCallback(
    (id: BillingTabId) => {
      const next = new URLSearchParams(searchParams)
      if (id === 'overview') next.delete('tab')
      else next.set('tab', id)
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )

  const criticalCount = !statsRead ? 0 :
    (stats.projectCount === 0 ? 1 : 0) +
    stats.pastDueProjects +
    stats.unpaidProjects +
    (stats.overQuota ? 1 : 0) +
    (stats.approachingQuota ? 1 : 0) +
    (stats.hasStripeCustomer && !stats.paymentOk ? 1 : 0) +
    (stats.cancelAtPeriodEnd ? 1 : 0)

  usePublishPageContext({
    route: '/billing',
    title: `${activeTabMeta.label} · Billing`,
    summary: activeTabMeta.description,
    filters: { tab: activeTab, project_id: activeProjectId ?? undefined },
    criticalCount,
  })

  const tabOptions = useMemo(
    () => [
      { id: 'overview' as const, label: copy?.tabLabels?.overview ?? 'Overview' },
      { id: 'plans' as const, label: copy?.tabLabels?.plans ?? 'Plans' },
      {
        id: 'support' as const,
        label: copy?.tabLabels?.support ?? 'Support',
      },
    ],
    [copy?.tabLabels],
  )

  // A failed payment says how much and when: the newest invoice still owed, read only then.
  const pastDue = stats.pastDueProjects > 0 || stats.subscriptionStatus === 'past_due'
  const invoicesQuery = usePageData<{ invoices: Invoice[] }>(
    pastDue && activeProject?.customer?.stripe_customer_id
      ? `/v1/admin/billing/invoices?project_id=${encodeURIComponent(activeProject.project_id)}`
      : null,
  )
  const owedInvoice = invoicesQuery.data?.invoices?.find((i) => i.status === 'open' && i.amount_due > 0) ?? null

  const [actioning, setActioning] = useState<string | null>(null)
  // Project ID whose plan picker is open. null = no picker open.
  const [pickerFor, setPickerFor] = useState<string | null>(null)

  const startCheckout = useCallback(async (projectId: string, planId: string, billingInterval: 'monthly' | 'annual' = 'monthly') => {
    if (!user?.email) {
      toast.error('Email required', 'Sign in with an email-backed account before subscribing.')
      return
    }
    setActioning(`checkout:${projectId}`)
    const res = await apiFetch<{ url: string }>('/v1/admin/billing/checkout', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, email: user.email, plan_id: planId, billing_interval: billingInterval }),
    })
    setActioning(null)
    if (!res.ok || !res.data?.url) {
      toast.error('Checkout did not open', describeBillingError(res.error))
      return
    }
    trackAdHoc('checkout_started', { plan_id: planId, interval: billingInterval, surface: 'console' })
    window.location.href = res.data.url
  }, [user?.email, toast])

  const openPortal = useCallback(async (projectId: string) => {
    setActioning(`portal:${projectId}`)
    const res = await apiFetch<{ url: string }>('/v1/admin/billing/portal', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId }),
    })
    setActioning(null)
    if (!res.ok || !res.data?.url) {
      toast.error('Could not open billing portal', describeBillingError(res.error))
      return
    }
    window.open(res.data.url, '_blank', 'noopener,noreferrer')
  }, [toast])

  // A paying project changes plan in-app (prorated, Subscriptions API); a
  // second Checkout would 409 ALREADY_SUBSCRIBED. Free projects go to Checkout.
  const [changeTarget, setChangeTarget] = useState<ChangePlanTarget | null>(null)
  const pickPlan = useCallback(
    (projectId: string, planId: string, billingInterval: 'monthly' | 'annual') => {
      // One place for both pickers (Overview card and Plans table), so the
      // price test sees the interval actually chosen.
      trackAdHoc('plan_selected', { plan_id: planId, interval: billingInterval, surface: 'console' })
      const project = projects.find((p) => p.project_id === projectId)
      const sub = project?.subscription
      const paying = !!sub && !sub.synthetic && ['active', 'trialing', 'past_due'].includes(sub.status ?? '')
      if (!paying) {
        void startCheckout(projectId, planId, billingInterval)
        return
      }
      const plan = (billing?.plans ?? []).find((p) => p.id === planId)
      setChangeTarget({ projectId, planId, planName: plan?.display_name ?? planId, billingInterval })
    },
    [projects, billing?.plans, startCheckout],
  )

  const triggerUpgrade = useCallback(() => {
    if (!activeProject) return
    setPickerFor(activeProject.project_id)
    setActiveTab('overview')
  }, [activeProject, setActiveTab])

  // The banner stands above every tab, and the cap is on Summary: go there first, then to the field.
  const [capAsked, setCapAsked] = useState(false)
  const raiseCap = useCallback(() => {
    setCapAsked(true)
    setActiveTab('overview')
  }, [setActiveTab])
  useEffect(() => {
    if (!capAsked || activeTab !== 'overview') return
    setCapAsked(false)
    document.querySelector<HTMLInputElement>(`#${SPEND_CAP_ID} input`)?.focus()
  }, [capAsked, activeTab])

  const triggerManage = useCallback(() => {
    if (!activeProject) return
    void openPortal(activeProject.project_id)
  }, [activeProject, openPortal])

  // The team list says who may change the plan. The page waits for it, so no button is there to press
  // before the role is known and nothing jumps after. If it cannot be read nothing is locked: an owner
  // must always reach the payment and the cancelling, and the server refuses everybody else.
  if ((billingQuery.loading && !billing) || (statsQuery.loading && !statsQuery.data) || (orgsQuery.loading && !orgsQuery.data)) {
    return <PanelSkeleton rows={5} label="Loading billing" />
  }
  if (billingQuery.error) {
    return (
      <PageLoadError error={billingQuery.error} resource="billing" onRetry={reloadAll} />
    )
  }
  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-billing">
      <PageHeaderBar
        title={copy?.title ?? 'Billing'}
        projectScope={stats.projectName ?? activeProject?.project_name}
        helpTitle={copy?.help?.title ?? 'About Billing'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'Your plan and its usage. A plan sets how many apps you watch and how many plain-English diagnoses a month are included; reports are always captured. Free and Builder cover three apps, Studio ten.'
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'Move to Builder when this month\'s diagnoses run out, or to Studio for more than three apps',
            'Open the Stripe Billing Portal to update your card, download invoices, or cancel',
            'Cross-check usage between Mushi Mushi (reports/fixes/tokens) and Stripe (line items)',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          'Summary shows your plan, usage and invoices. Plans compares them. Manage opens Stripe, where you change your card or cancel.'
        }
      />

      <CheckoutReturnNotice
        outcome={checkoutReturn}
        paidPlanName={PAID_PLAN_IDS.has(stats.planId) ? stats.planDisplayName : null}
        onClose={() => setCheckoutReturn(null)}
      />

      {/* The plan, its buttons and the invoices come from another read: they stay when this one fails. */}
      {statsRead || isGuest ? null : <NumbersUnread what="whether a payment failed, and the team's totals" failed onRetry={reloadStats} />}
      {!isGuest && membersStatsQuery.error && !membersStatsQuery.data ? <NumbersUnread what="how many seats are used" failed onRetry={reloadMembers} /> : null}

      {/* One panel: the strip's own line is the first line, and the open tab starts right under it. */}
      <PanelGroup>
      {/* Only what needs saying: with nothing wrong the tabs stay in one place in every view. */}
      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            // A guest gets no plan from the API, which would read here as "Free plan".
            show: statsRead && !isGuest && billingNotice(stats) != null,
            children: (
              <BillingStatusBanner
                stats={stats}
                owedInvoice={owedInvoice}
                onManage={canManage && activeProject?.customer?.stripe_customer_id ? triggerManage : undefined}
                onUpgrade={canManage && activeProject && activeProject.billing_mode !== 'complimentary' ? triggerUpgrade : undefined}
                // Only where the panel draws the field: a team that pays nothing has no cap to change.
                onRaiseCap={canManage && activeProject && teams[0] && hasSpendCapField(teams[0]) ? raiseCap : undefined}
                onTab={setActiveTab}
                leads={activeTab === 'overview' && pickerFor == null}
              />
            ),
          },
        ]}
      />

      <SegmentedControl appearance="tabs"
      value={activeTab}
      onChange={setActiveTab}
      options={tabOptions}
      ariaLabel="Billing sections"
      size="sm"
    />

      <div
        role="tabpanel"
        id={`billing-panel-${activeTab}`}
        aria-labelledby={`billing-tab-${activeTab}`}
      >
        {activeTab === 'overview' && (
          <BillingOverviewPanel
            teams={teams}
            roles={roles}
            plans={billing?.plans ?? []}
            actioning={actioning}
            pickerFor={pickerFor}
            onTogglePicker={(team: BillingTeam) =>
              setPickerFor(team.apps.some((a) => a.project_id === pickerFor) ? null : team.app.project_id)
            }
            onPickPlan={(projectId, planId, billingInterval) => {
              setPickerFor(null)
              pickPlan(projectId, planId, billingInterval)
            }}
            onManage={openPortal}
            onReload={reloadAll}
            activeProject={activeProject}
            setup={setup}
            // One source per number: the entitlement reads the Seats meter's limit.
            seatLimit={seatLimit}
            seatLimitKnown={membersStatsQuery.data != null}
            allowanceSaidAbove={statsRead && !isGuest && billingNotice(stats) === 'allowance'}
            meters={statsRead ? (
              <BillingSnapshotStrip
                stats={stats}
                fetchedAt={statsQuery.lastFetchedAt}
                isValidating={statsQuery.isValidating}
                // Not read is not "0 used": the plan's own limit alone would draw every seat as free.
                seats={membersStatsQuery.data ? { used: membersStats.seatsUsed, limit: seatLimit } : null}
              />
            ) : null}
          />
        )}

        {activeTab === 'plans' && (billing?.plans?.length ?? 0) > 0 && (
          <PlanComparisonTable
            // The Monthly / Yearly switch starts from this app's own billing.
            key={activeProject?.project_id ?? 'none'}
            plans={billing!.plans!}
            // A guest of the team is not told its plan, so no column is theirs.
            currentPlanId={isGuest ? '' : activeTierId}
            // Same checkout as the Overview card's plan picker. Complimentary
            // accounts have no Stripe checkout, so no buttons there.
            onSelectPlan={
              activeProject && canManage && activeProject.billing_mode !== 'complimentary'
                ? (planId, interval) => pickPlan(activeProject.project_id, planId, interval)
                : undefined
            }
            currentInterval={activeProject?.subscription?.billing_interval ?? 'monthly'}
            onCancelPlan={canManage && activeProject?.customer?.stripe_customer_id ? triggerManage : undefined}
            lockedHint={canManage ? undefined : ADMIN_ONLY_HINT}
            needsApp={billing != null && projects.length === 0}
            busy={actioning === `checkout:${activeProject?.project_id ?? ''}`}
            currentUsage={
              activeProject && !isGuest
                ? {
                    diagnoses: activeProject.diagnoses_used ?? 0,
                    apps: teamAppCount,
                    contextLabel: activeProject.project_name,
                  }
                : undefined
            }
            // The seller note sits in the plans' own panel (ADR 0147), not loose on the page.
            footer={activeProject?.billing_mode !== 'complimentary' ? <SellerNote /> : undefined}
          />
        )}

        {activeTab === 'plans' && (billing?.plans?.length ?? 0) === 0 && (
          <EmptyState
            title="Plan catalog unavailable"
            description="The API didn't return plan tiers — check billing_subscriptions migrations or reload."
          />
        )}

        {/* With no catalog the seller is still named, as before the plans became one panel. */}
        {activeTab === 'plans' && (billing?.plans?.length ?? 0) === 0 && activeProject?.billing_mode !== 'complimentary' && (
          <Card className="mt-3">
            <SellerNote />
          </Card>
        )}

        {/* Under the plans whose seats it explains; on Summary the Seats meter says it. */}
        {activeTab === 'plans' && !isGuest && (
          <div className="mt-3">
            <BillingSeatFaqCallout
              collapsible
              planDisplayName={
                membersStats.planDisplayName ?? activePlan?.displayName ?? stats.planDisplayName
              }
              planId={membersStats.planId ?? activePlan?.planId ?? stats.planId}
              seatLimit={seatLimit}
              seatsUsed={membersStats.seatsUsed}
              teamsEnabled={Boolean(activePlan?.featureFlags?.teams)}
              onBillingPage
            />
          </div>
        )}

        {activeTab === 'support' && <BillingSupportPanel projects={projects} planKnown={!isGuest} />}

      </div>
      </PanelGroup>
      <ChangePlanDialog target={changeTarget} onClose={() => setChangeTarget(null)} onChanged={reloadAll} />
    </div>
  )
}
