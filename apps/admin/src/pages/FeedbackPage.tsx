/**
 * FILE: apps/admin/src/pages/FeedbackPage.tsx
 * PURPOSE: My feedback hub — tab shell (Overview | Active | Shipped | All)
 *          with stats banner, KPI strip, and support ticket list.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useRealtimeReload } from '../lib/realtime'
import { usePageData } from '../lib/usePageData'
import { usePublishPageContext } from '../lib/pageContext'
import { tabbedPageTitle } from '../lib/pageTitle'
import { usePageCopy } from '../lib/copy'
import { useEntitlements } from '../lib/useEntitlements'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import {
  type SupportTicket,
  TICKET_STATUS_LABEL,
  TICKET_STATUS_TONE,
  CATEGORY_LABEL,
  hasUnreadReply,
  isShipped,
  releaseForTicket,
} from '../lib/supportTickets'
import { TicketCategoryIcon } from '../components/support/TicketCategoryIcon'
import { FeedbackModal } from '../components/FeedbackModal'
import { getMushiSelf, isMushiSelfEnabled, reportMushiBug } from '../lib/mushi-self'
import { SupportTicketDetailModal } from '../components/support/SupportTicketDetailModal'
import { FeedbackStatusBanner } from '../components/feedback/FeedbackStatusBanner'
import { FeedbackSnapshotStrip } from '../components/feedback/FeedbackSnapshotStrip'
import { EmptySectionMessage } from '../components/report-detail/ReportClassification'
import { EMPTY_FEEDBACK_STATS, type FeedbackStats, type FeedbackTabId } from '../components/feedback/types'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PhoneLead } from '../components/phone/PhoneBar'
import { PageState } from '../components/PageState'
import { MoreActionsMenu } from '../components/signal/MoreActionsMenu'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import {
  Badge,
  Btn,
  EmptyState,
  ErrorAlert,
  FreshnessPill,
  ListRow,
  ListRows,
  PanelGroup,
  RelativeTime,
  Section,
  SegmentedControl,
} from '../components/ui'
import { PageLoadError } from '../components/PageLoadError'

type ListFilter = 'all' | 'bug' | 'feature'

const FEEDBACK_TABS: Array<{ id: FeedbackTabId; label: string; description: string }> = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Posture banner, top priority, and how feedback differs from user bug Reports.',
  },
  {
    id: 'active',
    label: 'Active',
    description: 'Open and in-progress tickets — look for the pulsing “New reply” badge.',
  },
  {
    id: 'shipped',
    label: 'Shipped',
    description: 'Ideas linked to a release — version chip shows where your request landed.',
  },
  {
    id: 'all',
    label: 'All',
    description: 'Full history with bug vs feature filters.',
  },
]

function isFeedbackTab(value: string | null): value is FeedbackTabId {
  return FEEDBACK_TABS.some((t) => t.id === value)
}

const TICKETS_PAGE_SIZE = 50

function buildTicketsUrl(tab: FeedbackTabId, listFilter: ListFilter, page: number): string {
  const params = new URLSearchParams({ limit: String(TICKETS_PAGE_SIZE), page: String(page) })
  // Active is filtered by the API, so older open tickets are not lost
  // behind the newest 50.
  if (tab === 'active') params.set('status', 'active')
  if (tab === 'shipped') params.set('shipped', '1')
  if (tab === 'all' && listFilter === 'bug') params.set('category', 'bug')
  if (tab === 'all' && listFilter === 'feature') params.set('category', 'feature')
  return `/v1/admin/support/tickets?${params.toString()}`
}

export function FeedbackPage() {
  const copy = usePageCopy('/feedback')
  const [searchParams, setSearchParams] = useSearchParams()
  const tabParam = searchParams.get('tab')
  const activeTab: FeedbackTabId = isFeedbackTab(tabParam) ? tabParam : 'overview'
  const activeTabMeta = FEEDBACK_TABS.find((t) => t.id === activeTab) ?? FEEDBACK_TABS[0]

  const [listFilter, setListFilter] = useState<ListFilter>('all')
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [feedbackType, setFeedbackType] = useState<'bug' | 'feature'>('bug')
  const [openTicketId, setOpenTicketId] = useState<string | null>(null)

  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<FeedbackStats>('/v1/admin/feedback/stats')
  const stats = statsData ?? EMPTY_FEEDBACK_STATS

  const [ticketPage, setTicketPage] = useState(0)
  // A different list starts on its first page.
  useEffect(() => setTicketPage(0), [activeTab, listFilter])
  const ticketsUrl = buildTicketsUrl(activeTab, listFilter, ticketPage)
  const ticketsQuery = usePageData<{ tickets: SupportTicket[]; total?: number; limit?: number }>(ticketsUrl)
  const ticketsTotal = ticketsQuery.data?.total ?? null
  const ticketPageCount = ticketsTotal !== null ? Math.max(1, Math.ceil(ticketsTotal / TICKETS_PAGE_SIZE)) : 1
  const projectsQuery = usePageData<{ projects: { id: string; name: string }[] }>('/v1/admin/projects?view=switcher')

  const tickets = ticketsQuery.data?.tickets ?? []
  const projects = projectsQuery.data?.projects ?? []
  const activeProjectId = useActiveProjectId()
  const { isSuperAdmin } = useEntitlements()

  const projectName = useCallback(
    (id: string | null) => projects.find((p) => p.id === id)?.name ?? '—',
    [projects],
  )

  const openTicket = tickets.find((t) => t.id === openTicketId) ?? null

  const reloadAll = useCallback(() => {
    reloadStats()
    ticketsQuery.reload()
    projectsQuery.reload()
  }, [reloadStats, ticketsQuery, projectsQuery])

  useRealtimeReload(['support_tickets'], reloadAll, {
    debounceMs: 1500,
    enabled: stats.hasAnyProject,
  })

  const setActiveTab = useCallback(
    (id: FeedbackTabId) => {
      const next = new URLSearchParams(searchParams)
      if (id === 'overview') next.delete('tab')
      else next.set('tab', id)
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )

  const displayTickets = useMemo(() => {
    if (activeTab === 'active') {
      return tickets.filter((t) => t.status === 'open' || t.status === 'in_progress')
    }
    return tickets
  }, [activeTab, tickets])

  // `?ticket=<id>` opens that ticket once. Closing the modal removes the
  // param; before, it stayed in the URL and every tab switch (which reloads
  // the list) opened the modal again.
  const ticketFromUrl = searchParams.get('ticket')
  useEffect(() => {
    if (!ticketFromUrl) return
    setOpenTicketId(ticketFromUrl)
  }, [ticketFromUrl])
  const closeTicket = useCallback(() => {
    setOpenTicketId(null)
    if (!searchParams.has('ticket')) return
    const next = new URLSearchParams(searchParams)
    next.delete('ticket')
    setSearchParams(next, { replace: true, preventScrollReset: true })
  }, [searchParams, setSearchParams])

  usePublishPageContext({
    route: '/feedback',
    // The shared tab-title rule (lib/pageTitle.ts): the browser tab read
    // "Help & support · Overview · 0 submissions · 0 active" (2026-11-21).
    title: tabbedPageTitle('Help & support', activeTabMeta.label, activeTabMeta.id === FEEDBACK_TABS[0]!.id),
    filters: { tab: activeTab, project_id: activeProjectId ?? undefined },
    criticalCount: stats.awaitingReply,
    questions: [
      'Which of my feature requests shipped recently?',
      'Do I have any open tickets waiting for a reply?',
    ],
    actions: [{ id: 'feedback-refresh', label: 'Refresh', hint: 'Re-fetch stats + tickets', run: reloadAll }],
  })

  const tabOptions = useMemo(
    () => [
      { id: 'overview' as const, label: 'Overview' },
      {
        id: 'active' as const,
        label: 'Active',
        count: stats.activeTickets > 0 ? stats.activeTickets : undefined,
      },
      {
        id: 'shipped' as const,
        label: 'Shipped',
        count: stats.shippedTickets > 0 ? stats.shippedTickets : undefined,
      },
      { id: 'all' as const, label: 'All', count: stats.totalTickets > 0 ? stats.totalTickets : undefined },
    ],
    [stats],
  )

  function openFeedback(type: 'bug' | 'feature') {
    // Console bugs go to the dogfood SDK widget (one real report with console
    // and network evidence); ideas and support questions go to the ticket
    // modal. This was the beta strip's job until it was removed (2026-10-20).
    if (type === 'bug' && (getMushiSelf() || isMushiSelfEnabled())) {
      reportMushiBug({ category: 'bug' })
      return
    }
    setFeedbackType(type)
    setFeedbackOpen(true)
  }

  function handleSubmitted() {
    reloadAll()
  }

  if (statsLoading && !statsData) {
    return (
      <div className="space-y-4 animate-pulse" aria-hidden role="status" aria-label="Loading feedback">
        <div className="h-8 w-48 rounded bg-surface-raised" />
        <div className="h-16 rounded bg-surface-raised/60" />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-20 rounded bg-surface-raised" />
          ))}
        </div>
      </div>
    )
  }
  if (statsError) return <PageState><PageLoadError error={statsError} resource="feedback stats" onRetry={reloadAll} /></PageState>

  // Round-2 sweep 2026-11-18: with nothing sent yet the page showed four tabs,
  // a Refresh and an empty state per tab. One empty state now carries both
  // actions on every width (on a phone "Request feature" sits under More).
  const nothingSent = stats.hasAnyProject && stats.totalTickets === 0

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-feedback">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={
          nothingSent ? null : (
            <SegmentedControl appearance="tabs"
              value={activeTab}
              onChange={setActiveTab}
              options={tabOptions}
              ariaLabel="Feedback sections"
              size="sm"
              scrollable
            />
          )
        }
        title={copy?.title ?? 'Help & support'}
        // No app chip: tickets are account-wide (each row names its app).

        helpTitle={copy?.help?.title ?? 'About Help & support'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'A personal inbox for bugs and feature requests you file to the Mushi Mushi team. When we ship your idea, the release version appears on the row.'
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'Check Active tab for tickets still in triage',
            'Look for pulsing “New reply” badges when the team responds',
            'Shipped tab shows release version chips for credited ideas',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          'This is not the same as Reports — those are end-user bugs from your app. Billing questions go to Billing support.'
        }
        helpFlowPath="/feedback"
      >
        {/* The status panel below says how fresh the page is; with nothing sent there is no such panel. */}
        {nothingSent && (
          <span className="hidden sm:inline-flex">
            <FreshnessPill at={statsFetchedAt} isValidating={statsValidating || ticketsQuery.isValidating} />
          </span>
        )}
        {/* Nothing sent yet: the empty state below carries both actions. */}
        {!nothingSent && (
        <>
        <PhoneLead>
        <Btn kind="open" size="sm" className="whitespace-nowrap" onClick={() => openFeedback('bug')}>
          Report a bug
        </Btn>
        </PhoneLead>
        <span className="hidden sm:inline-flex" data-testid="feedback-header-feature">
          <Btn kind="open" size="sm" variant="ghost" className="whitespace-nowrap" onClick={() => openFeedback('feature')}>
            Request feature
          </Btn>
        </span>
        <span className="sm:hidden" data-testid="feedback-header-more">
          <MoreActionsMenu
            label="Help & support"
            testId="feedback-more"
            actions={[{ key: 'feature', label: 'Request feature', onSelect: () => openFeedback('feature'), testId: 'feedback-more-feature' }]}
          />
        </span>
        </>
        )}
      </PageHeaderBar>
      </div>

      <PanelGroup>
      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            children: (
              <FeedbackStatusBanner
                stats={stats}
                onTab={setActiveTab}
                onRefresh={reloadAll}
                refreshing={statsValidating || ticketsQuery.isValidating}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            show: !nothingSent,
            children: (
              <FeedbackSnapshotStrip
                stats={stats}
                statsFetchedAt={statsFetchedAt}
                statsValidating={statsValidating}
                statLabels={copy?.statLabels}
              />
            ),
          },
        ]}
      />

      {!nothingSent && activeTab === 'overview' && (
        <Section title="Looking for something else?">
          <ul className="flex flex-col gap-1 text-xs text-fg-secondary">
            <li>
              Bugs your own app&apos;s users sent are under{' '}
              <Link to="/reports" className="font-medium text-accent-foreground hover:text-accent">
                Bugs
              </Link>
              .
            </li>
            <li>
              Questions about an invoice go to{' '}
              <Link to="/billing" className="font-medium text-accent-foreground hover:text-accent">
                Billing support
              </Link>
              .
            </li>
            {isSuperAdmin && (
              <li>
                Operators link a ticket to a release when they publish it on{' '}
                <Link to="/releases" className="font-medium text-accent-foreground hover:text-accent">
                  Releases
                </Link>
                .
              </li>
            )}
          </ul>
        </Section>
      )}

      {!nothingSent && (activeTab === 'active' || activeTab === 'shipped' || activeTab === 'all') && (
        <div className="layout-section flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {activeTab === 'all' ? (
              <SegmentedControl
                value={listFilter}
                onChange={(v) => setListFilter(v as ListFilter)}
                options={[
                  { id: 'all', label: 'All types' },
                  { id: 'bug', label: 'Bugs' },
                  { id: 'feature', label: 'Features' },
                ]}
                ariaLabel="Filter ticket type"
                size="sm"
              />
            ) : (
              <h2 className="text-sm font-semibold text-fg">
                {activeTab === 'active' ? 'Open & in progress' : 'Shipped in releases'}
              </h2>
            )}
            <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={reloadAll} loading={ticketsQuery.isValidating}>
              Refresh
            </Btn>
          </div>

          {ticketsQuery.error && (
            <ErrorAlert message={ticketsQuery.error} onRetry={() => ticketsQuery.reload()} />
          )}

          {ticketsQuery.loading && displayTickets.length === 0 && (
            <p className="py-6 text-center text-xs text-fg-secondary">Loading your submissions…</p>
          )}

          {!ticketsQuery.loading && displayTickets.length === 0 && (
            <div className="space-y-3 py-4">
              <EmptySectionMessage
                text={
                  activeTab === 'active'
                    ? 'No active submissions'
                    : activeTab === 'shipped'
                      ? 'Nothing shipped yet'
                      : 'No submissions in this view'
                }
                hint={
                  activeTab === 'shipped'
                    ? 'When we credit your idea in a release, it appears here with a version chip.'
                    : activeTab === 'active'
                      ? 'Everything you sent is closed or shipped.'
                      : 'Nothing of this type yet.'
                }
              />
            </div>
          )}

          {displayTickets.length > 0 && (
            <ListRows aria-label="What you sent">
              {displayTickets.map((t) => (
                <TicketRow
                  key={t.id}
                  ticket={t}
                  projectLabel={projectName(t.project_id)}
                  isCurrentProject={t.project_id === activeProjectId}
                  onOpen={() => setOpenTicketId(t.id)}
                />
              ))}
            </ListRows>
          )}

          {ticketsTotal !== null && ticketPageCount > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule-subtle pt-2 text-xs text-fg-secondary">
              <span className="tabular-nums">
                {ticketPage * TICKETS_PAGE_SIZE + 1}–{Math.min(ticketsTotal, (ticketPage + 1) * TICKETS_PAGE_SIZE)} of {ticketsTotal}
              </span>
              <div className="flex gap-1">
                <Btn kind="open" glyph="none" size="sm" variant="ghost" disabled={ticketPage === 0} onClick={() => setTicketPage((p) => Math.max(0, p - 1))}>
                  Newer
                </Btn>
                <Btn kind="open" glyph="none"
                  size="sm"
                  variant="ghost"
                  disabled={ticketPage + 1 >= ticketPageCount}
                  onClick={() => setTicketPage((p) => p + 1)}
                >
                  Older
                </Btn>
              </div>
            </div>
          )}
        </div>
      )}
      </PanelGroup>

      {nothingSent && (
        <EmptyState
          title="Nothing sent yet"
          description="Send the Mushi Mushi team a bug or an idea. Replies and shipped requests show here. Bugs from your own app's users go to Bugs."
          action={
            <div className="flex flex-wrap gap-2" data-testid="feedback-empty-actions">
              <Btn kind="open" size="sm" className="whitespace-nowrap" onClick={() => openFeedback('bug')}>
                Report a bug
              </Btn>
              <Btn kind="open" size="sm" variant="ghost" className="whitespace-nowrap" onClick={() => openFeedback('feature')}>
                Request feature
              </Btn>
            </div>
          }
        />
      )}

      <SupportTicketDetailModal
        ticket={openTicket}
        projectName={openTicket ? projectName(openTicket.project_id) : ''}
        onClose={closeTicket}
        onChanged={() => {
          closeTicket()
          handleSubmitted()
        }}
      />

      {feedbackOpen && (
        <FeedbackModal
          initialType={feedbackType}
          onClose={() => setFeedbackOpen(false)}
          onSubmitted={handleSubmitted}
        />
      )}
    </div>
  )
}

