// mushi-mushi-allowlist: opens with what stopped and where the jobs are, no posture stack (award console 2026-12-25)
/**
 * FILE: apps/admin/src/pages/DLQPage.tsx
 * PURPOSE: Queue + DLQ page. Page-level orchestration only — data loading,
 *          filter routing, retry/flush/recover actions. Visual pieces live in
 *          components/dlq/* so each (KPIs, throughput chart, stage breakdown,
 *          item card) can be reasoned about in isolation.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { apiFetch } from '../lib/supabase'
import { apiErrorText } from '../lib/apiErrorText'
import { useEntitlements } from '../lib/useEntitlements'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { isQueueItemRetryable, parseQueueLaneParam } from '../components/dlq/queueRetry'
import {
  Btn,
  FilterSelect,
  ErrorAlert,
  ListRows,
  PanelGroup,
} from '../components/ui'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { NoAppState } from '../components/NoAppState'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { useToast } from '../lib/toast'
import { sayOutcome } from '../lib/sayOutcome'
import { useFollowRun } from '../lib/useFollowRun'
import { RunLine } from '../components/signal/RunLine'
import { LINK_ACCENT } from '../lib/chipTone'
import { scopedHref } from '../lib/humanPageHints'
import { NumbersUnread } from '../components/ui/numbers-unread'
import { usePageData } from '../lib/usePageData'
import { statsWithProjectPresence } from '../lib/projectPresence'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { QueueWaiting } from '../components/dlq/QueueWaiting'
import { QueueReadout } from '../components/dlq/QueueReadout'
import { EMPTY_QUEUE_STATS, type QueueStats } from '../components/dlq/QueueStatsTypes'
import { QueueThroughputChart } from '../components/dlq/QueueThroughputChart'
import { QueueStageBreakdown } from '../components/dlq/QueueStageBreakdown'
import { QueueItemCard } from '../components/dlq/QueueItemCard'
import {
  STATUS_OPTIONS,
  queueEmptyLine,
  queueStageLabel,
  queueStatusLabel,
  type QueueItem,
  type QueueSummary,
  type StatusFilter,
  type ThroughputDay,
} from '../components/dlq/types'

/** After this long the line says how many jobs still wait. */
const QUEUE_LIMIT_MS = 10 * 60_000

