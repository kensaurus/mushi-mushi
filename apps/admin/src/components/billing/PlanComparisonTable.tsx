/**
 * FILE: apps/admin/src/components/billing/PlanComparisonTable.tsx
 * PURPOSE: Always-visible, feature-grouped matrix of every active plan —
 *          renders Free / Builder / Studio / Enterprise side-by-side so a user
 *          can see at a glance what each tier actually unlocks. Highlights
 *          the caller's current plan with a ring + "Your plan" badge. No
 *          "Most popular" cue: nothing sources it (paid-screen rule, 2026-12-17).
 *
 *          Since 2026-10-28 (docs/plan-pricing.md) a plan sells apps watched,
 *          with diagnoses as the one meter under it; reports are not billed,
 *          so the table no longer lists a report quota or a per-report price.
 *
 *          Research note: NN/g + 2026 SaaS pricing guides both flag
 *          "benefits hidden behind an upgrade button" as the #1 anti-pattern
 *          on tiered pricing pages. This table is the direct fix — the
 *          comparison lives on `/billing` by default, not behind a click.
 */

import { useState, type ReactNode } from 'react'
import { Badge, Btn, Card, InfoHint, SegmentedControl } from '../ui'
import { useMediaQuery } from '../../lib/useMediaQuery'
import { ENTERPRISE_CONTACT, isSalesLedPlan } from '../../lib/salesContact'
import { ADD_FIRST_APP_TO } from '../../lib/noAppCopy'
import { Sign } from '../signal/Sign'

const isFreePlan = (id: string) => id === 'hobby' || id === 'free_cloud'

interface PlanCatalogEntry {
  id: string
  display_name: string
  position: number
  monthly_price_usd: number
  /** USD a year; null or absent = yearly is not offered for this plan right now. */
  annual_price_usd?: number | null
  /** Apps a team may watch on this plan; null = no limit. */
  max_projects?: number | null
  included_diagnoses_per_month?: number | null
  overage_unit_amount_decimal_diagnoses?: number | null
  retention_days: number
  seat_limit: number | null
  is_self_serve: boolean
  active: boolean
  feature_flags: Record<string, unknown>
}

interface FeatureRow {
  key: string
  label: string
  hint?: string
  /**
   * A money or limit fact the hint holds, kept on screen as a few words (text walls round 3: the
   * explanation moved to the (i) tooltip; what is billed and what each plan includes never hides).
   */
  note?: string
  /** Render the value for a given plan. `true/false` → ✓/—, anything else rendered as-is. */
  render: (plan: PlanCatalogEntry) => string | boolean
}

interface FeatureGroup {
  title: string
  rows: FeatureRow[]
}

