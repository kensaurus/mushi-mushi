/**
 * FILE: apps/admin/src/pages/AnalyticsPage.tsx
 * PURPOSE: Users & Funnels — product analytics from `Mushi.track()` for the
 *          active project: event volume, funnels, next-step paths, people,
 *          and weekly retention.
 *
 * Data (all `{ ok, data }`, project resolved from the x-project-id header
 * like GET /v1/admin/activity):
 *   GET /v1/admin/events/summary?window=30
 *   GET /v1/admin/events/funnel?steps=a,b,c&window=7d&breakdown=prop&from=&to=
 *   GET /v1/admin/events/paths?from_event=&limit=
 *   GET /v1/admin/events/people?limit=&before=
 *   GET /v1/admin/events/retention?weeks=8&return_event=
 * Auth: jwtAuth. Nav: navRegistry 'nav:analytics', sectionId 'check'.
 *
 * Route is `/analytics` (not `/users`): `/users` is the operator-only signup
 * directory (UsersPage.tsx, superAdmin, docs/admin/users.mdx) and already
 * owns `nav:users`.
 *
 * Only the active tab's endpoint is fetched; the summary is always loaded
 * because it feeds the header stats, the funnel builder's event chips, and
 * the "no events yet" empty state.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { usePageData } from '../lib/usePageData'
import { usePageCopy } from '../lib/copy'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useCountVisitsOff } from '../lib/countVisits'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { CountVisitsOffNotice } from '../components/CountVisitsOffNotice'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import {
  Badge,
  Btn,
  Card,
  CodeValue,
  DataTableCell,
  DataTableHead,
  FreshnessPill,
  RelativeTime,
  Section,
  SegmentedControl,
  SelectField,
  StatCard,
  StatGrid,
} from '../components/ui'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { PageLoadError } from '../components/PageLoadError'
import { BarSparkline, LineSparkline } from '../components/charts'
import { FunnelBars, type FunnelBarStep } from '../components/charts/FunnelBars'
import { FunnelBuilder } from '../components/FunnelBuilder'
import { IconGauge } from '../components/icons'
import {
  SIGNUP_ACTIVATED_PRESET,
  buildFunnelQuery,
  canRunFunnel,
  deleteSavedFunnel,
  emptyFunnel,
  loadSavedFunnels,
  newFunnelId,
  saveFunnel,
  type FunnelDefinition,
} from '../lib/funnelBuilder'
import { distinctEventsLabel, eventCatalogue, eventLabel, mergePeoplePage, peopleListTitle, peopleWindowDetail, retentionTitle } from '../lib/analyticsLists'
import { PEOPLE_HINTS } from '../lib/numberNames'

// ─── Types (server contract) ─────────────────────────────────────────────────

interface EventsSummary {
  window_days: number
  events_total: number
  persons: number
  identified: number
  anonymous: number
  events_per_day: Array<{ day: string; count: number }>
  top_events: Array<{ name: string; count: number; persons: number }>
  /** Every distinct event name in the window (migration 20261004163000). */
  distinct_events?: number | null
  /** Every event name, most used first, up to 500. */
  event_names?: string[] | null
}

interface FunnelResult {
  steps: FunnelBarStep[]
  breakdown: Array<{ value: string; steps: FunnelBarStep[] }>
}

interface PathsResult {
  from_event: string
  total: number
  next: Array<{ name: string; count: number; pct: number }>
}

interface Person {
  end_user_id: string | null
  external_user_id: string | null
  display_name: string | null
  first_seen_at: string
  last_seen_at: string
  event_count: number
  last_event: string | null
  traits: Record<string, unknown> | null
}

interface PeopleResult {
  people: Person[]
  next_before: string | null
}

interface RetentionResult {
  cohorts: Array<{ week_start: string; size: number; weeks: number[] }>
}

type TabId = 'overview' | 'funnels' | 'paths' | 'people' | 'retention'

const TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'funnels', label: 'Funnels' },
  { id: 'paths', label: 'Paths' },
  { id: 'people', label: 'People' },
  { id: 'retention', label: 'Retention' },
]

