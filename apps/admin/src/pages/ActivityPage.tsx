/**
 * FILE: apps/admin/src/pages/ActivityPage.tsx
 * PURPOSE: Per-project activity dashboard — sessions, page views, DAU trend
 *          (date and user-count axes, one value per day), user split
 *          (identified vs. anonymous), top routes.
 *
 * Data: GET /v1/admin/activity?window=30 → project_activity_summary RPC.
 * Auth: jwtAuth (active project from x-project-id header via apiFetch).
 * Nav: navRegistry 'nav:activity', sectionId 'check'.
 */

import { Link } from 'react-router-dom'
import { usePageData } from '../lib/usePageData'
import { usePageCopy } from '../lib/copy'
import { useSetupStatus } from '../lib/useSetupStatus'
import { journeySdkState } from '../lib/journeys'
import { useCountVisitsOff } from '../lib/countVisits'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { CountVisitsOffNotice } from '../components/CountVisitsOffNotice'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { Btn, Card, FreshnessPill, PanelGroup, Section, StatCard, StatGrid } from '../components/ui'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { PageLoadError } from '../components/PageLoadError'
import { LineSparkline } from '../components/charts'
import { ChartAccessibleSummary, sparklineSummaryRows } from '../components/charts/ChartAccessibleSummary'
import { IconHealth } from '../components/icons'
import { identitySplit, type UserSplitPayload } from '../lib/activityIdentitySplit'
import { PEOPLE_HINTS, signedInPeople } from '../lib/numberNames'

// ─── Types ────────────────────────────────────────────────────────────────────

interface DauPoint {
  day: string
  dau: number
}

interface TopRoute {
  route: string
  views: number
}

interface ActivityData {
  window_days: number
  sessions: number
  completed_sessions: number
  unique_devices: number
  identified_users: number
  avg_page_views: number
  avg_session_minutes: number
  dau_series: DauPoint[]
  top_routes: TopRoute[]
  reports: {
    total: number
    open: number
    critical: number
    high: number
  }
  user_split: UserSplitPayload
}

// ─── Page ────────────────────────────────────────────────────────────────────

export function ActivityPage() {
  const copy = usePageCopy('/activity')
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null
  const { visitsOff } = useCountVisitsOff(activeProjectId)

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
  } = usePageData<ActivityData>('/v1/admin/activity?window=30')

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-activity">
      <div className={TOP_LINE_CLASS.page}>
        <PageHeaderBar
          strip="hub"
          title={copy?.title ?? 'User activity'}
          description={
            copy?.description ??
            'End-user sessions and engagement for this project over the last 30 days.'
          }
          projectScope={projectName ?? undefined}
          icon={<IconHealth />}
          helpTitle={copy?.help?.title ?? 'About User activity'}
          helpWhatIsIt={
            copy?.help?.whatIsIt ??
            'Per-project activity from SDK telemetry — sessions, page views, identified vs. anonymous users, and top routes over the last 30 days.'
          }
          helpUseCases={
            copy?.help?.useCases ?? [
              'See whether users are completing sessions or bouncing early',
              'Compare identified vs. anonymous traffic before tuning rewards',
              'Spot which routes drive the most page views',
            ]
          }
          helpHowToUse={
            copy?.help?.howToUse ??
            'Sessions appear once the Mushi Mushi SDK is installed and users visit instrumented pages. Use Connect if the empty state persists.'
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
            // No sessions: four "0" tiles said one fact four times; the empty
            // state below says it once (round-2 sweep 2026-11-18).
            show: Boolean(data && data.sessions > 0),
            children: data && data.sessions > 0 ? (
              <StatGrid>
                {/* The window in the label: Overview shows 7-day sessions beside this
                    page's 30-day ones, and "Sessions 139" vs "Sessions (7d) 75" read as
                    a contradiction (2026-10-28). */}
                <StatCard
                  label={`Sessions (${data.window_days}d)`}
                  value={fmt(data.sessions)}
                  detail={`${fmt(data.completed_sessions)} completed`}
                />
                <StatCard
                  label={`Unique devices (${data.window_days}d)`}
                  value={fmt(data.unique_devices)}
                  detail={signedInPeople(fmt(data.identified_users))}
                  hint={PEOPLE_HINTS.activity}
                />
                <StatCard
                  label="Avg page views"
                  value={String(data.avg_page_views ?? 0)}
                  detail="per session"
                />
                <StatCard
                  label="Avg session"
                  value={data.avg_session_minutes ? `${data.avg_session_minutes}m` : '—'}
                  detail="minutes"
                />
              </StatGrid>
            ) : null,
          },
        ]}
      />

      {loading && !data && (
        <div className="flex items-center justify-center py-16 text-fg-secondary text-sm">Loading activity…</div>
      )}
      {error && (
        <PageLoadError
          error={error}
          code={errorCode}
          resource="activity"
          endpoint={errorEndpoint}
          requestId={requestId}
          onRetry={reload}
        />
      )}
      {data && visitsOff && activeProjectId && <CountVisitsOffNotice projectId={activeProjectId} hasOlder={data.sessions > 0} />}
      {data && <ActivityDashboard data={data} visitsOff={visitsOff} sdkInstalled={journeySdkState(setup.activeProject?.steps).installed} />}
    </div>
  )
}

// ─── Dashboard ───────────────────────────────────────────────────────────────

