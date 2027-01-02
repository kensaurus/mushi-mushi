/**
 * FILE: apps/admin/src/pages/FixesPage.tsx
 * PURPOSE: V5.3 §2.10 + §2.18 — the list of fixes.
 *          Page-level orchestration only: data loading, polling, retries.
 *          ADR 0069 ("Fixes is a list of fixes"): the page leads with one
 *          line saying what needs you, the fixes ready to merge (only when
 *          there are any), the running requests, then the list, one action
 *          per row. The operator machinery (release train, merge queue with
 *          "Decide for me", stopped reasons, requests stopped without a PR,
 *          the code-index warning) sits in one collapsed "Automation"
 *          section that remembers whether it was open.
 *          Presentation lives in components/fixes/* so each piece (KPIs,
 *          recommendation banner, in-flight list, per-fix card) can evolve
 *          and be reasoned about in isolation.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { useRealtimeReload } from '../lib/realtime'
import { usePublishPageContext } from '../lib/pageContext'
import { usePlatformIntegrations } from '../lib/usePlatformIntegrations'
import { pluralize, pluralizeWithCount } from '../lib/format'
import { Btn, Card, DisclosurePanel, SegmentedControl, ErrorAlert, FreshnessPill, PanelGroup, SelectField } from '../components/ui'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { EmptySectionMessage } from '../components/report-detail/ReportClassification'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { ActiveFiltersRail, type ActiveFilter } from '../components/ActiveFiltersRail'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { useToast } from '../lib/toast'
import { apiErrorText } from '../lib/apiErrorText'
import { sayOutcome } from '../lib/sayOutcome'
import { claimBatchProof } from '../lib/personProof'
import { useVerifyItsYou } from '../components/security/VerifyItsYouDialog'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { FIX_VIEWER_LINE, useFixGate } from '../lib/fixGate'
import { codeIndexUseOf, type CodeIndexUse } from '../lib/codebaseCoverage'
import type { FixTimelineEvent } from '../components/FixGitGraph'
import { FixRecommendation } from '../components/fixes/FixRecommendation'
import { InflightDispatches } from '../components/fixes/InflightDispatches'
import { StatusMark } from '../components/signal/StatusMark'
import { VitalText } from '../components/signal/VitalText'
import { FixesTable } from '../components/fixes/FixesTable'
import { WhoPaysField } from '../components/fixes/WhoPaysField'
import { FixBulkActionBar } from '../components/fixes/FixBulkActionBar'
import { canMergeFix, isFixMerged, mergeFixAttempt } from '../lib/mergeFix'
import { queueMerges } from '../lib/mergeQueue'
import { MergeQueuePanel } from '../components/fixes/MergeQueuePanel'
import { QualityGateSettings } from '../components/fixes/QualityGateSettings'
import { useScrollToHash } from '../lib/useScrollToHash'
import { BugGuardsTile } from '../components/fixes/BugGuardsTile'
import { heldReasonOf } from '../lib/heldReason'
import { failureCause, fixCauseLabel, fixReportLabel, needsAttention, retryCandidates } from '../lib/fixReportTruth'
import {
  RETRY_AGENT_OPTIONS,
  commonRetryAgent,
  otherRetryAgent,
  retryAgentFor,
  retryDispatchBody,
  type RetryAgent,
} from '../lib/fixRetry'
import type { FixAttempt, DispatchJob, FixSummary } from '../components/fixes/types'
import { FixesStatusBanner } from '../components/fixes/FixesStatusBanner'
import { reconcileFixesStats, stoppedDispatches } from '../lib/fixesBannerReconcile'
import { usePersistentState } from '../lib/usePersistentState'
import { useWhoPays } from '../lib/useWhoPays'
import { FixesPipelineGuide } from '../components/fixes/FixesPipelineGuide'
import { FixesStartCard } from '../components/fixes/FixesStartCard'
import { AgentCreditsOutCard } from '../components/AgentCreditsOutCard'
import { useAgentCredits } from '../lib/agentCredits'
import { FixesSnapshotStrip, fixesStripHasNews } from '../components/fixes/FixesSnapshotStrip'
import { FixesFailedSummary } from '../components/fixes/FixesFailedSummary'
import { EMPTY_FIXES_STATS, type FixesStats } from '../components/fixes/FixesStatsTypes'
import { usePageCopy } from '../lib/copy'
import { countRepoFilters, matchesRepoFilter } from '../lib/repoBranches'
import { ciFailingFromRows } from '../lib/ciFailingCount'
import { fixRowDomId, readFixDeepLinkId } from '../lib/fixDeepLink'
import { newestFailedTry } from '../lib/fixTries'
import { TryLine } from '../components/fixes/TryMarks'
import { usePageData } from '../lib/usePageData'
import { statsWithProjectPresence } from '../lib/projectPresence'
import { trackSelf } from '../lib/track'
import { FixesReadyToMerge, FixesReleaseTrain, FixesStoppedReasons, fixesToQueue } from '../components/fixes/FixesFirstView'
import type { PipelineData } from '../lib/pipeline'
import {
  collectInFlightReportIds,
  inFlightHeadline,
  isLiveFixAttempt,
} from '../lib/countDefinitions'
import { Sign } from '../components/signal/Sign'
interface InventoryActionNode {
  actionNodeId?: string
  id?: string
  actionLabel?: string
  label?: string
  actionDescription?: string | null
  pagePath?: string | null
  storyTitle?: string | null
  expectedOutcome?: Record<string, unknown> | null
  status?: string | null
  metadata?: Record<string, unknown>
}

type StatusBucket = 'all' | 'inflight' | 'pr_open' | 'review_merge' | 'merged' | 'failed'

const STATUS_BUCKETS: { id: StatusBucket; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'inflight', label: 'Running' },
  { id: 'pr_open', label: 'PR open' },
  // Open PRs the review said to merge: the ones waiting on you. Not "Ready to
  // merge": that list also needs the verdict on the latest commit and green CI,
  // so one name would show two counts (ADR 0069 plain words, no model names).
  { id: 'review_merge', label: 'Approved' },
  { id: 'merged', label: 'Shipped' },
  // The same per-report count as the status line's "stopped".
  { id: 'failed', label: 'Stopped' },
]

/** Attempts per request; the list route allows up to 200. */
const FIXES_PAGE_SIZE = 200

type RetryRequest =
  | { kind: 'one'; reportId: string; agent: RetryAgent }
  | { kind: 'all'; agent: RetryAgent }
  | { kind: 'selected'; agent: RetryAgent }
  /** The retryable reports of one stop reason ("Retry 3" beside "Ran out of time"). */
  | { kind: 'list'; fixes: FixAttempt[]; label: string; agent: RetryAgent }

/**
 * The filter a URL asks for. `?tab=pipeline` (the server's in-flight link and
 * old bookmarks, from before the tabs were removed) opens In flight.
 */
function bucketFromUrl(status: string | null, tab: string | null): StatusBucket {
  if (status === 'failed' || status === 'inflight' || status === 'pr_open' || status === 'review_merge' || status === 'merged') return status
  if (!status && tab === 'pipeline') return 'inflight'
  return 'all'
}

/** The one exclusive bucket of an attempt; PR open is matched separately. */
function bucketize(fix: FixAttempt): StatusBucket {
  // Same live statuses as the server In flight card (queued, running,
  // pending and dispatched). A live attempt whose report is already
  // resolved stays here: the row is still queued or running.
  if (isLiveFixAttempt(fix.status)) return 'inflight'
  // "Failed / skipped" holds the latest attempt of each report that is
  // still unfixed after it failed, was skipped (2026-08-16 audit P1-4), or
  // its PR went red / closed unmerged (2026-10-02). Earlier attempts on a
  // report a later PR fixed are history, not failures (glot.it 2026-10-04),
  // so the filter count equals the banner's per-report count.
  if (needsAttention(fix)) return 'failed'
  if (isFixMerged(fix)) return 'merged'
  return 'all'
}