function TicketRow({
  ticket: t,
  projectLabel,
  isCurrentProject,
  onOpen,
}: {
  ticket: SupportTicket
  projectLabel: string
  isCurrentProject: boolean
  onOpen: () => void
}) {
  const release = releaseForTicket(t)
  const shipped = isShipped(t)
  const reply = hasUnreadReply(t)

  return (
    <ListRow
      // The whole row opens the ticket: the title's button is stretched over it.
      className="relative hover:bg-surface-hover"
      mark={<TicketCategoryIcon category={t.category} />}
      title={
        <button type="button" onClick={onOpen} className="max-w-full truncate text-left after:absolute after:inset-0 max-sm:whitespace-normal" title={t.subject}>
          {t.subject}
        </button>
      }
      sub={
        <span className="max-sm:whitespace-normal">
          {CATEGORY_LABEL[t.category] ?? t.category}
          {' · '}
          <RelativeTime value={t.created_at} />
          {' · '}
          {projectLabel}
          {isCurrentProject && t.project_id ? ' (this app)' : ''}
          {shipped && release ? ` · Shipped in v${release.version}, ${release.title}` : ''}
        </span>
      }
      actions={
        <>
          {reply && (t.status === 'open' || t.status === 'in_progress') && <Badge tone="info">New reply</Badge>}
          <Badge className={TICKET_STATUS_TONE[t.status]}>{TICKET_STATUS_LABEL[t.status]}</Badge>
        </>
      }
    />
  )
}
