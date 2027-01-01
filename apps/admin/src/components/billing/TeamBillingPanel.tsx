/**
 * FILE: apps/admin/src/components/billing/TeamBillingPanel.tsx
 * PURPOSE: One team's billing: its plan and price, this period's use, the spend cap, what the plan
 *          includes, its apps and its invoices. One panel per team, not one per app: a plan covers
 *          every app in the team, and three apps repeated all of this three times (2026-12-24).
 *          Payment calls name `team.app`, the app that is open (lib/billingTeams.ts).
 */

import React, { type ReactNode } from 'react'
import { Btn, Badge, Card, PanelGroup, SegmentedControl } from '../ui'
import { NumbersUnread } from '../ui/numbers-unread'
import { ConfigHelp } from '../ConfigHelp'
import { ResponsiveTable } from '../ResponsiveTable'
import { DayColumns } from '../charts/DayColumns'
import { AllowanceRuler } from './AllowanceRuler'
import { AppUsageRows } from './AppUsageRows'
import { PlanBenefitsList } from './PlanBenefitsList'
import { isPlanToFill } from './PlanComparisonTable'
import { SpendCapControl } from './BillingPredictabilityControls'
import { TeamUsageLine } from './TeamUsageLine'
import { HistoryLossNotice } from './HistoryLossNotice'
import { SellerNote } from './SellerNote'
import { usePageData } from '../../lib/usePageData'
import { allowanceEnd, allowanceOfTeam, billableRate, hasSpendCapField, isNoChargeTeam, planButtonOf } from '../../lib/diagnosisAllowance'
import type { BillingTeam } from '../../lib/billingTeams'
import { COMPLIMENTARY_NOTE } from '../../lib/useActivePlan'
import { ADMIN_ONLY_HINT, GUEST_ROLE, mayManageActiveOrg, viewerRoleHint } from '../../lib/orgPermissions'
import { ENTERPRISE_CONTACT, isSalesLedPlan } from '../../lib/salesContact'
import type { Invoice, PlanCatalog } from './types'
import { BILLING_STATUS_TONE as STATUS_TONE, BILLING_TIER_TONE as TIER_TONE, formatBillingMoney as formatMoney } from './billing-tokens'
import { chipToneKeyOf } from '../../lib/chipTone'
import { consoleDate } from '../../lib/format'

interface TeamBillingPanelProps {
  team: BillingTeam
  /** The team's name, when the team list has it. */
  name: string | null
  /** The signed-in person's role in this team; null while unknown (the server still decides). */
  role: string | null
  plans: PlanCatalog[]
  actioning: string | null
  pickerOpen: boolean
  onTogglePicker: () => void
  onPickPlan: (planId: string, billingInterval: 'monthly' | 'annual') => void
  onManage: () => void
  onReload?: () => void
  /** The seat limit the Seats meter uses (members stats), for the open team only. */
  seatLimit?: number | null
  /** seatLimit came from members stats, where null means no limit. */
  seatLimitKnown?: boolean
  /** The team's meters, which the API only counts for the open team. */
  meters?: ReactNode
  /** The banner above says what happens to new diagnoses. */
  allowanceSaidAbove?: boolean
}

