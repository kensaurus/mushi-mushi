/**
 * Per-project billing card — plan badges, usage, predictability, invoices.
 */

import React from 'react'
import { Card, Btn, Badge, SegmentedControl } from '../ui'
import { ContainedBlock, InlineProof, SignalChip } from '../report-detail/ReportSurface'
import { EmptySectionMessage } from '../report-detail/ReportClassification'
import { ConfigHelp } from '../ConfigHelp'
import { ResponsiveTable } from '../ResponsiveTable'
import { PlanBenefitsList } from './PlanBenefitsList'
import { isPlanToFill } from './PlanComparisonTable'
import { BillingPredictabilityControls } from './BillingPredictabilityControls'
import { BillingUsageBar } from './BillingUsageBar'
import { usePageData } from '../../lib/usePageData'
import { monthlyQuotaWindowEnd } from '../../lib/billingUsageForecast'
import { ENTERPRISE_MAILTO, isSalesLedPlan } from '../../lib/salesContact'
import type { BillingProject, Invoice, PlanCatalog } from './types'
import { BILLING_STATUS_TONE as STATUS_TONE, BILLING_TIER_TONE as TIER_TONE, formatBillingMoney as formatMoney } from './billing-tokens'
import { chipToneKeyOf } from '../../lib/chipTone'
import { consoleDate } from '../../lib/format'

export interface ProjectBillingCardProps {
  project: BillingProject
  plans: PlanCatalog[]
  actioning: string | null
  pickerOpen: boolean
  onTogglePicker: () => void
  onPickPlan: (planId: string, billingInterval: 'monthly' | 'annual') => void
  onManage: () => void
  onReload?: () => void
  /** The seat limit the Seats meter uses (members stats), for the entitlements. */
  seatLimit?: number | null
  /** seatLimit came from members stats, where null means no limit. */
  seatLimitKnown?: boolean
}