function inStatusBucket(fix: FixAttempt, bucket: StatusBucket): boolean {
  if (bucket === 'all') return true
  // Every attempt with an open PR, whatever CI says: the rule /repo counts by,
  // so "PR open" is the same number on both pages. A red-CI PR is also in Failed.
  if (bucket === 'pr_open') return matchesRepoFilter(fix, 'open')
  if (bucket === 'review_merge') return fix.review_verdict === 'merge' && matchesRepoFilter(fix, 'open')
  return bucketize(fix) === bucket
}

interface CodebaseStats {
  codebase_index_enabled: boolean
  code_index_use?: CodeIndexUse
  indexed_files: number
}

export function FixesPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const activeProjectId = useActiveProjectId()
  // Retry starts a fix: a viewer is told who can, no button (lib/fixGate). Nothing while the role loads.
  const fixGate = useFixGate(activeProjectId)
  const mayStartFix = fixGate === 'can'
  // What a viewer is not offered: picking fixes, merging them, turning on indexing.
  const mayChange = fixGate !== 'viewer'
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null
  const copy = usePageCopy('/fixes')

  const tabParam = searchParams.get('tab')
  const causeFilter = searchParams.get('cause')
  // `?report=<id>` (Voice reports, fixesForReportPath) narrows to one report's attempts.
  const reportFilter = searchParams.get('report')
  const location = useLocation()

  const {
    data: statsData,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<FixesStats>(
    activeProjectId ? '/v1/admin/fixes/stats' : null,
  )
  const serverFixesStats = statsWithProjectPresence(statsData, EMPTY_FIXES_STATS)
  // The release stations, the train and which PRs already sit in the merge
  // queue: the same read as /pipeline, so both pages count alike.
  const { data: pipelineData, reload: reloadPipeline } = usePageData<PipelineData>(
    activeProjectId ? `/v1/admin/pipeline?projectId=${encodeURIComponent(activeProjectId)}` : null,
  )

  // Latest page (refreshed by realtime) plus older pages loaded on request,
  // so every attempt is reachable instead of the first 50 (console QA 91).
  const [latestFixes, setLatestFixes] = useState<FixAttempt[]>([])
  const [olderFixes, setOlderFixes] = useState<FixAttempt[]>([])
  const [fixesTotal, setFixesTotal] = useState<number | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const fixes = useMemo(() => {
    if (olderFixes.length === 0) return latestFixes
    const seen = new Set(latestFixes.map((f) => f.id))
    return [...latestFixes, ...olderFixes.filter((f) => !seen.has(f.id))]
  }, [latestFixes, olderFixes])
  const [codebaseStats, setCodebaseStats] = useState<CodebaseStats | null>(null)
  const [dispatches, setDispatches] = useState<DispatchJob[]>([])
  // The banner and snapshot must agree with the stopped-dispatch cards they
  // sit above (audit 2026-10-20, B3): reconcile server stats with the list.
  const fixesStats = useMemo(() => reconcileFixesStats(serverFixesStats, dispatches), [serverFixesStats, dispatches])
  const [summary, setSummary] = useState<FixSummary | null>(null)
  const [timelines, setTimelines] = useState<Record<string, FixTimelineEvent[]>>({})
  const [baseBranches, setBaseBranches] = useState<Record<string, string | null>>({})
  const [inventoryActions, setInventoryActions] = useState<Record<string, InventoryActionNode | null>>({})
  const [loading, setLoading] = useState(true)
  const [isValidating, setIsValidating] = useState(true)
  const [lastFetchedAt, setLastFetchedAt] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [retryingAll, setRetryingAll] = useState(false)
  // Every retry spends LLM budget, so each one goes through a confirm that
  // also picks the agent (console QA 96, 241).
  const [retryRequest, setRetryRequest] = useState<RetryRequest | null>(null)
  const retryAgent = retryRequest?.agent
  const who = useWhoPays({ open: retryRequest !== null, projectId: activeProjectId, agent: retryAgent === 'cursor_cloud' ? 'cursor_cloud' : retryAgent === 'auto' ? 'project' : 'other' })
  // Bulk selection on the Attempts tab. Set of fix_attempt ids.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkProgress, setBulkProgress] = useState<string | null>(null)
  const [bulkMergeConfirm, setBulkMergeConfirm] = useState(false)
  // Why each PR of a "Merge now" did not merge, kept on the page (a toast
  // with only a count hid which PR failed and why).
  const [mergeFailures, setMergeFailures] = useState<Array<{ fix: FixAttempt; reason: string }>>([])
  const [queueRefresh, setQueueRefresh] = useState(0)
  const urlStatus = searchParams.get('status')
  const urlBucket = bucketFromUrl(urlStatus, tabParam)
  const [statusBucket, setStatusBucket] = useState<StatusBucket>(urlBucket)
  const toast = useToast()
  const proof = useVerifyItsYou()

  useEffect(() => {
    setStatusBucket(urlBucket)
  }, [urlBucket])
  // Guard refs prevent overlapping polls and post-unmount state writes —
  // both happen often in StrictMode dev because effects mount twice.
  const inFlightRef = useRef(false)
  const cancelledRef = useRef(false)
  // The app the list belongs to. These reads take the app from the request
  // headers, so a load started for one app must never land on another
  // (2026-11-16: switching glot.it → mushi-mushi kept glot.it's 629 fixes).
  const projectRef = useRef(activeProjectId)
  projectRef.current = activeProjectId
  const loadedProjectRef = useRef<string | null>(null)

  const loadFixes = useCallback(async () => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    const forProject = projectRef.current
    setError(false)
    setIsValidating(true)
    try {
      const [fixRes, dispRes, sumRes] = await Promise.all([
        // This app's attempts only: without project_id the list was the newest
        // attempts of every app, so "PR open" counted other apps (2026-11-28).
        apiFetch<{ fixes: FixAttempt[]; total?: number }>(
          `/v1/admin/fixes?limit=${FIXES_PAGE_SIZE}${forProject ? `&project_id=${encodeURIComponent(forProject)}` : ''}`,
        ),
        apiFetch<{ dispatches: DispatchJob[] }>('/v1/admin/fixes/dispatches'),
        apiFetch<FixSummary>('/v1/admin/fixes/summary'),
      ])
      if (cancelledRef.current) return
      // The app changed while this load ran: drop it, the reload below follows.
      if (projectRef.current !== forProject) return
      loadedProjectRef.current = forProject ?? null
      if (fixRes.ok && fixRes.data) {
        setLatestFixes(fixRes.data.fixes)
        setFixesTotal(typeof fixRes.data.total === 'number' ? fixRes.data.total : null)
      } else setError(true)
      if (dispRes.ok && dispRes.data) setDispatches(dispRes.data.dispatches)
      if (sumRes.ok && sumRes.data) setSummary(sumRes.data)
      if (!cancelledRef.current) setLastFetchedAt(new Date().toISOString())
    } catch {
      if (!cancelledRef.current) setError(true)
    } finally {
      inFlightRef.current = false
      if (!cancelledRef.current) {
        setLoading(false)
        setIsValidating(false)
        // The app changed while this load ran: load the new one now.
        if (projectRef.current !== forProject) void loadFixesRef.current()
      }
    }
  }, [])
  const loadFixesRef = useRef(loadFixes)
  loadFixesRef.current = loadFixes

  const loadOlderFixes = useCallback(async () => {
    setLoadingOlder(true)
    try {
      const res = await apiFetch<{ fixes: FixAttempt[]; total?: number }>(
        `/v1/admin/fixes?limit=${FIXES_PAGE_SIZE}&offset=${fixes.length}${projectRef.current ? `&project_id=${encodeURIComponent(projectRef.current)}` : ''}`,
      )
      if (res.ok && res.data) {
        const page = res.data.fixes
        setOlderFixes((prev) => {
          const seen = new Set(prev.map((f) => f.id))
          return [...prev, ...page.filter((f) => !seen.has(f.id))]
        })
        if (typeof res.data.total === 'number') setFixesTotal(res.data.total)
      } else {
        toast.push({ tone: 'error', message: res.error?.message ?? "Couldn't load older attempts. Try again." })
      }
    } finally {
      setLoadingOlder(false)
    }
  }, [fixes.length, toast])

  // Codebase-index state drives the "you'll get stub PRs" banner. Loaded
  // once per project switch; cheap single-row + count read on the backend.
  useEffect(() => {
    if (!activeProjectId) {
      setCodebaseStats(null)
      return
    }
    let cancelled = false
    apiFetch<CodebaseStats>(`/v1/admin/projects/${activeProjectId}/codebase/stats`)
      .then((res) => {
        if (cancelled) return
        if (res.ok && res.data) setCodebaseStats(res.data)
      })
      .catch(() => { /* banner just won't render — not fatal */ })
    return () => { cancelled = true }
  }, [activeProjectId])

  useEffect(() => {
    cancelledRef.current = false
    void loadFixes()
    return () => {
      cancelledRef.current = true
    }
  }, [loadFixes])

  // Switching apps: clear the old app's rows at once (never show them under the
  // new app's name), then load the new app's.
  useEffect(() => {
    if (loadedProjectRef.current === null || loadedProjectRef.current === activeProjectId) return
    setLatestFixes([])
    setOlderFixes([])
    setFixesTotal(null)
    setDispatches([])
    setSummary(null)
    setLoading(true)
    void loadFixes()
  }, [activeProjectId, loadFixes])

  // Realtime replaces the 5s poll. `fix_attempts` flips when an agent
  // moves through queued → running → succeeded/failed; `fix_events` fires
  // on every downstream GitHub webhook (push, pull_request, check_run).
  // We debounce because a single PR merge commonly emits 3–4 events within
  // the same second — collapsing them into one refresh keeps the list
  // stable for users who are reading while things land.
  // Only this app's rows (P1.10): unscoped, it woke on every project's fix events.
  const { channelState } = useRealtimeReload(['fix_attempts', 'fix_events', 'fix_dispatch_jobs'], () => {
    if (cancelledRef.current) return
    void loadFixes()
  }, { projectId: activeProjectId, enabled: Boolean(activeProjectId) })

  // Lazily fetch the per-fix PDCA timeline only once a card is expanded.
  // Cached by fix.id so re-opening is instant; refetched if status flips so
  // running fixes get a live update without polling every fix on the page.
  useEffect(() => {
    if (!expanded) return
    let cancelled = false
    apiFetch<{ events: FixTimelineEvent[]; base_branch?: string | null }>(`/v1/admin/fixes/${expanded}/timeline`)
      .then((res) => {
        if (cancelled) return
        if (res.ok && res.data) {
          const data = res.data
          setTimelines((prev) => ({ ...prev, [expanded]: data.events }))
          setBaseBranches((prev) => ({ ...prev, [expanded]: data.base_branch ?? null }))
        }
      })
      .catch(() => {
        /* timeline is best-effort; the card still renders without it */
      })
    return () => {
      cancelled = true
    }
  }, [expanded, fixes])

  // Lazily fetch the inventory action node when a fix with an anchor is expanded.
  // Cached by action node ID so re-opening any fix pointing to the same action
  // is instant. Null sentinel prevents re-fetching nodes that returned 404.
  //
  // The /v1/admin/graph/node/:nodeId endpoint returns { node: {...} } — we
  // unwrap to the inner node so callers don't have to know about the envelope.
  useEffect(() => {
    if (!expanded) return
    const fix = fixes.find((f) => f.id === expanded)
    const nodeId = fix?.inventory_action_node_id
    if (!nodeId) return
    if (inventoryActions[nodeId] !== undefined) return
    let cancelled = false
    apiFetch<{ node: InventoryActionNode }>(`/v1/admin/graph/node/${nodeId}`)
      .then((res) => {
        if (cancelled) return
        const node = res.ok && res.data?.node ? res.data.node : null
        setInventoryActions((prev) => ({ ...prev, [nodeId]: node }))
      })
      .catch(() => {
        setInventoryActions((prev) => ({ ...prev, [nodeId]: null }))
      })
    return () => {
      cancelled = true
    }
  }, [expanded, fixes, inventoryActions])

  const platform = usePlatformIntegrations()

  // One entry per still-unfixed report a retry can clear now — never an
  // attempt on a report a merged PR already fixed (server-derived flag).
  const agentCredits = useAgentCredits()
  // Out of credits: nothing is retryable, every retry hits the same empty account.
  const failedFixes = useMemo(() => (agentCredits.state?.out ? [] : retryCandidates(fixes)), [fixes, agentCredits.state?.out])

  // Pre-bucket every fix once so the segmented filter and the per-bucket
  // counts in the segmented control stay in sync without re-scanning the
  // list per render. closes the missing FixesPage status
  // filter finding.
  // The list's scope: every loaded attempt, or one report's (`?report=`), so
  // the filter counts always count the rows the list can show.
  const scopedFixes = useMemo(
    () => (reportFilter ? fixes.filter((f) => f.report_id === reportFilter) : fixes),
    [fixes, reportFilter],
  )
  const bucketCounts = useMemo(() => {
    const counts: Record<StatusBucket, number> = { all: 0, inflight: 0, pr_open: 0, review_merge: 0, merged: 0, failed: 0 }
    for (const f of scopedFixes) {
      for (const b of STATUS_BUCKETS) if (inStatusBucket(f, b.id)) counts[b.id] += 1
    }
    return counts
  }, [scopedFixes])

  // Open PRs and green CI per attempt, by the rule /repo uses, so the snapshot
  // tiles show the same numbers as Pull requests.
  const prCounts = useMemo(() => countRepoFilters(fixes), [fixes])
  const snapshotStats = useMemo(
    () => ({ ...fixesStats, prsOpen: prCounts.open, prsCiPassing: prCounts.ci_passing }),
    [fixesStats, prCounts],
  )

  // "Most common: …" for the failed banner, from the same per-report rows.
  const causeSummary = useMemo(() => {
    const counts = new Map<string, number>()
    for (const f of fixes) {
      if (!needsAttention(f)) continue
      const cause = failureCause(f)
      counts.set(cause, (counts.get(cause) ?? 0) + 1)
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([cause, n]) => `${fixCauseLabel(cause)} (${n})`)
      .join(', ')
  }, [fixes])

  // "Common causes" chips narrow the failed list to one cause (console QA 93).
  const visibleFixes = useMemo(() => {
    const inBucket = statusBucket === 'all' ? scopedFixes : scopedFixes.filter((f) => inStatusBucket(f, statusBucket))
    if (!causeFilter || statusBucket !== 'failed') return inBucket
    return inBucket.filter((f) => failureCause(f) === causeFilter)
  }, [scopedFixes, statusBucket, causeFilter])

  const reviewFailedCause = useCallback(
    (category: string) => {
      const next = new URLSearchParams(searchParams)
      next.delete('tab')
      next.set('status', 'failed')
      if (category) next.set('cause', category)
      else next.delete('cause')
      setSearchParams(next, { replace: true, preventScrollReset: true })
      setStatusBucket('failed')
    },
    [searchParams, setSearchParams],
  )
  const clearCause = useCallback(() => {
    const next = new URLSearchParams(searchParams)
    next.delete('cause')
    setSearchParams(next, { replace: true, preventScrollReset: true })
  }, [searchParams, setSearchParams])
  const clearReport = useCallback(() => {
    const next = new URLSearchParams(searchParams)
    next.delete('report')
    setSearchParams(next, { replace: true, preventScrollReset: true })
  }, [searchParams, setSearchParams])

  /** Opens one try in the list: in the visible filter, unfolded and in sight. */
  const showTry = useCallback((target: FixAttempt) => {
    if (!visibleFixes.some((f) => f.id === target.id)) setStatusBucket('all')
    setExpanded(target.id)
    let tries = 0
    const scroll = () => {
      const row = document.getElementById(fixRowDomId(target.id))
      if (row) row.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
      else if (++tries < 10) window.setTimeout(scroll, 50)
    }
    window.setTimeout(scroll, 0)
  }, [visibleFixes])
  // The page's first step: the newest try that failed on a bug nobody has fixed since.
  const failedTry = useMemo(() => newestFailedTry(scopedFixes), [scopedFixes])

  // A link to one fix (command palette, Activity drawer, Ask Mushi, Slack):
  // make sure the fix is in the visible filter, expand it and
  // scroll to it. Once per id, so the user can collapse it afterwards. The
  // hash form `#fix-<id>` (failed-alert previews) lands here too.
  const deepLinkFixId = readFixDeepLinkId(searchParams, location.hash)
  const handledDeepLinkRef = useRef<string | null>(null)
  useEffect(() => {
    if (!deepLinkFixId || loading || error) return
    if (handledDeepLinkRef.current === deepLinkFixId) return
    handledDeepLinkRef.current = deepLinkFixId
    const target = fixes.find((f) => f.id === deepLinkFixId)
    if (!target) {
      toast.info(
        "That fix is not in this project's recent fixes.",
        'It may belong to another app. Pick that app in the app list, or open it from its report.',
      )
      return
    }
    showTry(target)
  }, [deepLinkFixId, loading, error, fixes, showTry, toast])

  // (Page context publish moved below retryAllFailed so the action
  // closures bind to the live function reference without TDZ issues.)

  // Capped at 12 entries so a freshly-loaded list of 100+ fixes still finishes
  // its entrance animation in well under half a second
  // Optimistic-only dispatch rows: inserted synchronously when the user
  // clicks retry so the InflightDispatches panel updates within a frame
  // instead of waiting for the POST + realtime round-trip (typically
  // 300–800ms). Each optimistic row has an `optimistic_` id prefix so
  // `mergeDispatches` below can tell it apart from real ones returned by
  // the server and swap it out once the backend confirms. Failed POSTs
  // also flip the row to status=failed so the user sees why.
  const [optimisticDispatches, setOptimisticDispatches] = useState<DispatchJob[]>([])

  const pushOptimistic = useCallback((reportId: string): string => {
    const id = `optimistic_${reportId}_${Date.now().toString(36)}`
    setOptimisticDispatches((prev) => [
      {
        id,
        project_id: activeProjectId ?? 'unknown',
        report_id: reportId,
        status: 'queued',
        created_at: new Date().toISOString(),
      },
      ...prev,
    ])
    return id
  }, [activeProjectId])

  const settleOptimistic = useCallback((id: string, outcome: 'ok' | 'error', message?: string) => {
    if (outcome === 'ok') {
      // Drop immediately — loadFixes will replace it with the real row.
      setOptimisticDispatches((prev) => prev.filter((d) => d.id !== id))
      return
    }
    setOptimisticDispatches((prev) =>
      prev.map((d) =>
        d.id === id ? { ...d, status: 'failed' as const, error: message, finished_at: new Date().toISOString() } : d,
      ),
    )
    // Clear failed optimistic rows after a short grace period so the panel
    // doesn't accumulate stale error rows if the user ignores them.
    setTimeout(() => {
      setOptimisticDispatches((prev) => prev.filter((d) => d.id !== id))
    }, 8000)
  }, [])

  const retryOne = useCallback(
    async (reportId: string, agent: RetryAgent, payer?: string) => {
      const optimisticId = pushOptimistic(reportId)
      const res = await apiFetch('/v1/admin/fixes/dispatch', {
        method: 'POST',
        body: retryDispatchBody(reportId, activeProjectId, agent, payer),
      })
      if (res.ok) {
        trackSelf('fix_dispatched', { report_id: reportId, agent: agent === 'auto' ? 'default' : agent })
        toast.push({ tone: 'success', message: 'Fix sent again' })
        settleOptimistic(optimisticId, 'ok')
        void loadFixes()
      } else {
        toast.push({ tone: 'error', message: res.error?.message ?? 'Could not send the fix again' })
        settleOptimistic(optimisticId, 'error', res.error?.message)
      }
    },
    [activeProjectId, loadFixes, pushOptimistic, settleOptimistic, toast],
  )

  /** Open the retry confirm for one report, defaulting to its last agent. */
  const requestRetryOne = useCallback(
    (reportId: string) => {
      const last = fixes.find((f) => f.report_id === reportId && f.is_latest_attempt) ?? fixes.find((f) => f.report_id === reportId)
      setRetryRequest({ kind: 'one', reportId, agent: retryAgentFor(last?.agent) })
    },
    [fixes],
  )

  /** Sends each fix again, and says which ones did not go; "Try again" sends only those. */
  const sendAgain = useCallback(async function send(list: FixAttempt[], agent: RetryAgent, payer?: string): Promise<void> {
    const sent = list.map((f) => ({ fix: f, id: pushOptimistic(f.report_id) }))
    const results = await Promise.all(
      sent.map(({ fix }) =>
        apiFetch('/v1/admin/fixes/dispatch', {
          method: 'POST',
          body: retryDispatchBody(fix.report_id, activeProjectId, agent, payer),
        }).catch(() => null),
      ),
    )
    results.forEach((r, i) => {
      const { fix, id } = sent[i]!
      if (r?.ok) trackSelf('fix_dispatched', { report_id: fix.report_id, agent: agent === 'auto' ? 'default' : agent })
      settleOptimistic(id, r?.ok ? 'ok' : 'error', r ? r.error?.message : 'Request failed')
    })
    const left = list.filter((_, i) => !results[i]?.ok)
    const ok = list.length - left.length
    sayOutcome(toast, {
      total: list.length,
      left: left.length,
      done: `Sent ${ok} ${pluralize(ok, 'fix', 'fixes')} again`,
      part: `Sent ${ok} of ${list.length} fixes again`,
      none: list.length === 1 ? 'The fix was not sent' : 'No fix was sent',
      why: `${left.length} ${left.length === 1 ? 'was' : 'were'} not sent. ${apiErrorText(results.find((r) => r && !r.ok)?.error, 'Try again in a moment.')}`,
      retry: () => void send(left, agent, payer),
    })
    void loadFixes()
  }, [activeProjectId, loadFixes, pushOptimistic, settleOptimistic, toast])

  const retryReports = useCallback(async (list: FixAttempt[], agent: RetryAgent, payer?: string) => {
    if (list.length === 0) return
    setRetryingAll(true)
    await sendAgain(list, agent, payer)
    setRetryingAll(false)
  }, [sendAgain])
  const retryAllFailed = useCallback((agent: RetryAgent, payer?: string) => retryReports(failedFixes, agent, payer), [retryReports, failedFixes])

  // ── Bulk selection ────────────────────────────────────────────────────────
  // Drop ids that have scrolled out of existence (e.g. after a reload removed a
  // merged fix) so the selection counts never reference stale rows.
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev
      const live = new Set(fixes.map((f) => f.id))
      let changed = false
      const next = new Set<string>()
      for (const id of prev) {
        if (live.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [fixes])

  useEffect(() => {
    setSelectedIds(new Set())
  }, [statusBucket])

  const activeBucketLabel = useMemo(
    () => (statusBucket === 'all' ? null : STATUS_BUCKETS.find((b) => b.id === statusBucket)?.label),
    [statusBucket],
  )

  const clearSelection = useCallback(() => setSelectedIds(new Set()), [])
  const toggleSelectFix = useCallback((fixId: string, on: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (on) next.add(fixId)
      else next.delete(fixId)
      return next
    })
  }, [])

  // Select-all operates on the *current view* (the active status bucket), and
  // the label communicates that scope explicitly — NN/g guideline for select-all.
  const allVisibleSelected = useMemo(
    () => visibleFixes.length > 0 && visibleFixes.every((f) => selectedIds.has(f.id)),
    [visibleFixes, selectedIds],
  )
  const someVisibleSelected = useMemo(
    () => visibleFixes.some((f) => selectedIds.has(f.id)),
    [visibleFixes, selectedIds],
  )

  const toggleSelectAllVisible = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (visibleFixes.every((f) => next.has(f.id))) {
        for (const f of visibleFixes) next.delete(f.id)
      } else {
        for (const f of visibleFixes) next.add(f.id)
      }
      return next
    })
  }, [visibleFixes])

  // Counts that drive which bulk actions are enabled. Only fixes that are both
  // selected AND actionable count toward each action.
  const selectedFixes = useMemo(
    () => fixes.filter((f) => selectedIds.has(f.id)),
    [fixes, selectedIds],
  )
  const selectedMergeable = useMemo(
    () => selectedFixes.filter((f) => canMergeFix(f) && f.pr_url),
    [selectedFixes],
  )
  const selectedFailed = useMemo(
    () => (agentCredits.state?.out ? [] : retryCandidates(selectedFixes)),
    [selectedFixes, agentCredits.state?.out],
  )
  const selectedMerged = useMemo(
    () => selectedFixes.filter((f) => isFixMerged(f)),
    [selectedFixes],
  )

  // "Merge when ready" (ADR 0041): the server updates each branch, waits for
  // CI and an Opus "merge" on the final commit, then merges, one PR per repo
  // at a time. The default, because merging one PR leaves the others in a
  // repo that requires up-to-date branches behind their base.
  const queueFixes = useCallback(async (toQueue: FixAttempt[]) => {
    if (toQueue.length === 0) return
    // R4-2: one check for the listed fixes makes each merge the person's verified decision, and lets a
    // high-risk fix merge on its own; without it they still queue, unverified.
    const answer = await proof.ask({
      title: `Verify it's you: queue ${toQueue.length} ${pluralize(toQueue.length, 'pull request', 'pull requests')}`,
      action: 'queue these fixes',
      items: toQueue.map((f) => `${f.pr_number ? `#${f.pr_number} ` : ''}${f.summary?.trim() || f.report_id.slice(0, 8)}`),
      gate: false,
    })
    if (answer === 'cancelled') return
    setBulkBusy(true)
    setBulkProgress(`Queueing ${toQueue.length}…`)
    const res = await queueMerges(toQueue.map((f) => f.id), { personProof: answer === 'verified' })
    setBulkBusy(false)
    setBulkProgress(null)
    if (!res.ok || !res.data) {
      toast.push({ tone: 'error', message: res.error?.message ?? 'Could not queue the merges.' })
      return
    }
    const { queued, skipped } = res.data
    const queuedIds = new Set(toQueue.map((f) => f.id).filter((id) => !skipped.some((s) => s.fixId === id)))
    setSelectedIds((prev) => new Set([...prev].filter((id) => !queuedIds.has(id))))
    setMergeFailures((prev) => prev.filter((m) => !queuedIds.has(m.fix.id)))
    setQueueRefresh((n) => n + 1)
    reloadPipeline()
    toast.push({
      tone: skipped.length ? 'warning' : 'success',
      message: `Queued ${queued} ${pluralize(queued, 'PR', 'PRs')} to merge when ready${skipped.length ? ` · ${skipped.length} skipped: ${[...new Set(skipped.map((s) => heldReasonOf(s.reason) ?? s.reason))].join(', ')}` : ''}`,
    })
  }, [toast, reloadPipeline, proof.ask])

  // "Merge now" runs sequentially: GitHub write calls are far more sensitive
  // to secondary-rate-limits than the read-only dispatch fan-out, and a
  // serial loop shows honest "3 / 8 merged…" progress as each PR lands.
  const mergeSelected = useCallback(async () => {
    if (selectedMergeable.length === 0) return
    // R4-2: a merge records who decided it. One "Verify it's you" covers every fix listed here; a
    // high-risk one needs it (the server refuses it otherwise), the rest merge unverified without it.
    const answer = await proof.ask({
      title: `Verify it's you: merge ${selectedMergeable.length} ${pluralize(selectedMergeable.length, 'pull request', 'pull requests')}`,
      action: 'merge these fixes',
      items: selectedMergeable.map((f) => `${f.pr_number ? `#${f.pr_number} ` : ''}${f.summary?.trim() || f.report_id.slice(0, 8)}`),
      gate: false,
    })
    if (answer === 'cancelled') return
    let personProofId: string | undefined
    if (answer === 'verified') {
      const claimed = await claimBatchProof('merge_batch', selectedMergeable.map((f) => f.id))
      if (!claimed.ok) {
        toast.push({ tone: 'warning', message: `Nothing merged: ${claimed.error}` })
        return
      }
      personProofId = claimed.proofId
    }
    setBulkBusy(true)
    setMergeFailures([])
    let ok = 0
    const failures: Array<{ fix: FixAttempt; reason: string }> = []
    for (let i = 0; i < selectedMergeable.length; i++) {
      const fix = selectedMergeable[i]
      setBulkProgress(`Merging ${i + 1} / ${selectedMergeable.length}…`)
      const result = await mergeFixAttempt(fix.id, 'squash', personProofId ? { personProofId } : {})
      if (result.ok) {
        ok += 1
        setSelectedIds((prev) => {
          const next = new Set(prev)
          next.delete(fix.id)
          return next
        })
      } else {
        failures.push({ fix, reason: result.error ?? 'GitHub did not merge it.' })
      }
    }
    setBulkBusy(false)
    setBulkProgress(null)
    setMergeFailures(failures)
    if (failures.length === 0) {
      toast.push({ tone: 'success', message: `Merged ${ok} ${pluralize(ok, 'PR', 'PRs')} · linked reports closed as merged` })
    } else {
      toast.push({ tone: 'warning', message: `Merged ${ok} · ${failures.length} did not merge; the reasons are listed above the table` })
    }
    void loadFixes()
  }, [selectedMergeable, loadFixes, toast, proof.ask])

  const retrySelected = useCallback(async (agent: RetryAgent, payer?: string) => {
    if (selectedFailed.length === 0) return
    setBulkBusy(true)
    setBulkProgress(`Sending ${selectedFailed.length} again…`)
    await sendAgain(selectedFailed, agent, payer)
    setBulkBusy(false)
    setBulkProgress(null)
    clearSelection()
  }, [selectedFailed, sendAgain, clearSelection])

  // Merge optimistic rows with server rows — server wins if the same
  // report_id + status appears in both, keeping the list non-duplicative
  // once the real dispatch record lands via realtime.
  const mergedDispatches = useMemo(() => {
    if (optimisticDispatches.length === 0) return dispatches
    const realReportIds = new Set(dispatches.map((d) => d.report_id))
    const keptOptimistic = optimisticDispatches.filter((d) => !realReportIds.has(d.report_id))
    return [...keptOptimistic, ...dispatches]
  }, [dispatches, optimisticDispatches])

  // One report, once. The tab title used to count only queued/running rows,
  // so it read 0 while the In flight card (server inProgress, which includes
  // pending and dispatched, plus a dispatch that has no attempt yet) read 1.
  const inFlightReportIds = useMemo(
    () => collectInFlightReportIds(fixes, mergedDispatches),
    [fixes, mergedDispatches],
  )
  const inFlightCount = inFlightHeadline(
    inFlightReportIds.size,
    summary?.inProgress,
    fixesStats.inProgress + fixesStats.inflightDispatches,
  )

  // Publish page context so Ask Mushi and command palette can react
  // to the current bucket + counts (e.g. "Retry all failed fixes" only
  // makes sense when `failedFixes.length > 0`). The summary is the browser
  // tab title. Stopped matches the banner (B3); in flight matches the card.
  // Attempts are the total, not the loaded page: the title read "200 fixes ·
  // 228 failed" (200 loaded of 639 attempts, 228 stopped reports, 2026-11-20).
  usePublishPageContext({
    route: '/fixes',
    title: projectName ? `Fixes · ${projectName}` : 'Fixes',
    summary: loading || (error && fixes.length === 0)
      ? loading ? 'Loading fixes…' : undefined
      : `${pluralizeWithCount(Math.max(fixesTotal ?? 0, fixes.length), 'attempt')}: ${inFlightCount} running now, ${Math.max(bucketCounts.failed, fixesStats.failed)} stopped`,
    filters: {
      bucket: statusBucket,
    },
    selection: expanded
      ? { kind: 'fix', id: expanded, label: (() => { const f = fixes.find((x) => x.id === expanded); return f ? fixReportLabel(f) : 'Fix' })() }
      : undefined,
    questions: [
      bucketCounts.failed > 0
        ? `Why did the ${pluralizeWithCount(bucketCounts.failed, 'failed fix', 'failed fixes')} fail?`
        : 'Is auto-fix working right now?',
      inFlightCount > 0
        ? `What is taking the longest among the ${inFlightCount} in-flight fixes?`
        : 'Which report should I fix next?',
      'Which fixes are waiting on a human review?',
    ],
    actions: [
      // Retry re-dispatches retry candidates only (one per still-unfixed
      // report), so the label counts those, not the wider "Failed / skipped" bucket.
      ...(failedFixes.length > 0 && mayStartFix
        ? [{
            id: 'retry-all-failed',
            label: `Retry ${pluralizeWithCount(failedFixes.length, 'unfixed report', 'unfixed reports')}`,
            hint: 'Sends each still-unfixed report whose last attempt failed to the coding agent again',
            run: () => setRetryRequest({ kind: 'all', agent: commonRetryAgent(failedFixes.map((f) => f.agent)) }),
          }]
        : []),
      ...(statusBucket !== 'all'
        ? [{
            id: 'show-all-fixes',
            label: 'Show all fixes',
            hint: 'Clear the current bucket filter',
            run: () => setStatusBucket('all'),
          }]
        : []),
      {
        id: 'focus-failed',
        label: 'Focus failed bucket',
        hint: 'Filter the table to fixes that need attention',
        run: () => setStatusBucket('failed'),
      },
    ],
    mentionables: fixes.slice(0, 10).map((f) => ({
      kind: 'fix' as const,
      id: f.id,
      label: `Fix on ${fixReportLabel(f)}`,
      sublabel: `status: ${f.status ?? 'unknown'}`,
    })),
  })

  const reloadAll = useCallback(() => {
    reloadStats()
    reloadPipeline()
    void loadFixes()
  }, [reloadStats, reloadPipeline, loadFixes])

  // With no attempts yet the empty state below asks for GitHub itself; the
  // banner and an empty merge queue only repeated it (2026-10-27).
  const emptyAsksForGithub = fixes.length === 0 && fixesStats.topPriority === 'no_github'
  // The banner stays for what blocks the page itself: no app, or GitHub gone
  // while fixes exist. A missing code index does not block a fix (Autofix
  // writes stub PRs), so it is one line inside Automation (ADR 0069).
  const statusBlocker = fixesStats.topPriority === 'no_project' || (fixesStats.topPriority === 'no_github' && !emptyAsksForGithub)
  const indexUse = codebaseStats ? codeIndexUseOf(codebaseStats.code_index_use, codebaseStats.codebase_index_enabled) : null
  const indexOff =
    fixesStats.topPriority === 'no_index' ||
    (codebaseStats != null &&
      (indexUse === 'off' || indexUse === 'none' || codebaseStats.indexed_files === 0) &&
      fixesStats.topPriority !== 'no_github')
  // While a fix is ready, "Merge … when ready" is the page's one filled button; a failed attempt's row has its Retry.
  const canMergeNow = mayChange && fixesToQueue(fixes, pipelineData ?? null).length > 0

  // Automation (ADR 0069): the operator machinery in one section, closed by
  // default and remembered per app, like the Settings disclosures.
  const [automationOpen, setAutomationOpen] = usePersistentState('fixes:automation-open', false, {
    projectId: activeProjectId,
    validate: (v): v is boolean => typeof v === 'boolean',
  })
  // Old links into a section that now lives inside Automation open it.
  useEffect(() => {
    if (/^#(fixes-(stopped|release|automation)|merge-queue|quality-gate)/.test(location.hash)) setAutomationOpen(true)
  }, [location.hash, setAutomationOpen])
  // How a worker serves the app is set in the quality gate, before the first fix too (BL-324).
  const [gateOpen, setGateOpen] = useState(false)
  useEffect(() => {
    if (location.hash === '#quality-gate') setGateOpen(true)
  }, [location.hash])
  useScrollToHash(!loading)
  const stoppedWithoutPr = useMemo(() => stoppedDispatches(mergedDispatches).length, [mergedDispatches])
  // PRs the merge queue holds for a person (key used up, conflict, red CI), from
  // the pipeline read already loaded: the collapsed row still says they need you.
  const heldInQueue = useMemo(
    () =>
      (pipelineData?.stages ?? []).reduce(
        (n, stage) => n + stage.groups.filter((g) => g.id.startsWith('held_')).reduce((m, g) => m + g.items.length, 0),
        0,
      ),
    [pipelineData],
  )

  if (loading) return <TableSkeleton rows={6} columns={5} showFilters label="Loading fixes" />
  if (error) return <ErrorAlert message="Failed to load fix attempts." onRetry={loadFixes} />

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-fixes">
      <PageHeaderBar
        title={copy?.title ?? 'Fixes'}
        projectScope={projectName}

        helpTitle={copy?.help?.title ?? 'About drafted fixes'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? 'When Mushi Mushi finds a reproducible bug, it drafts a fix on a branch and opens a pull request for you to review before merge.'}
        helpUseCases={copy?.help?.useCases ?? [
          'Track each draft PR from report to merge',
          'See model used, token spend, and trace link per attempt',
          'Spot failure patterns before retrying',
        ]}
        helpHowToUse={copy?.help?.howToUse ?? 'The list shows every attempt. Filter by status; Running shows runs still going. Automation holds the merge queue, merge batches and why fixes stopped.'}
      >
        <FreshnessPill at={lastFetchedAt ?? statsFetchedAt} isValidating={isValidating || statsValidating} channel={channelState} />
        {/* Only while part of the list is loaded: "All 16" on the filter already says a whole one. */}
        {fixesTotal != null && fixesTotal > fixes.length ? (
          <span className="whitespace-nowrap text-sm tabular-nums text-fg-secondary" title={`The counts on this page cover the ${fixes.length} newest attempts, not all ${fixesTotal}.`}>
            {`${fixes.length} of ${pluralizeWithCount(fixesTotal, 'attempt')}`}
          </span>
        ) : null}
        {failedTry && !canMergeNow ? (
          <Btn kind="open" size="sm" variant="primary" onClick={() => showTry(failedTry)} data-testid="open-failed-try">Open the newest failed attempt</Btn>
        ) : null}
      </PageHeaderBar>

      <ReadOnlyLine />

      {/* Out of credits: say so, with the remedy, where Retry would have been (audit 2026-11-11). */}
      {agentCredits.state?.out && (
        <AgentCreditsOutCard
          state={agentCredits.state}
          note="Retry is not offered for these: it would send each one to the same empty account."
        />
      )}

      {/* Where things stand, what is ready, what is running, what is folded: one panel (PanelGroup). */}
      <PanelGroup>
      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            // The red "stopped" banner said what the status line says; it
            // stays for what blocks auto-fix itself.
            show: statusBlocker,
            children: (
              <FixesStatusBanner
                stats={{ ...fixesStats, inProgress: inFlightCount }}
                causeSummary={causeSummary}
                onRefresh={reloadAll}
                refreshing={isValidating || statsValidating}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            show: fixesStripHasNews(snapshotStats, inFlightCount),
            children: (
              <FixesSnapshotStrip
                stats={snapshotStats}
                inFlight={inFlightCount}
              />
            ),
          },
        ]}
      />

      {/* Before the first fix: the status line above leads ("4 bugs waiting
          for a fix"), then how a fix starts: the no-setup path first (copy the
          fix prompt), Autofix second with its "How Autofix works" disclosure
          inside, not a second panel repeating it (audit 2026-11-11, round-2 review). */}
      {fixes.length === 0 && (
        <FixesStartCard
          githubConnected={fixesStats.topPriority !== 'no_github'}
          projectId={activeProjectId}
          autofixGuide={
            <FixesPipelineGuide flat topPriority={fixesStats.topPriority} stats={{ ...snapshotStats, prsCiFailed: ciFailingFromRows(fixes), inProgress: inFlightCount }} />
          }
        />
      )}

      {/* Ready to merge: actions, so they sit above the list, and only when there are any. */}
      {fixes.length > 0 && (
        <FixesReadyToMerge
          fixes={fixes}
          pipeline={pipelineData ?? null}
          busy={bulkBusy || retryingAll}
          onQueue={mayChange ? (list) => void queueFixes(list) : undefined}
        />
      )}

      {/* With fixes on record the status line and Automation say what this would. */}
      {fixesStats.topPriority !== 'failed' && fixesStats.topPriority !== 'inflight' && fixes.length === 0 && (
        <FixRecommendation fixes={fixes} dispatches={mergedDispatches} />
      )}

      {mergeFailures.length > 0 && (
        <section aria-label="Pull requests that did not merge" data-tone="warn" className="notice space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-warn-foreground">
              {mergeFailures.length} {pluralize(mergeFailures.length, 'pull request', 'pull requests')} did not merge
            </h3>
            <div className="flex gap-1.5">
              <Btn kind="send" glyph="merge" size="sm" loading={bulkBusy} onClick={() => void queueFixes(mergeFailures.map((m) => m.fix))}>
                Merge {mergeFailures.length === 1 ? 'it' : 'them'} when ready
              </Btn>
              <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setMergeFailures([])}>Dismiss</Btn>
            </div>
          </div>
          <ul className="space-y-1">
            {mergeFailures.map(({ fix, reason }) => (
              <li key={fix.id} className="flex items-baseline gap-1.5 text-xs text-fg-secondary" data-testid="fixes-merge-failure">
                <StatusMark status="failed" label="Did not merge" className="self-center" />
                <a href={fix.pr_url} target="_blank" rel="noreferrer" className="hover:underline">
                  #{fix.pr_number ?? '?'}
                </a>
                <span className="min-w-0">
                  <VitalText text={fixReportLabel(fix)} />: <span className="text-fg-muted">{reason}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <InflightDispatches dispatches={mergedDispatches} show="active" />

      {/* Automation (ADR 0069): one collapsed row for the operator machinery.
          Merge queue, release-train timing and "Decide for me" are controls
          over fixes: with none on record there is nothing for them to act on,
          and a new user read them as required setup (re-audit 2026-11-11). */}
      {(fixes.length > 0 || stoppedWithoutPr > 0) && (
        <section id="fixes-automation" aria-label="Automation" className="scroll-mt-6" data-testid="fixes-automation">
          <DisclosurePanel
            title={<span className="font-semibold">Automation</span>}
            open={automationOpen}
            onOpenChange={setAutomationOpen}
            trailing={
              <span className="text-2xs font-normal text-fg-muted" data-testid="fixes-automation-summary">
                {(() => {
                  const notes = [
                    fixesStats.failed > 0 ? `${fixesStats.failed} stopped in 30 days` : null,
                    stoppedWithoutPr > 0 ? `${stoppedWithoutPr} stopped without a PR` : null,
                    heldInQueue > 0 ? `${heldInQueue} held in the merge queue` : null,
                  ].filter(Boolean)
                  if (!indexOff) return notes.length ? notes.join(' · ') : 'Merge queue, merge batches, Decide for me'
                  return (
                    <>
                      {notes.length ? `${notes.join(' · ')} · ` : null}
                      <span className="text-warn-foreground">code not indexed</span>
                    </>
                  )
                })()}
              </span>
            }
          >
            <div className="space-y-3">
              {indexOff && (
                <p className="max-w-reading text-xs text-fg-secondary" role="status" data-testid="fixes-codebase-unindexed-banner">
                  <Sign char="⚠" className="mr-1 text-warn" />
                  <strong className="font-semibold text-fg">Autofix writes stub PRs until your code is indexed</strong>:{' '}
                  {indexUse !== 'off' && codebaseStats?.codebase_index_enabled
                    ? 'the codebase index is empty, so the agent has nothing to read.'
                    : 'codebase indexing is off, so the agent has nothing to read.'}{' '}
                  {mayChange && <Link
                    to={fixesStats.topPriority === 'no_index' && fixesStats.topPriorityTo ? fixesStats.topPriorityTo : '/integrations/config'}
                    className="font-medium text-link underline-offset-2 hover:underline"
                  >
                    Turn on indexing →
                  </Link>}
                </p>
              )}
              {fixes.length > 0 && (
                <FixesStoppedReasons
                  fixes={fixes}
                  projectId={activeProjectId ?? null}
                  stoppedTotal={fixesStats.failed}
                  busy={bulkBusy || retryingAll}
                  onShowCause={reviewFailedCause}
                  onRetry={mayStartFix ? (list, label, otherAgent) => setRetryRequest({ kind: 'list', fixes: list, label, agent: (otherAgent ? otherRetryAgent : commonRetryAgent)(list.map((f) => f.agent)) }) : undefined}
                  retryNote={fixGate === 'viewer' ? FIX_VIEWER_LINE : null}
                  agentsOut={agentCredits.state?.out === true}
                />
              )}
              <InflightDispatches dispatches={mergedDispatches} show="stopped" />
              {fixes.length > 0 && (
                <MergeQueuePanel projectId={activeProjectId ?? null} refreshKey={queueRefresh} onMerged={loadFixes} />
              )}
              {fixes.length > 0 && <FixesReleaseTrain pipeline={pipelineData ?? null} projectId={activeProjectId ?? null} />}
              {/* ADR 0129: how many fixed bugs a test guards, and the guard policy. */}
              {fixes.length > 0 && <BugGuardsTile projectId={activeProjectId ?? null} />}
            </div>
          </DisclosurePanel>
        </section>
      )}

      {/* Before the first fix there is no Automation; its one setting an app needs by then has a closed row of its own. */}
      {fixes.length === 0 && activeProjectId && (
        <DisclosurePanel
          title={<span className="font-semibold">Quality gate</span>}
          open={gateOpen}
          onOpenChange={setGateOpen}
          trailing={<span className="text-xs font-normal text-fg-secondary">What a fix must pass, and how your app is served for its screens</span>}
        >
          <QualityGateSettings projectId={activeProjectId} />
        </DisclosurePanel>
      )}

      </PanelGroup>

      {fixes.length === 0 ? null : (
        // The list, its filter and its bulk line are one panel (ADR 0147).
        <Card className="@container flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <SegmentedControl<StatusBucket>
              scrollable
              ariaLabel="Filter fix attempts by status"
              value={statusBucket}
              // "All 200" of 703 attempts was not all of them: until the rest is loaded it is the newest ones.
              options={STATUS_BUCKETS.map((b) => ({ id: b.id, label: b.id === 'all' && fixesTotal != null && fixesTotal > fixes.length ? 'Newest' : b.label, count: bucketCounts[b.id] }))}
              onChange={setStatusBucket}
            />
            <TryLine fixes={scopedFixes} openId={expanded} onOpen={showTry} />
          </div>
          {statusBucket === 'failed' && (
            <FixesFailedSummary fixes={scopedFixes} onReviewCategory={reviewFailedCause} />
          )}
          {(() => {
            const activeFilters: ActiveFilter[] = statusBucket !== 'all'
              ? [{
                  key: 'status',
                  label: 'Status',
                  value: STATUS_BUCKETS.find((b) => b.id === statusBucket)?.label ?? statusBucket,
                  onClear: () => setStatusBucket('all'),
                  tone: 'info' as const,
                }]
              : []
            if (causeFilter && statusBucket === 'failed') {
              activeFilters.push({
                key: 'cause',
                label: 'Cause',
                value: fixCauseLabel(causeFilter),
                onClear: clearCause,
                tone: 'info' as const,
              })
            }
            if (reportFilter) {
              const target = fixes.find((f) => f.report_id === reportFilter)
              activeFilters.push({
                key: 'report',
                label: 'Report',
                value: target ? fixReportLabel(target) : reportFilter.slice(0, 8),
                onClear: clearReport,
                tone: 'info' as const,
              })
            }
            return (
              <ActiveFiltersRail
                filters={activeFilters}
                onClearAll={() => {
                  setStatusBucket('all')
                  if (reportFilter) clearReport()
                }}
                ariaLabel="Active fix filters"
              />
            )
          })()}
          {visibleFixes.length === 0 ? (
            <EmptySectionMessage
              text="No fixes in this state right now."
              hint="Try another filter, or start a fix from Bugs."
            />
          ) : (
            <>
              {mayChange && <FixBulkActionBar
                visibleCount={visibleFixes.length}
                filterLabel={activeBucketLabel}
                allVisibleSelected={allVisibleSelected}
                someVisibleSelected={someVisibleSelected}
                onToggleSelectAll={toggleSelectAllVisible}
                selectedCount={selectedIds.size}
                mergeableCount={selectedMergeable.length}
                mergedCount={selectedMerged.length}
                failedCount={selectedFailed.length}
                busy={bulkBusy}
                progressLabel={bulkProgress}
                onMergeSelected={() => setBulkMergeConfirm(true)}
                onRetrySelected={mayStartFix ? () =>
                  setRetryRequest({ kind: 'selected', agent: commonRetryAgent(selectedFailed.map((f) => f.agent)) })
                  : undefined}
                onClear={clearSelection}
              />}
              <FixesTable
                // A new filter starts again from the first rows.
                key={`${statusBucket}:${causeFilter ?? ''}`}
                fixes={visibleFixes}
                allTries={fixes}
                expandedId={expanded}
                timelines={timelines}
                baseBranches={baseBranches}
                traceUrlFor={(traceId) => platform.traceUrl(traceId)}
                inFlightReportIds={inFlightReportIds}
                inventoryActions={inventoryActions}
                onToggle={(fixId) => setExpanded(expanded === fixId ? null : fixId)}
                onRetry={mayStartFix ? requestRetryOne : undefined}
                onRefreshed={loadFixes}
                selectedIds={selectedIds}
                onSelectFix={mayChange ? toggleSelectFix : undefined}
                selectionDisabled={bulkBusy}
              />
              {fixesTotal != null && fixesTotal > fixes.length ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-fg-muted">
                  <span>
                    <span className="rounded-sm border border-edge-subtle px-1 tabular-nums" title="Filter counts cover the loaded attempts.">
                      latest {fixes.length} of {pluralizeWithCount(fixesTotal, 'attempt')}
                    </span>
                  </span>
                  <Btn kind="open" glyph="down" size="sm" variant="ghost" onClick={() => void loadOlderFixes()} loading={loadingOlder}>
                    Load {Math.min(FIXES_PAGE_SIZE, fixesTotal - fixes.length)} older
                  </Btn>
                </div>
              ) : null}
            </>
          )}
        </Card>
      )}

      {retryRequest ? (() => {
        const count =
          retryRequest.kind === 'one'
            ? 1
            : retryRequest.kind === 'all'
              ? failedFixes.length
              : retryRequest.kind === 'list'
                ? retryRequest.fixes.length
                : selectedFailed.length
        const busy = retryRequest.kind === 'all' || retryRequest.kind === 'list' ? retryingAll : retryRequest.kind === 'selected' ? bulkBusy : false
        if (count === 0) return null
        const title =
          retryRequest.kind === 'one'
            ? 'Retry this fix?'
            : retryRequest.kind === 'all'
              ? `Retry ${pluralizeWithCount(count, 'unfixed report')}?`
              : retryRequest.kind === 'list'
                ? `Retry ${pluralizeWithCount(count, 'report')} stopped by "${retryRequest.label}"?`
                : `Retry ${count} ${pluralize(count, 'fix', 'fixes')}?`
        return (
          <ConfirmDialog confirmKind="fix"
            title={title}
            body="Each retry runs a coding agent again and spends LLM tokens. Failed attempts stay in history on this page."
            confirmLabel={count === 1 ? 'Retry' : `Retry ${count}`}
            cancelLabel="Cancel"
            tone="danger"
            loading={busy}
            confirmDisabled={!who.ready}
            onConfirm={() => {
              const req = retryRequest
              const payer = who.cursorKeyId
              setRetryRequest(null)
              if (req.kind === 'one') void retryOne(req.reportId, req.agent, payer)
              else if (req.kind === 'all') void retryAllFailed(req.agent, payer)
              else if (req.kind === 'list') void retryReports(req.fixes, req.agent, payer)
              else void retrySelected(req.agent, payer)
            }}
            onCancel={() => {
              if (!busy) setRetryRequest(null)
            }}
          >
            <SelectField
              label="Run it with"
              value={retryRequest.agent}
              onChange={(e) => setRetryRequest({ ...retryRequest, agent: e.target.value as RetryAgent })}
              aria-label="Agent for the retry"
              data-autofocus
            >
              {RETRY_AGENT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </SelectField>
            <WhoPaysField who={who} count={count} />
          </ConfirmDialog>
        )
      })() : null}

      {bulkMergeConfirm && selectedMergeable.length > 0 ? (
        <ConfirmDialog confirmKind="send"
          title={`Merge ${selectedMergeable.length} ${pluralize(selectedMergeable.length, 'PR', 'PRs')}`}
          body={`Merge when ready: Mushi Mushi updates each branch with your default branch, waits for CI and for an AI review "merge" on the final commit, then squash-merges, one PR per repo at a time, so a merge never leaves the next PR behind. A merge conflict goes to a Cursor agent when agents may make review changes. Each merged fix closes its report as merged and tells the reporter. You can leave this page.${selectedFixes.length > selectedMergeable.length ? ` ${selectedFixes.length - selectedMergeable.length} selected ${pluralize(selectedFixes.length - selectedMergeable.length, 'fix has', 'fixes have')} no open PR and ${pluralize(selectedFixes.length - selectedMergeable.length, 'is', 'are')} skipped.` : ''}`}
          details={
            <ul className="max-h-40 overflow-y-auto space-y-0.5">
              {selectedMergeable.map((f) => (
                <li key={f.id} className="truncate">
                  <span>#{f.pr_number ?? '?'}</span> <VitalText text={fixReportLabel(f)} />
                </li>
              ))}
            </ul>
          }
          confirmLabel={`Merge when ready (${selectedMergeable.length})`}
          cancelLabel="Cancel"
          loading={bulkBusy}
          onConfirm={() => {
            setBulkMergeConfirm(false)
            void queueFixes(selectedMergeable)
          }}
          onCancel={() => {
            if (!bulkBusy) setBulkMergeConfirm(false)
          }}
        >
          <p className="text-xs text-fg-muted">
            Or{' '}
            <button
              type="button"
              className="underline underline-offset-2 hover:text-fg"
              disabled={bulkBusy}
              onClick={() => {
                setBulkMergeConfirm(false)
                void mergeSelected()
              }}
            >
              merge now
            </button>
            : each PR that GitHub can merge this minute merges; the rest are listed with the reason.
          </p>
        </ConfirmDialog>
      ) : null}
      {proof.dialog}
    </div>
  )
}