export function TeamBillingPanel({
  team,
  name,
  role,
  plans,
  actioning,
  pickerOpen,
  onTogglePicker,
  onPickPlan,
  onManage,
  onReload,
  seatLimit = null,
  seatLimitKnown = false,
  meters,
  allowanceSaidAbove = false,
}: TeamBillingPanelProps) {
  const project = team.app
  // Somebody given one app of a team they are not on: the API sends no plan, which read as "Free" with
  // an Upgrade button. They see the apps shared with them, and that it is all they see.
  if (role === GUEST_ROLE) {
    return (
      <PanelGroup data-testid="billing-team">
        <Card>
          <h3 className="section-title">{name ?? 'Team plan'}</h3>
          <p className="mt-0.5 text-xs text-fg-secondary">{viewerRoleHint(role)}</p>
        </Card>
        <Card>
          <AppUsageRows apps={team.apps} />
        </Card>
      </PanelGroup>
    )
  }

  const canManage = mayManageActiveOrg(role)
  const lockedHint = canManage ? undefined : ADMIN_ONLY_HINT
  const status = project.subscription?.status ?? ''
  const subscribed = !!project.subscription && !project.subscription.synthetic && ['active', 'trialing', 'past_due'].includes(status)
  const tier = project.tier
  const tierId = tier?.id ?? 'free_cloud'
  const planLabel = tier?.display_name ?? (subscribed ? `Plan ${project.subscription?.plan_id ?? '—'}` : 'Free')
  // Complimentary teams (staff, sponsored, beta) have a made-up subscription and no Stripe customer:
  // no checkout, no portal, no invoices.
  const isComplimentary = project.billing_mode === 'complimentary'
  // They and a team that was given its plan pay nothing: no price, no cap, no projection.
  const noCharge = isNoChargeTeam(team)
  const showsCap = hasSpendCapField(team)
  const planButton = planButtonOf(team)
  const planDefaultCap = plans.find((p) => p.id === tierId)?.monthly_spend_cap_usd ?? null
  const currentInterval = project.subscription?.billing_interval ?? 'monthly'
  const isAnnual = subscribed && currentInterval === 'annual'
  const overageRate = tier?.overage_unit_amount_decimal
  // A paying team switches in-app between Builder and Studio, monthly and annual (Change plan). The
  // picker keeps the current plan so its other interval stays selectable; the exact current choice is
  // disabled.
  const purchasable = purchasablePlans(plans, { subscribed, synthetic: !!project.subscription?.synthetic, tierId })
  const annualPrice = plans.find((p) => p.id === tierId)?.annual_price_usd ?? null
  const checkingOut = actioning?.startsWith(`checkout:${project.project_id}`) ?? false
  const renews =
    subscribed && status !== 'past_due' && !isComplimentary && !project.subscription?.cancel_at_period_end
      ? project.subscription?.current_period_end
      : null
  // The API counts reports per app, diagnoses per team: a plan that counts reports needs the team's sum.
  const teamReports = team.apps.reduce((n, a) => n + a.usage.reports, 0)
  // Prefer the diagnoses when the plan has a limit on them. Not clamped: 120% is worth knowing.
  const pct =
    project.limit_diagnoses != null
      ? (project.diagnoses_usage_pct ?? null)
      : (project.usage_pct ?? (project.limit_reports ? Math.round((teamReports / project.limit_reports) * 100) : null))
  const hasCustomer = !!project.customer?.stripe_customer_id
  const allowance = allowanceOfTeam(team)
  const reportDays = teamReportDays(team.apps)

  return (
    <PanelGroup data-testid="billing-team">
      <Card>
        <header className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="section-title">{name ?? 'Team plan'}</h3>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              {noCharge ? (
                // The header's own words for it (useActivePlan COMPLIMENTARY_NOTE); a price would misrepresent it.
                <Badge tone={chipToneKeyOf(TIER_TONE[tierId])}>
                  {planLabel} · {COMPLIMENTARY_NOTE}
                </Badge>
              ) : (
                <>
                  <Badge tone={chipToneKeyOf(TIER_TONE[tierId])}>
                    {planLabel}
                    {/* What this team is billed, with its period: an annual plan showed "$29/mo" (review 2026-12-18). */}
                    {tier && tier.monthly_price_usd > 0 && !isSalesLedPlan(tier) && (
                      <span
                        className="ml-1"
                        title={isAnnual ? 'Annual plans include a set number of diagnoses each month and have no overage.' : undefined}
                      >
                        {planBadgePrice(tier.monthly_price_usd, isAnnual ? 'annual' : 'monthly', annualPrice)}
                      </span>
                    )}
                  </Badge>
                  {subscribed && <Badge tone={chipToneKeyOf(STATUS_TONE[status])}>{planStatusWord(status)}</Badge>}
                </>
              )}
              {project.subscription?.cancel_at_period_end && <Badge tone="warn">Cancels at period end</Badge>}
              {renews ? <span className="text-xs text-fg-secondary">Renews {consoleDate(renews)}</span> : null}
              {/* A price, not a warning: neutral. */}
              {overageRate != null && !noCharge && !isAnnual && (
                <span className="text-xs tabular-nums text-fg-secondary">Overage ${Number(overageRate).toFixed(4)} / report</span>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {purchasable.length > 0 && planButton && (
              <Btn
                kind={pickerOpen ? 'open' : 'send'}
                glyph={pickerOpen ? 'down' : 'pay'}
                // Filled only when the allowance runs out and no banner has the button: while all is
                // fine nothing asks to be paid, and a team that pays is not pushed to change (ADR 0130).
                variant={pickerOpen || subscribed || noCharge || allowanceSaidAbove || !allowance || allowance.tone === 'ok' ? 'ghost' : 'primary'}
                onClick={onTogglePicker}
                disabled={checkingOut || !canManage}
                title={lockedHint}
              >
                {pickerOpen ? 'Hide plans' : planButton}
              </Btn>
            )}
            {hasCustomer && !isComplimentary && (
              <Btn
                external
                kind="open"
                variant="ghost"
                onClick={onManage}
                disabled={actioning === `portal:${project.project_id}` || !canManage}
                loading={actioning === `portal:${project.project_id}`}
                title={lockedHint}
              >
                Manage
              </Btn>
            )}
            <ConfigHelp helpId="billing.plan" />
          </div>
        </header>
        <p className="mt-1 text-xs text-fg-secondary">
          {/* The spend cap only where there is overage to cap: Free and annual plans have none (review 2026-12-18). */}
          {subscribed && !isAnnual && !noCharge
            ? 'Team plan: it covers every app in this team, and the diagnoses and spend cap are shared.'
            : 'Team plan: it covers every app in this team, and the diagnoses are shared.'}
        </p>
        {lockedHint && !isComplimentary ? <p className="mt-1 text-xs text-fg-secondary">{lockedHint}</p> : null}
        {canManage && project.cancel_history_loss ? (
          <div className="mt-2">
            <HistoryLossNotice
              loss={project.cancel_history_loss}
              projectId={project.project_id}
              subject={project.subscription?.cancel_at_period_end ? 'The team then moves to Free, which' : 'If you cancel, the team moves to Free, which'}
              when={project.subscription?.current_period_end ? `the night after ${consoleDate(project.subscription.current_period_end)}` : 'the night after the paid period ends'}
            />
          </div>
        ) : null}
        {pickerOpen && canManage && (
          <PlanPicker
            plans={purchasable}
            currentPlanId={tierId}
            currentInterval={subscribed ? currentInterval : null}
            busy={checkingOut}
            onPick={onPickPlan}
          />
        )}
      </Card>

      <Card>
        <div className="@container">
          <div className="grid gap-x-10 gap-y-4 @3xl:grid-cols-2">
            <div className="min-w-0 space-y-2">
              <h4 className="section-title">Used this period</h4>
              <AllowanceRuler
                used={project.limit_diagnoses != null ? (project.diagnoses_used ?? null) : teamReports}
                limit={project.limit_diagnoses ?? project.limit_reports}
                unit={project.limit_diagnoses != null ? 'diagnoses' : 'reports'}
                tone={allowance?.tone ?? (team.apps.some((a) => a.over_quota) ? 'danger' : (pct ?? 0) >= 80 ? 'warn' : 'ok')}
                start={project.period_start}
                end={allowanceEnd(team)}
                ownKey={team.apps.every((a) => a.byok_uncapped ?? false)}
              />
              <TeamUsageLine
          reports={teamReports}
          limitReports={project.limit_reports}
          pct={pct}
          periodStart={project.period_start}
          periodEnd={allowanceEnd(team)}
          allowance={allowance}
          saidAbove={allowanceSaidAbove}
          overQuota={team.apps.some((a) => a.over_quota)}
          overageRate={isAnnual ? null : (overageRate ?? null)}
          overageRateDiagnoses={billableRate(team)}
          basePriceUsd={tier?.monthly_price_usd ?? 0}
          spendCapUsd={project.spend_cap_usd ?? null}
          diagnosesUsed={project.diagnoses_used ?? null}
          diagnosesLimit={project.limit_diagnoses ?? null}
          noCharge={noCharge}
              />
            </div>
            {reportDays.some((n) => n > 0) ? (
              <div className="min-w-0 space-y-3">
                <h4 className="section-title">Reports each day, last {reportDays.length} days</h4>
                <DayColumns values={reportDays} label="Counted reports" />
              </div>
            ) : null}
          </div>
        </div>
        {meters ? <div className="mt-3">{meters}</div> : null}
      </Card>

      {!noCharge || tier ? (
        <Card className="@container">
          {/* With no cap to say, the benefits take the whole width. */}
          <div className={!showsCap ? undefined : 'grid gap-x-8 gap-y-4 @3xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]'}>
            {showsCap && (
              <SpendCapControl
                projectId={project.project_id}
                isSubscribed={subscribed}
                spendCapUsd={project.spend_cap_usd ?? null}
                planDefaultCapUsd={planDefaultCap}
                noOverage={isAnnual}
                readOnly={!canManage}
                onSaved={onReload}
              />
            )}
            {tier && (
              <PlanBenefitsList
                planId={tier.id}
                planName={tier.display_name}
                // The cheapest self-serve paid plan from the live plan rows.
                upgradePlan={
                  plans
                    .filter((p) => p.active && p.is_self_serve && !isSalesLedPlan(p) && Number(p.monthly_price_usd) > 0)
                    .sort((a, b) => Number(a.monthly_price_usd) - Number(b.monthly_price_usd))[0] ?? null
                }
                flags={tier.feature_flags as Parameters<typeof PlanBenefitsList>[0]['flags']}
                retentionDays={tier.retention_days}
                // The tier from /v1/admin/billing has no seat_limit (server): use
                // the members-stats limit the Seats meter shows, one source.
                seatLimit={seatLimit ?? (tier as { seat_limit?: number | null }).seat_limit ?? null}
                seatLimitKnown={seatLimitKnown || (tier as { seat_limit?: number | null }).seat_limit != null}
              />
            )}
          </div>
        </Card>
      ) : null}

      <Card>
        <AppUsageRows apps={team.apps} drawnAbove={team.apps.length === 1} alerts={isComplimentary ? undefined : { readOnly: !canManage, onSaved: onReload }} />
      </Card>

      {/* A team that never paid and pays nothing has no invoices to wait for. */}
      {!isComplimentary && (!noCharge || hasCustomer) && (
        <Card>
          <InvoicesSection projectId={project.project_id} hasCustomer={hasCustomer} />
          {/* Its own rule sets it off from the invoices. */}
          {subscribed && (
            <div className="mt-2">
              <SellerNote />
            </div>
          )}
        </Card>
      )}
    </PanelGroup>
  )
}

/** Every app's counted reports added up, day by day. The server sends the same days for each app. */
function teamReportDays(apps: BillingTeam['apps']): number[] {
  const series = apps.map((a) => a.usage_series?.days ?? [])
  const days = Math.max(0, ...series.map((s) => s.length))
  return Array.from({ length: days }, (_, i) => series.reduce((n, s) => n + (s[i]?.reports ?? 0), 0))
}

interface PlanPickerProps {
  plans: PlanCatalog[]
  currentPlanId: string
  /** The paying project's interval; null when it has no paid plan. */
  currentInterval: 'monthly' | 'annual' | null
  busy: boolean
  onPick: (planId: string, billingInterval: 'monthly' | 'annual') => void
}

/**
 * @internal Exported for tests. The plans the card offers: only plans on sale (the API sends only
 * those since #1571; the card does not depend on it). A paying team switches between Builder and
 * Studio, so its own plan stays (the other interval of it); a free team is offered self-serve plans.
 */
export function purchasablePlans(
  plans: PlanCatalog[],
  { subscribed, synthetic, tierId }: { subscribed: boolean; synthetic: boolean; tierId: string },
): PlanCatalog[] {
  const onSale = plans.filter((p) => p.active !== false)
  return subscribed && !synthetic
    ? onSale.filter((p) => p.id === 'indie' || p.id === 'pro')
    : onSale.filter((p) => !isSalesLedPlan(p) && p.id !== 'hobby' && p.id !== tierId)
}

/** @internal Exported for tests. The amount billed with its period: "$290 a year", "$29 a month". */
export function planBadgePrice(monthlyUsd: number, interval: 'monthly' | 'annual', annualUsd: number | null): string {
  return interval === 'annual' && annualUsd != null
    ? `$${formatPlanUsd(Number(annualUsd))} a year`
    : `$${formatPlanUsd(Number(monthlyUsd))} a month`
}

const STATUS_WORDS: Record<string, string> = {
  active: 'Active',
  trialing: 'Trial',
  past_due: 'Payment failed',
  unpaid: 'Unpaid',
  canceled: 'Cancelled',
  free: 'Free',
}

/** @internal Exported for tests. A subscription status in words, never Stripe's id (`past_due`). */
export function planStatusWord(status: string): string {
  return STATUS_WORDS[status] ?? status.replace(/_/g, ' ')
}

/** What differs between plans, in plain words (review 2026-12-18: "BYOK", "Intelligence"). */
function planFacts(p: PlanCatalog): string[] {
  const apps = p.max_projects == null ? 'Any number of apps' : `${p.max_projects} app${p.max_projects === 1 ? '' : 's'}`
  const seats = !p.feature_flags.teams || p.seat_limit === 1 ? 'Just you' : p.seat_limit == null ? 'Any number of seats' : `${p.seat_limit} seats`
  const support = p.feature_flags.email_support ? 'Email support' : 'Community support'
  return [apps, seats, `${p.retention_days} days of history`, support]
}

/** $24.17, or $290 for a whole number. */
function formatPlanUsd(usd: number): string {
  return Number.isInteger(usd) ? String(usd) : usd.toFixed(2)
}

/** @internal Exported for tests: the plan cards with the monthly / annual switch. */
export function PlanPicker({ plans, currentPlanId, currentInterval, busy, onPick }: PlanPickerProps) {
  const [billingInterval, setBillingInterval] = React.useState<'monthly' | 'annual'>(currentInterval ?? 'monthly')
  // Annual prices come from the Stripe Price objects checkout charges
  // (GET /v1/admin/billing → plans[].annual_price_usd); the saving is derived
  // from them. A plan whose annual price could not be read offers monthly only.
  const annualPlans = plans.filter((p) => p.annual_price_usd != null)
  const discounts = annualPlans.map((p) => p.annual_discount_pct).filter((d): d is number => d != null)
  const annualDiscountPct = discounts.length ? Math.min(...discounts) : null

  return (
    <div className="mt-3 space-y-2 border-t border-edge-subtle pt-3">
      <div className="flex items-baseline justify-between mb-2 gap-2 flex-wrap">
        <h4 className="text-sm font-semibold text-fg">
          {currentPlanId === 'hobby' || currentPlanId === 'free_cloud' ? 'Pick a plan' : 'Switch to'}
        </h4>
        <SegmentedControl
          value={billingInterval}
          onChange={setBillingInterval}
          size="sm"
          ariaLabel="Billing interval"
          options={[
            { id: 'monthly', label: 'Monthly' },
            // No readable annual price: the annual option is not offered.
            ...(annualPlans.length
              ? [{ id: 'annual' as const, label: annualDiscountPct != null ? `Annual −${annualDiscountPct}%` : 'Annual' }]
              : []),
          ]}
        />
      </div>
      <p className="text-sm text-fg-secondary" data-testid="plan-tax-note">
        Prices in USD, plus tax where it applies. Plans renew until you cancel.
      </p>
      <p className="text-sm text-fg-secondary" data-testid="plan-cancel-note">
        Cancel any time under Manage; the plan runs to the end of the paid period.
      </p>
      <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {plans.map((p) => {
          const monthlyPrice = p.monthly_price_usd
          const annualPrice = p.annual_price_usd ?? null
          const annualUnavailable = billingInterval === 'annual' && annualPrice == null
          const isCurrent = p.id === currentPlanId && billingInterval === currentInterval
          const includedDiagnoses = p.included_diagnoses_per_month
          const diagnosisRate = p.overage_unit_amount_decimal_diagnoses

          return (
            <article key={p.id} className="border-t border-rule-subtle pt-2">
              {/* Paid-screen rule (docs/DESIGN-SYSTEM.md): the amount billed, with its period, is the
                  most prominent price; the per-month figure and the saving sit under it, smaller. */}
              <header className="flex items-baseline justify-between gap-2">
                <h5 className="text-sm font-semibold text-fg">{p.display_name}</h5>
                <span className="text-sm font-semibold tabular-nums text-fg" data-testid="plan-billed-price">
                  {billingInterval === 'annual' && annualPrice != null
                    ? <>${formatPlanUsd(annualPrice)} a year</>
                    : <>${monthlyPrice} a month</>}
                </span>
              </header>
              {billingInterval === 'annual' && (
                <p className="text-xs text-fg-muted mt-0.5" data-testid="plan-price-breakdown">
                  {annualPrice != null
                    ? <>Billed yearly · works out to ${formatPlanUsd(annualPrice / 12)}/mo{p.annual_discount_pct != null ? <> · {p.annual_discount_pct}% off monthly</> : null}</>
                    : 'Annual price unavailable right now; monthly only.'}
                </p>
              )}
              <ul className="mt-1 space-y-0.5 text-xs text-fg-secondary" data-testid="plan-facts">
                {includedDiagnoses != null && (
                  <li>
                    {includedDiagnoses.toLocaleString()} diagnoses a month
                    {billingInterval === 'annual'
                      ? ', then new ones wait for the next month'
                      : diagnosisRate != null
                        ? `, then $${Number(diagnosisRate).toFixed(2)} each`
                        : null}
                  </li>
                )}
                <li>
                  {p.included_reports_per_month == null
                    ? 'Bug reports are not billed'
                    : `${p.included_reports_per_month.toLocaleString()} reports a month`}
                </li>
                <li>{planFacts(p).join(' · ')}</li>
              </ul>
              <Btn kind="send" variant={isPlanToFill(p.id, currentPlanId, plans) ? 'primary' : 'ghost'} glyph="pay"
                size="sm"
                className="mt-2 w-full"
                onClick={() => onPick(p.id, billingInterval)}
                disabled={busy || isCurrent || annualUnavailable}
                loading={busy}
              >
                {isCurrent ? 'Current plan' : `Select ${p.display_name}`}
              </Btn>
            </article>
          )
        })}
      </div>
      <p className="mt-2 text-xs text-fg-secondary">
        Need SSO, a custom DPA or your own cloud?{' '}
        <a href={ENTERPRISE_CONTACT} className="text-accent-foreground hover:text-accent">
          Contact us
        </a>{' '}
        about Enterprise.
      </p>
      <SellerNote />
    </div>
  )
}

const INVOICE_STATUS_WORDS: Record<string, string> = {
  paid: 'Paid',
  open: 'Owed',
  draft: 'Draft',
  void: 'Void',
  uncollectible: 'Not collected',
}

const INVOICE_STATUS_TONE: Record<string, 'ok' | 'danger' | undefined> = { paid: 'ok', open: 'danger', uncollectible: 'danger' }

const invoicePeriod = (inv: Invoice) => `${consoleDate(inv.period_start * 1000)} → ${consoleDate(inv.period_end * 1000)}`

/** The team's invoices, newest first. */
function InvoicesSection({ projectId, hasCustomer }: { projectId: string; hasCustomer: boolean }) {
  const invoicesQuery = usePageData<{ invoices: Invoice[]; note?: string; billing_mode?: string }>(
    hasCustomer ? `/v1/admin/billing/invoices?project_id=${encodeURIComponent(projectId)}` : null,
  )
  const invoices = invoicesQuery.data?.invoices ?? []

  return (
    <section aria-label="Invoices" className="@container">
      <h4 className="text-xs font-semibold text-fg">Recent invoices</h4>
      {!hasCustomer ? (
        <p className="mt-1 text-xs text-fg-secondary">Invoices appear here after the first payment. Choose a plan with Upgrade team above.</p>
      ) : invoicesQuery.loading && !invoicesQuery.data ? (
        <p className="mt-1 text-xs text-fg-secondary">Loading invoices…</p>
      ) : invoicesQuery.error ? (
        <NumbersUnread what="the invoices" failed onRetry={invoicesQuery.reload} />
      ) : invoices.length === 0 ? (
        <p className="mt-1 text-xs text-fg-secondary">No invoices yet. The first one appears here after the first payment.</p>
      ) : (
        <ResponsiveTable ariaLabel="Recent invoices">
          <table className="w-full text-xs">
            <thead className="text-fg-secondary">
              <tr>
                <th scope="col" className="py-1 pr-3 text-left font-medium">Number</th>
                <th scope="col" className="hidden py-1 pr-3 text-left font-medium @md:table-cell">Period</th>
                <th scope="col" className="py-1 pr-3 text-right font-medium">Amount</th>
                <th scope="col" className="py-1 pr-3 text-left font-medium">Status</th>
                <th scope="col" className="py-1 text-right font-medium">Links</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((inv) => (
                <tr key={inv.id} className="border-t border-edge-subtle">
                  <td className="py-1.5 pr-3 text-fg">
                    {inv.number ?? inv.id.slice(0, 12)}
                    {/* On a phone the period stands under the number, so the links fit. */}
                    <span className="block text-fg-secondary @md:hidden">{invoicePeriod(inv)}</span>
                  </td>
                  <td className="hidden whitespace-nowrap py-1.5 pr-3 text-fg-secondary @md:table-cell">{invoicePeriod(inv)}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums text-fg">
                    {formatMoney(inv.amount_paid > 0 ? inv.amount_paid : inv.amount_due, inv.currency)}
                  </td>
                  <td className="whitespace-nowrap py-1.5 pr-3">
                    <Badge tone={INVOICE_STATUS_TONE[inv.status]}>{INVOICE_STATUS_WORDS[inv.status] ?? inv.status}</Badge>
                  </td>
                  <td className="space-x-3 whitespace-nowrap py-1.5 text-right">
                    {inv.hosted_invoice_url && (
                      <a href={inv.hosted_invoice_url} target="_blank" rel="noopener noreferrer" className="text-link underline-offset-2 hover:underline">
                        View<span className="sr-only"> invoice {inv.number}</span>
                      </a>
                    )}
                    {inv.invoice_pdf && (
                      <a href={inv.invoice_pdf} target="_blank" rel="noopener noreferrer" className="text-link underline-offset-2 hover:underline">
                        PDF<span className="sr-only"> of invoice {inv.number}</span>
                      </a>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ResponsiveTable>
      )}
    </section>
  )
}