export function DLQPage() {
  const [items, setItems] = useState<QueueItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize] = useState(25)
  const [summary, setSummary] = useState<QueueSummary | null>(null)
  const [throughput, setThroughput] = useState<ThroughputDay[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [retrying, setRetrying] = useState<Record<string, boolean>>({})
  const [flushing, setFlushing] = useState(false)
  const [flushingQueued, setFlushingQueued] = useState(false)
  // Start with `dead_letter` so urgent failures lead. Once the summary loads
  // we fall back to the first non-empty unfinished lane; a healthy pipeline
  // shows the empty state rather than a list of finished jobs.
  // The lane lives in the URL (`?status=`), so banner, chart-menu and
  // cross-page links open the lane they name. Without one, the page picks
  // the first non-empty lane once the summary loads.
  const [searchParams, setSearchParams] = useSearchParams()
  const laneFromUrl = parseQueueLaneParam(searchParams)
  const [autoLane, setAutoLane] = useState<StatusFilter>('dead_letter')
  const filter: StatusFilter = laneFromUrl ?? autoLane
  const setFilter = useCallback(
    (next: StatusFilter) => {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev)
          params.set('status', next)
          params.delete('filter')
          params.delete('tab')
          return params
        },
        { replace: true },
      )
    },
    [setSearchParams],
  )
  const [confirmRetryPage, setConfirmRetryPage] = useState(false)
  const [retryingPage, setRetryingPage] = useState(false)
  const { canEditProject } = useEntitlements()
  const [stage, setStage] = useState<string>('')
  const toast = useToast()
  const {
    data: queueStats,
    error: queueStatsError,
    reload: reloadQueueStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<QueueStats>('/v1/admin/queue/stats')
  // Empty stats say hasAnyProject: false. Painting them while /queue/stats
  // is still in flight shows "No projects — queue empty" over an app that
  // already has jobs. A resolved payload, including a real empty account, wins.
  const stats = statsWithProjectPresence(queueStats, EMPTY_QUEUE_STATS)

  const loadAll = useCallback(async () => {
    setError(false)
    const params = new URLSearchParams({
      status: filter,
      page: String(page),
      pageSize: String(pageSize),
    })
    if (stage) params.set('stage', stage)
    const [itemsRes, sumRes, throughRes] = await Promise.all([
      apiFetch<{ items: QueueItem[]; total: number }>(`/v1/admin/queue?${params}`),
      apiFetch<QueueSummary>('/v1/admin/queue/summary'),
      apiFetch<{ days: ThroughputDay[] }>('/v1/admin/queue/throughput'),
    ])
    if (itemsRes.ok && itemsRes.data) {
      setItems(itemsRes.data.items)
      setTotal(itemsRes.data.total)
    } else {
      setError(true)
    }
    if (sumRes.ok && sumRes.data) setSummary(sumRes.data)
    if (throughRes.ok && throughRes.data) setThroughput(throughRes.data.days)
    reloadQueueStats()
    setLoading(false)
  }, [filter, page, pageSize, stage, reloadQueueStats])

  useEffect(() => {
    setLoading(true)
    loadAll()
  }, [loadAll])

  // Jobs started again here are followed until none waits or runs.
  const left = summary ? (summary.byStatus.pending ?? 0) + (summary.byStatus.running ?? 0) : undefined
  const stoppedNow = { failed: summary?.byStatus.failed ?? 0, gaveUp: summary?.byStatus.dead_letter ?? 0 }
  const stopped = stoppedNow.failed + stoppedNow.gaveUp
  // Parked reports sent on: how many, and what had stopped before, so the end says what this press left behind.
  // `before` is null when nothing was counted yet: then no stopped job is called new.
  const [sentOn, setSentOn] = useState<{ count: number; before: typeof stoppedNow | null } | null>(null)
  const [parkedSaid, setParkedSaid] = useState<{ status: 'idle' | 'failed'; text: string } | null>(null)
  const { state: again, start: startFollowing } = useFollowRun({ mark: left === undefined ? undefined : left === 0 ? 'none' : 'some', read: () => void loadAll(), limitMs: QUEUE_LIMIT_MS })
  const followQueue = (parked: typeof sentOn = null) => {
    setSentOn(parked)
    setParkedSaid(null)
    startFollowing('some')
  }
  const leftWords = left === undefined ? 'Some jobs' : `${left} ${left === 1 ? 'job' : 'jobs'}`
  const sentWords = sentOn ? `${sentOn.count} parked ${sentOn.count === 1 ? 'report was' : 'reports were'} sent on. ` : ''
  const stoppedBefore = sentOn?.before ?? null
  const newlyStopped = stoppedBefore ? Math.max(0, stopped - stoppedBefore.failed - stoppedBefore.gaveUp) : 0

  // Reset to page 1 whenever the filter or stage changes so the user
  // doesn't see "page 4 of nothing" after switching status.
  useEffect(() => {
    setPage(1)
  }, [filter, stage])

  // First time the summary loads, if the default `dead_letter` lane is empty,
  // pivot to the first non-empty unfinished lane. Completed is never picked:
  // finished jobs are not work, and an empty lane says the queue is healthy.
  useEffect(() => {
    if (!summary || laneFromUrl) return
    if ((summary.byStatus.dead_letter ?? 0) > 0) return
    const priority: StatusFilter[] = ['failed', 'pending', 'running']
    const next = priority.find((s) => (summary.byStatus[s] ?? 0) > 0)
    if (next) setAutoLane(next)
  }, [summary, laneFromUrl])

  const onFilterChange = (next: StatusFilter) => {
    setFilter(next)
  }

  // Only failed, dead-letter and stuck jobs can be retried (the API refuses
  // the rest). Bulk retry acts on exactly these.
  const retryableItems = useMemo(() => {
    const now = Date.now()
    return items.filter((item) => isQueueItemRetryable(item, now))
  }, [items])
  const retryableIds = useMemo(() => new Set(retryableItems.map((i) => i.id)), [retryableItems])

  async function retryItem(id: string) {
    setRetrying((r) => ({ ...r, [id]: true }))
    const res = await apiFetch(`/v1/admin/queue/${id}/retry`, { method: 'POST' })
    setRetrying((r) => ({ ...r, [id]: false }))
    if (res.ok) {
      toast.push({ tone: 'success', message: 'Retry scheduled' })
      await loadAll()
      followQueue()
    } else {
      toast.push({ tone: 'error', message: apiErrorText(res.error, 'The job was not retried. Try again in a moment.') })
    }
  }

  async function flushCircuitBreakerQueue() {
    setFlushingQueued(true)
    setParkedSaid(null)
    const before = summary ? stoppedNow : null
    const res = await apiFetch<{ flushed: number; scanned: number }>(
      '/v1/admin/queue/flush-queued',
      { method: 'POST' },
    )
    setFlushingQueued(false)
    if (!res.ok || !res.data) {
      setParkedSaid({ status: 'failed', text: `The parked reports were not sent on. ${apiErrorText(res.error, 'Try again in a moment.')}` })
      return
    }
    await loadAll()
    if (res.data.flushed > 0) followQueue({ count: res.data.flushed, before })
    else setParkedSaid({ status: 'idle', text: 'No report was parked.' })
  }

  async function recoverStranded() {
    setFlushing(true)
    const res = await apiFetch<{ reports: number; queue: number; reconciled: number }>(
      '/v1/admin/queue/recover',
      { method: 'POST' },
    )
    setFlushing(false)
    if (res.ok && res.data) {
      const total = res.data.reports + res.data.queue + res.data.reconciled
      toast.push({
        tone: total > 0 ? 'success' : 'info',
        message:
          total > 0
            ? `${total} started again`
            : 'Nothing had stopped.',
      })
      await loadAll()
      if (total > 0) followQueue()
    } else {
      toast.push({ tone: 'error', message: apiErrorText(res.error, 'They were not started again. Try again in a moment.') })
    }
  }

  async function retryAll(ids: string[] = retryableItems.map((item) => item.id)) {
    if (ids.length === 0) return
    setRetryingPage(true)
    const results = await Promise.all(ids.map((id) => apiFetch(`/v1/admin/queue/${id}/retry`, { method: 'POST' }).catch(() => null)))
    setRetryingPage(false)
    setConfirmRetryPage(false)
    const left = ids.filter((_, i) => !results[i]?.ok)
    const ok = ids.length - left.length
    sayOutcome(toast, {
      total: ids.length,
      left: left.length,
      done: `Started ${ok} ${ok === 1 ? 'job' : 'jobs'} again`,
      part: `Started ${ok} of ${ids.length} jobs again`,
      none: ids.length === 1 ? 'The job was not started again' : 'No job was started again',
      why: `${left.length} ${left.length === 1 ? 'is' : 'are'} still stopped. ${apiErrorText(results.find((r) => r && !r.ok)?.error, 'Try again in a moment.')}`,
      retry: () => void retryAll(left),
    })
    await loadAll()
    if (ok > 0) followQueue()
  }

  const canRetryPage = !loading && !error && retryableItems.length > 0 && canEditProject
  // The row on top is about the jobs listed: its button tries them again instead of leading to them.
  const listedRetries = canRetryPage && ((filter === 'dead_letter' && stats.deadLetter > 0) || (filter === 'failed' && stats.topPriority === 'failed'))
  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-dlq">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={null}
        title="Processing jobs"

        helpTitle="About Processing jobs"
        helpWhatIsIt="Every report goes through a quick filter, a diagnosis, and (optionally) grading and a fix. This page shows those jobs, what waits, and any job that gave up after its tries."
        helpUseCases={[
          'Spot a stuck stage at a glance via the Backlog by status row',
          'Recover from transient outages (LLM rate limits, network blips) with bulk retry',
          'Audit pipeline health over the last 14 days via the throughput chart',
        ]}
        helpHowToUse="Switch status to find what's failing. Use the stage filter to scope. Try one job again, or all of them once the cause is fixed."
      >
        {/* Refresh sat only in the green banner, which a healthy queue no longer shows. */}
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => void loadAll()} loading={loading} data-testid="dlq-refresh">
          Refresh
        </Btn>
      </PageHeaderBar>
      </div>

      <div data-first-section="">
      <PanelGroup>
      {stats.hasAnyProject ? null : <NoAppState layout="banner" fallback="none" purpose="see the reports waiting to be read" />}

      {canEditProject ? null : <ReadOnlyLine />}

      {!queueStats ? <NumbersUnread what="the queue numbers" failed={queueStatsError != null} onRetry={reloadQueueStats} /> : (
      <QueueWaiting
        stats={stats}
        canEdit={canEditProject}
        retryListed={listedRetries ? { lane: filter as 'dead_letter' | 'failed', label: retryPageLabel(retryableItems.length), onRetry: () => setConfirmRetryPage(true) } : null}
        onSendOn={flushCircuitBreakerQueue}
        sendingOn={flushingQueued}
        onStartAgain={recoverStranded}
        startingAgain={flushing}
      />
      )}

      <RunLine
        testId="queue-run"
        state={parkedSaid ? 'ended' : again}
        running={`${sentWords}${leftWords} waiting or running. This number goes down by itself.`}
        ended={
          parkedSaid ?? (newlyStopped > 0
            ? {
                status: 'failed',
                text: (
                  <>
                    {sentWords}No job waits or runs now. {newlyStopped} more stopped.{' '}
                    <Link to={scopedHref(`/queue?status=${stoppedNow.gaveUp > (stoppedBefore?.gaveUp ?? 0) ? 'dead_letter' : 'failed'}`, stats.projectId)} className={LINK_ACCENT}>Read why</Link>
                  </>
                ),
              }
            : { status: 'idle', text: `${sentWords}${stopped > 0 ? `No job waits or runs now. ${stopped} stopped${stoppedBefore ? ' before that' : ''} and can be tried again.` : 'No job waits or runs now, and none stopped.'}` })
        }
        late={`${sentWords}${sentOn ? 'No end yet after 10 minutes. It may still come. ' : ''}${leftWords} still waiting or running${sentOn ? '' : ' after 10 minutes'}. Pick a status below to see which.`}
      />

      {summary && summary.stages.length > 0 ? (
        <QueueStageBreakdown summary={summary} lane={filter} selectedStage={stage} onPick={(next, nextStage) => { setFilter(next); setStage(nextStage) }} />
      ) : null}

      {/* The filters stand with the jobs they filter. In the page's head they and two unexplained buttons
          took four rows of a phone (review 2026-12-23). */}
      <div className="layout-section flex flex-wrap items-center gap-2" data-testid="queue-jobs-head">
        <h2 className="mr-auto text-sm font-semibold text-fg max-sm:basis-full">
          Jobs {error ? null : <span className="font-normal tabular-nums text-fg-muted">{total}</span>}
        </h2>
        <FilterSelect
          label="statuses"
          value={filter}
          options={STATUS_OPTIONS as unknown as string[]}
          optionLabel={queueStatusLabel}
          onChange={(e) => onFilterChange(e.currentTarget.value as StatusFilter)}
        />
        {summary && summary.stages.length > 0 && (
          <FilterSelect
            label="stages"
            value={stage}
            options={summary.stages}
            optionLabel={queueStageLabel}
            onChange={(e) => setStage(e.currentTarget.value)}
          />
        )}
        {/* One copy: the row on top holds this button while it is about the jobs listed here. */}
        {canRetryPage && !listedRetries ? (
          <Btn kind="run" glyph="refresh" size="sm" variant="ghost" onClick={() => setConfirmRetryPage(true)} data-testid="queue-retry-page">
            {retryPageLabel(retryableItems.length)}
          </Btn>
        ) : null}
      </div>

      {loading ? (
        <TableSkeleton rows={6} columns={4} showFilters label="Loading queue" />
      ) : error ? (
        <ErrorAlert message="Failed to load queue items." onRetry={loadAll} />
      ) : items.length === 0 ? (
        // One line: the quiet line above already says the count; the 3-line card said it again (round 3).
        <p className="text-sm text-fg-secondary" data-testid="queue-empty-line">
          {queueEmptyLine(filter)}
        </p>
      ) : (
        <>
          <ListRows aria-label="Jobs">
            {items.map((item) => (
              <QueueItemCard
                key={item.id}
                item={item}
                retrying={!!retrying[item.id]}
                canRetry={canEditProject && retryableIds.has(item.id)}
                onRetry={() => retryItem(item.id)}
              />
            ))}
          </ListRows>

          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-sm text-fg-secondary tabular-nums">
              Page {page} of {totalPages}
              <span className="flex gap-2">
                <Btn kind="open" glyph="none" size="sm" variant="ghost" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}>Newer</Btn>
                <Btn kind="open" glyph="none" size="sm" variant="ghost" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page >= totalPages}>Older</Btn>
              </span>
            </div>
          )}
        </>
      )}

      <QueueThroughputChart throughput={throughput} />

      <QueueReadout stats={stats} fetchedAt={statsFetchedAt} isValidating={statsValidating || loading} />
      </PanelGroup>
      </div>

      {confirmRetryPage && (
        <RetryPageDialog
          count={retryableItems.length}
          loading={retryingPage}
          onConfirm={() => void retryAll()}
          onCancel={() => {
            if (!retryingPage) setConfirmRetryPage(false)
          }}
        />
      )}
    </div>
  )
}

/** "Try all 4 again": the jobs on this page of the list. */
function retryPageLabel(count: number): string {
  return count === 1 ? 'Try it again' : `Try these ${count} again`
}

function RetryPageDialog({
  count,
  loading,
  onConfirm,
  onCancel,
}: {
  count: number
  loading: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <ConfirmDialog confirmKind="run"
      title={`Retry ${count} job${count === 1 ? '' : 's'}?`}
      body="Each of these jobs runs again from the start, which diagnoses its report again. Fix the cause of the failure first, or they will fail again."
      confirmLabel={`Retry ${count}`}
      cancelLabel="Cancel"
      loading={loading}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  )
}
