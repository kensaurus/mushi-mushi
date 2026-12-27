// mushi-mushi-allowlist: opens with what needs a look, no posture stack (award console 2026-12-25)
/**
 * OpsPage — /ops, "Ops" (docs/execplans/ops-hub-slack.md §5).
 *
 * Every app's operational events in one place: payments, releases and
 * alerts, whether an app sent them (POST /v1/ops/events with its ops key)
 * or Mushi Mushi saw them itself (production deploys, Sentry, edge
 * canaries). Worst first: what needs a look (failures, then warnings), then
 * today's counts, then which app is silent (the coverage matrix), then the
 * feed with its threads.
 * Slack is the alert; this page is the record (Slack's free plan keeps 90
 * days).
 *
 * Data: GET /v1/admin/ops/coverage?org= (today, matrix, mutes, bot on/off)
 *       GET /v1/admin/ops/events?org=&project=&category=&severity=&unacked=1&before=
 *       POST /v1/admin/ops/events/:id/ack
 * Filters live in the URL (?app=&category=&severity=&unacked=1); `?event=`
 * (the Slack button "Open in Mushi Mushi") highlights one event.
 */

import { useCallback, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useEntitlements } from '../lib/useEntitlements'
import { mayManageActiveOrg } from '../lib/orgPermissions'
import { PhoneLead } from '../components/phone/PhoneBar'
import { PageLoadError } from '../components/PageLoadError'
import { HelpNote } from '../components/ui/HelpNote'
import { Badge, Btn, EmptyState, FilterSelect, Loading, PageEmpty, PanelGroup, Section, Toggle } from '../components/ui'
import { IconAlertTriangle, IconBell, IconClock, IconGauge, IconRefresh } from '../components/icons'
import { OpsCoverageMatrix, OpsTodayStrip } from '../components/ops/OpsCoverage'
import { OpsFeed, OpsNeedsLook } from '../components/ops/OpsFeed'
import { useActiveOrgId } from '../components/OrgSwitcher'
import { usePageData } from '../lib/usePageData'
import { apiFetch, apiFetchMutate } from '../lib/supabase'
import { usePublishPageContext } from '../lib/pageContext'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { docsUrl } from '../lib/docsUrl'
import { LINK_ACCENT } from '../lib/chipTone'
import { useNow } from '../lib/useNow'
import { useToast } from '../lib/toast'
import { needsLookView, opsAppName, paymentsToday } from '../lib/opsView'
import type { OpsCoverageResponse, OpsEvent, OpsFeedResponse } from '../lib/opsTypes'

const CATEGORY_OPTIONS = ['payments', 'releases', 'alerts'] as const
const SEVERITY_OPTIONS = ['urgent', 'warn', 'info', 'resolved'] as const
const HINT = 'mb-2 max-w-prose text-sm text-fg-secondary'

/** The feed's query string for the current filters. */
export function opsFeedPath(orgId: string, params: URLSearchParams, before?: string | null): string {
  const q = new URLSearchParams({ org: orgId, limit: '50' })
  const app = params.get('app')
  const category = params.get('category')
  const severity = params.get('severity')
  if (app) q.set('project', app)
  if (category && (CATEGORY_OPTIONS as readonly string[]).includes(category)) q.set('category', category)
  if (severity && (SEVERITY_OPTIONS as readonly string[]).includes(severity)) q.set('severity', severity)
  if (params.get('unacked') === '1') q.set('unacked', '1')
  if (before) q.set('before', before)
  return `/v1/admin/ops/events?${q.toString()}`
}

