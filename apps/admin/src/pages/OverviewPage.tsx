/**
 * FILE: apps/admin/src/pages/OverviewPage.tsx
 * PURPOSE: Org-scoped portfolio dashboard — all connected projects at a glance.
 *          Shows per-project 7-day sessions, users, open tickets, and a DAU
 *          sparkline, with deep-links into each project's Activity + Reports.
 *
 * Data: GET /v1/admin/portfolio → org_portfolio_summary RPC.
 * Auth: jwtAuth + X-Mushi-Org-Id header (set by apiFetch via activeOrg).
 * Nav: navRegistry 'nav:overview', sectionId 'start'.
 *
 * Must keep working: portfolio fetch, project switch via footer links,
 * loading / error / empty states, health tones
 * (critical / not-connected / silent / warn / quiet / ok).
 *
 * Health tone reads `last_seen_at` (added to the RPC by migration
 * 20260816130000). Until that migration is applied the field is absent and the
 * page falls back to the report-count tones — see `healthToneFor`.
 */

import { NoAppState } from '../components/NoAppState'
import { Link } from 'react-router-dom'
import { useMemo } from 'react'
import { usePageData } from '../lib/usePageData'
import { usePageCopy } from '../lib/copy'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { setActiveProjectIdSnapshot } from '../lib/activeProject'
import { Badge, Btn, Card, FreshnessPill, PanelGroup, StatCard, StatGrid } from '../components/ui'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { PageLoadError } from '../components/PageLoadError'
import { PanelErrorBoundary } from '../components/PanelErrorBoundary'
import { BarSparkline } from '../components/charts'
import { relTime } from '../components/dashboard/types'
import { HEARTBEAT_HINT } from '../lib/heartbeat'
import { HEALTH_BADGE_TONE, HEALTH_RANK, healthBadgeLabel, healthToneFor, sessionDayBars, sessionsLine, splitBySessions, type HealthTone, type SessionDayPoint } from '../lib/overviewView'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { FirstDiagnosisInline } from '../components/onboarding/FirstDiagnosisScreen'
import { useActiveOrgId } from '../components/OrgSwitcher'
import { RecipeStateChip } from '../components/recipe/RecipeStateChip'
import type { ElementState } from '../lib/recipeTypes'
import type { PortfolioResponse } from '../lib/portfolioTypes'
import { useEntitlements } from '../lib/useEntitlements'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { CountVisitsLink } from '../components/CountVisitsOffNotice'

// ─── Types ────────────────────────────────────────────────────────────────────


interface ProjectCard {
  project_id: string
  name: string
  label: string
  slug: string | null
  sessions_7d: number
  users_7d: number
  open_reports: number
  critical_reports: number
  last_report_at: string | null
  /** Freshest SDK heartbeat across the project's live API keys.
   *
   *  Tri-state on purpose. `undefined` = the deployed `org_portfolio_summary`
   *  RPC predates the column (migration 20260816130000 not applied yet), so we
   *  know nothing and must not claim the project is disconnected. `null` = the
   *  RPC ran and reports no key has ever authenticated. */
  last_seen_at?: string | null
  dau_spark: SessionDayPoint[]
  /** "Count visits" is off for this app. Absent on an older server. */
  visits_off?: boolean
}

const HEALTH_BADGE_HINT: Record<HealthTone, string | undefined> = {
  critical: undefined,
  'not-connected': HEARTBEAT_HINT.never,
  silent: HEARTBEAT_HINT.dead,
  warn: 'Open bugs: the ones the Bugs page lists under Open, waiting for a decision or a fix.',
  quiet: 'No user sessions in the last 7 days.',
  ok: undefined,
}

// ─── Page ────────────────────────────────────────────────────────────────────