function ActivityDashboard({ data, sdkInstalled, visitsOff }: { data: ActivityData; sdkInstalled: boolean; visitsOff: boolean }) {
  const dauSeries = data.dau_series ?? []
  const dauValues = dauSeries.map((p) => p.dau)
  const dauDays = dauSeries.map((p) => p.day)
  // The series counts distinct devices a day (reporter keys), not people: Overview and the stats above say
  // devices too (review r8 #13 follow-up).
  const dauCaption = `Devices a day, last ${data.window_days} days`

  const split = identitySplit(data.user_split)
  const identifiedPct = split.identifiedPct ?? 0

  const noSessions = data.sessions === 0

  return (
    <PanelGroup>
      {noSessions && !visitsOff && (
        <Card className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm" data-testid="activity-empty">
          {/* An SDK that already sends reports only lacks session tracking;
              "Check your SDK setup" beside Home's "Sending" read as broken
              (round-3 sweep 2026-11-19). Same wording as the Journey optimizer. */}
          <p className="min-w-0">
            <span className="font-medium text-fg">No sessions recorded yet.</span>{' '}
            <span className="text-fg-muted">
              {sdkInstalled
                ? 'Your SDK is installed: turn on session tracking (trackSessions: true) to record visits.'
                : 'They appear once people visit pages with the Mushi Mushi SDK.'}
            </span>
          </p>
          <Link to="/connect" className="shrink-0 whitespace-nowrap text-xs text-link hover:underline">
            {sdkInstalled ? 'Turn on session tracking →' : 'Check your SDK setup →'}
          </Link>
        </Card>
      )}

      {/* Devices a day */}
      {dauValues.length > 0 && !(noSessions && visitsOff) && (
        <Section title={`Devices a day — last ${data.window_days}d`}>
          <LineSparkline
            values={dauValues}
            timestamps={dauDays}
            height={64}
            showAxes
            showRangeSummary
            valueFormat="count"
            yAxisCaption="Devices"
            ariaLabel={dauCaption}
          />
          <ChartAccessibleSummary
            caption={dauCaption}
            columns={[
              { key: 'period', label: 'Date' },
              { key: 'value', label: 'Devices' },
            ]}
            rows={sparklineSummaryRows(dauDays, dauValues)}
          />
          <div className="mt-2 flex gap-4 text-xs text-fg-muted">
            <span>Peak: {Math.max(...dauValues)}</span>
            <span>Avg: {Math.round(dauValues.reduce((a, b) => a + b, 0) / dauValues.length)}</span>
          </div>
        </Section>
      )}

      {/* User split + Reports at-a-glance */}
      <div className={`grid gap-4 ${noSessions ? '' : 'sm:grid-cols-2'}`}>
        {/* With no visits the split is not drawn: a full grey bar read as a
            measured 0% (round-2 sweep 2026-11-18). */}
        {!noSessions && (
        <Section title={split.unit === 'people' ? 'Who uses the app' : 'Sessions by sign-in'}>
          <div className="flex items-center gap-3">
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-edge">
              <div
                className="h-full rounded-full bg-brand motion-safe:transition-[width]"
                style={{ width: `${identifiedPct}%` }}
              />
            </div>
            <span className="shrink-0 text-xs text-fg-muted">
              {split.identifiedPct == null ? 'No visits yet' : `${identifiedPct}% signed in`}
            </span>
          </div>
          <div className="mt-2 flex gap-4 text-xs text-fg-muted">
            <span className="flex items-center gap-1">
              <span className="inline-block h-2 w-2 rounded-full bg-brand" />
              {split.identifiedLabel}: {fmt(split.identified)}
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-2 w-2 rounded-full bg-edge" />
              {split.anonymousLabel}: {fmt(split.anonymous)}
            </span>
          </div>
        </Section>
        )}

        {/* Open reports of any age, each pill opening the list it counts (QA 175, QA 289). */}
        <Section title="Open reports">
          <div className="flex gap-4">
            <CountPill label="Open" value={data.reports.open} to="/reports?status=open" />
            <CountPill label="Critical" value={data.reports.critical} tone="danger" to="/reports?status=open&severity=critical" />
            <CountPill label="High" value={data.reports.high} tone="warn" to="/reports?status=open&severity=high" />
          </div>
          <Link to="/reports" className="mt-3 block text-xs text-accent-foreground hover:text-accent underline underline-offset-2">
            View all reports →
          </Link>
        </Section>
      </div>

      {/* Top routes */}
      {data.top_routes.length > 0 && (
        <Section title="Top pages by views">
          <ol className="space-y-1.5">
            {data.top_routes.map((r, i) => {
              const maxViews = data.top_routes[0].views
              const pct = Math.round((r.views / maxViews) * 100)
              return (
                <li key={r.route} className="flex items-center gap-3 text-xs">
                  <span className="w-4 shrink-0 text-right text-fg-secondary">{i + 1}</span>
                  <span className="w-40 shrink-0 truncate text-fg-muted" title={r.route}>
                    {r.route}
                  </span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-edge">
                    <div className="h-full rounded-full bg-brand/60" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="w-10 shrink-0 text-right tabular-nums text-fg-muted">{fmt(r.views)}</span>
                </li>
              )
            })}
          </ol>
        </Section>
      )}
    </PanelGroup>
  )
}

// ─── Small components ─────────────────────────────────────────────────────────

function CountPill({
  label,
  value,
  tone,
  to,
}: {
  label: string
  value: number
  tone?: 'danger' | 'warn'
  to: string
}) {
  // A zero is neutral: "Critical 0" in red read as a failure (round-2 sweep 2026-11-18).
  const toneClass = value > 0 && tone === 'danger' ? 'text-danger-foreground' : value > 0 && tone === 'warn' ? 'text-warn-foreground' : value > 0 ? 'text-fg' : 'text-fg-muted'
  return (
    <Link
      to={to}
      className="flex flex-col items-center rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
    >
      <span className={`text-2xl font-semibold tabular-nums leading-none ${toneClass}`}>{value}</span>
      <span className="mt-0.5 text-xs text-fg-secondary">{label}</span>
    </Link>
  )
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}
