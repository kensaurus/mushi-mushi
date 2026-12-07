/**
 * FILE: apps/admin/src/pages/FeatureBoardPage.tsx
 * PURPOSE: Community-driven feature board — shows all feature-category
 *          support tickets with vote counts, comments, and shipped status.
 *          Members can upvote requests; operators can mark them shipped.
 */

import { useCallback, useMemo, useState } from 'react'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { usePageData } from '../lib/usePageData'
import { usePublishPageContext } from '../lib/pageContext'
import { useToast } from '../lib/toast'
import { apiFetch } from '../lib/supabase'
import { apiErrorText } from '../lib/apiErrorText'
import { isFeatureClosed, isFeatureShipped } from '../lib/featureBoardStatus'
import { PageLoadError } from '../components/PageLoadError'
import { ContainedBlock, InlineProof } from '../components/report-detail/ReportSurface'
import { Modal } from '../components/Modal'
import { FeatureBoardSnapshotStrip } from '../components/feature-board/FeatureBoardSnapshotStrip'
import { type FeatureBoardClientStats } from '../components/feature-board/FeatureBoardStatsTypes'
import {
  Badge,
  Btn,
  Card,
  EmptyState,
  FreshnessPill,
  Loading,
  RelativeTime,
  SegmentedControl,
  Input,
} from '../components/ui'
import { SELECTED_TONE, SELECTED_TONE_IDLE, runStatusChipTone, runStatusTone, chipToneKeyOf } from '../lib/chipTone'

// ── Types ─────────────────────────────────────────────────────────────────────

type TicketStatus = 'open' | 'in_progress' | 'resolved' | 'closed' | 'cancelled'

interface FeatureTicket {
  id: string
  project_id: string
  user_id: string | null
  user_email: string
  subject: string
  body: string
  status: TicketStatus
  plan_id: string | null
  admin_response: string | null
  shipped_in_release_id: string | null
  shipped_at: string | null
  shipped_note: string | null
  created_at: string
  updated_at: string
  vote_count: number
  comment_count: number
  my_vote: boolean
}

interface FeatureComment {
  id: string
  request_id: string
  author_user_id: string | null
  author_email: string
  parent_id: string | null
  body: string
  created_at: string
  updated_at: string
}

type SortKey = 'votes' | 'newest' | 'oldest'
type StatusFilter = 'all' | 'open' | 'shipped'

const STATUS_LABEL: Record<TicketStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Shipped',
  closed: 'Closed',
  cancelled: 'Cancelled',
}

const STATUS_BADGE: Record<TicketStatus, string> = {
  open: runStatusChipTone('open'),
  in_progress: runStatusChipTone('in_progress'),
  resolved: runStatusChipTone('resolved'),
  closed: runStatusChipTone('closed'),
  cancelled: runStatusChipTone('cancelled'),
}

const SORT_OPTIONS: { id: SortKey; label: string }[] = [
  { id: 'votes', label: 'Most voted' },
  { id: 'newest', label: 'Newest' },
  { id: 'oldest', label: 'Oldest' },
]

const FIELD_BASE =
  'w-full bg-surface-raised border border-edge-subtle rounded-sm px-2.5 py-1.5 text-sm text-fg ' +
  'placeholder:text-fg-faint hover:border-edge focus-visible:outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/40 ' +
  'motion-safe:transition-opacity motion-safe:duration-150'

// ── Comment thread ────────────────────────────────────────────────────────────