function isTab(value: string | null): value is TabId {
  return TABS.some((t) => t.id === value)
}

const SUMMARY_WINDOW = 30
const PEOPLE_PAGE = 50
const RETENTION_WEEKS = 8
const DOCS_URL = 'https://kensaur.us/mushi-mushi/docs/sdks/analytics'
const TRACK_SNIPPET = "Mushi.track('checkout_started', { plan: 'pro' })"

// ─── Page ────────────────────────────────────────────────────────────────────

export function AnalyticsPage() {
  const copy = usePageCopy('/analytics')
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null
  const { visitsOff, eventsOff } = useCountVisitsOff(activeProjectId)
  const projectKey = setup.activeProject?.project_id ?? activeProjectId ?? 'default'
  const [searchParams, setSearchParams] = useSearchParams()
  const tabParam = searchParams.get('tab')
  const tab: TabId = isTab(tabParam) ? tabParam : 'overview'

  const setTab = useCallback(
    (id: TabId) => {
      const next = new URLSearchParams(searchParams)
      if (id === 'overview') next.delete('tab')
      else next.set('tab', id)
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )

  const summary = usePageData<EventsSummary>(`/v1/admin/events/summary?window=${SUMMARY_WINDOW}`)
  const topEventNames = useMemo(() => eventCatalogue(summary.data), [summary.data])
  const noEvents = Boolean(summary.data) && (summary.data?.events_total ?? 0) === 0

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-analytics">
      <PageHeaderBar
        title={copy?.title ?? 'Users & funnels'}
        description={
          copy?.description ??
          'Product events from Mushi.track() — who does what, in which order, and who comes back.'
        }
        projectScope={projectName ?? undefined}
        icon={<IconGauge />}
        helpTitle={copy?.help?.title ?? 'About Users & funnels'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'Every Mushi.track() call from your app lands here as an event tied to a person (identified or anonymous). Build funnels from those events, see where people go next, browse people, and read weekly retention.'
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'Measure signup → activation for your own product',
            'Find the step where people drop before they file a bug',
            'Check whether a release changed week-over-week retention',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          'Start on Funnels: pick events in order, choose a window, run. Save the ones you check weekly. Paths answers "what happens after X"; Retention groups people by first-seen week.'
        }
      >
        <FreshnessPill at={summary.lastFetchedAt} isValidating={summary.isValidating} />
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={summary.reload} loading={summary.isValidating}>
          Refresh
        </Btn>
      </PageHeaderBar>

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            // No events: four "0" tiles restated the empty state (round-2 sweep 2026-11-18).
            show: Boolean(summary.data) && !noEvents,
            children: summary.data && !noEvents ? (
              <StatGrid>
                <StatCard
                  label="Events"
                  value={fmt(summary.data.events_total)}
                  detail={`last ${summary.data.window_days}d`}
                />
                <StatCard
                  label="People"
                  value={fmt(summary.data.persons)}
                  detail={peopleWindowDetail(fmt(summary.data.identified), summary.data.window_days)}
                  hint={PEOPLE_HINTS.funnels}
                />
                <StatCard
                  label="Anonymous"
                  value={fmt(summary.data.anonymous)}
                  detail={anonymousPct(summary.data)}
                />
                <StatCard
                  label="Distinct events"
                  value={distinctEventsLabel(summary.data)}
                  detail="event names seen"
                />
              </StatGrid>
            ) : null,
          },
        ]}
      />

      {summary.loading && !summary.data && (
        <div className="flex items-center justify-center py-16 text-fg-faint text-sm">Loading events…</div>
      )}
      {summary.error && (
        <PageLoadError
          error={summary.error}
          code={summary.errorCode}
          resource="events"
          endpoint={summary.errorEndpoint}
          requestId={summary.requestId}
          onRetry={summary.reload}
        />
      )}

      {summary.data && eventsOff && activeProjectId && (
        <CountVisitsOffNotice projectId={activeProjectId} hasOlder={!noEvents} eventsOnly={!visitsOff} />
      )}
      {summary.data && noEvents && !eventsOff && <NoEventsYet />}

      {summary.data && !noEvents && (
        <>
          <SegmentedControl appearance="tabs" value={tab} onChange={setTab} options={TABS} ariaLabel="Users & funnels sections" size="sm" wrap />
          {tab === 'overview' && <OverviewTab data={summary.data} />}
          {tab === 'funnels' && <FunnelsTab projectKey={projectKey} availableEvents={topEventNames} />}
          {tab === 'paths' && <PathsTab availableEvents={topEventNames} />}
          {tab === 'people' && <PeopleTab />}
          {tab === 'retention' && <RetentionTab availableEvents={topEventNames} />}
        </>
      )}
    </div>
  )
}

