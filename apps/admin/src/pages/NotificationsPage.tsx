/**
 * FILE: apps/admin/src/pages/NotificationsPage.tsx
 * PURPOSE: Reporter notification inbox — outbound messages the SDK widget polls.
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS, type PageFrame } from '../lib/pageLayout'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useRealtimeReload } from '../lib/realtime'
import { usePageData } from '../lib/usePageData'
import { usePublishPageContext } from '../lib/pageContext'
import { tabbedPageTitle } from '../lib/pageTitle'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useSetupStatus } from '../lib/useSetupStatus'
import { apiFetch } from '../lib/supabase'
import { useToast } from '../lib/toast'
import { usePageCopy } from '../lib/copy'
import { ReporterNotificationsToggle } from '../components/notifications/ReporterNotificationsToggle'
import { ReporterFixLinkToggle } from '../components/notifications/ReporterFixLinkToggle'
import { Section, Badge, Btn, EmptyState, SegmentedControl, StatLine } from '../components/ui'
import { StatusPill } from '../components/signal/StatusMark'
import { reporterSetupChecks, sentCount, sentTypeWord } from '../lib/notificationsView'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { NextStep } from '../components/NextStep'
import { HeroSearch } from '../components/illustrations/HeroIllustrations'
import { NotificationsStatusBanner } from '../components/notifications/NotificationsStatusBanner'
import { NotificationsSnapshotStrip } from '../components/notifications/NotificationsSnapshotStrip'
import { ReporterUpdateFunnel } from '../components/notifications/ReporterUpdateFunnel'
import { NotificationsReadout } from '../components/notifications/NotificationsReadout'
import { ReporterOutboxPanel } from '../components/notifications/ReporterOutboxPanel'
import { SentUpdates } from '../components/notifications/SentUpdates'
import { ReporterChannelsCard } from '../components/notifications/ReporterChannelsCard'
import {
  EMPTY_NOTIFICATIONS_STATS,
  TYPE_BADGE,
  type NotificationStats,
  type NotificationTabId,
  type ReporterNotification,
} from '../components/notifications/types'
import { chipToneKeyOf } from '../lib/chipTone'
import { pageSaysNoApp } from '../lib/noAppCopy'

const TABS: Array<{ id: NotificationTabId; label: string; description: string }> = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Messages your bug reporters see in the widget: how many, how recent, and whether updates are on.',
  },
  {
    id: 'inbox',
    label: 'Sent',
    description: 'Every update sent to a reporter, newest first; open one to see exactly what the widget received.',
  },
  {
    id: 'outbox',
    label: 'How they hear back',
    description: 'Email and push switches, message wording, and updates waiting for your review.',
  },
  {
    id: 'setup',
    label: 'Setup',
    description: 'Whether reporter notifications are enabled and how messages reach the widget.',
  },
]

function resolveNotificationTab(value: string | null): NotificationTabId {
  if (value === 'inbox' || value === 'outbox' || value === 'setup') return value
  return 'overview'
}

export function NotificationsPage() {
  const toast = useToast()
  const navigate = useNavigate()
  const copy = usePageCopy('/notifications')
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null

  const [searchParams, setSearchParams] = useSearchParams()
  const tabParam = searchParams.get('tab')
  const activeTab: NotificationTabId = resolveNotificationTab(tabParam)
  const activeMeta = TABS.find((t) => t.id === activeTab) ?? TABS[0]

  const filter = (searchParams.get('show') ?? 'all') as 'all' | 'unread'
  const type = searchParams.get('type') ?? ''

  const queryString = useMemo(() => {
    const params = new URLSearchParams()
    if (filter === 'unread') params.set('unread', '1')
    if (type) params.set('type', type)
    return params.toString()
  }, [filter, type])

  const listPath = activeProjectId
    ? `/v1/admin/notifications${queryString ? `?${queryString}` : ''}`
    : null
  const statsPath = activeProjectId ? '/v1/admin/notifications/stats' : null

  const {
    data,
    loading,
    error,
    reload,
    lastFetchedAt,
    isValidating,
  } = usePageData<{ notifications: ReporterNotification[] }>(listPath, {
    deps: [queryString, activeProjectId],
  })
  const {
    data: statsData,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<NotificationStats>(statsPath, {
    deps: [activeProjectId],
  })

  const stats = { ...EMPTY_NOTIFICATIONS_STATS, ...statsData }
  const fetchedAt = statsFetchedAt ?? lastFetchedAt
  const validating = isValidating || statsValidating

  const reloadAll = useCallback(() => {
    reload()
    reloadStats()
  }, [reload, reloadStats])

  useRealtimeReload(['reporter_notifications', 'project_settings'], reloadAll, { projectId: activeProjectId })

  const unreadCount = stats.unread

  const setTab = useCallback(
    (tab: NotificationTabId) => {
      const next = new URLSearchParams(searchParams)
      if (tab === 'overview') next.delete('tab')
      else next.set('tab', tab)
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams)
    if (value && value !== 'all') next.set(key, value)
    else next.delete(key)
    setSearchParams(next, { replace: true })
  }

  const [bulking, setBulking] = useState(false)

  usePublishPageContext({
    route: '/notifications',
    title: tabbedPageTitle('Reporter updates', activeMeta.label, activeMeta.id === TABS[0].id),
    filters: { tab: activeTab, show: filter, type: type || undefined, project_id: activeProjectId ?? undefined },
    criticalCount: stats.notificationsEnabled ? 0 : 1,
  })

  const tabOptions = useMemo(
    () => [
      { id: 'overview' as const, label: copy?.tabLabels?.overview ?? 'Overview' },
      // The tab and the "Sent" tile read one number, stats.total (R22: the tab showed the unread count, 1300 beside 1304).
      { id: 'inbox' as const, label: copy?.tabLabels?.inbox ?? 'Sent', count: sentCount(stats) > 0 ? sentCount(stats) : undefined },
      { id: 'outbox' as const, label: copy?.tabLabels?.outbox ?? 'How they hear back' },
      { id: 'setup' as const, label: copy?.tabLabels?.setup ?? 'Setup' },
    ],
    [copy?.tabLabels, stats.unread],
  )

  const markRead = async (id: string) => {
    try {
      const res = await apiFetch(`/v1/admin/notifications/${id}/read`, { method: 'POST' })
      if (!res.ok) throw new Error(res.error?.message ?? 'Failed to mark as read')
      reloadAll()
      return true
    } catch (err) {
      toast.error('Could not mark as read', err instanceof Error ? err.message : String(err))
      return false
    }
  }

  const markAllRead = async () => {
    if (unreadCount === 0) return
    setBulking(true)
    try {
      const res = await apiFetch<{ marked_read: number }>('/v1/admin/notifications/read-all', {
        method: 'POST',
      })
      if (!res.ok) throw new Error(res.error?.message ?? 'Failed to mark all as read')
      toast.success(`Marked ${res.data?.marked_read ?? 0} as read`)
      reloadAll()
    } catch (err) {
      toast.error('Bulk mark-as-read failed', err instanceof Error ? err.message : String(err))
    } finally {
      setBulking(false)
    }
  }

  const header = (frame: PageFrame, strip: ReactNode, actions: ReactNode = null) => (
    <div className={TOP_LINE_CLASS[frame]}>
      <PageHeaderBar
        title={copy?.title ?? 'Reporter updates'}
        projectScope={activeProjectId ? (stats.projectName ?? projectName ?? undefined) : undefined}
        strip={strip}
        helpTitle={copy?.help?.title ?? 'About reporter updates'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'Outbound messages for end users who submitted bug reports. The SDK polls this list and shows classification, fix-shipped, or reward updates in the reporter widget.'
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'Verify the SDK side of the loop — reporters see when their bug was classified or fixed',
            'Audit which reporter tokens received messages for a given report',
            'See which updates reporters have not opened yet',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          'Filter by type or unread on Inbox, expand a row for the JSON payload, and mark read once verified. Reporter updates must be on (Setup tab).'
        }
      >
        {actions}
      </PageHeaderBar>
    </div>
  )

  if (!activeProjectId) {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-notifications">
        {header('page', null)}
        <NoAppState purpose="see the updates sent to the people who report bugs" />
      </div>
    )
  }

  const tabs = (
    <SegmentedControl appearance="tabs" value={activeTab} onChange={setTab} options={tabOptions} ariaLabel="Notification sections" size="sm" scrollable />
  )
  const refresh = (
    <Btn kind="bring" glyph="refresh" variant="ghost" size="sm" onClick={reloadAll} loading={validating}>
      Refresh
    </Btn>
  )
  const strip = <NotificationsSnapshotStrip stats={stats} fetchedAt={fetchedAt} isValidating={validating} statLabels={copy?.statLabels} onTab={setTab} />

  if (activeTab === 'inbox') {
    return (
      <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-notifications">
        {header('panes', tabs, refresh)}
        <SentUpdates
          projectId={activeProjectId}
          updates={data?.notifications ?? null}
          loading={loading}
          error={error}
          onRetry={reloadAll}
          show={filter}
          type={type}
          onFilter={updateParam}
          unread={unreadCount}
          bulking={bulking}
          onMarkRead={markRead}
          onMarkAllRead={() => void markAllRead()}
          status={
            statsData == null ? null : stats.notificationsEnabled ? (
              <section aria-label="Reporter updates status">
                <StatLine
                  className="-mx-1.5"
                  label="Updates"
                  items={[
                    { key: 'sent', label: copy?.statLabels?.total ?? 'Sent', value: sentCount(stats), detail: 'Updates sent to the people who reported bugs: diagnosed, fixed, shipped.' },
                    { key: 'unread', label: copy?.statLabels?.unread ?? 'Not opened', value: stats.unread, detail: 'Updates the reporter has not opened yet. Normal: they see them the next time they open the widget.' },
                    { key: 'today', label: copy?.statLabels?.last24h ?? 'Sent today', value: stats.last24h, detail: 'Updates sent in the last 24 hours.' },
                  ]}
                />
              </section>
            ) : strip
          }
          empty={
            filter === 'unread' || type ? (
              <EmptyState
                icon={<HeroSearch accent="text-fg-faint" />}
                title="No notifications match these filters"
                description="Clear filters to see the full list for this project."
                action={
                  <Btn kind="open" glyph="none"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      const next = new URLSearchParams(searchParams)
                      next.delete('show')
                      next.delete('type')
                      setSearchParams(next, { replace: true })
                    }}
                  >
                    Clear filters
                  </Btn>
                }
              />
            ) : (
              <NextStep
                variant="inline"
                requires={['first_report_received']}
                emptyTitle={
                  projectName
                    ? `No notifications for ${projectName} yet`
                    : 'No notifications yet'
                }
                emptyDescription="Messages fire when a report is classified, fixed, or rewarded. If reports exist but nothing shows here, check that reporter updates are on in Setup."
                emptyAction={
                  <Btn kind="open" variant="ghost" size="sm" onClick={() => setTab('setup')}>
                    Open Setup tab
                  </Btn>
                }
              />
            )
          }
        />
      </div>
    )
  }

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-notifications">
      {header('page', tabs, refresh)}

      <PagePosture
        slots={[
          {
            // One status row: the summary below carries the count and the action.
            // The banner only speaks when that row is hidden (quick mode) or there is no app.
            priority: POSTURE_PRIORITY.status,
            show: pageSaysNoApp({ projectId: activeProjectId, answered: statsData != null, hasAnyProject: stats.hasAnyProject }),
            children: (
              <NotificationsStatusBanner
                stats={stats}
                onTab={setTab}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            children: strip,
          },
        ]}
      />

      {stats.notificationsEnabled && stats.funnel && stats.funnel.told > 0 && activeTab === 'overview' ? (
        <ReporterUpdateFunnel
          funnel={stats.funnel}
          totalUpdates={stats.total}
          sampled={stats.sampled}
          sampleSize={stats.sampleSize}
          unopenedShownAbove={stats.unread > 0}
        />
      ) : null}

      {activeTab === 'overview' && stats.projectId ? (
        <NotificationsReadout stats={stats} fetchedAt={fetchedAt} isValidating={validating} />
      ) : null}

      {activeTab === 'outbox' && activeProjectId && (
        <Section title="How reporters hear back">
          <div className="space-y-3">
            <ReporterChannelsCard projectId={activeProjectId} />
            <ReporterOutboxPanel projectId={activeProjectId} />
          </div>
        </Section>
      )}

      {activeTab === 'setup' && (
        <Section title="Pipeline checklist">
          <div className="space-y-3" data-dav-anchor="notifications:verify">
            <div className="space-y-3">
              <h3 className="text-sm font-semibold text-fg">Reporter loop prerequisites</h3>
              <ReporterNotificationsToggle enabled={stats.notificationsEnabled} onChanged={reloadAll} />
              {/* Keyed by project: it reads its own setting, so a project switch reloads it. */}
              <ReporterFixLinkToggle key={activeProjectId ?? 'none'} />
              {/* Each prerequisite carries its state: met, off, or not seen yet (hollow). */}
              <ul className="space-y-2 text-xs text-fg-secondary" data-testid="notifications-setup-checks">
                {reporterSetupChecks(stats).map((check) => (
                  <li key={check.id} className="flex items-start gap-2" data-status={check.status}>
                    <StatusPill status={check.status} label={check.word} className="mt-px" />
                    <span className="min-w-0">{check.text}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-fg-secondary">
                Team alerts (Slack, Discord, Teams) are separate:{' '}
                <Link to="/integrations/config#alerts" className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">
                  Alerts on Integrations
                </Link>
                .
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <Btn kind="open" variant="ghost" size="sm" onClick={() => navigate('/reports')}>
                  View bug queue
                </Btn>
              </div>
            </div>

            {/* One type is just the total again ("classified: 2"); the breakdown shows from two. */}
            {Object.keys(stats.byType).length > 1 && (
              <div className="space-y-2 border-t border-edge-subtle pt-3">
                <h3 className="text-sm font-semibold text-fg">Messages by type</h3>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(stats.byType).map(([t, count]) => (
                    <Badge key={t} tone={chipToneKeyOf(TYPE_BADGE[t])}>
                      {sentTypeWord(t)}: {count}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Section>
      )}
    </div>
  )
}