export function OverviewPage() {
  const copy = usePageCopy('/overview')

  const {
    data,
    loading,
    error,
    errorCode,
    requestId,
    errorEndpoint,
    isValidating,
    lastFetchedAt,
    reload,
  } = usePageData<ProjectCard[]>('/v1/admin/portfolio')

  // Only read when the portfolio is empty: decides between "send your
  // first test report here" (project exists) and "create a project".
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const { canEditProject } = useEntitlements()
  const emptyStateProject = data && data.length === 0 && !setup.loading ? setup.activeProject : null

  const portfolioTotals = data && data.length > 0 ? summarizePortfolio(data) : null

  // Recipe chip per card (Plan 019 §3): the worst recipe state, read from the
  // portfolio rollup. Loaded only once there are cards; a failure just hides
  // the chips — the activity cards never depend on it.
  const orgId = useActiveOrgId()
  const recipe = usePageData<PortfolioResponse>(orgId && data && data.length > 0 ? `/v1/admin/orgs/${orgId}/portfolio` : null)
  const worstByProject = useMemo(
    () => new Map((recipe.data?.cards ?? []).map((c) => [c.projectId, c.worst] as const)),
    [recipe.data],
  )

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-overview">
      <div className={TOP_LINE_CLASS.page}>
        <PageHeaderBar
          strip="hub"
          title={copy?.title ?? 'Overview'}
          description={
            copy?.description ??
            'All connected projects — 7-day activity and open tickets at a glance.'
          }
          helpTitle={copy?.help?.title ?? 'About Overview'}
          helpWhatIsIt={
            copy?.help?.whatIsIt ??
            'Org-scoped portfolio view of every connected project — 7-day sessions, users, open tickets, and DAU sparklines with deep-links into each project.'
          }
          helpUseCases={
            copy?.help?.useCases ?? [
              'Compare activity and open tickets across all projects in one view',
              'Spot projects with critical reports before switching context',
              'Jump into Activity or Reports for a project with one click',
            ]
          }
          helpHowToUse={
            copy?.help?.howToUse ??
            'Each card shows 7-day sessions and users plus a DAU sparkline. Footer links switch the active project and open Activity, Reports, or Dashboard.'
          }
        >
          <FreshnessPill at={lastFetchedAt} isValidating={isValidating} />
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={reload} loading={isValidating}>
            Refresh
          </Btn>
        </PageHeaderBar>
      </div>

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            show: Boolean(portfolioTotals),
            children: portfolioTotals ? (
              <StatGrid>
                <StatCard label="Apps" value={fmt(portfolioTotals.projectCount)} />
                <StatCard label="Sessions (7d)" value={portfolioTotals.nobodyCounted ? '—' : fmt(portfolioTotals.totalSessions)} detail={portfolioTotals.offNote} />
                {/* Distinct device keys, as User activity's "Unique devices": not people (review r8 #13). */}
                <StatCard label="Devices (7d)" value={portfolioTotals.nobodyCounted ? '—' : fmt(portfolioTotals.totalUsers)} detail={portfolioTotals.offNote} />
                <StatCard label="Open bugs" value={fmt(portfolioTotals.totalOpen)} />
                {portfolioTotals.totalCritical > 0 && (
                  <StatCard
                    label="Open critical"
                    value={fmt(portfolioTotals.totalCritical)}
                    accent="text-danger"
                  />
                )}
              </StatGrid>
            ) : null,
          },
        ]}
      />

      {loading && !data && (
        <div className="flex items-center justify-center py-16 text-fg-secondary text-sm">Loading your apps…</div>
      )}
      {error && (
        <PageLoadError
          error={error}
          code={errorCode}
          resource="your apps"
          endpoint={errorEndpoint}
          requestId={requestId}
          onRetry={reload}
        />
      )}
      {data && data.length === 0 && (
        // A project with no traffic yet gets the one-click first diagnosis
        // right here; a brand-new org with no project gets the wizard link.
        emptyStateProject && !canEditProject ? (
          <ReadOnlyLine />
        ) : emptyStateProject ? (
          <FirstDiagnosisInline
            surface="overview"
            projectId={emptyStateProject.project_id}
            projectName={emptyStateProject.project_name}
            onDiagnosed={() => {
              setup.reload()
              reload()
            }}
          />
        ) : (
          <NoAppState fallback="none" purpose="see how it is doing" />
        )
      )}
      {data && data.length > 0 && (
        <PanelErrorBoundary label="Portfolio">
          <PortfolioGrid cards={data} recipeWorst={worstByProject} />
        </PanelErrorBoundary>
      )}
    </div>
  )
}

// ─── Portfolio grid ───────────────────────────────────────────────────────────

function PortfolioGrid({ cards, recipeWorst }: { cards: ProjectCard[]; recipeWorst: ReadonlyMap<string, ElementState> }) {

  const sorted = useMemo(
    () =>
      [...cards].sort((a, b) => {
        const rank = HEALTH_RANK[healthToneFor(a)] - HEALTH_RANK[healthToneFor(b)]
        if (rank !== 0) return rank
        return (b.open_reports ?? 0) - (a.open_reports ?? 0)
      }),
    [cards],
  )

  const { active, idle, off } = splitBySessions(sorted)

  return (
    <PanelGroup data-testid="overview-apps">
      {active.length > 0 && (
        <Card>
          <h2 className="pb-1 text-sm font-semibold text-fg">Used this week ({active.length})</h2>
          <AppRows cards={active} recipeWorst={recipeWorst} />
        </Card>
      )}
      {idle.length > 0 && (
        <Card data-testid="overview-no-sessions">
          <h2 className="pb-1 text-sm font-semibold text-fg">No sessions this week ({idle.length})</h2>
          <AppRows cards={idle} recipeWorst={recipeWorst} />
        </Card>
      )}
      {off.length > 0 && (
        <Card data-testid="overview-visits-off">
          <h2 className="pb-1 text-sm font-semibold text-fg">Count visits is switched off ({off.length})</h2>
          <AppRows cards={off} recipeWorst={recipeWorst} switchedOff />
        </Card>
      )}
    </PanelGroup>
  )
}