// ─── Empty state ─────────────────────────────────────────────────────────────

/**
 * One sans card with two short lines and the snippet (round-2 sweep
 * 2026-11-18): the shared EmptyState drew a serif title in a dashed box with a
 * three-line paragraph, and the docs arrow wrapped onto a line of its own.
 */
function NoEventsYet() {
  return (
    <Card className="space-y-2 px-4 py-3" data-testid="analytics-empty">
      <p className="text-sm font-semibold text-fg">No events yet</p>
      <p className="text-xs text-fg-muted">
        Call <code>track()</code> once from your app to fill in volume, funnels, paths, people and retention.
      </p>
      <CodeValue value={TRACK_SNIPPET} copyable />
      <p className="text-xs text-fg-faint">
        Do Not Track and Global Privacy Control browsers send nothing.{' '}
        <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="whitespace-nowrap text-link underline underline-offset-2">
          Analytics SDK docs →
        </a>
      </p>
    </Card>
  )
}

// ─── Overview ────────────────────────────────────────────────────────────────

function OverviewTab({ data }: { data: EventsSummary }) {
  const series = data.events_per_day ?? []
  const values = series.map((p) => p.count)
  const timestamps = series.map((p) => p.day)
  const maxCount = data.top_events[0]?.count ?? 0
  return (
    <div className="space-y-4">
      {values.length > 0 && (
        <Section title={`Events per day — last ${data.window_days}d`}>
          <LineSparkline values={values} timestamps={timestamps} height={64} showAxes showPeakLabel ariaLabel="Events per day" />
        </Section>
      )}
      <Section title="Top events">
        {data.top_events.length === 0 ? (
          <p className="text-xs text-fg-faint">No named events in this window.</p>
        ) : (
          <ol className="space-y-1.5">
            {data.top_events.map((e, i) => (
              <li key={e.name} className="flex items-center gap-3 text-xs">
                <span className="w-4 shrink-0 text-right text-fg-faint">{i + 1}</span>
                <span className="w-44 min-w-0 truncate text-fg-secondary" title={e.name}>
                  {eventLabel(e.name)}
                </span>
                <div className="h-1.5 min-w-4 flex-1 overflow-hidden rounded-full bg-edge">
                  <div className="h-full rounded-full bg-brand/60" style={{ width: `${maxCount > 0 ? (e.count / maxCount) * 100 : 0}%` }} />
                </div>
                <span className="w-14 shrink-0 text-right tabular-nums text-fg-muted">{fmt(e.count)}</span>
                <span className="w-16 shrink-0 text-right tabular-nums text-fg-faint">{fmt(e.persons)} ppl</span>
              </li>
            ))}
          </ol>
        )}
      </Section>
    </div>
  )
}

// ─── Funnels ─────────────────────────────────────────────────────────────────