const GROUPS: FeatureGroup[] = [
  {
    title: 'Usage',
    rows: [
      {
        key: 'apps',
        label: 'Apps',
        hint: 'Apps this team can watch. Each app gets its own widget; the plan and its diagnoses are shared by the whole team.',
        render: p => (p.max_projects == null ? 'No limit' : String(p.max_projects)),
      },
      {
        key: 'diagnoses',
        label: 'Diagnoses / month',
        hint: 'Plain-English diagnoses of your bug reports, counted across every app in the team. Reports are still captured past the limit.',
        note: 'reports still captured past the limit',
        render: p =>
          p.included_diagnoses_per_month == null ? 'Unlimited' : p.included_diagnoses_per_month.toLocaleString(),
      },
      {
        key: 'diagnosis_overage',
        label: 'Then, per diagnosis',
        hint: 'What each diagnosis past the monthly amount costs, up to the spend cap you set.',
        note: 'up to the spend cap you set',
        render: p =>
          p.overage_unit_amount_decimal_diagnoses != null
            ? `$${Number(p.overage_unit_amount_decimal_diagnoses).toFixed(2)} each`
            : p.included_diagnoses_per_month == null
              ? '—'
              : 'Stops at the limit',
      },
      {
        key: 'retention',
        label: 'History kept',
        hint: 'How long we keep raw report data (screenshots, console logs).',
        render: p => `${p.retention_days} days`,
      },
      {
        key: 'seats',
        label: 'Admin seats',
        hint: 'Team members that can use the console. Teams start at Studio.',
        note: 'teams start at Studio',
        render: p => Boolean(p.feature_flags?.teams) ? (p.seat_limit == null ? 'Unlimited' : String(p.seat_limit)) : 'Solo',
      },
    ],
  },
  {
    title: 'Platform',
    rows: [
      {
        key: 'byok',
        label: 'Use your own AI and Cursor keys',
        hint: 'Fix PRs and their reviews run on your own Anthropic / Cursor key; we bill nothing for those calls.',
        note: 'we bill nothing for those calls',
        render: p => Boolean(p.feature_flags?.byok),
      },
      {
        key: 'plugins',
        label: 'Plugin marketplace',
        hint: 'Linear / PagerDuty / Zapier bridges with HMAC-signed webhooks.',
        render: p => Boolean(p.feature_flags?.plugins),
      },
      {
        key: 'intelligence',
        label: 'Weekly report across your apps',
        hint: 'Auto-generated themes, regressions, and fragile areas — in your inbox.',
        render: p => Boolean(p.feature_flags?.intelligence_reports),
      },
      {
        key: 'self_hosted',
        // Self-hosting is free on every plan (README, ADR 0063); what Enterprise
        // sells is Mushi Mushi running it for you in your cloud.
        label: 'Managed in your cloud account',
        hint: 'We run and support Mushi Mushi inside your own cloud account. Self-hosting it yourself is free on any plan.',
        note: 'self-hosting is free on any plan',
        render: p => Boolean(p.feature_flags?.self_hosted),
      },
    ],
  },
  {
    title: 'Security & support',
    rows: [
      {
        key: 'sso',
        label: 'SAML single sign-on',
        hint: 'Your team signs in with your company’s own accounts. We set it up with you when you ask.',
        note: 'on request',
        render: p => Boolean(p.feature_flags?.sso),
      },
      {
        key: 'audit_log',
        label: 'Audit log',
        hint: 'Every plan: admin actions and MCP calls, sealed so changes show, exportable.',
        note: 'every plan',
        // ADR 0090: the audit log is on every plan and the API serves it with no plan gate
        // (sso-audit.ts). The plan rows' `audit_log` flag is stale and unused, so it is not read here.
        render: () => true,
      },
      {
        key: 'soc2',
        // Same words as the public pricing page (apps/docs/lib/public-copy.ts): evidence
        // collection toward SOC 2, not a certification.
        label: 'SOC 2 evidence collection',
        hint: 'Nightly snapshots of security controls, collected toward a SOC 2 audit. Not a certification.',
        note: 'not a certification',
        render: p => Boolean(p.feature_flags?.soc2),
      },
      {
        key: 'sla',
        label: 'Support reply target',
        hint: 'Response time target for paid support tickets.',
        render: p => {
          const hours = p.feature_flags?.sla_hours as number | null | undefined
          return hours ? `${hours}h response` : '—'
        },
      },
    ],
  },
]

/** The plan whose button is filled for a first plan or an upgrade (Builder). Not labelled popular. */
const POPULAR_PLAN_ID = 'indie'

/**
 * The one filled plan button (ADR 0130): the recommended plan, when choosing it is a first plan or an
 * upgrade. A team on it, on a higher plan or on one the catalog does not list gets none: a filled
 * button would push a downgrade.
 */
export function isPlanToFill(
  planId: string,
  currentPlanId: string | null | undefined,
  plans: ReadonlyArray<{ id: string; position: number }>,
): boolean {
  if (planId !== POPULAR_PLAN_ID) return false
  if (!currentPlanId || currentPlanId === 'hobby' || currentPlanId === 'free_cloud') return true
  const at = (id: string) => plans.find((p) => p.id === id)?.position
  const current = at(currentPlanId)
  const recommended = at(POPULAR_PLAN_ID)
  return current != null && recommended != null && current < recommended
}

/** @internal Exported for tests only. Header price: Enterprise is sales-led but still shows where it starts. */
export function planPriceLabel(
  p: Pick<PlanCatalogEntry, 'id' | 'monthly_price_usd' | 'is_self_serve' | 'annual_price_usd'>,
  interval: BillingInterval = 'monthly',
): string {
  if (isSalesLedPlan(p)) return p.monthly_price_usd > 0 ? `From $${p.monthly_price_usd}/mo` : 'Contact us'
  if (interval === 'annual' && p.annual_price_usd != null) return `$${p.annual_price_usd.toLocaleString()} a year`
  return p.monthly_price_usd > 0 ? `$${p.monthly_price_usd}/mo` : 'Free'
}