export function OpsPage() {
  const orgId = useActiveOrgId()
  const { canEditProject, projectRole } = useEntitlements()
  const mayConnect = mayManageActiveOrg(projectRole)
  const [params, setParams] = useSearchParams()
  const now = useNow(30_000)
  const toast = useToast()
  const coverage = usePageData<OpsCoverageResponse>(orgId ? `/v1/admin/ops/coverage?org=${encodeURIComponent(orgId)}` : null, { scope: 'enumeration' })
  const feedPath = orgId ? opsFeedPath(orgId, params) : null
  const feed = usePageData<OpsFeedResponse>(feedPath, { scope: 'enumeration' })
  // "Needs a look" always reads the unfiltered newest page, so a filter never hides a failure from
  // the top of the page. With no filter it is the same request as the feed, so it is not sent twice.
  const basePath = orgId ? opsFeedPath(orgId, new URLSearchParams()) : null
  const filtered = basePath !== feedPath
  const base = usePageData<OpsFeedResponse>(filtered ? basePath : null, { scope: 'enumeration' })
  const [older, setOlder] = useState<{ path: string | null; events: OpsEvent[]; next: string | null }>({ path: null, events: [], next: null })
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [acking, setAcking] = useState<ReadonlySet<string>>(new Set())

  // Older pages belong to one filter set; a new filter starts from the newest page again.
  const olderEvents = older.path === feedPath ? older.events : []
  const nextBefore = older.path === feedPath && older.events.length > 0 ? older.next : (feed.data?.nextBefore ?? null)
  const events = useMemo(() => [...(feed.data?.events ?? []), ...olderEvents], [feed.data, olderEvents])
  const apps = feed.data?.apps ?? coverage.data?.apps ?? []
  const lookEvents = useMemo(() => (filtered ? (base.data?.events ?? []) : events), [filtered, base.data, events])
  const look = useMemo(() => needsLookView(lookEvents), [lookEvents])
  const canAckLook = (filtered ? base.data?.canAck : feed.data?.canAck) ?? false
  const lookReady = filtered ? Boolean(base.data) : Boolean(feed.data)

  const setFilter = useCallback(
    (key: string, value: string) =>
      setParams((prev) => {
        const next = new URLSearchParams(prev)
        if (value) next.set(key, value)
        else next.delete(key)
        next.delete('event')
        return next
      }),
    [setParams],
  )

  const loadOlder = useCallback(async () => {
    if (!orgId || !nextBefore || !feedPath) return
    setLoadingOlder(true)
    const res = await apiFetch<OpsFeedResponse>(opsFeedPath(orgId, params, nextBefore), { scope: 'enumeration', cache: 'no-store' })
    setLoadingOlder(false)
    if (!res.ok || !res.data) {
      toast.error(res.error?.message ?? 'Could not load older events.')
      return
    }
    const page = res.data
    setOlder((cur) => ({ path: feedPath, events: [...(cur.path === feedPath ? cur.events : []), ...page.events], next: page.nextBefore }))
  }, [orgId, nextBefore, feedPath, params, toast])

  const ackMany = useCallback(
    async function ackAll(ids: string[]): Promise<void> {
      if (ids.length === 0) return
      setAcking((cur) => new Set([...cur, ...ids]))
      const results = await Promise.all(
        ids.map((id) => apiFetchMutate<{ id: string }>(`/v1/admin/ops/events/${encodeURIComponent(id)}/ack`, { method: 'POST', scope: 'enumeration' }).then((res) => ({ id, res }))),
      )
      setAcking((cur) => {
        const next = new Set(cur)
        for (const id of ids) next.delete(id)
        return next
      })
      const done = new Set(results.filter((r) => r.res.ok).map((r) => r.id))
      const failed = results.filter((r) => !r.res.ok)
      const why = failed[0]?.res.error?.message
      if (done.size === 0) {
        toast.error(ids.length > 1 ? 'Could not acknowledge them' : 'Could not acknowledge it', why ?? 'Nothing was changed. Try again in a moment.')
        return
      }
      if (failed.length > 0) {
        // The same words as a cause dismissed only in part (SignalsList).
        toast.warn(`Acknowledged ${done.size} of ${ids.length}`, `${failed.length} could not be acknowledged and ${failed.length === 1 ? 'is' : 'are'} still on the list.${why ? ` ${why}` : ''}`, {
          label: 'Try again',
          onClick: () => void ackAll(failed.map((r) => r.id)),
        })
      }
      const at = new Date().toISOString()
      setOlder((cur) => ({ ...cur, events: cur.events.map((e) => (done.has(e.id) ? { ...e, acked_at: at } : e)) }))
      feed.reload()
      base.reload()
      coverage.reload()
    },
    [feed, base, coverage, toast],
  )
  const ack = useCallback((id: string) => ackMany([id]), [ackMany])

  const reloadAll = useCallback(() => {
    feed.reload()
    base.reload()
    coverage.reload()
  }, [feed, base, coverage])

  usePublishPageContext({
    route: '/ops',
    title: 'Alarms',
    summary: coverage.data
      ? `Today: payments ${paymentsToday(coverage.data.today.payments)}, ${coverage.data.today.releases} releases, ${look.count} need a look`
      : coverage.error
        ? "Alarms couldn't load"
        : 'Loading alarms…',
    questions: ['Which app has not reported in?', 'What sold today?', 'Which alerts are still open?'],
  })

  const pending = coverage.errorCode === 'MIGRATION_PENDING' || feed.errorCode === 'MIGRATION_PENDING'
  const appOptions = apps.map((a) => a.id)
  const appName = (id: string) => opsAppName(apps.find((a) => a.id === id))

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-ops">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={null}
        title="Alarms"
        description="Payments, releases and alerts from every app, in one place and in your team's Slack."
        helpTitle="About Alarms"
        helpWhatIsIt="Each app sends its payments, releases and alerts to Mushi Mushi with its own ops key; Mushi Mushi also adds production deploys, Sentry errors and site checks it already sees. Everything is kept here and posted to your team's Slack with your own bot, which replies in threads and answers a slash command."
        helpHowToUse="Start at the top: failures, then warnings, then the apps that never reported (hatched). Acknowledge an event here or in Slack; both show it as seen."
      >
        {/* Account-wide: every app, whichever one is selected; the breadcrumb names the selected app (live walk 2026-12-01, U16). */}
        <PhoneLead>
        <Badge tone="neutral" title="This page shows every app, whichever app is selected.">All apps</Badge>
        </PhoneLead>
        <Btn kind="bring" glyph="none" size="sm" variant="ghost" onClick={reloadAll} aria-label="Refresh" title="Read the latest events now" aria-busy={(feed.isValidating && !feed.loading) || undefined}>
          <IconRefresh size={14} className={feed.isValidating && !feed.loading ? 'motion-safe:animate-spin' : ''} />
        </Btn>
      </PageHeaderBar>
      </div>

      {!orgId && <EmptyState title="Pick a team" description="Alarms shows one team's apps at a time. Choose a team in the switcher at the top of the sidebar." />}

      {orgId && <ReadOnlyLine />}

      {pending && <PageEmpty title="Alarms is not ready on this server yet" sentence="The server needs its newest update first. Ask whoever runs it to update it, then reload this page." />}

      {!pending && coverage.error && <PageLoadError error={coverage.error} resource="alarms" endpoint="/v1/admin/ops/coverage" onRetry={coverage.reload} />}
      {orgId && coverage.loading && !coverage.data && <Loading text="Reading your apps…" />}

      <div data-first-section="">
      <PanelGroup>
        {orgId && !pending && look.count > 0 && (
          <Section
            title="Needs a look"
            id="ops-needs-look-section"
            icon={<IconAlertTriangle />}
            action={canAckLook ? (
              <HelpNote label="What Acknowledge does" data-testid="ops-needs-look-note">
                Acknowledge marks a row as seen, here and in Slack, and takes it off this list.
              </HelpNote>
            ) : null}
          >
            <OpsNeedsLook view={look} apps={apps} now={now} canAck={canAckLook} acking={acking} onAck={(id) => void ack(id)} onAckMany={(ids) => void ackMany(ids)} focusId={params.get('event')} slackEnabled={coverage.data?.slack.enabled ?? true} />
          </Section>
        )}

        {coverage.data && (
          <>
            <Section title="Today" id="ops-today" icon={<IconClock />}>
              <OpsTodayStrip data={coverage.data} needsLook={lookReady ? look.count : null} />
              {/* An optional feature that is off is one quiet line, not a coloured box above the page's work. */}
              {!coverage.data.slack.enabled && (
                <p className="mt-1.5 text-sm text-fg-secondary" data-testid="ops-slack-off">
                  The Slack bot is off. Events are kept here only.{' '}
                  {mayConnect ? <Link to="/settings?tab=slack-bot" className={`font-medium ${LINK_ACCENT}`}>Connect the Slack bot</Link> : 'An owner or admin can connect it.'}
                </p>
              )}
            </Section>
            <Section title="Is every app reporting?" id="ops-coverage" icon={<IconGauge />}>
              {/* text walls round 3: the step stays one line; what the grid shows is behind the (i). */}
              <div className={`${HINT} flex items-start gap-1`}>
                <span>Hatched = never sent{canEditProject ? ': give that app its ops key' : ''}.</span>
                <HelpNote>When each app last sent each kind of event. A hatched row has never sent one{canEditProject ? ': give that app its ops key' : ''}.</HelpNote>
              </div>
              <OpsCoverageMatrix data={coverage.data} now={now} />
            </Section>
          </>
        )}

        {orgId && !pending && (
          <Section title="Feed" id="ops-feed" icon={<IconBell />}>
            <div className="mb-2 flex flex-wrap items-end gap-2" data-testid="ops-filters">
              <FilterSelect label="apps" options={appOptions} optionLabel={appName} value={params.get('app') ?? ''} onChange={(e) => setFilter('app', e.target.value)} />
              <FilterSelect label="kinds" options={CATEGORY_OPTIONS} value={params.get('category') ?? ''} onChange={(e) => setFilter('category', e.target.value)} />
              <FilterSelect label="severities" options={SEVERITY_OPTIONS} value={params.get('severity') ?? ''} onChange={(e) => setFilter('severity', e.target.value)} />
              <Toggle label="Only not acknowledged" checked={params.get('unacked') === '1'} onChange={(on) => setFilter('unacked', on ? '1' : '')} />
            </div>
            {feed.error && !pending && <PageLoadError error={feed.error} resource="the alarms feed" endpoint={feedPath ?? undefined} onRetry={feed.reload} />}
            {feed.loading && !feed.data && <Loading text="Reading events…" />}
            {feed.data && events.length === 0 && (
              <EmptyState
                title="No events yet"
                description={canEditProject ? 'Give an app its ops key (Manage apps → Ops key) and send one event, or connect GitHub deployments and Sentry: Mushi Mushi adds those itself.' : 'What your apps send shows up here.'}
                action={
                  <Btn kind="open" size="sm" variant="ghost" href={docsUrl('/integrations/ops-hub')}>
                    How to send events
                  </Btn>
                }
              />
            )}
            {events.length > 0 && (
              <OpsFeed events={events} apps={apps} now={now} canAck={feed.data?.canAck ?? false} acking={acking} onAck={(id) => void ack(id)} onAckMany={(ids) => void ackMany(ids)} focusId={params.get('event')} slackEnabled={coverage.data?.slack.enabled ?? true} pinnedAbove={!filtered} />
            )}
            {nextBefore && (
              <div className="mt-2 flex justify-center">
                <Btn kind="open" glyph="down" size="sm" variant="ghost" loading={loadingOlder} onClick={() => void loadOlder()}>
                  Show older events
                </Btn>
              </div>
            )}
          </Section>
        )}
      </PanelGroup>
      </div>
    </div>
  )
}