function FunnelsTab({ projectKey, availableEvents }: { projectKey: string; availableEvents: string[] }) {
  const [def, setDef] = useState<FunnelDefinition>(() => ({ ...emptyFunnel(), id: newFunnelId() }))
  const [saved, setSaved] = useState<FunnelDefinition[]>(() => loadSavedFunnels(projectKey))
  const [query, setQuery] = useState<string | null>(null)

  useEffect(() => {
    setSaved(loadSavedFunnels(projectKey))
  }, [projectKey])

  const result = usePageData<FunnelResult>(query ? `/v1/admin/events/funnel?${query}` : null)

  function run() {
    if (!canRunFunnel(def.steps)) return
    const next = buildFunnelQuery(def)
    if (next === query) result.reload()
    else setQuery(next)
  }

  return (
    <div className="space-y-4">
      <FunnelBuilder
        value={def}
        onChange={setDef}
        onRun={run}
        running={result.isValidating}
        availableEvents={availableEvents}
        saved={saved}
        onSave={(d) => {
          const persisted = d.id.startsWith('preset:') ? { ...d, id: newFunnelId() } : d
          setDef(persisted)
          setSaved(saveFunnel(projectKey, persisted))
        }}
        onLoad={(d) => setDef(d.id === SIGNUP_ACTIVATED_PRESET.id ? { ...d } : d)}
        onDelete={(id) => setSaved(deleteSavedFunnel(projectKey, id))}
      />

      {query && result.loading && !result.data && (
        <div className="flex items-center justify-center py-10 text-fg-faint text-sm">Running funnel…</div>
      )}
      {query && result.error && (
        <PageLoadError
          error={result.error}
          code={result.errorCode}
          resource="funnel"
          endpoint={result.errorEndpoint}
          requestId={result.requestId}
          onRetry={result.reload}
        />
      )}
      {result.data && (
        <Section
          title={def.name || 'Funnel'}
          freshness={{ at: result.lastFetchedAt, isValidating: result.isValidating }}
        >
          {result.data.steps.length === 0 ? (
            <p className="text-xs text-fg-faint">No one entered the first step in this range.</p>
          ) : (
            <FunnelBars steps={result.data.steps} />
          )}
          {result.data.breakdown?.length > 0 && (
            <div className="mt-4 space-y-4 border-t border-edge-subtle pt-4">
              <p className="text-xs font-semibold text-fg">
                By <code>{def.breakdown}</code>
              </p>
              {result.data.breakdown.map((b) => (
                <FunnelBars key={b.value} steps={b.steps} caption={b.value || '(empty)'} />
              ))}
            </div>
          )}
        </Section>
      )}
    </div>
  )
}

// ─── Paths ───────────────────────────────────────────────────────────────────

function PathsTab({ availableEvents }: { availableEvents: string[] }) {
  const [fromEvent, setFromEvent] = useState<string>(availableEvents[0] ?? '')
  useEffect(() => {
    if (!fromEvent && availableEvents[0]) setFromEvent(availableEvents[0])
  }, [availableEvents, fromEvent])

  const path = fromEvent ? `/v1/admin/events/paths?from_event=${encodeURIComponent(fromEvent)}&limit=12` : null
  const paths = usePageData<PathsResult>(path)

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <SelectField label="What happens after…" id="paths-from-event" value={fromEvent} onChange={(e) => setFromEvent(e.target.value)}>
          {availableEvents.map((name) => (
            <option key={name} value={name}>
              {eventLabel(name)}
            </option>
          ))}
        </SelectField>
      </Card>
      {paths.loading && !paths.data && (
        <div className="flex items-center justify-center py-10 text-fg-faint text-sm">Tracing paths…</div>
      )}
      {paths.error && (
        <PageLoadError error={paths.error} code={paths.errorCode} resource="paths" endpoint={paths.errorEndpoint} requestId={paths.requestId} onRetry={paths.reload} />
      )}
      {paths.data && (
        <Section
          title={`Next step after ${eventLabel(paths.data.from_event)}`}
          freshness={{ at: paths.lastFetchedAt, isValidating: paths.isValidating }}
        >
          {paths.data.next.length === 0 ? (
            <p className="text-xs text-fg-faint">Nothing follows this event within a session yet.</p>
          ) : (
            <>
              <BarSparkline
                values={paths.data.next.map((n) => n.count)}
                xLabels={paths.data.next.map((n) => eventLabel(n.name))}
                barTitles={paths.data.next.map((n) => `${eventLabel(n.name)}: ${fmt(n.count)} (${n.pct.toFixed(1)}%)`)}
                height={72}
                showAxes
                showBarLabels
                ariaLabel={`Next events after ${eventLabel(paths.data.from_event)}`}
              />
              <ol className="mt-3 space-y-1">
                {paths.data.next.map((n, i) => (
                  <li key={n.name} className="flex items-center gap-3 text-xs">
                    <span className="w-4 shrink-0 text-right text-fg-faint">{i + 1}</span>
                    <span className="flex-1 truncate text-fg-secondary" title={n.name}>{eventLabel(n.name)}</span>
                    <span className="w-14 text-right tabular-nums text-fg">{fmt(n.count)}</span>
                    <span className="w-14 text-right tabular-nums text-fg-faint">{n.pct.toFixed(1)}%</span>
                  </li>
                ))}
              </ol>
              <p className="mt-2 text-xs text-fg-faint">
                {fmt(paths.data.total)} sessions had {eventLabel(paths.data.from_event)}.
              </p>
            </>
          )}
        </Section>
      )}
    </div>
  )
}