/**
 * Per-plan "would-it-fit" annotation rendered under each column header. Lets
 * the user gut-check downgrade / upgrade decisions against their actual
 * monthly volume without bouncing back to the project card. We deliberately
 * keep the math here (not in a parent reducer) because the whole point is
 * "compute one number relative to *this column's* limit" — extracting it
 * would just push the conditionals up a level.
 */
interface CurrentUsage {
  /** Diagnoses used this billing period by the active app. */
  diagnoses: number
  /** Apps the active app's team watches today. */
  apps: number
  /**
   * Optional human-friendly context line for the bullet under each column
   * (e.g. "this period · glot.it"). Renders verbatim under the column header
   * tally to remind the user *which* project's usage they're looking at.
   */
  contextLabel?: string
}

type BillingInterval = 'monthly' | 'annual'

interface Props {
  plans: PlanCatalogEntry[]
  currentPlanId: string
  busy?: boolean
  onSelectPlan?: (planId: string, interval: BillingInterval) => void
  /** How the team is billed now; the Monthly / Yearly switch starts there. */
  currentInterval?: BillingInterval
  /** Opens Stripe's page where a paid plan is cancelled; shown in the Free column of a paying team. */
  onCancelPlan?: () => void
  /** Said over the plans to somebody who may look but not buy. */
  lockedHint?: string
  /** The team has no app yet, and a plan is bought for a team's app: says so where the buttons would be. */
  needsApp?: boolean
  /** When provided, each plan column shows a "your usage" annotation under the
   *  price so the comparison doubles as a downgrade / upgrade fit check. */
  currentUsage?: CurrentUsage
  /** Shown at the foot of the same panel (the seller note), so the plans stay one panel. */
  footer?: ReactNode
}

interface FitVerdict {
  pct: number | null
  /** Visual tone for the annotation. `over` => danger, `near` => warn, `fits` => ok, `unbounded` => muted. */
  tone: 'over' | 'near' | 'fits' | 'unbounded'
  /** One-word verdict glyph + label, ready to drop into JSX. */
  glyph: string
  label: string
}

function evaluateFit(used: number, limit: number | null | undefined): FitVerdict {
  if (limit == null) {
    return { pct: null, tone: 'unbounded', glyph: '∞', label: 'No cap' }
  }
  const pct = Math.round((used / limit) * 100)
  if (used > limit) return { pct, tone: 'over', glyph: '●', label: 'Over' }
  if (pct >= 80) return { pct, tone: 'near', glyph: '▲', label: 'Tight' }
  return { pct, tone: 'fits', glyph: '✓', label: 'Fits' }
}

const FIT_RANK: Record<FitVerdict['tone'], number> = { over: 3, near: 2, fits: 1, unbounded: 0 }

/**
 * @internal Exported for tests only. Whether this team's apps and this
 * period's diagnoses fit a plan; the verdict is the worse of the two.
 */
export function planFit(
  usage: { diagnoses: number; apps: number },
  plan: { max_projects?: number | null; included_diagnoses_per_month?: number | null },
): { apps: FitVerdict; diagnoses: FitVerdict; verdict: FitVerdict } {
  // Apps are whole: having exactly as many as the plan allows fits; only more does not.
  const appsLimit = plan.max_projects
  const apps: FitVerdict =
    appsLimit == null
      ? evaluateFit(usage.apps, null)
      : usage.apps > appsLimit
        ? { pct: Math.round((usage.apps / appsLimit) * 100), tone: 'over', glyph: '●', label: 'Over' }
        : { pct: Math.round((usage.apps / appsLimit) * 100), tone: 'fits', glyph: '✓', label: 'Fits' }
  const diagnoses = evaluateFit(usage.diagnoses, plan.included_diagnoses_per_month)
  const verdict = FIT_RANK[apps.tone] >= FIT_RANK[diagnoses.tone] ? apps : diagnoses
  return { apps, diagnoses, verdict }
}

const FIT_TONE: Record<FitVerdict['tone'], string> = {
  over: 'text-danger',
  near: 'text-warn',
  fits: 'text-ok',
  unbounded: 'text-fg-muted',
}