function AppRows({ cards, recipeWorst, switchedOff = false }: { cards: ProjectCard[]; recipeWorst: ReadonlyMap<string, ElementState>; switchedOff?: boolean }) {
  return (
    <ul className="@container divide-y divide-rule-subtle">
      {cards.map((card) => (
        <AppRow key={card.project_id} card={card} recipeWorst={recipeWorst.get(card.project_id) ?? null} switchedOff={switchedOff} />
      ))}
    </ul>
  )
}

/**
 * One app, one line: its name opens its Home, its week opens User activity, its badge opens its bugs.
 * The columns keep their places, so the eye runs down one of them.
 */
function AppRow({ card, recipeWorst, switchedOff }: { card: ProjectCard; recipeWorst: ElementState | null; switchedOff: boolean }) {
  const bars = sessionDayBars(card.dau_spark ?? [])
  const line = sessionsLine(card.sessions_7d, card.users_7d)
  const healthTone = healthToneFor(card)
  const badge = healthBadgeLabel(card, healthTone, recipeWorst)
  const pick = () => setActiveProjectIdSnapshot(card.project_id)
  const unit = bars.unit === 'sessions' ? 'Sessions' : 'Devices'
  return (
    <li className="flex flex-wrap items-center gap-x-5 gap-y-1 py-2 text-sm text-fg-secondary">
      <h3 className="w-full min-w-0 truncate font-semibold text-fg @2xl:w-52" title={card.slug ?? undefined}>
        <Link to="/dashboard" onClick={pick} className="hover:underline focus-visible:underline focus-visible:outline-none">
          {card.label}
        </Link>
      </h3>
      {!switchedOff && card.sessions_7d > 0 && (
        <>
          {bars.values.length > 0 && (
            <div className="w-36 shrink-0">
              <BarSparkline
                values={bars.values}
                height={24}
                ariaLabel={`${unit} a day, last ${bars.values.length} days; the last bar is today so far`}
                barTitles={(card.dau_spark ?? []).map((p, i, all) => `${p.day}: ${bars.values[i]} ${bars.unit}${i === all.length - 1 ? ' (today so far)' : ''}`)}
              />
            </div>
          )}
          <Link to="/portfolio?view=users" onClick={pick} className="inline-flex min-h-6 w-64 shrink-0 items-center gap-3 whitespace-nowrap hover:underline" title="Open User activity for this app">
            <span className="font-medium text-fg">{line.sessions}</span>
            <span>{line.devices}</span>
          </Link>
        </>
      )}
      {badge && (
        <Link to={card.open_reports > 0 ? '/reports?status=open' : '/reports'} onClick={pick} aria-label={`${badge}: open this app's bugs`}>
          <Badge tone={HEALTH_BADGE_TONE[healthTone]} title={HEALTH_BADGE_HINT[healthTone]}>
            {badge}
          </Badge>
        </Link>
      )}
      {switchedOff && <CountVisitsLink projectId={card.project_id} onNavigate={pick} />}
      <span className="flex items-center gap-x-4 @2xl:ml-auto">
        {recipeWorst && (
          <Link to="/recipe" onClick={pick} className="inline-flex min-h-6 items-center gap-1 text-xs hover:text-fg" aria-label="Open what this app is built from">
            <span>What it is built from</span>
            <RecipeStateChip state={recipeWorst} />
          </Link>
        )}
        {card.last_report_at && (
          <span className="text-xs whitespace-nowrap" title={`Last bug report ${card.last_report_at}`}>
            last bug {relTime(card.last_report_at)}
          </span>
        )}
      </span>
    </li>
  )
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function summarizePortfolio(cards: ProjectCard[]) {
  // Visits from before the switch are not this week's: an app that is off adds nothing.
  const counted = cards.filter((c) => !c.visits_off)
  const off = cards.length - counted.length
  return {
    projectCount: cards.length,
    totalSessions: counted.reduce((s, c) => s + c.sessions_7d, 0),
    totalUsers: counted.reduce((s, c) => s + c.users_7d, 0),
    nobodyCounted: counted.length === 0,
    offNote: off === 0 ? undefined : counted.length === 0 ? 'switched off' : `switched off in ${off} ${off === 1 ? 'app' : 'apps'}`,
    totalOpen: cards.reduce((s, c) => s + c.open_reports, 0),
    totalCritical: cards.reduce((s, c) => s + c.critical_reports, 0),
  }
}

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}