// ─── People ──────────────────────────────────────────────────────────────────

function PeopleTab() {
  const [before, setBefore] = useState<string | null>(null)
  const [pages, setPages] = useState<Person[]>([])
  const path = `/v1/admin/events/people?limit=${PEOPLE_PAGE}${before ? `&before=${encodeURIComponent(before)}` : ''}`
  const people = usePageData<PeopleResult>(path)

  // Append pages as the cursor advances; a fresh first page replaces. Runs on
  // a NEW payload only: when Load more moves the cursor, usePageData still
  // holds page 1 for a render, and appending it then showed page 1 twice
  // (QA 176). mergePeoplePage also drops any row already shown.
  const merged = useRef<PeopleResult | null>(null)
  useEffect(() => {
    if (!people.data || merged.current === people.data) return
    merged.current = people.data
    const page = people.data.people
    setPages((prev) => (before ? mergePeoplePage(prev, page) : page))
  }, [people.data, before])

  const rows = before ? pages : (people.data?.people ?? [])

  return (
    <div className="space-y-4">
      {people.loading && !people.data && (
        <div className="flex items-center justify-center py-10 text-fg-faint text-sm">Loading people…</div>
      )}
      {people.error && (
        <PageLoadError error={people.error} code={people.errorCode} resource="people" endpoint={people.errorEndpoint} requestId={people.requestId} onRetry={people.reload} />
      )}
      {people.data && (
        <Section title={peopleListTitle(rows.length, Boolean(people.data.next_before))} freshness={{ at: people.lastFetchedAt, isValidating: people.isValidating }}>
          {rows.length === 0 ? (
            <p className="text-xs text-fg-faint">Nobody seen yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-edge-subtle">
                    <DataTableHead>Person</DataTableHead>
                    <DataTableHead>Last event</DataTableHead>
                    <DataTableHead align="right">Events</DataTableHead>
                    <DataTableHead align="right">First seen</DataTableHead>
                    <DataTableHead align="right">Last seen</DataTableHead>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => {
                    const label = p.display_name ?? p.external_user_id ?? p.end_user_id ?? 'anonymous'
                    return (
                      <tr key={`${p.end_user_id ?? 'anon'}:${p.first_seen_at}:${label}`} className="border-b border-edge-subtle/60">
                        <DataTableCell>
                          <span className="flex items-center gap-2">
                            <span className="truncate text-fg" title={label}>
                              {label}
                            </span>
                            {p.external_user_id ? <Badge tone="ok">identified</Badge> : <Badge tone="neutral">anon</Badge>}
                          </span>
                        </DataTableCell>
                        <DataTableCell>
                          <span className="text-fg-secondary" title={p.last_event ?? undefined}>{p.last_event ? eventLabel(p.last_event) : '—'}</span>
                        </DataTableCell>
                        <DataTableCell align="right">
                          <span className="tabular-nums">{fmt(p.event_count)}</span>
                        </DataTableCell>
                        <DataTableCell align="right">
                          <RelativeTime value={p.first_seen_at} className="text-fg-muted" />
                        </DataTableCell>
                        <DataTableCell align="right">
                          <RelativeTime value={p.last_seen_at} className="text-fg-muted" />
                        </DataTableCell>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          {people.data.next_before && (
            <div className="mt-3">
              <Btn kind="bring" glyph="tray" size="sm" variant="ghost" onClick={() => setBefore(people.data!.next_before)} loading={people.isValidating}>
                Load more
              </Btn>
            </div>
          )}
        </Section>
      )}
    </div>
  )
}

// ─── Retention ───────────────────────────────────────────────────────────────

function RetentionTab({ availableEvents }: { availableEvents: string[] }) {
  const [returnEvent, setReturnEvent] = useState<string>('')
  const path = `/v1/admin/events/retention?weeks=${RETENTION_WEEKS}${returnEvent ? `&return_event=${encodeURIComponent(returnEvent)}` : ''}`
  const retention = usePageData<RetentionResult>(path)
  const weekCount = Math.max(0, ...(retention.data?.cohorts ?? []).map((c) => c.weeks.length))

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <SelectField
          label="Counts as “came back”"
          id="retention-return-event"
          value={returnEvent}
          onChange={(e) => setReturnEvent(e.target.value)}
        >
          <option value="">Any event</option>
          {availableEvents.map((name) => (
            <option key={name} value={name}>
              {eventLabel(name)}
            </option>
          ))}
        </SelectField>
      </Card>
      {retention.loading && !retention.data && (
        <div className="flex items-center justify-center py-10 text-fg-faint text-sm">Building cohorts…</div>
      )}
      {retention.error && (
        <PageLoadError error={retention.error} code={retention.errorCode} resource="retention" endpoint={retention.errorEndpoint} requestId={retention.requestId} onRetry={retention.reload} />
      )}
      {retention.data && (
        <Section title={retentionTitle(retention.data.cohorts.length, RETENTION_WEEKS)} freshness={{ at: retention.lastFetchedAt, isValidating: retention.isValidating }}>
          {retention.data.cohorts.length === 0 ? (
            <p className="text-xs text-fg-faint">No cohorts yet — people appear here the week after they are first seen.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-edge-subtle">
                    <DataTableHead>Cohort</DataTableHead>
                    <DataTableHead align="right">People</DataTableHead>
                    {Array.from({ length: weekCount }, (_, i) => (
                      <DataTableHead key={i} align="center">
                        W{i}
                      </DataTableHead>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {retention.data.cohorts.map((c) => (
                    <tr key={c.week_start} className="border-b border-edge-subtle/60">
                      <DataTableCell>
                        <span className="text-fg">{c.week_start}</span>
                      </DataTableCell>
                      <DataTableCell align="right">
                        <span className="tabular-nums text-fg-muted">{fmt(c.size)}</span>
                      </DataTableCell>
                      {Array.from({ length: weekCount }, (_, i) => {
                        const pct = c.weeks[i]
                        return (
                          <DataTableCell key={i} align="center" className="p-1">
                            <RetentionCell pct={pct} />
                          </DataTableCell>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      )}
    </div>
  )
}

/** Cell shading = brand fill at the retention percentage; text stays AA. */
function RetentionCell({ pct }: { pct: number | undefined }) {
  if (pct == null) return <span className="block h-7 rounded-sm bg-surface-overlay/40" aria-label="not yet" />
  const clamped = Math.max(0, Math.min(100, pct))
  return (
    <span className="relative block h-7 min-w-11 overflow-hidden rounded-sm bg-surface-overlay/40">
      <span aria-hidden="true" className="absolute inset-0 bg-brand" style={{ opacity: 0.08 + (clamped / 100) * 0.72 }} />
      <span className="relative flex h-full items-center justify-center tabular-nums text-fg">{clamped.toFixed(0)}%</span>
    </span>
  )
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

/** The Anonymous tile's own share: "Anonymous 2 · 60% identified" described the other group (2026-10-28). */
function anonymousPct(data: EventsSummary): string {
  const total = data.identified + data.anonymous
  if (total === 0) return 'no people yet'
  return `${Math.round((data.anonymous / total) * 100)}% of people`
}
