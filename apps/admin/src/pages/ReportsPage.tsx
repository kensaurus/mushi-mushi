import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { reportDetailPath, reportPermalink } from '../lib/reportUrl'
import { usePageData } from '../lib/usePageData'
import { useRealtimeReload } from '../lib/realtime'
import { useFocusRefresh } from '../lib/useFocusRefresh'
import { useStagedRealtime } from '../lib/useStagedRealtime'
import { StagedChangesBanner } from '../components/StagedChangesBanner'
import { usePublishPageContext } from '../lib/pageContext'
import { apiFetch } from '../lib/supabase'
import { useToast } from '../lib/toast'
import { useUndoableBulk } from '../lib/useUndoableBulk'
import { useHotkeys } from '../lib/useHotkeys'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { combinedFetchScope, useProjectScopeMode } from '../lib/projectScope'
import { useDispatchPreflight } from '../lib/useDispatchPreflight'
import {
  Card,
  EmptyState,
  RecommendedAction,
  Btn,
  FreshnessPill,
  SegmentedControl,
} from '../components/ui'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { BulkBar } from '../components/reports/BulkBar'
import { PhoneCollapse } from '../components/reports/PhoneCollapse'
import { SendToWorkerButton } from '../components/pipeline/SendToWorkerButton'
import { FixTogetherButton } from '../components/reports/FixTogetherButton'
import { usePageCopy } from '../lib/copy'
import { HelpOverlay } from '../components/reports/HelpOverlay'
import { ReportsFilterBar, type ContextChip } from '../components/reports/ReportsFilterBar'
import { ReportsQuickFilters } from '../components/reports/ReportsQuickFilters'
import { BreakdownFilterChips } from '../components/reports/BreakdownFilterChips'
import { BREAKDOWNS_RECORDED_FROM, breakdownFilterLabel, sanitizeBreakdown } from '../lib/experienceView'
import { ReportPreviewDrawer } from '../components/reports/ReportPreviewDrawer'
import { SavedViewsRow } from '../components/SavedViewsRow'
import { ReportsKpiStrip } from '../components/reports/ReportsKpiStrip'
import { BugSourceBar } from '../components/reports/BugSourceBar'
import { FixFirstQueue } from '../components/reports/FixFirstQueue'
import { ReportsStatusBanner, reportsBannerCoversQueue } from '../components/reports/ReportsStatusBanner'
import { ReportsSentryImport } from '../components/reports/ReportsSentryImport'
import { ReportsFileIssue } from '../components/reports/ReportsFileIssue'
import { SignalsList } from '../components/reports/SignalsList'
import {
  EMPTY_REPORTS_STATS,
  type ReportsStats,
} from '../components/reports/ReportsStatsTypes'
import { isReportsBannerVisible, TRIAGE_SEVERITY_DEFINITIONS } from '../lib/reportsExplainer'
import { ReportsTable } from '../components/reports/ReportsTable'
import { orderReportsByApp } from '../lib/reportsByApp'
import { PAGE_SIZE, withLocallySeen, type ReportRow, type SortDir, type SortField } from '../components/reports/types'
import { pluralize, pluralizeWithCount, reportHeadline } from '../lib/format'
import { DogfoodNarrativeBanner } from '../components/DogfoodNarrativeBanner'
import { SdkConnectivityEmptyState } from '../components/SdkHealthSummary'
import { FirstDiagnosisInline } from '../components/onboarding/FirstDiagnosisScreen'
import { IconReports } from '../components/icons'
import { PageLoadError } from '../components/PageLoadError'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { DismissReportDialog } from '../components/reports/DismissReportDialog'
import { CloseReasonSelect } from '../components/reports/CloseReasonSelect'
import { reporterNoticeChoice, reporterNoticeFields, reporterNoticeReady } from '../lib/closeReasons'
import { FixedHowField } from '../components/reports/FixedHowField'
import { toggleExpandParam } from '../components/reports/reportDisplayRows'
import { bugsPurpose, bulkConfirmCopy, defaultSortDir, DEFAULT_REPORT_STATUS, hiddenTestNote, kpiTileFilter, openChipNote, otherTabsMatch, resolveStatusParam, sampleListNote, sanitizeListFilters, shownNote, statusParamValue, type ReportListFacets } from '../lib/reportsListFilters'
import { humanizeDispatchError } from '../lib/dispatchConfirm'
import { OTHER_APP_BULK_REASON, otherAppDispatchNote, selectionCrossesPinnedApp } from '../components/reports/allAppsRowActions'
import { StartingPointHint } from '../components/onboarding/StartingPointHint'

