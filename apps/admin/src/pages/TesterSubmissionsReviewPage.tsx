/**
 * FILE: apps/admin/src/pages/TesterSubmissionsReviewPage.tsx
 * PURPOSE: Org-scoped reviewer queue for Mushi Bounties tester submissions.
 *
 * OVERVIEW:
 * - Lists pending (or filtered) submissions for the active project
 * - Wires TesterSubmissionCard accept / informative / duplicate / spam actions
 *
 * DEPENDENCIES:
 * - apiFetch, useActiveProjectId, TesterSubmissionCard
 *
 * USAGE:
 * - Route: /rewards/tester-review (protected admin layout)
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useEntitlements } from '../lib/useEntitlements'
import { MayChangeReport } from '../lib/reportWrite'
import { usePublishPageContext } from '../lib/pageContext'
import { plainApiError } from '../lib/humanizeApiError'
import { EmptyState, ErrorAlert, Btn, PageEmpty, PageStatus, PanelGroup, RelativeTime, Section, SegmentedControl, SeverityPill } from '../components/ui'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { GRADE_RULES, TesterStatusChip, TesterSubmissionCard } from '../components/report-detail/TesterSubmissionCard'
import { usePageData } from '../lib/usePageData'
import { listingState, reviewEmptyCopy } from '../components/rewards/rewardsView'
import { BarCell } from '../components/signal/BarCell'
import { shortAge } from '../components/reports/types'

interface QueueItem {
  id: string
  title: string
  description: string | null
  status: 'pending' | 'accepted' | 'informative' | 'duplicate' | 'spam'
  severity: string | null
  points_awarded: number
  tester_handle: string | null
  app_name: string | null
  reviewer_note: string | null
  submitted_at: string
}

type StatusFilter = 'pending' | 'all' | 'accepted'

/** Server page size for GET /v1/admin/tester-submissions. */
export const REVIEW_PAGE_SIZE = 20

/** Pages needed for `total` rows (at least 1). */
export function reviewPageCount(total: number, pageSize = REVIEW_PAGE_SIZE): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / pageSize))
}