function CommentThread({
  requestId,
  projectId,
}: {
  requestId: string
  projectId: string
}) {
  const { data, loading, reload } = usePageData<{ comments: FeatureComment[] }>(
    `/v1/admin/feature-board/${requestId}/comments?project_id=${projectId}`,
  )
  const [body, setBody] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const comments = data?.comments ?? []

  const toast = useToast()

  const submit = useCallback(async () => {
    const trimmed = body.trim()
    if (!trimmed || submitting) return
    setSubmitting(true)
    try {
      const res = await apiFetch(`/v1/admin/feature-board/${requestId}/comments?project_id=${projectId}`, {
        method: 'POST',
        body: JSON.stringify({ body: trimmed }),
      })
      if (!res.ok) {
        toast.error('Comment not posted', apiErrorText(res.error, 'Try again in a moment.'))
        return
      }
      setBody('')
      reload()
    } finally {
      setSubmitting(false)
    }
  }, [body, submitting, requestId, projectId, reload, toast])

  if (loading && comments.length === 0) {
    return <Loading text="Loading comments…" />
  }

  return (
    <div className="mt-3 border-t border-edge-subtle pt-3 space-y-2">
      {comments.map((c) => (
        <div key={c.id} className="flex gap-2 text-sm">
          <div className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-medium ${SELECTED_TONE}`}>
            {c.author_email.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="text-xs font-medium text-fg">{c.author_email}</span>
              <RelativeTime value={c.created_at} className="text-xs text-fg-faint" />
            </div>
            <p className="mt-0.5 whitespace-pre-wrap text-sm text-fg-secondary">{c.body}</p>
          </div>
        </div>
      ))}

      <div className="flex gap-2 pt-1">
        <textarea
          // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
          className={`${FIELD_BASE} min-h-[60px] resize-none`}
          placeholder="Add a comment…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              void submit()
            }
          }}
        />
        <Btn kind="send"
          size="sm"
          variant="ghost"
          onClick={submit}
          disabled={!body.trim() || submitting}
          className="self-end"
        >
          {submitting ? 'Posting…' : 'Post'}
        </Btn>
      </div>
    </div>
  )
}

// ── Single ticket row ─────────────────────────────────────────────────────────

function FeatureRow({
  ticket,
  projectId,
  onVote,
  onShip,
  shipPending,
  canShip,
}: {
  ticket: FeatureTicket
  projectId: string
  onVote: (id: string) => Promise<void>
  onShip: (id: string) => void
  shipPending: boolean
  /** False for viewers: the API refuses their ship requests. */
  canShip: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const [voting, setVoting] = useState(false)

  const handleVote = async () => {
    if (voting) return
    setVoting(true)
    try {
      await onVote(ticket.id)
    } finally {
      setVoting(false)
    }
  }

  const isShipped = isFeatureShipped(ticket)
  const isClosed = isFeatureClosed(ticket)

  return (
    <li className="flex gap-3 px-3 py-3 first:pt-2 last:pb-2">
      <Btn
        variant="ghost"
        size="sm"
        onClick={handleVote}
        disabled={voting || (isClosed && !ticket.my_vote)}
        aria-pressed={ticket.my_vote}
        aria-label={ticket.my_vote ? 'Remove your vote' : 'Upvote this request'}
        title={ticket.my_vote ? 'Remove your vote' : 'Upvote this request'}
        className={[
          'flex h-14 w-11 shrink-0 flex-col items-center justify-center gap-0 px-0 py-0',
          ticket.my_vote
            ? SELECTED_TONE
            : SELECTED_TONE_IDLE,
        ].join(' ')}
      >
        <svg
          className="mb-0.5 h-3.5 w-3.5"
          fill={ticket.my_vote ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth={2}
          viewBox="0 0 24 24"
          aria-hidden
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 15l7-7 7 7" />
        </svg>
        <span className="text-xs font-semibold leading-none tabular-nums">{ticket.vote_count}</span>
      </Btn>

      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-sm font-medium leading-snug text-fg">{ticket.subject}</h3>
          <div className="flex shrink-0 items-center gap-1.5">
            {isShipped && ticket.status !== 'resolved' && (
              <Badge tone="ok" className="text-3xs">
                Shipped
              </Badge>
            )}
            <Badge tone={STATUS_BADGE[ticket.status] ? chipToneKeyOf(STATUS_BADGE[ticket.status]) : runStatusTone(ticket.status)}>
              {STATUS_LABEL[ticket.status] ?? ticket.status.replace(/_/g, ' ')}
            </Badge>
          </div>
        </div>

        <InlineProof className="mt-1">
          {ticket.user_email}
          <span aria-hidden className="text-fg-faint">
            {' '}
            ·{' '}
          </span>
          <RelativeTime value={ticket.created_at} />
          {ticket.comment_count > 0 && (
            <>
              <span aria-hidden className="text-fg-faint">
                {' '}
                ·{' '}
              </span>
              <Btn
                variant="ghost"
                size="sm"
                className="inline border-0 bg-transparent shadow-none hover:bg-transparent px-0 py-0 text-accent-foreground hover:text-accent hover:underline"
                onClick={() => setExpanded((v) => !v)}
              >
                {ticket.comment_count} comment{ticket.comment_count !== 1 ? 's' : ''}
              </Btn>
            </>
          )}
        </InlineProof>

        {ticket.body && (
          <p className="mt-1.5 line-clamp-2 whitespace-pre-wrap text-xs leading-relaxed text-fg-muted">
            {ticket.body}
          </p>
        )}

        {ticket.shipped_note && (
          <ContainedBlock tone="ok" className="mt-2 text-2xs">
            <span className="font-medium text-ok-foreground">Shipped note:</span>{' '}
            <span className="text-fg-secondary">{ticket.shipped_note}</span>
          </ContainedBlock>
        )}

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Btn kind="open" glyph="down" size="sm" variant="ghost" onClick={() => setExpanded((v) => !v)}>
            {expanded ? 'Hide comments' : 'Comments'}
            {ticket.comment_count > 0 ? ` (${ticket.comment_count})` : ''}
          </Btn>
          {!isClosed && canShip && (
            <Btn kind="send"
              size="sm"
              variant="ghost"
              onClick={() => onShip(ticket.id)}
              disabled={shipPending}
            >
              {shipPending ? 'Marking…' : 'Mark shipped'}
            </Btn>
          )}
        </div>

        {expanded && <CommentThread requestId={ticket.id} projectId={projectId} />}
      </div>
    </li>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────

export function FeatureBoardPage() {
  const toast = useToast()
  const projectId = useActiveProjectId()
  const [sort, setSort] = useState<SortKey>('votes')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [shipModalId, setShipModalId] = useState<string | null>(null)
  const [shipNote, setShipNote] = useState('')
  const [shipBusy, setShipBusy] = useState(false)

  const {
    data,
    loading,
    error,
    reload,
    lastFetchedAt,
    isValidating,
  } = usePageData<{ tickets: FeatureTicket[]; can_ship?: boolean }>(
    projectId ? `/v1/admin/feature-board?project_id=${projectId}` : null,
  )

  const tickets = data?.tickets ?? []
  // Older API builds do not send can_ship; leave the control on and let the
  // API decide.
  const canShip = data?.can_ship !== false

  const openCount = useMemo(
    () => tickets.filter((t) => t.status === 'open' || t.status === 'in_progress').length,
    [tickets],
  )
  const shippedCount = useMemo(
    () => tickets.filter(isFeatureShipped).length,
    [tickets],
  )
  const totalVotes = useMemo(
    () => tickets.reduce((sum, t) => sum + t.vote_count, 0),
    [tickets],
  )

  const topRequest = useMemo(() => {
    if (tickets.length === 0) return null
    return [...tickets].sort((a, b) => b.vote_count - a.vote_count)[0] ?? null
  }, [tickets])

  const clientStats: FeatureBoardClientStats = useMemo(
    () => ({
      projectId,
      openCount,
      shippedCount,
      totalVotes,
      totalTickets: tickets.length,
      topRequestSubject: topRequest?.subject ?? null,
    }),
    [projectId, openCount, shippedCount, totalVotes, tickets.length, topRequest?.subject],
  )

  const filtered = useMemo(() => {
    let list = tickets

    if (statusFilter === 'open') {
      list = list.filter((t) => t.status === 'open' || t.status === 'in_progress')
    } else if (statusFilter === 'shipped') {
      list = list.filter(isFeatureShipped)
    }

    if (search.trim()) {
      const q = search.toLowerCase()
      list = list.filter(
        (t) =>
          t.subject.toLowerCase().includes(q) ||
          t.body.toLowerCase().includes(q) ||
          t.user_email.toLowerCase().includes(q),
      )
    }

    return [...list].sort((a, b) => {
      if (sort === 'votes') return b.vote_count - a.vote_count
      if (sort === 'newest')
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      return new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    })
  }, [tickets, sort, search, statusFilter])
  const boardEmpty = !loading && !error && tickets.length === 0

  const handleVote = useCallback(
    async (id: string) => {
      if (!projectId) return
      try {
        const res = await apiFetch(`/v1/admin/feature-board/${id}/vote?project_id=${projectId}`, {
          method: 'POST',
        })
        if (!res.ok) {
          toast.error('Vote not saved', apiErrorText(res.error, 'Try again in a moment.'))
          return
        }
        reload()
      } catch {
        toast.error('Vote not saved', 'Check your connection and try again.')
      }
    },
    [projectId, reload, toast],
  )

  const requestShip = useCallback((id: string) => {
    setShipNote('')
    setShipModalId(id)
  }, [])

  const cancelShip = useCallback(() => {
    if (shipBusy) return
    setShipModalId(null)
    setShipNote('')
  }, [shipBusy])

  const confirmShip = useCallback(async () => {
    if (!shipModalId || !projectId) return
    setShipBusy(true)
    try {
      const res = await apiFetch(`/v1/admin/feature-board/${shipModalId}/ship?project_id=${projectId}`, {
        method: 'POST',
        body: JSON.stringify({ note: shipNote.trim() || null }),
      })
      if (!res.ok) {
        toast.error('Not marked shipped', apiErrorText(res.error, 'Try again in a moment.'))
        return
      }
      toast.success('Marked shipped', 'The requester sees it, with your note, on their Support page.')
      setShipModalId(null)
      setShipNote('')
      reload()
    } catch {
      toast.error('Not marked shipped', 'Check your connection and try again.')
    } finally {
      setShipBusy(false)
    }
  }, [shipModalId, shipNote, projectId, reload, toast])

  usePublishPageContext({
    route: '/feature-board',
    title: 'Feature board',
    summary: `${tickets.length} requests · ${openCount} open · ${totalVotes} votes`,
    filters: { project_id: projectId ?? undefined, status: statusFilter, sort },
    questions: [
      'Which feature request has the most votes?',
      'What shipped recently on the feature board?',
    ],
    actions: [{ id: 'feature-board-refresh', label: 'Refresh', hint: 'Reload requests', run: reload }],
  })

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-feature-board">
      <PageHeaderBar
        title="Feature requests"
        helpTitle="About feature requests"
        helpWhatIsIt="Community feature requests from the Feedback form, ranked by votes. Owners, admins and members can mark items shipped; the requester then sees it on their Support page."
        helpUseCases={[
          'See which ideas your users care about most',
          'Upvote requests to signal priority',
          'Mark shipped work and attach a release note',
        ]}
      >
        <FreshnessPill at={lastFetchedAt} isValidating={isValidating} />
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={reload} loading={isValidating}>
          Refresh
        </Btn>
        {/* With no requests the empty state carries the one link to My feedback. */}
        {!boardEmpty && (
          <Btn kind="open" to="/feedback" size="sm" variant="ghost">
            My feedback
          </Btn>
        )}
      </PageHeaderBar>

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            // With no requests the list's empty card says so; the status line
            // said "No feature requests yet." right above it (2026-10-28).
            show: clientStats.totalTickets > 0,
            children: (
              <FeatureBoardSnapshotStrip
                stats={clientStats}
                fetchedAt={lastFetchedAt}
                isValidating={isValidating}
              />
            ),
          },
        ]}
      />

      {!projectId && (
        <EmptyState
          title="Select a project"
          description="Choose a project in the header to load its community feature board."
        />
      )}

      {/* No requests at all (2026-11-18): one plain empty state in the console font. The
          search, status and sort controls had nothing to act on, and the serif hero sat in
          a dashed card inside the list card. */}
      {projectId && boardEmpty && (
        // Round-2 sweep 2026-11-18: the tips were a "/"-bulleted list in
        // monospace (EmptyState's hints), and "My feedback" / "Open My
        // feedback" sat in the header and here. Plain sans steps, one link.
        <EmptyState
          title="No feature requests yet"
          description="Requests your users send from the widget show here, ranked by votes."
          action={
            <div className="space-y-3">
              <ul className="list-disc space-y-0.5 pl-4 text-xs text-fg-muted" data-testid="feature-board-empty-tips">
                <li>One vote per person; click again to take yours back.</li>
                <li>Mark a request shipped when it lands in a release.</li>
              </ul>
              <Btn kind="open" to="/feedback" size="sm">Open My feedback</Btn>
            </div>
          }
        />
      )}

      {projectId && !boardEmpty && (
        <Card className="space-y-3 p-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-48 flex-1">
              <span className="sr-only">Search requests</span>
              <input
                type="search"
                placeholder="Search subject, body, or email…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className={FIELD_BASE}
              />
            </label>

            <SegmentedControl
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { id: 'all', label: 'All', count: tickets.length || undefined },
                { id: 'open', label: 'Open', count: openCount || undefined },
                { id: 'shipped', label: 'Shipped', count: shippedCount || undefined },
              ]}
              ariaLabel="Filter by status"
              size="sm"
              scrollable
            />

            <label className="inline-flex flex-col gap-0.5">
              <span className="text-3xs text-fg-secondary font-semibold">Sort</span>
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as SortKey)}
                className="bg-surface-raised border border-edge-subtle rounded-sm px-2 py-1 text-xs text-fg-secondary hover:border-edge focus-visible:outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/40 motion-safe:transition-opacity motion-safe:duration-150"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {error && <PageLoadError error={error} onRetry={reload} resource="feature requests" />}

          {loading && tickets.length === 0 && (
            <Loading text="Loading feature requests…" />
          )}

          {!loading && filtered.length === 0 && !error && (
            <p className="py-2 text-xs text-fg-muted">
              No matching requests. <span className="text-fg-faint">Try clearing search or switching the status filter.</span>
            </p>
          )}

          {filtered.length > 0 && (
            <ul className="divide-y divide-edge-subtle rounded-sm border border-edge-subtle">
              {filtered.map((ticket) => (
                <FeatureRow
                  key={ticket.id}
                  ticket={ticket}
                  projectId={projectId}
                  onVote={handleVote}
                  onShip={requestShip}
                  shipPending={shipBusy && shipModalId === ticket.id}
                  canShip={canShip}
                />
              ))}
            </ul>
          )}

          {tickets.length > 0 && (
            <InlineProof className="justify-center border-t border-edge-subtle/60 pt-2 tabular-nums">
              {totalVotes} total vote{totalVotes !== 1 ? 's' : ''} across {tickets.length} request
              {tickets.length !== 1 ? 's' : ''}
            </InlineProof>
          )}
        </Card>
      )}

      <Modal
        open={shipModalId !== null}
        onClose={cancelShip}
        title="Mark shipped"
        dismissible={!shipBusy}
        footer={
          <div className="flex justify-end gap-2">
            <Btn kind="quiet" variant="ghost" size="sm" onClick={cancelShip} disabled={shipBusy}>
              Cancel
            </Btn>
            <Btn kind="send"
              variant="success"
              size="sm"
              onClick={() => void confirmShip()}
              loading={shipBusy}
              data-primary
            >
              Mark shipped
            </Btn>
          </div>
        }
      >
        <Input
          label="Shipped note (optional, shown on the requester's Support page)"
          value={shipNote}
          onChange={(e) => setShipNote(e.target.value)}
          placeholder="e.g. Shipped in v1.24"
        />
      </Modal>
    </div>
  )
}
