/**
 * FILE: apps/admin/src/components/feedback/TicketList.tsx
 * PURPOSE: Help & support → All, Active and Shipped: what this account sent, a page of 50 at a time, each
 *          row with its kind, its app, the release that shipped it, and what became of it on a short line:
 *          sent, answered, shipped, each with its date.
 */

import { CATEGORY_LABEL, releaseForTicket, ticketSteps, type SupportTicket } from '../../lib/supportTickets'
import { EmptySectionMessage } from '../report-detail/ReportClassification'
import { TicketCategoryIcon } from '../support/TicketCategoryIcon'
import { StepLine } from '../signal/StepLine'
import { Btn, ErrorAlert, ListRow, ListRows, SegmentedControl } from '../ui'
import type { FeedbackTabId } from './types'

export type ListFilter = 'all' | 'bug' | 'feature'
export const TICKETS_PAGE_SIZE = 50

export function TicketList({ tab, tickets, total, page, onPage, listFilter, onListFilter, query, onRefresh, projectName, activeProjectId, onOpen }: {
  tab: FeedbackTabId
  tickets: readonly SupportTicket[]
  /** How many there are in all; null from an older server. */
  total: number | null
  page: number
  onPage: (page: number) => void
  listFilter: ListFilter
  onListFilter: (filter: ListFilter) => void
  query: { loading: boolean; error: string | null; isValidating: boolean; reload: () => void }
  onRefresh: () => void
  projectName: (id: string | null) => string
  activeProjectId: string | null
  onOpen: (id: string) => void
}) {
  const pageCount = total !== null ? Math.max(1, Math.ceil(total / TICKETS_PAGE_SIZE)) : 1
  return (
    <div className="layout-section flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {tab === 'all' ? (
          <SegmentedControl
            value={listFilter}
            onChange={(v) => onListFilter(v as ListFilter)}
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
            {tab === 'active' ? 'Open & in progress' : 'Shipped in releases'}
          </h2>
        )}
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh} loading={query.isValidating}>
          Refresh
        </Btn>
      </div>

      {query.error && (
        <ErrorAlert message={query.error} onRetry={() => query.reload()} />
      )}

      {query.loading && tickets.length === 0 && (
        <p className="py-6 text-center text-sm text-fg-secondary">Loading your submissions…</p>
      )}

      {!query.loading && !query.error && tickets.length === 0 && (
        <div className="space-y-3 py-4">
          <EmptySectionMessage
            text={
              tab === 'active'
                ? 'No active submissions'
                : tab === 'shipped'
                  ? 'Nothing shipped yet'
                  : 'No submissions in this view'
            }
            hint={
              tab === 'shipped'
                ? 'When we credit your idea in a release, it appears here with a version chip.'
                : tab === 'active'
                  ? 'Everything you sent is closed or shipped.'
                  : 'Nothing of this type yet.'
            }
          />
        </div>
      )}

      {tickets.length > 0 && (
        <ListRows aria-label="What you sent">
          {tickets.map((t) => (
            <TicketRow
              key={t.id}
              ticket={t}
              projectLabel={projectName(t.project_id)}
              isCurrentProject={t.project_id === activeProjectId}
              onOpen={() => onOpen(t.id)}
            />
          ))}
        </ListRows>
      )}

      {total !== null && pageCount > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule-subtle pt-2 text-xs text-fg-secondary">
          <span className="tabular-nums">
            {page * TICKETS_PAGE_SIZE + 1}–{Math.min(total, (page + 1) * TICKETS_PAGE_SIZE)} of {total}
          </span>
          <div className="flex gap-1">
            <Btn kind="open" glyph="none" size="sm" variant="ghost" disabled={page === 0} onClick={() => onPage(Math.max(0, page - 1))}>
              Newer
            </Btn>
            <Btn kind="open" glyph="none"
              size="sm"
              variant="ghost"
              disabled={page + 1 >= pageCount}
              onClick={() => onPage(page + 1)}
            >
              Older
            </Btn>
          </div>
        </div>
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
          {projectLabel}
          {isCurrentProject && t.project_id ? ' (this app)' : ''}
          {release ? ` · Shipped in v${release.version}, ${release.title}` : ''}
        </span>
      }
      meta={<StepLine label="What became of it" steps={ticketSteps(t)} names className="max-sm:pl-6 sm:w-full" />}
    />
  )
}