export function ReportsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const toast = useToast()
  const undoable = useUndoableBulk()
  const activeProjectId = useActiveProjectId()
  const allApps = useProjectScopeMode() === 'all'
  // enumeration omits X-Mushi-Project-Id so the list and the tiles count
  // every app, not the last concrete one kept under All apps.
  const fetchScope = combinedFetchScope(allApps ? 'all' : 'project')
  const setup = useSetupStatus(activeProjectId)
  // One preflight fetch per page — shared by every row's dispatch popover so
  // the missing-prereq checklist appears the moment the user opens it instead
  // of after a 500 from /v1/admin/fixes/dispatch (AUTOFIX_DISABLED etc.).
  const preflight = useDispatchPreflight(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null
  const copy = usePageCopy('/reports')
  // Bugs (people's reports, thrown errors, promoted guesses) or Signals
  // (machine guesses, ADR 0075 §7). `?view=signals` opens the Signals tab.
  const view: 'bugs' | 'signals' = searchParams.get('view') === 'signals' ? 'signals' : 'bugs'

  // Opens on Open (waiting on a decision); `?status=all` lists every bug.
  // '' means every status below (lib/reportsListFilters resolveStatusParam).
  const status = resolveStatusParam(searchParams.get('status'))
  const category = searchParams.get('category') ?? ''
  const userCategory = searchParams.get('user_category') ?? ''
  const severity = searchParams.get('severity') ?? ''
  // Unknown values from old bookmarks are dropped, not sent (the server
  // rejects them); legacy React / Capacitor SDK values map to the web SDK.
  const { platform, sdkPackage, days, origin, source } = sanitizeListFilters({
    platform: searchParams.get('platform') ?? '',
    sdkPackage: searchParams.get('sdkPackage') ?? '',
    days: searchParams.get('days') ?? '',
    origin: searchParams.get('origin') ?? '',
    source: searchParams.get('source') ?? '',
  })
  const component = searchParams.get('component') ?? ''
  const reporter = searchParams.get('reporter') ?? ''
  // Per-user / per-session browsing (2026-08-22): deep-linked from the
  // report-detail Reporter / Session chips.
  const endUser = searchParams.get('end_user') ?? ''
  const session = searchParams.get('session') ?? ''
  const area = searchParams.get('area') ?? ''
  // How the experience broke (ADR 0131): a family letter from the chips, or a code from Home.
  const breakdown = sanitizeBreakdown(searchParams.get('breakdown'))
  // Who wrote it (Home's "Your users" cells set end_user); unknown values are dropped.
  const reporterKindParam = searchParams.get('reporter_kind') ?? ''
  const reporterKind = ['end_user', 'operator', 'agent', 'machine'].includes(reporterKindParam) ? reporterKindParam : ''
  // Checked breakdowns only (Home's grid in Checked mode, review r3); any other value is dropped.
  const breakdownBy = searchParams.get('breakdown_by') === 'checked' ? 'checked' : ''
  // `already_fixed`: the coding agent says the bug is already fixed (ADR 0104).
  const verdict = searchParams.get('verdict') === 'already_fixed' ? 'already_fixed' : ''
  // `days` (created in the last N days) is set by the severity KPI tiles and
  // the critical banners so the list counts what the tile counted.
  const sort = (searchParams.get('sort') as SortField | null) ?? 'created_at'
  const dir = (searchParams.get('dir') as SortDir | null) ?? 'desc'
  const page = Math.max(0, Number(searchParams.get('page') ?? '0') || 0)
  const q = searchParams.get('q') ?? ''
  // Group-by-fingerprint defaults ON (matches the audit "P0: collapse
  // duplicates"). Users can opt out with `?group=none` in the URL.
  const groupCollapse = (searchParams.get('group') ?? 'fingerprint') === 'fingerprint'
  const expandedGroups = useMemo(() => {
    const raw = searchParams.get('expand') ?? ''
    return new Set(raw.split(',').filter(Boolean))
  }, [searchParams])

  const [searchInput, setSearchInput] = useState(q)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  // Debounce the URL update so typing doesn't re-fire fetches per keystroke.
  useEffect(() => {
    const id = setTimeout(() => {
      if (searchInput === q) return
      const next = new URLSearchParams(searchParams)
      if (searchInput) next.set('q', searchInput)
      else next.delete('q')
      next.delete('page')
      setSearchParams(next, { replace: true })
    }, 300)
    return () => clearTimeout(id)
  }, [searchInput, q, searchParams, setSearchParams])

  const queryString = useMemo(() => {
    const p = new URLSearchParams()
    if (status) p.set('status', status)
    if (category) p.set('category', category)
    if (userCategory) p.set('user_category', userCategory)
    if (severity) p.set('severity', severity)
    if (platform) p.set('platform', platform)
    if (sdkPackage) p.set('sdkPackage', sdkPackage)
    if (origin) p.set('origin', origin)
    if (source) p.set('source', source)
    if (component) p.set('component', component)
    if (reporter) p.set('reporter', reporter)
    if (endUser) p.set('end_user', endUser)
    if (session) p.set('session', session)
    if (area) p.set('area', area)
    if (breakdown) p.set('breakdown', breakdown)
    if (reporterKind) p.set('reporter_kind', reporterKind)
    if (breakdownBy) p.set('breakdown_by', breakdownBy)
    if (days) p.set('days', days)
    if (verdict) p.set('verdict', verdict)
    if (q) p.set('q', q)
    p.set('sort', sort)
    p.set('dir', dir)
    p.set('limit', String(PAGE_SIZE))
    p.set('offset', String(page * PAGE_SIZE))
    // The chips' counts from these same filters (lib/reportsListFilters chipStats).
    p.set('facets', '1')
    return p.toString()
  }, [status, category, userCategory, severity, platform, sdkPackage, origin, source, component, reporter, endUser, session, area, breakdown, reporterKind, breakdownBy, days, verdict, q, sort, dir, page])

  const { data, loading, error, isValidating, lastFetchedAt, reload } = usePageData<{ reports: ReportRow[]; total: number; facets?: ReportListFacets | null; testFallback?: boolean }>(
    // One app: wait for the pin so the first fetch doesn't briefly show
    // every app. All apps is the opposite — fetch with no pin.
    view === 'bugs' && (allApps || activeProjectId) ? `/v1/admin/reports?${queryString}` : null,
    // fetchScope: All apps keeps the last concrete id, so activeProjectId
    // does not change when the switcher toggles. The list must refetch.
    { deps: [queryString, activeProjectId, fetchScope], scope: fetchScope },
  )

  const {
    data: reportsStatsData,
    loading: reportsStatsLoading,
    reload: reloadReportsStats,
    isValidating: reportsStatsValidating,
  } = usePageData<ReportsStats>(
    // `?apps=all` is the only signal that asks the server for team-wide
    // totals. Omitting the project pin alone still returns one app.
    allApps ? '/v1/admin/reports/stats?apps=all' : '/v1/admin/reports/stats',
    { deps: [fetchScope], scope: fetchScope },
  )
  const reportsStats = reportsStatsData ?? EMPTY_REPORTS_STATS

  const reloadAll = useCallback(() => {
    reload()
    reloadReportsStats()
  }, [reload, reloadReportsStats])

  // "Import from Sentry" panel; `?import=sentry` opens it (the Sentry card links here).
  const [sentryImportOpen, setSentryImportOpen] = useState(() => searchParams.get('import') === 'sentry')
  // "Report an issue": the owner files something they noticed in their own app, as a user would.
  const [fileIssueOpen, setFileIssueOpen] = useState(() => searchParams.get('file') === '1')
  const closeSentryImport = useCallback(() => {
    setSentryImportOpen(false)
    if (searchParams.has('import')) {
      const next = new URLSearchParams(searchParams)
      next.delete('import')
      setSearchParams(next, { replace: true })
    }
  }, [searchParams, setSearchParams])

  // Reports opened in the preview drawer this session (the server stamped
  // admin_seen_at on that read; the list was fetched before it).
  const [seenLocally, setSeenLocally] = useState<ReadonlyMap<string, string>>(() => new Map())
  const markSeenLocally = useCallback((reportId: string) => {
    setSeenLocally((prev) => new Map(prev).set(reportId, new Date().toISOString()))
  }, [])
  // All apps: rows in app blocks (worst app first), so j/k and Enter walk them as drawn.
  const reports = useMemo(() => {
    const rows = withLocallySeen(data?.reports ?? [], seenLocally)
    return allApps ? orderReportsByApp(rows) : rows
  }, [data, seenLocally, allApps])
  const total = data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [cursor, setCursor] = useState(0)

  // Queue-engagement tracking. The HotkeysModal documents `[`/`]` as
  // "only paginates while the queue has focus", but the queue cursor is
  // a state index — no DOM element actually receives focus on j/k — so
  // we synthesise the same semantic with a ref.
  //
  // `queueEngagedRef.current === true` means the user's most recent
  // intentional action targeted the queue (a queue keyboard shortcut
  // fired, or they clicked into the queue container). It flips back to
  // false on any click outside `[data-mushi-reports-queue]` or when the
  // page unmounts. While engaged, `[` paginates and preempts the global
  // sidebar-collapse binding; while not engaged, `[` falls through to
  // the global handler and collapses the sidebar exactly as on every
  // other page. This honours the docstring promise without forcing a
  // visible focus ring on every list row.
  const queueEngagedRef = useRef(false)
  const markQueueEngaged = useCallback(() => {
    queueEngagedRef.current = true
  }, [])
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null
      queueEngagedRef.current = Boolean(
        target?.closest('[data-mushi-reports-queue]'),
      )
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      queueEngagedRef.current = false
    }
  }, [])

  // Wave T.3.6: stage realtime INSERTs on `reports` when the triager is
  // mid-review (has selection / cursor below top / scrolled down). Auto-
  // apply when the triager is clearly idle at the top. `fix_attempts` is
  // a separate, eager reload because those updates touch rows the user
  // is already looking at — there's no scroll-position cost to applying
  // them.
  // One app: listen to its rows only, not every app's writes (housekeeping P1.10). All apps: no
  // Realtime at all (MB-089): every app's report and fix rows reloaded the list within half a
  // second. That view refreshes on focus and every minute instead.
  const realtimeProjectId = allApps ? null : activeProjectId
  const reportsStaged = useStagedRealtime({
    tables: ['reports'],
    projectId: realtimeProjectId,
    enabled: !allApps,
    onApply: reload,
    shouldAutoApply: () =>
      selected.size === 0 &&
      cursor === 0 &&
      (typeof window === 'undefined' || window.scrollY < 10),
  })
  const { channelState: fixChannelState } = useRealtimeReload(['fix_attempts'], reload, { projectId: realtimeProjectId, enabled: !allApps })
  useFocusRefresh(reload, { enabled: allApps, intervalMs: 60_000 })
  // Prefer the reports channel state for the freshness pill — if that drops
  // the UI is stale even if fix_attempts is still live.
  const channelState =
    reportsStaged.channelState === 'dropped' || fixChannelState === 'dropped'
      ? 'dropped'
      : reportsStaged.channelState === 'live' || fixChannelState === 'live'
        ? 'live'
        : 'idle'
  const [bulkBusy, setBulkBusy] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [dispatching, setDispatching] = useState<Set<string>>(new Set())

  // Reset selection + cursor whenever the visible page changes.
  useEffect(() => {
    setSelected(new Set())
    setCursor(0)
  }, [queryString])

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  // Bulk "send to my local worker": every selected report must be in one app,
  // the app the worker lanes belong to.
  const bulkWorkerProjectId = useMemo(() => {
    const apps = new Set(reports.filter((r) => selected.has(r.id)).map((r) => r.project_id))
    return apps.size === 1 ? [...apps][0]! : null
  }, [reports, selected])
  const allSelected = reports.length > 0 && reports.every((r) => selected.has(r.id))
  const someSelected = !allSelected && reports.some((r) => selected.has(r.id))

  const toggleSelectAll = useCallback(() => {
    setSelected((prev) => {
      if (reports.every((r) => prev.has(r.id))) return new Set()
      const next = new Set(prev)
      for (const r of reports) next.add(r.id)
      return next
    })
  }, [reports])

  const clearSelection = useCallback(() => setSelected(new Set()), [])

  const setFilter = useCallback(
    (key: string, value: string) => {
      const next = new URLSearchParams(searchParams)
      const v = key === 'status' ? statusParamValue(value) : value
      if (v) next.set(key, v)
      else next.delete(key)
      next.delete('page')
      setSearchParams(next)
    },
    [searchParams, setSearchParams],
  )

  const setSort = useCallback(
    (field: SortField) => {
      const next = new URLSearchParams(searchParams)
      if (field === sort) {
        next.set('dir', dir === 'asc' ? 'desc' : 'asc')
      } else {
        next.set('sort', field)
        // created_at → newest first, severity → worst first; the rest
        // (status, component, confidence) ascending on first click.
        next.set('dir', defaultSortDir(field))
      }
      next.delete('page')
      setSearchParams(next)
    },
    [searchParams, setSearchParams, sort, dir],
  )

  const setPage = useCallback(
    (p: number) => {
      const next = new URLSearchParams(searchParams)
      if (p === 0) next.delete('page')
      else next.set('page', String(p))
      setSearchParams(next)
    },
    [searchParams, setSearchParams],
  )

  // Toggle a group's expand state and persist into the URL so the back-button
  // restores any open groups. Empty list = clean URL.
  const toggleGroup = useCallback(
    (groupId: string) => {
      setSearchParams(toggleExpandParam(searchParams, groupId), { replace: true })
    },
    [searchParams, setSearchParams],
  )

  // Bulk changes that tell reporters their report was closed or fixed. Undo
  // puts the status back but cannot recall those notices, so ask first.
  const [pendingBulk, setPendingBulk] = useState<{ action: 'set_status' | 'dismiss' | 'close_fixed'; value?: string } | null>(null)
  // Why the selected reports are closed; the reporter message follows it.
  const [bulkReason, setBulkReason] = useState('')
  // "Close as fixed": how they were fixed; a dismiss: anything to add. One team note on each (ADR 0104).
  const [bulkNote, setBulkNote] = useState('')
  // A dismiss: what each user's reporter reads, or why they are not told (P1-E).
  const [bulkNotice, setBulkNotice] = useState(() => reporterNoticeChoice(''))

  const runBulk = useCallback(
    async (action: 'set_status' | 'set_severity' | 'dismiss' | 'close_fixed', value?: string, reason?: string, note?: string, extra?: Record<string, string>) => {
      if (selected.size === 0) return
      if (allApps && selectionCrossesPinnedApp(reports, selected, activeProjectId)) {
        toast.error('Bulk actions stay on one app', OTHER_APP_BULK_REASON)
        return
      }
      setBulkBusy(true)
      const ids = [...selected]
      // One app per call (the server refuses a mix): the app the selection belongs to.
      const appId = reports.find((r) => selected.has(r.id))?.project_id ?? activeProjectId ?? undefined
      const res = await apiFetch<{ updated: number; mutation_id: string | null; message?: string | null; skipped?: Array<{ id: string; reason: string }>; failed?: Array<{ id: string; reason: string }>; notUndone?: string[] }>(
        `/v1/admin/reports/bulk`,
        {
          method: 'POST',
          body: JSON.stringify({ ids, action, value, ...(appId ? { projectId: appId } : {}), ...(reason ? { reason } : {}), ...(note ? { note } : {}), ...(extra ?? {}) }),
        },
      )
      setBulkBusy(false)
      if (!res.ok) {
        // The server's words when it refused on purpose (a viewer, two apps, the audit log down).
        toast.error('Bulk action failed', res.error?.message ?? 'Nothing was changed. Try again in a moment.')
        return
      }
      const verb =
        action === 'dismiss'
          ? 'Dismissed'
          : action === 'close_fixed'
            ? 'Closed as fixed'
            : action === 'set_status'
              ? `Status → ${value}`
              : `Severity → ${value}`
      const updated = res.data?.updated ?? ids.length
      // The server's result line: how many closed, which were skipped or failed and why, what it stopped.
      const notDone = [...(res.data?.skipped ?? []), ...(res.data?.failed ?? [])]
      const resultLine = [res.data?.message, ...notDone.slice(0, 5).map((r) => `${r.id.slice(0, 8)}: ${r.reason}`)].filter(Boolean).join(' ')
      undoable.announce(
        {
          mutationId: res.data?.mutation_id ?? null,
          affected: updated,
          notUndone: res.data?.notUndone ?? [],
        },
        {
          successTitle: verb,
          successDescription: resultLine || `${pluralizeWithCount(updated, 'report')} updated`,
          onReload: reload,
        },
      )
      clearSelection()
      reload()
    },
    [selected, toast, clearSelection, reload, undoable, allApps, reports, activeProjectId],
  )

  const openCursor = useCallback(() => {
    const r = reports[cursor]
    if (r) navigate(reportDetailPath(r.id, activeProjectId))
  }, [cursor, reports, navigate, activeProjectId])

  // Publish page context so Ask Mushi, the hotkeys modal, and command
  // palette all see the user's current filters, the number of matches,
  // and the focused/previewed report. Recomputed on every render so
  // closures over `reports` / `cursor` stay fresh; the registry dedupes
  // via a JSON key in `usePublishPageContext`.
  const previewId = searchParams.get('preview') ?? ''
  const focusedReport = reports[cursor] ?? null
  const selection = previewId
    ? {
        kind: 'report',
        id: previewId,
        label: reports.find((r) => r.id === previewId)?.description?.slice(0, 80) ?? previewId.slice(0, 8),
      }
    : focusedReport
      ? {
          kind: 'report',
          id: focusedReport.id,
          label: focusedReport.description?.slice(0, 80) ?? focusedReport.id.slice(0, 8),
        }
      : undefined

  // Count critical reports on screen so `useFaviconBadge` can paint a
  // red dot when there's unresolved severity=critical work. Inline here
  // because `criticalQueuedCount` further down is filtered by status.
  const criticalOnPage = reports.filter((r) => r.severity === 'critical').length
  // The default Open list is not a filter the user applied ('' = every status).
  const hasFilters = Boolean((status !== DEFAULT_REPORT_STATUS && status) || category || userCategory || severity || platform || sdkPackage || origin || source || component || reporter || endUser || session || area || breakdown || reporterKind || breakdownBy || days || verdict || q)
  // Beside the chips: how many rows a filter the chips do not set leaves, and
  // the test reports the list leaves out, with the way to see them (the
  // new-project sample is one of them).
  const shown = shownNote(total, Boolean(category || userCategory || platform || sdkPackage || origin || source || component || reporter || endUser || session || area || breakdown || reporterKind || breakdownBy || days || verdict || q))
  // An app with no real report lists its test rows instead (ADR 0075 §10): nothing is hidden then.
  const sampleNote = sampleListNote(data?.testFallback)
  const hiddenTest = sampleNote ? null : hiddenTestNote(data?.facets, source)
  // Under the Open chip: what it adds up to and what it leaves out (Fixing).
  const openNote = status === 'open' && !shown ? openChipNote(data?.facets) : null
  const chipNote = shown || hiddenTest || openNote ? (
    <span className="flex flex-wrap items-center gap-1.5 text-2xs text-fg-muted" data-testid="reports-chip-note">
      {openNote && <span className="tabular-nums" data-testid="reports-open-note">{openNote}</span>}
      {shown && <span className="tabular-nums">{shown}</span>}
      {hiddenTest && (
        <>
          <span>{hiddenTest}</span>
          <button type="button" className="text-fg-secondary underline-offset-2 hover:underline" onClick={() => setFilter('source', 'test')}>
            Show them
          </button>
        </>
      )}
    </span>
  ) : null
  // A project with no reports at all and nothing filtered: the page is the
  // "get your first report" state, so the filter rails and the second and
  // third "Send test report" buttons stay out of it (re-audit 2026-11-11).
  // On the default Open list an empty page can still mean every bug is
  // closed: that is "nothing open", not "no reports yet".
  const noOpenButSomeClosed =
    !loading && !error && total === 0 && !hasFilters && status === DEFAULT_REPORT_STATUS && reportsStats.totalAllTime > 0
  const emptyProject = !loading && !error && total === 0 && !hasFilters && !noOpenButSomeClosed && !(status === DEFAULT_REPORT_STATUS && reportsStatsLoading)

  // The Signals tab names itself in the browser tab (re-check 2026-12-01, N6: it read "Bugs · glot.it · No reports yet").
  const pageWord = view === 'signals' ? 'Signals' : 'Bugs'
  usePublishPageContext({
    route: '/reports',
    title: allApps ? `${pageWord} · All apps` : projectName ? `${pageWord} · ${projectName}` : pageWord,
    summary: view === 'signals'
      ? reportsStatsLoading
        ? undefined
        : (reportsStats.openSignals ?? 0) > 0
          ? pluralizeWithCount(reportsStats.openSignals ?? 0, 'open signal')
          : 'No open signals'
      : loading
      ? 'Loading reports…'
      : total === 0
        ? hasFilters
          ? 'No reports match the current filters'
          : 'No reports yet'
        : `${pluralizeWithCount(total, 'report')}${criticalOnPage > 0 ? ` · ${criticalOnPage} critical` : ''}${selected.size > 0 ? ` · ${selected.size} selected` : ''}`,
    criticalCount: criticalOnPage,
    filters: {
      status: status || 'all',
      severity: severity || 'all',
      category: category || 'all',
      userCategory: userCategory || undefined,
      component: component || undefined,
      reporter: reporter || undefined,
      search: q || undefined,
      group: groupCollapse ? 'fingerprint' : 'none',
    },
    selection,
    actions: [
      {
        id: 'reports:triage-next',
        label: 'Triage next new report',
        hint: 'Jumps to the oldest unresolved new-status report',
        shortcut: 'g n',
        run: () => {
          const next = reports.find((r) => r.status === 'new')
          if (next) navigate(reportDetailPath(next.id, activeProjectId))
          else toast.info('No new reports to triage', 'Switch status filter to "new" to find them')
        },
      },
      {
        id: 'reports:clear-filters',
        label: 'Clear all filters',
        hint: 'Reset status / severity / category / search',
        run: () => setSearchParams(new URLSearchParams(), { replace: true }),
      },
      {
        id: 'reports:select-all',
        label: allSelected ? 'Clear selection' : 'Select all on this page',
        shortcut: 'A',
        run: toggleSelectAll,
      },
    ],
    questions: [
      status === 'new'
        ? 'Which of these new reports should I fix first?'
        : severity === 'critical'
          ? 'Summarize the critical bugs in this view'
          : 'What is the oldest unresolved report here?',
      'Are any of these reports likely duplicates?',
      selection
        ? `Explain the focused report (${selection.id.slice(0, 8)}) and why it matters`
        : 'How should I prioritise what is on screen?',
    ],
    mentionables: reports.slice(0, 12).map((r) => ({
      kind: 'report' as const,
      id: r.id,
      label: r.description?.slice(0, 60) ?? r.id.slice(0, 8),
      sublabel: `${r.status ?? 'unknown'} · ${r.severity ?? 'unscored'}`,
    })),
  })

  const moveCursor = useCallback(
    (delta: number) => {
      setCursor((c) => {
        const next = Math.max(0, Math.min(reports.length - 1, c + delta))
        // Scroll the focused row into view if it falls off-screen.
        requestAnimationFrame(() => {
          document
            .querySelector(`[data-row-index="${next}"]`)
            ?.scrollIntoView({ block: 'nearest' })
        })
        return next
      })
    },
    [reports.length],
  )

  useHotkeys(
    [
      {
        key: 'j',
        description: 'Next report',
        handler: () => {
          markQueueEngaged()
          moveCursor(1)
        },
      },
      {
        key: 'k',
        description: 'Previous report',
        handler: () => {
          markQueueEngaged()
          moveCursor(-1)
        },
      },
      {
        key: 'x',
        description: 'Toggle selection',
        handler: () => {
          markQueueEngaged()
          const r = reports[cursor]
          if (r) toggleSelect(r.id)
        },
      },
      {
        key: 'Enter',
        description: 'Open report',
        handler: () => {
          markQueueEngaged()
          openCursor()
        },
      },
      {
        key: ' ',
        description: 'Preview report (keeps list scroll)',
        handler: (e) => {
          e.preventDefault()
          markQueueEngaged()
          const r = reports[cursor]
          if (!r) return
          const next = new URLSearchParams(searchParams)
          if (next.get('preview') === r.id) next.delete('preview')
          else next.set('preview', r.id)
          setSearchParams(next)
        },
      },
      {
        key: 'Escape',
        description: 'Clear selection / close help',
        allowInInputs: true,
        handler: () => {
          setShowHelp(false)
          clearSelection()
          queueEngagedRef.current = false
          ;(document.activeElement as HTMLElement | null)?.blur?.()
        },
      },
      {
        key: '/',
        description: 'Focus search',
        handler: (e) => {
          e.preventDefault()
          markQueueEngaged()
          searchInputRef.current?.focus()
        },
      },
      { key: '?', description: 'Show shortcuts', handler: () => setShowHelp((v) => !v) },
      {
        key: 'a',
        description: 'Select all on page',
        handler: () => {
          markQueueEngaged()
          toggleSelectAll()
        },
      },
      // `[` and `]` collide with the global sidebar-collapse binding in
      // `Layout.tsx`. We honour the HotkeysModal docstring ("only paginates
      // while the queue has focus") by gating both on `queueEngagedRef`.
      // When engaged we paginate AND call `e.stopImmediatePropagation()`
      // so the global `[` doesn't also fire — the page hook is registered
      // with `capture: true` below so its listener runs *before* the
      // bubble-phase global one. When NOT engaged we no-op without
      // stopping propagation, so the global `[` keeps collapsing the
      // sidebar exactly as on every other page. We do this in the
      // handler (not via the binding's `preempt` flag) because the
      // suppress-or-fall-through choice is per-keystroke, not static.
      {
        key: ']',
        description: 'Next page (queue)',
        handler: (e) => {
          if (!queueEngagedRef.current) return
          if (page < totalPages - 1) {
            e.stopImmediatePropagation()
            setPage(page + 1)
          }
        },
      },
      {
        key: '[',
        description: 'Previous page (queue)',
        handler: (e) => {
          if (!queueEngagedRef.current) return
          if (page > 0) {
            e.stopImmediatePropagation()
            setPage(page - 1)
          }
        },
      },
    ],
    { enabled: !loading, capture: true },
  )

  const requestBulk = useCallback(
    (action: 'set_status' | 'set_severity' | 'dismiss', value?: string) => {
      // Ask first whenever reporters are told or work is stopped: undo cannot take those back.
      if (action === 'dismiss' || (action === 'set_status' && (value === 'dismissed' || value === 'fixed' || value === 'fixing'))) {
        setBulkReason('')
        setBulkNote('')
        setBulkNotice(reporterNoticeChoice(''))
        setPendingBulk({ action, value })
      } else {
        void runBulk(action, value)
      }
    },
    [runBulk],
  )

  const contextChips: ContextChip[] = []
  if (component) contextChips.push({ key: 'component', label: 'Component', value: component })
  if (reporter)
    contextChips.push({ key: 'reporter', label: 'Reporter', value: `${reporter.slice(0, 12)}…` })
  if (endUser)
    contextChips.push({ key: 'end_user', label: 'User', value: `${endUser.slice(0, 12)}…` })
  if (session)
    contextChips.push({ key: 'session', label: 'Session', value: `${session.slice(0, 12)}…` })
  if (area) contextChips.push({ key: 'area', label: 'Area', value: area })
  if (reporterKind) contextChips.push({ key: 'reporter_kind', label: 'Written by', value: reporterKind === 'end_user' ? 'your users' : reporterKind })
  if (breakdownBy) contextChips.push({ key: 'breakdown_by', label: 'Breakdown', value: 'checked only' })

  const queuedCount = reports.filter((r) => r.status === 'queued' || r.status === 'new').length
  const criticalQueuedCount = reports.filter(
    (r) => (r.status === 'queued' || r.status === 'new') && r.severity === 'critical',
  ).length

  const statusBannerShown = !reportsStatsLoading && isReportsBannerVisible(reportsStats) && !(emptyProject && setup.activeProject)
  // The status banner already says how many wait for review or are critical;
  // a second card saying "3 reports are waiting for triage" repeated it
  // (fresh-eyes sweep 2026-11-18). One strip.
  const bannerCoversQueue = reportsBannerCoversQueue(reportsStats, statusBannerShown)

  const recommendation = (() => {
    if (loading || error) return null
    if (total === 0 && !hasFilters) {
      // When we can diagnose the project, SdkConnectivityEmptyState renders
      // below with the actual answer ("your SDK hasn't checked in for 8
      // days") and its own CTA. Emitting this generic card too gave an empty
      // page three stacked banners that all said "no reports yet" — the
      // diagnostic strictly dominates, so yield to it.
      if (setup.activeProject) return null
      return {
        title: 'No reports yet',
        description:
          'Install the SDK in your app and trigger a test report to see the pipeline come alive.',
        cta: { label: 'Open setup wizard', to: '/onboarding' },
        tone: 'info' as const,
      }
    }
    if (bannerCoversQueue) return null
    if (criticalQueuedCount > 0) {
      return {
        title: `${pluralizeWithCount(criticalQueuedCount, 'critical report')} ${pluralize(criticalQueuedCount, 'needs', 'need')} triage`,
        description:
          'High-severity reports are still pending. Open them to confirm classification and start a fix.',
        cta: {
          label: 'Show critical untriaged',
          onClick: () => {
            const next = new URLSearchParams(searchParams)
            next.set('status', 'new')
            next.set('severity', 'critical')
            next.delete('page')
            setSearchParams(next)
          },
        },
        tone: 'urgent' as const,
      }
    }
    if (queuedCount > 0 && (!status || status === DEFAULT_REPORT_STATUS)) {
      return {
        title: `${pluralizeWithCount(queuedCount, 'report')} ${pluralize(queuedCount, 'is', 'are')} waiting for triage`,
        description:
          'Filter to the new bucket to confirm classification and decide who fixes them.',
        cta: { label: 'Filter to untriaged', onClick: () => setFilter('status', 'new') },
        tone: 'info' as const,
      }
    }
    return null
  })()

  const handleOpen = useCallback(
    (r: ReportRow) => {
      navigate(reportDetailPath(r.id, activeProjectId))
    },
    [navigate, activeProjectId],
  )

  const handleCopyLink = useCallback(
    (r: ReportRow) => {
      const url = reportPermalink(r.id, activeProjectId)
      navigator.clipboard.writeText(url).then(
        () => toast.success('Link copied'),
        () => toast.error('Could not copy link'),
      )
    },
    // activeProjectId: the link carries ?project=; a stale closure kept the
    // first project's id after a project switch.
    [toast, activeProjectId],
  )

  // The row x asks first (DismissReportDialog): dismissing tells the
  // reporter their report was closed, and that cannot be taken back.
  const [dismissTarget, setDismissTarget] = useState<ReportRow | null>(null)
  const handleDismiss = useCallback((r: ReportRow) => setDismissTarget(r), [])

  const handleDispatchFix = useCallback(
    async (r: ReportRow) => {
      // Inline dispatch — fire-and-forget POST and immediately link the user
      // to /fixes for the dispatch monitor. Subscribing to SSE per-row would
      // be wasteful when the user can already babysit one job at a time on
      // the Fixes page; here we just queue the work and confirm it landed.
      if (allApps && r.project_id !== activeProjectId) {
        toast.error('Open this bug to start a fix', otherAppDispatchNote(r.project_name))
        return
      }
      setDispatching(prev => new Set(prev).add(r.id))
      const res = await apiFetch<{ dispatchId: string }>(`/v1/admin/fixes/dispatch`, {
        method: 'POST',
        body: JSON.stringify({ reportId: r.id, projectId: r.project_id }),
      })
      setDispatching(prev => {
        const next = new Set(prev)
        next.delete(r.id)
        return next
      })
      if (!res.ok) {
        const h = humanizeDispatchError(res.error)
        const target = h.action?.target
        toast.error(
          h.title,
          h.hint,
          h.action && target?.kind === 'route'
            ? { label: h.action.label, onClick: () => navigate(target.hash ? `${target.to}#${target.hash}` : target.to) }
            : undefined,
        )
        return
      }
      // This row does not stream progress; the Fixes page does.
      toast.success('Fix started', 'The agent usually opens a draft PR in 2 to 6 minutes.', {
        label: 'Watch on Fixes',
        onClick: () => navigate('/fixes?tab=attempts'),
      })
      reload()
    },
    [toast, reload, navigate, allApps, activeProjectId],
  )

  const setView = (next: 'bugs' | 'signals') => {
    const params = new URLSearchParams(searchParams)
    if (next === 'signals') params.set('view', 'signals')
    else params.delete('view')
    params.delete('page')
    setSearchParams(params)
  }
  // One tab strip: the Signals count is the server's (open guesses still in their 14 days).
  const viewTabs = (
    <SegmentedControl
      value={view}
      onChange={setView}
      ariaLabel="Bugs or signals"
      options={[
        { id: 'bugs', label: 'Bugs' },
        { id: 'signals', label: 'Signals', count: reportsStats.openSignals || undefined },
      ]}
    />
  )

  if (view === 'signals') {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-reports">
        <PageHeaderBar
          title={copy?.title ?? 'Bugs'}
          icon={<IconReports />}
          projectScope={allApps ? 'All apps' : projectName}
          purpose="Guesses Mushi Mushi made on its own. Keep the real ones as bugs; the rest leave after 14 days."
          helpTitle="About signals"
          helpWhatIsIt="A signal is a guess nobody reported: a code-audit finding, or rage or dead clicks seen by Sentry. It has no Fix button and is not diagnosed or counted against your plan."
          helpUseCases={['Promote a real one: it moves to Bugs and is diagnosed.', 'Dismiss a wrong one.', 'Ignore the rest: each leaves after 14 days.']}
          helpHowToUse="Open a signal to read its evidence, then promote or dismiss it."
        />
        {viewTabs}
        <SignalsList scope={fetchScope} enabled onChanged={reloadReportsStats} />
      </div>
    )
  }

  // The list's header: one element at one place in the tree, so a search that empties the
  // list never remounts it (the field would lose focus while you type).
  const filterBar = (
    <ReportsFilterBar
      embedded
      searchInput={searchInput}
      onSearchInputChange={setSearchInput}
      searchInputRef={searchInputRef}
      status={status}
      category={category}
      severity={severity}
      platform={platform}
      sdkPackage={sdkPackage}
      origin={origin}
      source={source}
      days={days}
      verdict={verdict}
      contextChips={contextChips}
      hasFilters={hasFilters}
      onSetFilter={setFilter}
      onClearAll={() => {
        setSearchInput('')
        setSearchParams({})
      }}
      quickFilters={
        <>
          <ReportsQuickFilters status={status} severity={severity} scope={fetchScope} onSetFilter={setFilter} inline facets={data?.facets ?? null} note={chipNote} />
          <BreakdownFilterChips value={breakdown} onSetFilter={setFilter} />
        </>
      }
      savedViews={
        <SavedViewsRow
          scope="reports"
          currentQuery={searchParams.toString()}
          onApply={(q) => {
            const next = new URLSearchParams(q)
            setSearchParams(next)
            setSearchInput(next.get('q') ?? '')
          }}
        />
      }
    />
  )

  const listLoading = loading || (total === 0 && !hasFilters && status === DEFAULT_REPORT_STATUS && reportsStatsLoading)
  const listShowsTable = !listLoading && !error && !noOpenButSomeClosed && reports.length > 0
  // An empty list under a status chip: the same filters may match under another status.
  const otherTabs = otherTabsMatch(status, severity, data?.facets ?? null)
  const listBody = (
    listLoading ? (
      <TableSkeleton rows={8} columns={6} showFilters={false} label="Loading reports" />
    ) : error ? (
      <PageLoadError error={error} resource="reports" onRetry={reload} />
    ) : noOpenButSomeClosed ? (
      <EmptyState
        title="No open bugs."
        description="Every bug is fixed or dismissed."
        action={
          <Btn kind="open" size="sm" variant="ghost" onClick={() => setFilter('status', '')}>
            Show all bugs
          </Btn>
        }
      />
    ) : reports.length === 0 && breakdown && !otherTabs ? (
      // A breakdown filter on older bugs finds nothing by design: say why, not just "no match".
      <EmptyState
        title={`No bugs here broke as "${breakdownFilterLabel(breakdown) ?? breakdown}".`}
        description={`How a bug broke is recorded from ${BREAKDOWNS_RECORDED_FROM}, as each new report is diagnosed. Bugs reported before then have none.`}
        action={
          <Btn kind="open" size="sm" variant="ghost" onClick={() => setFilter('breakdown', '')} data-testid="reports-empty-clear-breakdown">
            Clear this filter
          </Btn>
        }
      />
    ) : reports.length === 0 && hasFilters ? (
      <EmptyState
        title="No reports match the selected filters."
        description={otherTabs ? otherTabs.line : 'Try clearing a filter or widening the time window in the search bar.'}
        action={
          otherTabs ? (
            // The matches sit under another status (live walk 2026-12-05: a component's 2 reports were under Fixing).
            <Btn kind="open" size="sm" onClick={() => setFilter('status', '')} data-testid="reports-empty-show-all">
              Show all {otherTabs.total}
            </Btn>
          ) : hasFilters ? (
            <Btn kind="open" glyph="none"
              size="sm"
              variant="ghost"
              onClick={() => {
                setSearchInput('')
                setSearchParams({})
              }}
            >
              Clear all filters
            </Btn>
          ) : undefined
        }
      />
    ) : reports.length === 0 ? (
      // RecommendedAction above already shows the generic "No reports yet"
      // headline. Slot a connectivity diagnostic underneath so users get
      // the *answer* — "your SDK is reaching the wrong backend" / "your
      // SDK has never authenticated" — instead of just being told to
      // install something they almost certainly already have.
      // Only renders when we have a project to diagnose; the legacy
      // fallback (no active project) keeps the bare RecommendedAction.
      // With zero reports and no filters the first-diagnosis block leads:
      // one click sends a test report and renders the classification
      // inline, so the empty state IS the aha rather than a link to it.
      setup.activeProject ? (
        <div className="space-y-4">
          {!hasFilters && (
            <FirstDiagnosisInline
              surface="reports"
              projectId={setup.activeProject.project_id}
              projectName={setup.activeProject.project_name}
              onDiagnosed={() => {
                setup.reload()
                reload()
              }}
            />
          )}
          <StartingPointHint projectId={setup.activeProject.project_id} surface="bugs" />
          <SdkConnectivityEmptyState
            projectId={setup.activeProject.project_id}
            projectName={setup.activeProject.project_name}
            lastReportAt={null}
            diagnostic={setup.getStep('sdk_installed')?.diagnostic ?? null}
            adminHost={setup.data?.admin_endpoint_host ?? null}
            // The card above has the page's one "Send test report" button.
            hideTestCta={!hasFilters}
            onTestReportSent={() => {
              setup.reload()
              reload()
            }}
          />
        </div>
      ) : null
    ) : (
      // `data-mushi-reports-queue` is the engagement sentinel. The
      // pointerdown listener installed alongside `queueEngagedRef`
      // promotes any click inside this container to "queue is engaged"
      // so subsequent `[` / `]` paginate; a click anywhere else
      // disengages so the global sidebar-collapse hotkey wins again.
      <div data-mushi-reports-queue>
        {sampleNote && (
          <p className="px-3 pt-2 text-xs text-fg-muted" role="note" data-testid="reports-sample-note">{sampleNote}</p>
        )}
        <ReportsTable
          reports={reports}
          total={total}
          page={page}
          totalPages={totalPages}
          sort={sort}
          dir={dir}
          selected={selected}
          cursor={cursor}
          allSelected={allSelected}
          someSelected={someSelected}
          dispatching={dispatching}
          groupCollapse={groupCollapse}
          expandedGroups={expandedGroups}
          onToggleGroup={toggleGroup}
          onToggleSelectAll={toggleSelectAll}
          onToggleSelect={toggleSelect}
          onSetSort={setSort}
          onSetCursor={setCursor}
          onSetPage={setPage}
          onOpen={handleOpen}
          onCopyLink={handleCopyLink}
          onDismiss={handleDismiss}
          onDispatchFix={handleDispatchFix}
          preflight={preflight}
          preflightProjectId={allApps ? activeProjectId ?? '' : null}
          groupedByApp={allApps}
          bare
        />
      </div>
    )
  )

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-reports">
      <PageHeaderBar
        title={copy?.title ?? 'Bugs'}
        icon={<IconReports />}
        projectScope={allApps ? 'All apps' : projectName}
        description={copy?.description ?? 'User-felt friction reports waiting for review. Sort by severity, start fixes, or dismiss noise.'}
        purpose={bugsPurpose(data?.facets?.bySourceKind)}
        helpTitle={copy?.help?.title ?? 'About bugs'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? "Every bug from your users, Sentry, Mushi Mushi's checks and your backlog, grouped and ranked by how bad it is and how many people it reaches. Confirm severity, then send it to a fix or dismiss it."}
        helpUseCases={[
          ...(copy?.help?.useCases ?? [
            'Review incoming reports — sort by severity, filter by status',
            'Bulk-dismiss noise or escalate a batch of regressions in one click',
            'Drill into a single report for the original payload, screenshots, and timeline',
          ]),
          // The severity guide used to be its own panel under the banner.
          ...TRIAGE_SEVERITY_DEFINITIONS.map((sev) => `${sev.label}: ${sev.plain} ${sev.triageHint}`),
        ]}
        helpHowToUse={copy?.help?.howToUse ?? 'Use j/k to move, x to select, Enter to open, / to search, ? for the full cheat sheet. Click a column header to sort. Select rows to reveal bulk actions.'}
      >
        <FreshnessPill at={lastFetchedAt} isValidating={isValidating} channel={channelState} />
        {!allApps && activeProjectId && (
          <Btn kind="open" glyph="down"
            type="button"
            // "Open the worst" (Fix first) is the page's one dark button (live walk 2026-12-01: two).
            variant="ghost"
            size="sm"
            onClick={() => setFileIssueOpen((v) => !v)}
            aria-expanded={fileIssueOpen}
            data-testid="mushi-reports-file-issue-toggle"
          >
            Report an issue
          </Btn>
        )}
        <Btn kind="open" glyph="down"
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => (sentryImportOpen ? closeSentryImport() : setSentryImportOpen(true))}
          aria-expanded={sentryImportOpen}
          data-testid="mushi-reports-sentry-import-toggle"
        >
          Import from Sentry
        </Btn>
        {/* No "903 total · page 1/19" here: the Open chip and the pager carry
            the count (round-3 sweep 2026-11-19: 903 was on the page 4×). */}
        {/* One help button: "How this page works" lists the shortcuts and the
            ? key still opens the cheat sheet; a second "?" button beside it
            read as two helps (R2 sweep 2026-11-18). */}
      </PageHeaderBar>

      {/* The view tabs and the severity counts share one line (ADR 0081): the counts were four tiles. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {viewTabs}
        <BugSourceBar bySourceKind={data?.facets?.bySourceKind} />
        <PhoneCollapse label="Severity counts" testId="reports-kpi-collapse">
          <ReportsKpiStrip
            scope={fetchScope}
            activeSeverity={severity}
            onFilter={(sev, windowDays) => {
              // The count is non-dismissed reports of that severity
              // from the window; open exactly that list.
              const next = new URLSearchParams(searchParams)
              for (const [k, v] of Object.entries(kpiTileFilter(sev || null, windowDays, { status, days }))) {
                if (v) next.set(k, v)
                else next.delete(k)
              }
              next.delete('page')
              setSearchParams(next)
            }}
          />
        </PhoneCollapse>
      </div>

      {fileIssueOpen && !allApps && activeProjectId && (
        <ReportsFileIssue projectId={activeProjectId} projectName={projectName ?? null} onClose={() => setFileIssueOpen(false)} onFiled={reloadAll} />
      )}
      {sentryImportOpen && <ReportsSentryImport onClose={closeSentryImport} onImported={reloadAll} />}

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            // On an empty project the first-diagnosis card below has the one
            // "Send test report" button; this banner would repeat it.
            show: statusBannerShown,
            children: (
              <ReportsStatusBanner
                stats={reportsStats}
                onRefresh={reloadAll}
                refreshing={reportsStatsValidating || isValidating}
              />
            ),
          },
        ]}
      />

      {/* Which bug to fix first: worst severity, most people hit, no fix on the way (journeys 2026-10-27). */}
      {/* The area line ("The most reported area is …") is Fix first's second line, not a card (ADR 0081). */}
      <FixFirstQueue scope={fetchScope} narrative={<DogfoodNarrativeBanner inline />} />

      {recommendation && (
        <RecommendedAction
          title={recommendation.title}
          description={recommendation.description}
          // With bugs listed, "Open the worst" (Fix first) is the page's one
          // main button and this card's step is a quiet link (journeys 2026-10-27).
          cta={total > 0 ? undefined : recommendation.cta}
          actions={total > 0 && recommendation.cta ? [{ ...recommendation.cta, tone: 'ghost' }] : undefined}
          tone={recommendation.tone}
        />
      )}

      <BulkBar
        count={selected.size}
        busy={bulkBusy}
        disabledReason={
          allApps && selectionCrossesPinnedApp(reports, selected, activeProjectId)
            ? OTHER_APP_BULK_REASON
            : null
        }
        onClear={clearSelection}
        onSetStatus={(v) => requestBulk('set_status', v)}
        onSetSeverity={(v) => requestBulk('set_severity', v)}
        onDismiss={() => requestBulk('dismiss')}
        onCloseFixed={() => {
          setBulkNote('')
          setPendingBulk({ action: 'close_fixed' })
        }}
        extra={
          bulkWorkerProjectId ? (
            <>
              {/* ADR 0111: the selected findings in one pull request, the bar's one main action. */}
              <FixTogetherButton
                projectId={bulkWorkerProjectId}
                reportIds={[...selected]}
                titleOf={(id) => {
                  const r = reports.find((x) => x.id === id)
                  // The same headline the list row shows (ReportRowView), not the raw description.
                  return reportHeadline(r?.title || r?.summary || r?.description?.slice(0, 120) || '') || id.slice(0, 8)
                }}
                onStarted={reloadAll}
              />
              <SendToWorkerButton projectId={bulkWorkerProjectId} reportIds={[...selected]} data-testid="bulk-send-to-worker" />
            </>
          ) : null
        }
      />

      {pendingBulk && (
        <ConfirmDialog confirmKind="send"
          {...bulkConfirmCopy(pendingBulk, selected.size)}
          tone="danger"
          loading={bulkBusy}
          confirmDisabled={(pendingBulk.action === 'dismiss' || pendingBulk.value === 'dismissed') && !reporterNoticeReady(bulkNotice, bulkReason)}
          onCancel={() => setPendingBulk(null)}
          onConfirm={async () => {
            const { action, value } = pendingBulk
            const closing = action === 'dismiss' || value === 'dismissed'
            await runBulk(action, value, closing ? bulkReason : undefined, action === 'close_fixed' || closing ? bulkNote.trim() : undefined, closing ? reporterNoticeFields(bulkNotice, bulkReason) : undefined)
            setPendingBulk(null)
          }}
        >
          {(pendingBulk.action === 'dismiss' || pendingBulk.value === 'dismissed') && (
            <CloseReasonSelect
              value={bulkReason}
              onChange={setBulkReason}
              count={selected.size}
              note={bulkNote}
              onNoteChange={setBulkNote}
              reporterNotice={{ value: bulkNotice, onChange: setBulkNotice }}
            />
          )}
          {pendingBulk.action === 'close_fixed' && (
            <FixedHowField value={bulkNote} onChange={setBulkNote} count={selected.size} />
          )}
        </ConfirmDialog>
      )}

      {dismissTarget && (
        <DismissReportDialog
          report={dismissTarget}
          onClose={() => setDismissTarget(null)}
          onDismissed={reload}
        />
      )}

      <StagedChangesBanner
        count={reportsStaged.stagedCount}
        onApply={reportsStaged.apply}
        onDiscard={reportsStaged.discard}
        noun="new report"
      />

      {emptyProject ? (
        listBody
      ) : (
        // One surface for the list (ADR 0081): the filter bar is its header, the rows or the
        // empty line its body, the pager its footer. The filter card used to float above it.
        <Card data-testid="reports-list">
          {filterBar}
          {listShowsTable ? listBody : <div className="px-3 py-2">{listBody}</div>}
        </Card>
      )}

      <ReportPreviewDrawer
        previewId={searchParams.get('preview')}
        onSeen={markSeenLocally}
        onClose={() => {
          const next = new URLSearchParams(searchParams)
          next.delete('preview')
          setSearchParams(next)
        }}
      />

      {showHelp && <HelpOverlay onClose={() => setShowHelp(false)} />}
    </div>
  )
}