export function ProjectBillingCard({
  project,
  plans,
  actioning,
  pickerOpen,
  onTogglePicker,
  onPickPlan,
  onManage,
  onReload,
  seatLimit = null,
  seatLimitKnown = false,
}: ProjectBillingCardProps) {
  const subscribed = !!project.subscription && ['active', 'trialing', 'past_due'].includes(project.subscription.status ?? '')
  const tier = project.tier
  const tierId = tier?.id ?? 'free_cloud'
  const planLabel = tier?.display_name
    ?? (subscribed ? `Plan ${project.subscription?.plan_id ?? '—'}` : 'Free')
  const statusLabel = subscribed ? (project.subscription?.status ?? 'active') : 'free'
  // Org-level posture: complimentary orgs (Mushi staff / sponsored / beta) have
  // a synthesised subscription server-side and intentionally no Stripe customer.
  // Hide every Stripe-touching affordance for them — no checkout, no portal,
  // no invoices section noise — and replace with a clear "Complimentary" badge.
  const isComplimentary = project.billing_mode === 'complimentary'
  // Use the API-provided usage_pct when available; we DON'T clamp here so the
  // UsageBar can show the true overage % (e.g. "120% used") in the chip.
  // Bar fill clamping is the bar component's responsibility.
  // Phase 2: prefer diagnoses_usage_pct when the plan has a diagnoses limit.
  const apiPct = project.limit_diagnoses != null
    ? (project.diagnoses_usage_pct ?? null)
    : (project.usage_pct ?? null)
  const usagePct = apiPct != null
    ? apiPct
    : project.limit_reports
      ? Math.round((project.usage.reports / project.limit_reports) * 100)
      : null

  const overageRate = tier?.overage_unit_amount_decimal
  const currentInterval = project.subscription?.billing_interval ?? 'monthly'
  const isAnnual = subscribed && currentInterval === 'annual'
  // A paying project switches in-app between Builder and Studio, monthly and
  // annual (Change plan). The picker keeps the current plan so the other
  // interval of it stays selectable; the exact current choice is disabled.
  const purchasable = subscribed && !project.subscription?.synthetic
    ? plans.filter((p: PlanCatalog) => p.id === 'indie' || p.id === 'pro')
    : plans.filter((p: PlanCatalog) => !isSalesLedPlan(p) && p.id !== 'hobby' && p.id !== tierId)

  return (
    <Card className="p-3 space-y-3">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-fg">{project.project_name}</h3>
          <div className="flex flex-wrap items-center gap-2 mt-0.5">
            {isComplimentary ? (
              <>
                {/* Complimentary orgs lead with the *account class* (Admin),
                    not the entitlement tier. Showing "Studio $79/mo" on a comp
                    account misrepresents the relationship and was the user's
                    direct complaint ("still being shown as Pro instead of
                    Admin"). The tier sits next to it as a secondary fact so
                    the user still knows which feature set they have. */}
                <Badge className="font-semibold"
                  title={`Admin account — billed by Mushi Mushi at no cost. Feature set tracks the ${planLabel} tier (${tier?.included_reports_per_month?.toLocaleString() ?? '∞'} reports/mo, ${tier?.retention_days ?? 0}-day retention).`}
                >
                  <span aria-hidden="true" className="mr-1 leading-none">◆</span>
                  Admin
                </Badge>
                {/* Plain text, sans: the mono "TIER" chip and the "No charges"
                    badge restated the banner (review 2026-11-18). */}
                <span className="text-2xs font-medium text-fg-secondary">{planLabel} features</span>
              </>
            ) : (
              <>
                <Badge tone={chipToneKeyOf(TIER_TONE[tierId])}>
                  {planLabel}
                  {tier && tier.monthly_price_usd > 0 && !isSalesLedPlan(tier) && (
                    <span className="ml-1 opacity-70">${tier.monthly_price_usd}/mo</span>
                  )}
                </Badge>
                {subscribed && (
                  <Badge tone={chipToneKeyOf(STATUS_TONE[statusLabel])}>
                    {statusLabel}
                  </Badge>
                )}
                {isAnnual && (
                  <Badge
                    title="Annual plans include a fixed number of diagnoses each month and have no pay-as-you-go overage."
                  >
                    Annual
                  </Badge>
                )}
              </>
            )}
            {project.subscription?.cancel_at_period_end && (
              <Badge tone="warn">
                Cancels at period end
              </Badge>
            )}
            {/* The quota severity badge used to live here. Moved into UsageBar
                so the chip and the bar are co-located — fixes the dup-datum
                fold issue and gives the severity signal a proper home next to
                the number it grades. */}
            {/* A price, not a warning: neutral. */}
            {overageRate != null && !isComplimentary && !isAnnual && (
              <SignalChip tone="neutral" className="tabular-nums">
                Overage ${Number(overageRate).toFixed(4)} / report
              </SignalChip>
            )}
          </div>
          <p className="mt-1 text-2xs text-fg-muted">
            Team plan: it covers every app in this team, and the diagnoses and spend cap are shared.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {purchasable.length > 0 && !isComplimentary && (
            <Btn kind={pickerOpen ? 'open' : 'send'} glyph={pickerOpen ? 'down' : 'pay'}
              onClick={onTogglePicker}
              disabled={actioning?.startsWith(`checkout:${project.project_id}`) ?? false}
            >
              {pickerOpen ? 'Hide plans' : subscribed ? 'Change team plan' : 'Upgrade team'}
            </Btn>
          )}
          {project.customer?.stripe_customer_id && !isComplimentary && (
            <Btn external kind="open"
              variant="ghost"
              onClick={onManage}
              disabled={actioning === `portal:${project.project_id}`}
              loading={actioning === `portal:${project.project_id}`}
            >
              Manage
            </Btn>
          )}
          <ConfigHelp helpId="billing.plan" />
        </div>
      </header>

      {pickerOpen && (
        <PlanPicker
          plans={purchasable}
          currentPlanId={tierId}
          currentInterval={subscribed ? currentInterval : null}
          busy={actioning?.startsWith(`checkout:${project.project_id}`) ?? false}
          onPick={onPickPlan}
        />
      )}

      <BillingUsageBar
        usage={project.usage}
        limitReports={project.limit_reports}
        pct={usagePct}
        periodStart={project.period_start}
        periodEnd={
          isAnnual
            ? monthlyQuotaWindowEnd(project.period_start)
            : (project.subscription?.current_period_end ?? null)
        }
        llmCostUsd={project.llm_cost_usd_this_month}
        overQuota={project.over_diagnosis_quota ?? project.over_quota}
        byokUncapped={project.byok_uncapped ?? false}
        overageRate={isAnnual ? null : (overageRate ?? null)}
        overageRateDiagnoses={isAnnual ? null : (tier?.overage_unit_amount_decimal_diagnoses ?? null)}
        basePriceUsd={tier?.monthly_price_usd ?? 0}
        spendCapUsd={project.spend_cap_usd ?? tier?.monthly_spend_cap_usd ?? null}
        tierId={tierId}
        usageSeries={project.usage_series}
        diagnosesUsed={project.diagnoses_used ?? null}
        diagnosesLimit={project.limit_diagnoses ?? null}
        complimentary={isComplimentary}
        appName={project.project_name}
        projectId={project.project_id}
      />

      {!isComplimentary && (
        <BillingPredictabilityControls
          projectId={project.project_id}
          isSubscribed={subscribed}
          spendCapUsd={project.spend_cap_usd ?? null}
          planDefaultCapUsd={tier?.monthly_spend_cap_usd ?? null}
          noOverage={isAnnual}
          alertEmail={project.alert_email ?? null}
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

      <InvoicesSection
        projectId={project.project_id}
        hasCustomer={!!project.customer?.stripe_customer_id}
        isComplimentary={isComplimentary}
      />
    </Card>
  )
}
interface PlanPickerProps {
  plans: PlanCatalog[]
  currentPlanId: string
  /** The paying project's interval; null when it has no paid plan. */
  currentInterval: 'monthly' | 'annual' | null
  busy: boolean
  onPick: (planId: string, billingInterval: 'monthly' | 'annual') => void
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
    <ContainedBlock tone="muted" className="p-3 space-y-2">
      <div className="flex items-baseline justify-between mb-2 gap-2 flex-wrap">
        <SignalChip tone="neutral">
          {currentPlanId === 'hobby' || currentPlanId === 'free_cloud' ? 'Pick a plan' : 'Switch to'}
        </SignalChip>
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
      <div className="grid gap-2 sm:grid-cols-2">
        {plans.map((p) => {
          const monthlyPrice = p.monthly_price_usd
          const annualPrice = p.annual_price_usd ?? null
          const annualUnavailable = billingInterval === 'annual' && annualPrice == null
          const isCurrent = p.id === currentPlanId && billingInterval === currentInterval
          const includedDiagnoses = p.included_diagnoses_per_month
          const diagnosisRate = p.overage_unit_amount_decimal_diagnoses

          return (
            <article key={p.id} className="rounded-md border border-edge-subtle p-3 bg-surface">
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
                <p className="text-2xs text-fg-muted mt-0.5" data-testid="plan-price-breakdown">
                  {annualPrice != null
                    ? <>Billed yearly · works out to ${formatPlanUsd(annualPrice / 12)}/mo{p.annual_discount_pct != null ? <> · {p.annual_discount_pct}% off monthly</> : null}</>
                    : 'Annual price unavailable right now; monthly only.'}
                </p>
              )}
              <ContainedBlock tone="neutral" className="mt-1 space-y-1">
                {includedDiagnoses != null && (
                  <InlineProof className="border-0 bg-transparent px-0 py-0">
                    {includedDiagnoses.toLocaleString()} diagnoses/mo included
                    {billingInterval === 'annual'
                      ? <> · stops there (no overage on annual)</>
                      : diagnosisRate != null
                        ? <> · ${Number(diagnosisRate).toFixed(3)}/diagnosis after</>
                        : null}
                  </InlineProof>
                )}
                <InlineProof className="border-0 bg-transparent px-0 py-0">
                  {p.included_reports_per_month == null
                    ? 'Bug reports are not billed'
                    : <>{p.included_reports_per_month.toLocaleString()} reports/mo included</>}
                  {billingInterval === 'monthly' && p.included_reports_per_month != null && p.overage_unit_amount_decimal != null && (
                    <> · ${Number(p.overage_unit_amount_decimal).toFixed(4)}/report after</>
                  )}
                </InlineProof>
                <div className="flex flex-wrap gap-1">
                  <SignalChip tone="neutral">{p.retention_days}-day retention</SignalChip>
                  {p.feature_flags.sso ? <SignalChip tone="brand">SSO</SignalChip> : null}
                  {p.feature_flags.byok ? <SignalChip tone="brand">BYOK</SignalChip> : null}
                  {p.feature_flags.intelligence_reports ? (
                    <SignalChip tone="brand">Intelligence</SignalChip>
                  ) : null}
                </div>
              </ContainedBlock>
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
      <InlineProof className="mt-2 border-0 bg-transparent px-0 py-0">
        Need SSO, an air-gapped install, a custom DPA, or &gt; 500k reports/mo?{' '}
        <a href={ENTERPRISE_MAILTO} className="text-accent-foreground hover:text-accent">
          Contact us
        </a>{' '}
        about Enterprise.
      </InlineProof>
    </ContainedBlock>
  )
}

interface InvoicesSectionProps {
  projectId: string
  hasCustomer: boolean
  /** Org is on a complimentary plan — Stripe is bypassed, so no invoices ever issue. */
  isComplimentary?: boolean
}

function InvoicesSection({ projectId, hasCustomer, isComplimentary }: InvoicesSectionProps) {
  const invoicesQuery = usePageData<{ invoices: Invoice[]; note?: string; billing_mode?: string }>(
    hasCustomer && !isComplimentary
      ? `/v1/admin/billing/invoices?project_id=${encodeURIComponent(projectId)}`
      : null,
  )

  // No invoices section on a complimentary account: the banner says nothing
  // is billed (it said so four ways, review 2026-11-18).
  if (isComplimentary) return null

  if (!hasCustomer) {
    return (
      <EmptySectionMessage
        text="Invoices appear here after the first Stripe Checkout completes."
        hint="Upgrade from the overview tab to start a subscription."
      />
    )
  }

  if (invoicesQuery.loading) {
    return (
      <div className="border-t border-edge-subtle pt-2">
        <EmptySectionMessage text="Loading invoices…" />
      </div>
    )
  }

  if (invoicesQuery.error) {
    return (
      <div className="border-t border-edge-subtle pt-2 flex items-center justify-between gap-2">
        <p className="text-2xs text-danger">
          Could not load invoices: {invoicesQuery.error}
        </p>
        <button
          type="button"
          onClick={invoicesQuery.reload}
          className="rounded-sm bg-danger-muted/50 text-danger-foreground border border-danger/25 px-2 py-0.5 text-2xs hover:bg-danger-muted/40 motion-safe:transition-opacity"
        >
          Retry
        </button>
      </div>
    )
  }

  const invoices = invoicesQuery.data?.invoices ?? []
  if (invoices.length === 0) {
    return (
      <div className="border-t border-edge-subtle pt-2">
        <EmptySectionMessage
          text="No invoices yet."
          hint="Stripe issues the first one at the end of the billing period."
        />
      </div>
    )
  }

  return (
    <section className="border-t border-edge-subtle pt-2">
      <SignalChip tone="neutral" className="mb-1.5">
        Recent invoices
      </SignalChip>
      <ResponsiveTable ariaLabel="Recent invoices">
      <table className="w-full text-2xs">
        <thead className="text-fg-faint">
          <tr>
            <th scope="col" className="text-left font-medium pb-1">Number</th>
            <th scope="col" className="text-left font-medium pb-1">Period</th>
            <th scope="col" className="text-right font-medium pb-1">Amount</th>
            <th scope="col" className="text-left font-medium pb-1 pl-2">Status</th>
            <th scope="col" className="text-right font-medium pb-1">Links</th>
          </tr>
        </thead>
        <tbody>
          {invoices.map((inv) => (
            <tr key={inv.id} className="border-t border-edge-subtle">
              <td className="py-1 font-mono text-fg-secondary">{inv.number ?? inv.id.slice(0, 12)}</td>
              <td className="py-1 text-fg-muted">
                {consoleDate(inv.period_start * 1000)} → {consoleDate(inv.period_end * 1000)}
              </td>
              <td className="py-1 text-right font-mono text-fg">
                {formatMoney(inv.amount_paid > 0 ? inv.amount_paid : inv.amount_due, inv.currency)}
              </td>
              <td className="py-1 pl-2">
                <Badge tone={chipToneKeyOf(STATUS_TONE[inv.status])}>
                  {inv.status}
                </Badge>
              </td>
              <td className="py-1 text-right space-x-2">
                {inv.hosted_invoice_url && (
                  <a
                    href={inv.hosted_invoice_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent-foreground hover:text-accent"
                  >
                    View
                  </a>
                )}
                {inv.invoice_pdf && (
                  <a
                    href={inv.invoice_pdf}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent-foreground hover:text-accent"
                  >
                    PDF
                  </a>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </ResponsiveTable>
    </section>
  )
}
