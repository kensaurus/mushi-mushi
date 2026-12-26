/**
 * FILE: apps/admin/src/pages/FeedbackPage.tsx
 * PURPOSE: Help & support: what became of the bugs and ideas you sent the Mushi Mushi team. The answer that
 *          waits leads, then every message with its dates: sent, answered, shipped. Tabs: All, Active,
 *          Shipped (`?tab=overview` was one more and opens All).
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
import { type SupportTicket } from '../lib/supportTickets'
import { FeedbackModal } from '../components/FeedbackModal'
import { getMushiSelf, isMushiSelfEnabled, reportMushiBug } from '../lib/mushi-self'
import { SupportTicketDetailModal } from '../components/support/SupportTicketDetailModal'
import { answerWaits, FeedbackLead } from '../components/feedback/FeedbackLead'
import { TicketList, TICKETS_PAGE_SIZE, type ListFilter } from '../components/feedback/TicketList'
import { EMPTY_FEEDBACK_STATS, type FeedbackStats, type FeedbackTabId } from '../components/feedback/types'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PhoneLead } from '../components/phone/PhoneBar'
import { PageState } from '../components/PageState'
import { MoreActionsMenu } from '../components/signal/MoreActionsMenu'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import {
  Btn,
  EmptyState,
  FreshnessPill,
  PanelGroup,
  Section,
  SegmentedControl,
} from '../components/ui'
import { PageLoadError } from '../components/PageLoadError'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'

const FEEDBACK_TABS: Array<{ id: FeedbackTabId; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'shipped', label: 'Shipped' },
]

function isFeedbackTab(value: string | null): value is FeedbackTabId {
  return FEEDBACK_TABS.some((t) => t.id === value)
}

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
  const activeTab: FeedbackTabId = isFeedbackTab(tabParam) ? tabParam : 'all'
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
      if (id === 'all') next.delete('tab')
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

  const countOf: Record<FeedbackTabId, number> = { all: stats.totalTickets, active: stats.activeTickets, shipped: stats.shippedTickets }
  const tabOptions = FEEDBACK_TABS.map((t) => ({ ...t, count: countOf[t.id] > 0 ? countOf[t.id] : undefined }))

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
    return <PageState><PanelSkeleton label="Loading the feedback" inCard={false} /></PageState>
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
            'Read what the team answered, and when',
            'Shipped tab shows release version chips for credited ideas',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          'This is not the same as Reports — those are end-user bugs from your app. Billing questions go to Billing support.'
        }
        helpFlowPath="/feedback"
      >
        {nothingSent && (
          <span className="hidden sm:inline-flex">
            <FreshnessPill at={statsFetchedAt} isValidating={statsValidating || ticketsQuery.isValidating} />
          </span>
        )}
        {/* Nothing sent yet: the empty state below carries both actions. */}
        {!nothingSent && (
        <>
        <PhoneLead>
        <Btn kind="open" size="sm" variant={answerWaits(stats) ? 'ghost' : 'primary'} className="whitespace-nowrap" onClick={() => openFeedback('bug')}>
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
        slots={[{ priority: POSTURE_PRIORITY.status, children: <FeedbackLead stats={stats} onRead={setOpenTicketId} /> }]}
      />

      {!nothingSent && (
        <TicketList
          tab={activeTab}
          tickets={displayTickets}
          total={ticketsQuery.data?.total ?? null}
          page={ticketPage}
          onPage={setTicketPage}
          listFilter={listFilter}
          onListFilter={setListFilter}
          query={ticketsQuery}
          onRefresh={reloadAll}
          projectName={projectName}
          activeProjectId={activeProjectId}
          onOpen={setOpenTicketId}
        />
      )}

      {!nothingSent && activeTab === 'all' && (
        <Section title="Looking for something else?">
          <ul className="flex flex-col gap-1 text-sm text-fg-secondary">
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