export function PlanComparisonTable({
  plans,
  currentPlanId,
  busy = false,
  onSelectPlan,
  currentInterval = 'monthly',
  onCancelPlan,
  lockedHint,
  needsApp = false,
  currentUsage,
  footer,
}: Props) {
  const [interval, setPlanInterval] = useState<BillingInterval>(currentInterval)
  const wide = useMediaQuery('(min-width: 1024px)', true)
  const sorted = [...plans]
    .filter(p => p.active)
    .sort((a, b) => a.position - b.position)
  if (sorted.length === 0) return null
  const yearlyOffered = sorted.some((p) => p.annual_price_usd != null)
  const headProps = { currentPlanId, plans, busy, onSelectPlan, onCancelPlan, interval, currentUsage }

  return (
    // The panel is the shared Card (ADR 0147: one level of panel), not a hand-drawn box.
    <Card>
    <section aria-labelledby="plans-heading">
      <header className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
        <div>
          <h3 id="plans-heading" className="section-title">
            Plans at a glance
          </h3>
          <div className="mt-1">
            {/* Paid-screen rule (docs/DESIGN-SYSTEM.md): the billing terms are body text beside the
                plans, not muted fine print. */}
            <p className="flex flex-wrap gap-x-1 text-sm text-fg-secondary" data-testid="plan-billing-terms">
              <span>Billed monthly, or yearly at 10 months' price</span>
              <span aria-hidden>·</span>
              <span>renews until you cancel</span>
              <span aria-hidden>·</span>
              <span>cancel any time in Billing</span>
              <span aria-hidden>·</span>
              <span>prices in USD, plus tax where it applies</span>
            </p>
            {currentUsage && (
              <p className="mt-1 text-xs text-fg-secondary">
                Each column shows whether your{' '}
                <span className="text-fg">{currentUsage.apps.toLocaleString()}</span>{' '}
                app{currentUsage.apps === 1 ? '' : 's'} and{' '}
                <span className="text-fg">{currentUsage.diagnoses.toLocaleString()}</span>{' '}
                diagnos{currentUsage.diagnoses === 1 ? 'is' : 'es'} this period would fit
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {currentPlanId ? <span className="text-xs text-fg-secondary">Your plan is highlighted</span> : null}
        {onSelectPlan && yearlyOffered ? (
          <SegmentedControl
            value={interval}
            onChange={setPlanInterval}
            size="sm"
            ariaLabel="Billing interval"
            options={[
              { id: 'monthly', label: 'Monthly' },
              { id: 'annual', label: 'Yearly' },
            ]}
          />
        ) : null}
        </div>
      </header>
      {lockedHint ? <p className="mb-3 text-xs text-fg-secondary">{lockedHint}</p> : null}
      {needsApp ? (
        <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-fg-secondary" data-testid="plans-need-app">
          A plan starts from an app, and this team has none yet.
          <Btn kind="open" size="sm" variant="ghost" to={ADD_FIRST_APP_TO}>
            Add your first app
          </Btn>
        </p>
      ) : null}

      {/* Each plan needs 8rem, so below 1024 px, where the sidebar takes its share, the plans stack: a plan's
          button never hides behind a sideways scroll (review 2026-12-18; the
          sideways scroll ran 222 px past the page at 390, consistency pass 2026-12-06). The padding
          keeps the current plan's ring inside the scroll area, which clipped its top. */}
      {!wide ? <PlanStack {...headProps} plans={sorted} /> : (
      <div className="overflow-x-auto overscroll-x-contain p-1" data-testid="plan-comparison-scroll">
      <div
        role="table"
        aria-label="Plan comparison"
        className="grid gap-y-1"
        style={{ gridTemplateColumns: `minmax(10rem, 1.4fr) repeat(${sorted.length}, minmax(8rem, 1fr))` }}
      >
        {/* Rows are `contents`: they give a screen reader the table's rows and leave the grid alone. */}
        <div role="row" className="contents">
        <div role="columnheader" className="text-2xs text-fg-secondary self-end pb-1 font-semibold">
          Feature
        </div>
        {sorted.map(p => {
          const isCurrent = p.id === currentPlanId
          return (
            <div
              key={`hdr-${p.id}`}
              role="columnheader"
              // Only the caller's plan is ringed, as the "Your plan is highlighted" line says.
              className={`rounded-md bg-surface p-2 text-center ${isCurrent ? 'relative ring-2 ring-brand/40' : ''}`}
            >
              <PlanHead p={p} {...headProps} />
            </div>
          )
        })}
        </div>

        {/* Feature rows, grouped */}
        {GROUPS.map((group, gi) => (
          <FeatureGroupRows key={group.title} group={group} plans={sorted} currentPlanId={currentPlanId} isLast={gi === GROUPS.length - 1} />
        ))}
      </div>
      </div>
      )}
      {footer ? <div className="mt-3">{footer}</div> : null}
    </section>
    </Card>
  )
}

interface PlanHeadProps {
  currentPlanId: string
  plans: PlanCatalogEntry[]
  busy: boolean
  interval: BillingInterval
  onSelectPlan?: (planId: string, interval: BillingInterval) => void
  onCancelPlan?: () => void
  currentUsage?: CurrentUsage
  /** Phone: one plan under another, left-aligned, the name as a heading. */
  stacked?: boolean
}

/** A plan's name, price, fit and button: the table's column head, or a stacked plan's top. */
function PlanHead({ p, currentPlanId, plans, busy, interval, onSelectPlan, onCancelPlan, currentUsage, stacked = false }: PlanHeadProps & { p: PlanCatalogEntry }) {
  const isCurrent = p.id === currentPlanId
  const onFree = isFreePlan(currentPlanId)
  // Going to Free is cancelling, which happens at Stripe: a "Switch to Free" button could only fail.
  const isWayToFree = isFreePlan(p.id) && !isCurrent && !onFree
  // A plan with no readable yearly price is bought monthly, whatever the switch says.
  const boughtInterval: BillingInterval = interval === 'annual' && p.annual_price_usd == null ? 'monthly' : interval
  const Name = stacked ? 'h4' : 'div'
  return (
    <>
      <Name className={`flex flex-wrap items-center gap-1 ${stacked ? '' : 'justify-center'}`}>
        <span className="text-sm font-semibold text-fg">{p.display_name}</span>
        {isCurrent && (
          <Badge tone="ok" className="text-3xs">
            Your plan
          </Badge>
        )}
      </Name>
      <div className="text-sm text-fg-secondary mt-1">
        {planPriceLabel(p, boughtInterval)}
      </div>
      {currentUsage && (() => {
        const fit = planFit(currentUsage, p)
        const appsLimit = p.max_projects == null ? '∞' : p.max_projects.toLocaleString()
        const diagLimit = p.included_diagnoses_per_month == null ? '∞' : p.included_diagnoses_per_month.toLocaleString()
        const summary = `${currentUsage.apps.toLocaleString()} of ${appsLimit} apps, ${currentUsage.diagnoses.toLocaleString()} of ${diagLimit} diagnoses`
        return (
          <div
            className={`mt-1.5 flex gap-0.5 ${stacked ? 'flex-wrap gap-x-2' : 'flex-col items-center'}`}
            aria-label={`Your usage on ${p.display_name}: ${summary}. ${fit.verdict.label}.`}
            title={`On ${p.display_name}: ${summary}.`}
          >
            {/* Each line in its own tone: with too many apps, a diagnosis count that fits is not red. */}
            <span className={`text-xs tabular-nums ${FIT_TONE[fit.apps.tone]}`}>
              {currentUsage.apps.toLocaleString()} / {appsLimit} apps
            </span>
            <span className={`text-xs tabular-nums ${FIT_TONE[fit.diagnoses.tone]}`}>
              {currentUsage.diagnoses.toLocaleString()} / {diagLimit}
            </span>
            <span className={`text-xs font-semibold ${FIT_TONE[fit.verdict.tone]}`}>
              <Sign char={fit.verdict.glyph} className="mr-0.5" />
              {fit.verdict.label}
            </span>
          </div>
        )
      })()}
      {isWayToFree && onCancelPlan ? (
        <>
          <Btn external kind="open" size="sm" variant="ghost" className={stacked ? 'mt-2' : 'mt-2 w-full'} onClick={onCancelPlan}>
            Cancel plan
          </Btn>
          <p className="mt-1 text-xs text-fg-secondary">Your plan runs to the end of the paid period.</p>
        </>
      ) : null}
      {onSelectPlan && !isCurrent && !isWayToFree && !isSalesLedPlan(p) && (
        <Btn kind="send" variant={isPlanToFill(p.id, currentPlanId, plans) ? 'primary' : 'ghost'} glyph="pay"
          size="sm"
          className={stacked ? 'mt-2' : 'mt-2 w-full'}
          onClick={() => onSelectPlan(p.id, boughtInterval)}
          disabled={busy}
          loading={busy}
        >
          {onFree ? `Start ${p.display_name}` : `Switch to ${p.display_name}`}
        </Btn>
      )}
      {isSalesLedPlan(p) && !isCurrent && (
        <a
          href={ENTERPRISE_CONTACT}
          className="mt-2 block text-xs text-accent-foreground hover:text-accent"
        >
          Contact us →
        </a>
      )}
    </>
  )
}

/**
 * Below 768 px each plan is a section under the last, with every row as a line, so the paid prices
 * are on screen without sideways scrolling (review 2026-12-18). Rules between plans, no boxes
 * (ADR 0147: one level of panel).
 */
function PlanStack({ plans, ...headProps }: PlanHeadProps) {
  return (
    <ul className="divide-y divide-edge-subtle" aria-label="Plan comparison">
      {plans.map((p) => {
        const isCurrent = p.id === headProps.currentPlanId
        return (
          <li key={p.id} data-testid="plan-stack-item" className={`py-3 ${isCurrent ? 'border-l-2 border-brand pl-2' : ''}`}>
            <PlanHead p={p} {...headProps} plans={plans} stacked />
            <dl className="mt-2 space-y-1 text-xs">
              {GROUPS.flatMap((g) => g.rows).map((row) => {
                const value = row.render(p)
                return (
                  <div key={row.key} className="flex items-baseline justify-between gap-3">
                    <dt className="text-fg-secondary">{row.label}</dt>
                    <dd className="text-right text-fg">
                      {typeof value === 'boolean' ? (value ? 'Yes' : '—') : value}
                    </dd>
                  </div>
                )
              })}
            </dl>
          </li>
        )
      })}
    </ul>
  )
}

function FeatureGroupRows({
  group,
  plans,
  currentPlanId,
  isLast,
}: {
  group: FeatureGroup
  plans: PlanCatalogEntry[]
  currentPlanId: string
  isLast: boolean
}) {
  return (
    <>
      <div role="row" className="contents">
        <div
          role="rowheader"
          aria-colspan={plans.length + 1}
          className="col-span-full mt-3 text-3xs text-fg-secondary border-b border-edge-subtle pb-1 font-semibold"
        >
          {group.title}
        </div>
      </div>
      {group.rows.map((row, ri) => (
        <RowCells key={row.key} row={row} plans={plans} currentPlanId={currentPlanId} isLastRow={isLast && ri === group.rows.length - 1} />
      ))}
    </>
  )
}

function RowCells({
  row,
  plans,
  currentPlanId,
  isLastRow,
}: {
  row: FeatureRow
  plans: PlanCatalogEntry[]
  currentPlanId: string
  isLastRow: boolean
}) {
  return (
    <div role="row" className="contents">
      <div
        role="rowheader"
        className={`py-1.5 text-xs text-fg-muted ${isLastRow ? '' : 'border-b border-edge-subtle/60'}`}
      >
        {/* text walls round 3: the row's explanation is its (i) tooltip; a money or limit note stays visible. */}
        <span className="inline-flex items-center gap-1">
          <span className="font-medium text-fg-secondary">{row.label}</span>
          {row.hint && <InfoHint content={row.hint} />}
        </span>
        {row.note && <span className="block text-3xs text-fg-faint mt-0.5">{row.note}</span>}
      </div>
      {plans.map(p => {
        const value = row.render(p)
        const isCurrent = p.id === currentPlanId
        return (
          <div
            key={`${row.key}-${p.id}`}
            role="cell"
            className={`py-1.5 text-center text-xs ${isLastRow ? '' : 'border-b border-edge-subtle/60'} ${isCurrent ? 'bg-surface/50' : ''}`}
            aria-label={`${p.display_name} ${row.label}: ${typeof value === 'boolean' ? (value ? 'included' : 'not included') : value}`}
          >
            {typeof value === 'boolean'
              ? value
                ? <Sign char="✓" className="text-ok" />
                : <span className="text-fg-faint" aria-hidden="true">—</span>
              : <span className="text-fg">{value}</span>}
          </div>
        )
      })}
    </div>
  )
}