export function TesterSubmissionsReviewPage() {
  const projectId = useActiveProjectId()
  const { canEditProject } = useEntitlements()
  const [status, setStatus] = useState<StatusFilter>('pending')
  // The queue used to fetch page 1 only: with more than 20 submissions the
  // badge said "35" while 20 rendered and the rest were unreachable.
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<QueueItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!projectId) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await apiFetch<{ items: QueueItem[]; total: number }>(
        `/v1/admin/tester-submissions?projectId=${encodeURIComponent(projectId)}&status=${status}&page=${page}`,
      )
      if (!res.ok) {
        setError(plainApiError(res.error, 'Could not load submissions.'))
        setItems([])
        setTotal(0)
        return
      }
      setItems(res.data?.items ?? [])
      setTotal(res.data?.total ?? 0)
    } finally {
      setLoading(false)
    }
  }, [projectId, status, page])

  useEffect(() => {
    void load()
  }, [load])

  // A grade moves the row out of the Pending filter; step back if that
  // emptied the last page.
  const pageCount = reviewPageCount(total)
  useEffect(() => {
    if (page > pageCount) setPage(pageCount)
  }, [page, pageCount])

  // TesterSubmissionCard shows its own success toast; a second one here
  // stacked two toasts per grade.
  const handleReviewed = () => {
    void load()
  }

  // Whether testers can reach the app at all: the page used to never say the listing
  // was unpublished, and the Accepted filter told you to "Publish your app" (2026-11-18).
  const listingQuery = usePageData<{ visibility: 'draft' | 'public' | 'paused' } | null>(
    projectId ? `/v1/admin/published-apps/${projectId}` : null,
  )
  const listing = listingQuery.loading ? 'unknown' : listingState(listingQuery.data, listingQuery.error)
  const empty = reviewEmptyCopy(status, listing)
  // Unpublished and empty: the notice says it once; no filter tabs, "0 submissions" chip or
  // second "once your listing is published" line (2026-11-19).
  const quietUnpublished = listing === 'unpublished' && status === 'pending' && total === 0 && !loading && !error

  // The tester who has waited longest comes first, with the page's one filled button; graded ones keep the server's order.
  const shown = status === 'pending' ? [...items].sort((a, b) => a.submitted_at.localeCompare(b.submitted_at)) : items
  const firstPending = shown.find((i) => i.status === 'pending')?.id ?? null
  const waited = (at: string) => Math.max(0, Date.now() - Date.parse(at))
  const longest = Math.max(0, ...items.filter((i) => i.status === 'pending').map((i) => waited(i.submitted_at)))

  const countLabel = `${total} submission${total === 1 ? '' : 's'}`

  usePublishPageContext({
    route: '/rewards/tester-review',
    title: 'Review submissions',
    summary: `${total} ${status === 'all' ? '' : `${status} `}submission${total === 1 ? '' : 's'}`,
    filters: { status, page: String(page) },
  })

  if (!projectId) {
    return (
<NoAppState purpose="review its tester submissions" />
    )
  }

  return (
    <div className={PAGE_CONTENT_STACK}>
      {/* Named like the Bounties button that opens it; the crumb's "Tester rewards" is its parent. */}
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        title="Review submissions"
        strip={
          quietUnpublished ? null : (
            <SegmentedControl
              appearance="tabs"
              size="sm"
              ariaLabel="Submissions to show"
              value={status}
              onChange={(v) => {
                setStatus(v)
                setPage(1)
              }}
              options={[
                { id: 'pending', label: 'Pending' },
                { id: 'accepted', label: 'Accepted' },
                { id: 'all', label: 'All' },
              ]}
            />
          )
        }
        helpTitle="About tester submissions"
        helpWhatIsIt="Org-scoped reviewer queue for bug reports submitted via Mushi Mushi Bounties: accept, mark informative, duplicate, or spam, and award points."
        helpUseCases={[
          'Review pending tester bug reports before points are awarded',
          'Filter by pending, accepted, or all submissions',
          'Link back to Rewards marketplace publishing settings',
        ]}
        helpHowToUse="Filter the queue, expand a submission, and use accept or reject actions. Points are awarded on accept per your Rewards tier rules."
      >
        <Link
          to="/rewards?tab=publishing"
          className="text-xs font-medium text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity shrink-0"
        >
          Thank-you points · Bounties
        </Link>
      </PageHeaderBar>
      </div>

      <ReadOnlyLine />
      {listing === 'unpublished' && (
        <div data-testid="tester-review-unpublished">
          {quietUnpublished ? (
            <PageEmpty
              title="Your listing is not published"
              kind="off"
              sentence="Testers cannot find your app yet, so there is nothing to review."
              action={canEditProject ? <Btn kind="open" variant="primary" to="/rewards?tab=publishing">Publish it on Bounties</Btn> : undefined}
            />
          ) : (
            <PageStatus
              ariaLabel="Listing"
              sentence="Your listing is not published, so no new submissions come in."
              action={canEditProject ? <Btn kind="open" variant="ghost" size="sm" to="/rewards?tab=publishing">Publish it on Bounties</Btn> : undefined}
            />
          )}
        </div>
      )}

      {loading && <TableSkeleton rows={4} />}
      {!loading && error && <ErrorAlert message={error} onRetry={load} />}

      {!loading && !error && items.length === 0 && !quietUnpublished && (
        <EmptyState title={empty.title} description={empty.description} />
      )}

      {!loading && !error && items.length > 0 && (
        <div data-first-section="">
        <PanelGroup>
          <Section title="Submissions" action={<span className="text-sm text-fg-secondary tabular-nums">{countLabel}{status === 'pending' && total > 1 ? ', longest wait first' : ''}</span>}>
            <ul className="flex flex-col divide-y divide-rule-subtle">
              {shown.map((item) => (
                <li key={item.id} className="flex flex-col gap-1.5 py-2.5" data-testid="tester-review-row">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="min-w-0 text-sm font-medium text-fg wrap-break-word">{item.title}</h3>
                    <span className="shrink-0"><TesterStatusChip status={item.status} /></span>
                  </div>
                  {item.description && <p className="max-w-prose text-xs text-fg-secondary line-clamp-4">{item.description}</p>}
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary">
                    {item.severity && <SeverityPill severity={item.severity} />}
                    {item.status === 'pending'
                      ? item.points_awarded > 0 && <span>{item.points_awarded.toLocaleString()} points if accepted</span>
                      : <span>{item.points_awarded.toLocaleString()} points</span>}
                    {item.tester_handle && <span>Tester {item.tester_handle}</span>}
                    {item.app_name && <span>App {item.app_name}</span>}
                    {item.status === 'pending' ? (
                      <BarCell value={waited(item.submitted_at)} max={longest} text={<span className="text-fg">Waits {shortAge(item.submitted_at)}</span>} widthClass="w-24" />
                    ) : <RelativeTime value={item.submitted_at} />}
                  </p>
                  {item.reviewer_note && <p className="text-xs text-fg-secondary">Reviewer note: {item.reviewer_note}</p>}
                  <MayChangeReport value={canEditProject}>
                  <TesterSubmissionCard
                    inQueue
                    first={item.id === firstPending}
                    submission={{
                      id: item.id,
                      status: item.status,
                      points_awarded: item.points_awarded,
                      tester_handle: item.tester_handle,
                      app_name: item.app_name,
                      reviewer_note: item.reviewer_note,
                    }}
                    onReviewed={handleReviewed}
                  />
                  </MayChangeReport>
                </li>
              ))}
            </ul>
            {canEditProject && items.some((i) => i.status === 'pending') && (
              <p className="text-xs text-fg-secondary">Points and reputation are credited at once. {GRADE_RULES}</p>
            )}
          </Section>
        </PanelGroup>
        </div>
      )}

      {!loading && !error && pageCount > 1 && (
        <nav aria-label="Submission pages" className="flex items-center justify-between gap-3 text-xs">
          <span className="text-fg-secondary tabular-nums">
            Showing {(page - 1) * REVIEW_PAGE_SIZE + 1}–{Math.min(page * REVIEW_PAGE_SIZE, total)} of {total}
          </span>
          <div className="flex gap-1.5">
            <Btn kind="open" glyph="none" variant="ghost" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Btn>
            <Btn kind="open" glyph="none" variant="ghost" size="sm" disabled={page >= pageCount} onClick={() => setPage((p) => p + 1)}>
              Next
            </Btn>
          </div>
        </nav>
      )}
    </div>
  )
}
