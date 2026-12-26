/**
 * FILE: apps/admin/src/components/billing/UpgradePrompt.tsx
 * PURPOSE: User-facing translation of a server-side entitlement gate.
 *
 *          Two surfaces in one file because they share the same vocabulary:
 *
 *          1. <UpgradePrompt> — inline panel rendered IN PLACE of a paid
 *             feature's empty form (SsoPage, IntelligencePage, BYOK panel,
 *             Plugins panel) when `useEntitlements().has(flag)` is false.
 *             Pre-empts the 402 round-trip by rendering an editorial
 *             explainer + plan-aware "Upgrade to <plan>" CTA that
 *             deep-links to /billing. The line under the button names
 *             the caller's plan and, when `includedOn` is set, the plan
 *             that includes the feature.
 *
 *          2. <UpgradePromptHost> — root-mounted listener for the
 *             `mushi:entitlement-blocked` event that apiFetch dispatches
 *             on a 402. Catches the case where the FE accidentally
 *             reached a gated mutation (e.g. from a stale cached UI
 *             that hasn't refreshed entitlements yet). Dispatches a
 *             warn toast via `ToastProvider` so the user is never
 *             dropped on a silent error.
 *
 *          Visual language is Mushi-Admin (amber/violet/sumi), not the
 *          editorial cloud surface — this is the operator console.
 */
import { useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { BILLING_CTA_LINK_CLASS_MD } from '../../lib/tokens'
import { useToast } from '../../lib/toast'
import { trackSelf } from '../../lib/track'
import type { FeatureFlag, UpgradeTarget } from '../../lib/useEntitlements'
import { ENTERPRISE_CONTACT, isSalesLedPlan, SALES_EMAIL } from '../../lib/salesContact'
import { needsPlanLine } from '../../lib/upgradeTarget'

/** Funnel: `upgrade_clicked { plan }` — `plan` is the target plan id, or
 *  `view_plans` when no specific target was resolved. */
export function trackUpgradeClicked(
  upgradeTo: UpgradeTarget | null | undefined,
  flag: FeatureFlag | string,
  surface: string,
): void {
  trackSelf('upgrade_clicked', { plan: upgradeTo?.id ?? 'view_plans', flag, surface })
}

/** CTA text for an upgrade target. A sales-led plan (Enterprise) has no
 *  price to quote: it is arranged with our team. */
export function upgradeCtaCopy(upgradeTo: UpgradeTarget | null | undefined): string {
  if (!upgradeTo) return 'View plans'
  if (isSalesLedPlan(upgradeTo)) return `${upgradeTo.display_name} — contact us`
  return `Upgrade to ${upgradeTo.display_name} — $${upgradeTo.monthly_price_usd}/mo`
}

const FEATURE_COPY: Record<FeatureFlag, { title: string; tagline: string; bullets: string[]; includedOn?: string }> = {
  sso: {
    title: 'Single Sign-On',
    tagline: 'Wire your identity provider into Mushi Mushi.',
    // pricing_plans.enterprise is the only plan with feature_flags.sso (20260806070334).
    includedOn: 'Enterprise',
    bullets: [
      'SAML 2.0 + OIDC providers (Okta, Azure AD, Google Workspace).',
      'JIT user provisioning with role mapping from group claims.',
      'Domain capture so new sign-ups land on your tenant automatically.',
    ],
  },
  byok: {
    title: 'Use your own AI key',
    tagline: 'Diagnoses and fixes run on your own AI account, billed to you by your AI provider.',
    bullets: [
      'Anthropic, OpenAI, Google, and Firecrawl keys — encrypted at rest.',
      'No re-billing margin from us; you pay your vendor directly.',
      'Per-project key scope so a finance project can use a different vendor.',
    ],
  },
  plugins: {
    title: 'Plugin marketplace',
    tagline: 'Install community + first-party integrations like Slack, Linear, Jira, and PagerDuty.',
    bullets: [
      'Forward classified reports as Slack messages, Linear issues, etc.',
      'OAuth-scoped install — revocable per project, never global.',
      'Plugin SDK for building your own internal handlers.',
    ],
  },
  intelligence_reports: {
    title: 'Weekly report across your apps',
    tagline: 'What broke, what regressed and which areas keep breaking, across your whole history.',
    bullets: [
      'Patterns across your apps, such as what regressed since a given date.',
      'Saved schedules + email summaries.',
      'Exportable as PDF for the weekly readout.',
    ],
  },
  audit_log: {
    // ADR 0090: on every plan, with no plan gate. Each bullet is what the code does
    // (audit_trail migration 20261202220000, api/routes/audit-trail.ts).
    title: 'Audit log',
    tagline: 'A record of every admin action and MCP call, on every plan.',
    bullets: [
      'Append-only and hash-chained, so a change to a row shows.',
      'Download the full log as NDJSON.',
      'Owners and admins read it; a member sees their own actions.',
    ],
  },
  soc2: {
    // Same words as the public pricing page (apps/docs/lib/public-copy.ts): evidence
    // collection, not a certification. Bullets match soc2-evidence/index.ts.
    title: 'SOC 2 evidence collection',
    tagline: 'Evidence collected toward a SOC 2 audit. Not a certification.',
    // Same catalog row as SSO: only Enterprise sets feature_flags.soc2.
    includedOn: 'Enterprise',
    bullets: [
      'Nightly snapshots of five controls: access, disposal, monitoring, data requests and your integrations.',
      'Each snapshot is kept, so you can show an auditor its history.',
      'Mushi Mushi is not SOC 2 certified; this helps you prepare your own audit.',
    ],
  },
  self_hosted: {
    title: 'Managed in your cloud account',
    tagline: 'We run and support Mushi Mushi inside your own cloud account.',
    bullets: ['We install, update and watch it for you.', 'Self-hosting it yourself stays free on any plan.', 'Annual contract.'],
  },
  teams: {
    title: 'Teams and shared projects',
    tagline: 'Invite teammates into the same organization and collaborate on every project.',
    bullets: [
      'Shared project access with owner, admin, member, and viewer roles.',
      'Email invitations with an auditable accept flow.',
      'Available on Studio and Enterprise.',
    ],
  },
  inventory_v2: {
    // Plain words for what the code does (review 2026-12-18: the title was "Bidirectional inventory (truth layer)").
    title: 'What people can do',
    tagline: 'Write down what people should be able to do in your app, and check every release against it.',
    bullets: [
      'Each story is mapped to the pages, buttons and API calls it needs.',
      'Release checks catch buttons that do nothing, test data left in, and broken API calls.',
      'Bug reports are matched to the story they break.',
    ],
  },
  rewards_program: {
    title: 'Rewards program',
    tagline:
      'Incentivize users to report bugs, explore your app, and give feedback — award points, tier badges, and host-side credits.',
    bullets: [
      'Configurable point rules per action (bug report, page visit, drill completion, etc.).',
      'Tier ladder — Free → Explorer → Contributor → Champion — with HMAC-signed host webhooks.',
      'Anti-fraud velocity caps and per-user lifetime limits built in.',
    ],
  },
  rewards_monetary: {
    title: 'Monetary rewards (Stripe Connect)',
    tagline:
      'Pay top contributors directly via Stripe Connect Express — configurable per-tier USD amounts.',
    bullets: [
      'Stripe Connect Express onboarding — contributors receive funds to their bank account.',
      'You set the payout amount for each tier. The monthly run that pays it is not switched on in the hosted service.',
      'Payout liability dashboard and dispute resolution flow.',
    ],
  },
  marketplace_publish: {
    title: 'Marketplace publishing',
    tagline: 'Publish your Mushi Mushi plugin or integration to the public marketplace.',
    bullets: [
      'One-click publish flow with semver versioning.',
      'Automated security scan before listing goes live.',
      'Usage analytics and ratings dashboard.',
    ],
  },
}

interface InlineProps {
  flag: FeatureFlag
  /** Caller's current plan id — shown in the "you're on Free" subline. */
  currentPlan?: string
  /** Resolved cheapest plan that includes the flag, from /v1/admin/entitlements. */
  upgradeTo?: UpgradeTarget | null
}

export function UpgradePrompt({ flag, currentPlan, upgradeTo }: InlineProps) {
  const copy = FEATURE_COPY[flag]
  if (!copy) return null

  return (
    <div className="rounded-xl border border-brand/30 bg-brand/5 p-6 shadow-sm">
      <div className="flex flex-col gap-1">
        <p className="text-xs text-brand font-semibold" data-testid="upgrade-prompt-needs">
          {/* The plan that unlocks it, from the plan catalog, when the caller passed it. */}
          {upgradeTo ? needsPlanLine(upgradeTo) : 'Locked on your current plan'}
        </p>
        <h2 className="text-xl font-semibold text-fg">{copy.title}</h2>
        <p className="text-sm text-fg-muted">{copy.tagline}</p>
      </div>

      <ul className="mt-4 grid gap-2 text-sm text-fg">
        {copy.bullets.map((b) => (
          <li key={b} className="flex items-start gap-2">
            <span aria-hidden className="mt-1 inline-block h-1.5 w-1.5 rounded-full bg-brand" />
            <span>{b}</span>
          </li>
        ))}
      </ul>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Link
          to="/billing"
          className={BILLING_CTA_LINK_CLASS_MD}
          onClick={() => trackUpgradeClicked(upgradeTo, flag, 'upgrade_prompt')}
        >
          {upgradeCtaCopy(upgradeTo)}
        </Link>
        {(currentPlan || copy.includedOn) && (
          <span className="text-xs text-fg-muted">
            {currentPlan ? (
              <>
                You're on <span className="font-medium text-fg">{currentPlan}</span>.
              </>
            ) : null}
            {copy.includedOn ? `${currentPlan ? ' ' : ''}${copy.includedOn} includes ${copy.title}.` : null}
          </span>
        )}
      </div>
      {upgradeTo && !isSalesLedPlan(upgradeTo) && (
        // The Stripe prices are tax-exclusive with automatic tax (paid-screen rule, 2026-12-17).
        <p className="mt-2 text-sm text-fg-secondary" data-testid="upgrade-prompt-tax">
          Prices in USD, plus tax where it applies.
        </p>
      )}
    </div>
  )
}

interface BlockedDetail {
  flag: FeatureFlag
  currentPlan?: string
  upgradeTo?: UpgradeTarget | null
  method?: string
  path?: string
}

/** Suppress repeat upgrade toasts from background polls (e.g. nav counts). */
const UPGRADE_TOAST_COOLDOWN_MS = 60_000
const lastUpgradeToastAt = new Map<string, number>()

/**
 * Root-mounted listener. On `mushi:entitlement-blocked` (402 from apiFetch)
 * pushes a warn toast with a "View plans" action — same stack as every
 * other mutation feedback, no duplicate fixed panel in the corner.
 */
export function UpgradePromptHost() {
  const toast = useToast()
  const navigate = useNavigate()

  useEffect(() => {
    function handler(ev: Event) {
      const detail = (ev as CustomEvent<BlockedDetail>).detail
      if (!detail?.flag) return
      const now = Date.now()
      const last = lastUpgradeToastAt.get(detail.flag) ?? 0
      if (now - last < UPGRADE_TOAST_COOLDOWN_MS) return
      lastUpgradeToastAt.set(detail.flag, now)
      const copy = FEATURE_COPY[detail.flag]
      const salesLed = !!detail.upgradeTo && isSalesLedPlan(detail.upgradeTo)
      toast.push({
        tone: 'warn',
        title: `${copy?.title ?? detail.flag} requires a plan upgrade`,
        description: detail.upgradeTo
          ? salesLed
            ? `${detail.upgradeTo.display_name} unlocks this. ${SALES_EMAIL ? `It is arranged with our team: email ${SALES_EMAIL}.` : 'Ask the person who runs this server.'}`
            : `${detail.upgradeTo.display_name} ($${detail.upgradeTo.monthly_price_usd}/mo, plus tax where it applies) unlocks this.`
          : 'Pick a plan that includes this feature.',
        duration: 12_000,
        action: {
          label: salesLed ? 'Contact us' : 'View plans',
          onClick: () => {
            trackUpgradeClicked(detail.upgradeTo, detail.flag, 'entitlement_blocked_toast')
            if (salesLed) window.location.href = ENTERPRISE_CONTACT
            else navigate('/billing')
          },
        },
      })
    }
    window.addEventListener('mushi:entitlement-blocked', handler)
    return () => window.removeEventListener('mushi:entitlement-blocked', handler)
  }, [toast, navigate])

  return null
}
