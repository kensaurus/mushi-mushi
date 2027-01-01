// mushi-mushi-allowlist: a page of panes (pageFrameForPath): Layout adds no padding here, so there is no stack root; each pane pads itself with PANE_PAD
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, Outlet, useMatch, useNavigate, useSearchParams } from 'react-router-dom'
import { reportPermalink } from '../lib/reportUrl'
import { bugListPath, openBugPath } from '../lib/bugListUrl'
import { focusQuietly } from '../lib/quietFocus'
import { PANE_FOCUS, type BugPane } from '../lib/bugPane'
import { ListDetailSplit } from '../components/split/ListDetailSplit'
import { OpenBugPane } from '../components/reports/OpenBugPane'
import { PANE_PAD, TOP_LINE_CLASS } from '../lib/pageLayout'
import { NoAppState } from '../components/NoAppState'
import { usePageData } from '../lib/usePageData'
import { useRealtimeReload } from '../lib/realtime'
import { useFocusRefresh } from '../lib/useFocusRefresh'
import { useStagedRealtime } from '../lib/useStagedRealtime'
import { StagedChangesBanner } from '../components/StagedChangesBanner'
import { usePublishPageContext } from '../lib/pageContext'
import { apiFetch } from '../lib/supabase'
import { useToast } from '../lib/toast'
import { useUndoableBulk } from '../lib/useUndoableBulk'
import { pressedOnControl, useHotkeys } from '../lib/useHotkeys'
import { useSetupStatus } from '../lib/useSetupStatus'
import { fixedNotConfirmed } from '../components/fixes/TriedIt'
import { fixGateFor } from '../lib/fixGate'
import { useEntitlements } from '../lib/useEntitlements'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { combinedFetchScope, useProjectScopeMode } from '../lib/projectScope'
import { useDispatchPreflight } from '../lib/useDispatchPreflight'
import {
  PageEmpty,
  Btn,
  FreshnessPill,
} from '../components/ui'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { BulkBar } from '../components/reports/BulkBar'
import { SendToWorkerButton } from '../components/pipeline/SendToWorkerButton'
import { FixTogetherButton } from '../components/reports/FixTogetherButton'
import { usePageCopy } from '../lib/copy'
import { HelpOverlay } from '../components/reports/HelpOverlay'
import { ReportsFilterBar, type ContextChip } from '../components/reports/ReportsFilterBar'
import { ReportsQuickFilters } from '../components/reports/ReportsQuickFilters'
import { BREAKDOWNS_RECORDED_FROM, breakdownFilterLabel, sanitizeBreakdown } from '../lib/experienceView'
import { ReportPreviewDrawer } from '../components/reports/ReportPreviewDrawer'
import { BugSidePanel } from '../components/reports/BugSidePanel'
import { SavedViewsRow } from '../components/SavedViewsRow'
import { ReportsKpiStrip } from '../components/reports/ReportsKpiStrip'
import { FixFirstQueue } from '../components/reports/FixFirstQueue'
import { ReportsStatusBanner } from '../components/reports/ReportsStatusBanner'
import { ReportsSentryImport } from '../components/reports/ReportsSentryImport'
import { useSharedPicture } from '../lib/useSharedPicture'
import { ReportsFileIssue } from '../components/reports/ReportsFileIssue'
import { WaitingReports } from '../components/reports/WaitingReports'
import {
  EMPTY_REPORTS_STATS,
  type ReportsStats,
} from '../components/reports/ReportsStatsTypes'
import { isReportsBannerVisible, TRIAGE_SEVERITY_DEFINITIONS } from '../lib/reportsExplainer'
import { ReportsTable, ReportsTableSkeleton } from '../components/reports/ReportsTable'
import { UNSURE_HELP } from '../components/bug/SeverityBlock'
import { buildListBlocks, toggleExpandParam } from '../components/reports/reportDisplayRows'
import { useWideBody } from '../lib/useWideBody'
import { usePhone } from '../lib/phone'
import { useActiveOrgRole } from '../lib/useActiveOrgRole'
import { isReadOnlyRole } from '../lib/orgPermissions'
import { PAGE_SIZE, withLocallySeen, type ReportRow, type SortDir, type SortField } from '../components/reports/types'
import { pluralizeWithCount, reportHeadline } from '../lib/format'
import { parseSecurityFixState, SECURITY_FIX_STATE_WORDS } from '../lib/securityLine'
import { DogfoodNarrativeBanner } from '../components/DogfoodNarrativeBanner'
import { SdkConnectivityEmptyState } from '../components/SdkHealthSummary'
import { FirstDiagnosisInline } from '../components/onboarding/FirstDiagnosisScreen'
import { PageLoadError } from '../components/PageLoadError'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { DismissReportDialog } from '../components/reports/DismissReportDialog'
import { CloseReasonSelect } from '../components/reports/CloseReasonSelect'
import { useNeedsYouRun } from '../components/reports/useNeedsYouRun'
import { reporterNoticeChoice, reporterNoticeFields, reporterNoticeReady } from '../lib/closeReasons'
import { FixedHowField } from '../components/reports/FixedHowField'
import { bugsPurpose, bulkConfirmCopy, defaultSortDir, DEFAULT_REPORT_STATUS, hiddenTestNote, kpiTileFilter, otherTabsMatch, resolveStatusParam, sampleListNote, sanitizeListFilters, STATUS_CHIPS, statusParamValue, type ReportListFacets } from '../lib/reportsListFilters'
import { humanizeDispatchError } from '../lib/dispatchConfirm'
import { OTHER_APP_BULK_REASON, otherAppDispatchNote, preflightForReportRow, selectionCrossesPinnedApp } from '../components/reports/allAppsRowActions'
import { StartingPointHint } from '../components/onboarding/StartingPointHint'

/**
 * From this body width a bug sits beside the list; under it the list, or the open bug, has the page. The
 * bug keeps 28rem. A 1280 px laptop with the sidebar open has 65rem, which leaves the list 37rem; 1024 px
 * with the narrow sidebar has 59rem, too little for both.
 */
const PANEL_FROM_REM = 61

/**
 * `/reports` is the list; `/reports/:id` is the same list with that bug open beside it (alone on a narrow
 * screen). One route element for both, so the list keeps its rows, its ticks and its place.
 */
export function ReportsPage() {
  const openId = useMatch('/reports/:id')?.params.id
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const toast = useToast()
  const undoable = useUndoableBulk()
  const activeProjectId = useActiveProjectId()
  const entitlements = useEntitlements()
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
  // One app: your role on it. All apps: your role in the team.
  const teamReadOnly = isReadOnlyRole(useActiveOrgRole().role)
  const readOnly = teamReadOnly || (!allApps && !entitlements.canEditProject)
  // Bugs: people's reports, thrown errors, promoted guesses. Signals (machine guesses, ADR 0075 §7)
  // is its own page (SignalsPage, r4 P2-11b); an old `/reports?view=signals` link opens it.
  const oldSignalsLink = !openId && searchParams.get('view') === 'signals'

  // Opens on Open (waiting on a decision); `?status=all` lists every bug.
  // '' means every status below (lib/reportsListFilters resolveStatusParam).
  const status = resolveStatusParam(searchParams.get('status'))
  // All and a link's wider filter mix bugs in every state, so their Progress column sorts too.
  const mixedStates = status !== 'open' && !STATUS_CHIPS.some((b) => b.value !== '' && b.value === status)
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANEL_FROM_REM)
  // Where only one fits, an open bug has the screen and the list waits behind it. A link straight to a
  // bug on a phone never reads the list until the person goes back to it.
  const bugAlone = Boolean(openId) && wide !== true
  const phone = usePhone()
  const [listSeen, setListSeen] = useState(!openId)
  if (!listSeen && !bugAlone) setListSeen(true)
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
  const reporterKind = ['end_user', 'operator', 'tester', 'agent', 'machine'].includes(reporterKindParam) ? reporterKindParam : ''
  // Home's security line opens the findings it counts; any other value is dropped.
  const riskKind = searchParams.get('risk_kind') === 'security' ? 'security' : ''
  const auditFiled = searchParams.get('audit_filed') === 'unsorted' ? 'unsorted' : ''
  const fixState = parseSecurityFixState(searchParams.get('fix_state'))
  // Checked breakdowns only (Home's grid in Checked mode, review r3); any other value is dropped.
  const breakdownBy = searchParams.get('breakdown_by') === 'checked' ? 'checked' : ''
  // `already_fixed`: the coding agent says the bug is already fixed (ADR 0104).
  const verdict = searchParams.get('verdict') === 'already_fixed' ? 'already_fixed' : ''
  // `days` (created in the last N days) is set by the severity KPI tiles and
  // the critical banners so the list counts what the tile counted.
  // Worst first (ADR 0147 §3); one press on Age is newest first. The API breaks ties by newest, then id.
  const sort = (searchParams.get('sort') as SortField | null) ?? 'severity'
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
    if (riskKind) p.set('risk_kind', riskKind)
    if (auditFiled) p.set('audit_filed', auditFiled)
    if (fixState) p.set('fix_state', fixState)
    if (days) p.set('days', days)
    if (verdict) p.set('verdict', verdict)
    if (q) p.set('q', q)
    p.set('sort', sort)
    p.set('dir', dir)
    p.set('limit', String(PAGE_SIZE))
    p.set('offset', String(page * PAGE_SIZE))
    // The chips' counts from these same filters (lib/reportsListFilters chipStats).
    p.set('facets', '1')
    // New, Sorted and Reopened are parts of Open, which leaves the library updates out (server open-bugs.ts).
    p.set('updates', 'apart')
    return p.toString()
  }, [status, category, userCategory, severity, platform, sdkPackage, origin, source, component, reporter, endUser, session, area, breakdown, reporterKind, breakdownBy, riskKind, auditFiled, fixState, days, verdict, q, sort, dir, page])

  const { data, loading, error, isValidating, lastFetchedAt, reload } = usePageData<{ reports: ReportRow[]; total: number; facets?: ReportListFacets | null; testFallback?: boolean; breakdownsShown?: boolean }>(
    // One app: wait for the pin so the first fetch doesn't briefly show
    // every app. All apps is the opposite — fetch with no pin.
    listSeen && !oldSignalsLink && (allApps || activeProjectId) ? `/v1/admin/reports?${queryString}` : null,
    // fetchScope: All apps keeps the last concrete id, so activeProjectId
    // does not change when the switcher toggles. The list must refetch.
    // All apps does not depend on the pin: opening another app's bug moves it, and the list is the same.
    { deps: [queryString, allApps ? 'all' : activeProjectId, fetchScope], scope: fetchScope },
  )

  const {
    data: reportsStatsData,
    loading: reportsStatsLoading,
    reload: reloadReportsStats,
    isValidating: reportsStatsValidating,
  } = usePageData<ReportsStats>(
    // `?apps=all` is the only signal that asks the server for team-wide
    // totals. Omitting the project pin alone still returns one app.
    !listSeen ? null : allApps ? '/v1/admin/reports/stats?apps=all' : '/v1/admin/reports/stats',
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
  // A picture shared from the phone opens the same form, and asks for the app: the one open here may be another.
  const [sharedPicture, dropSharedPicture] = useSharedPicture()
  const closeFileIssue = () => {
    setFileIssueOpen(false)
    dropSharedPicture()
  }
  const closeSentryImport = useCallback(() => {
    setSentryImportOpen(false)
    if (searchParams.has('import')) {
      const next = new URLSearchParams(searchParams)
      next.delete('import')
      setSearchParams(next, { replace: true })
    }
  }, [searchParams, setSearchParams])

  // Bugs opened beside the list this session (the server stamped admin_seen_at on that
  // read; the list was fetched before it). The preview shows no answer, so it doesn't count.
  const [seenLocally, setSeenLocally] = useState<ReadonlyMap<string, string>>(() => new Map())
  const markSeenLocally = useCallback((reportId: string) => {
    setSeenLocally((prev) => new Map(prev).set(reportId, new Date().toISOString()))
  }, [])
  const reports = useMemo(() => withLocallySeen(data?.reports ?? [], seenLocally), [data, seenLocally])
  // The rows as drawn, folded groups and app blocks included: the table draws them and the keys walk them.
  const blocks = useMemo(() => buildListBlocks(reports, { byApp: allApps, groupCollapse, expandedGroups }), [reports, allApps, groupCollapse, expandedGroups])
  const drawn = useMemo(() => blocks.flatMap((b) => b.rows), [blocks])
  const total = data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  const [selected, setSelected] = useState<Set<string>>(new Set())
  /** Changes made here that the open bug's own answer does not know yet. */
  const [changed, setChanged] = useState(0)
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
  const listRef = useRef<HTMLElement | null>(null)
  const listScrollRef = useRef<HTMLDivElement | null>(null)
  const reportsStaged = useStagedRealtime({
    tables: ['reports'],
    projectId: realtimeProjectId,
    enabled: !allApps,
    onApply: reload,
    shouldAutoApply: () =>
      selected.size === 0 &&
      cursor === 0 &&
      // Never under a person reading a bug, or part-way down the list.
      !openId &&
      (listScrollRef.current?.scrollTop ?? 0) < 10,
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
  // The last bug left the list (answered, dismissed): the one above takes its place, not an empty panel.
  useEffect(() => {
    if (drawn.length > 0) setCursor((c) => Math.min(c, drawn.length - 1))
  }, [drawn.length])
  // A live bug waits for an answer: a list that comes back in another order must not put another bug under its buttons.
  const asking = useRef<string | null>(null)
  useLayoutEffect(() => {
    const at = asking.current ? drawn.findIndex((d) => d.row.id === asking.current) : -1
    if (at >= 0) setCursor(at)
  }, [drawn])
  useEffect(() => {
    const row = drawn[cursor]?.row
    asking.current = row && fixedNotConfirmed(row) ? row.id : null
  }, [drawn, cursor])

  // A tick is only for changing bugs, so a viewer has none.
  const toggleSelect = useCallback((id: string) => {
    if (readOnly) return
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [readOnly])

  // Bulk "send to my local worker": every selected report must be in one app,
  // the app the worker lanes belong to.
  const bulkWorkerProjectId = useMemo(() => {
    const apps = new Set(reports.filter((r) => selected.has(r.id)).map((r) => r.project_id))
    return apps.size === 1 ? [...apps][0]! : null
  }, [reports, selected])
  const allSelected = reports.length > 0 && reports.every((r) => selected.has(r.id))
  const someSelected = !allSelected && reports.some((r) => selected.has(r.id))

  const toggleSelectAll = useCallback(() => {
    if (readOnly) return
    setSelected((prev) => {
      if (reports.every((r) => prev.has(r.id))) return new Set()
      const next = new Set(prev)
      for (const r of reports) next.add(r.id)
      return next
    })
  }, [reports, readOnly])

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
    async (action: 'set_status' | 'set_severity' | 'dismiss' | 'close_fixed', value?: string, reason?: string, note?: string, extra?: Record<string, string>): Promise<boolean> => {
      if (selected.size === 0) return false
      if (allApps && selectionCrossesPinnedApp(reports, selected, activeProjectId)) {
        toast.error('Bulk actions stay on one app', OTHER_APP_BULK_REASON)
        return false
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
        return false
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
          asked: ids.length,
          skipped: res.data?.skipped?.length ?? 0,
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
      return true
    },
    [selected, toast, clearSelection, reload, undoable, allApps, reports, activeProjectId],
  )

  // A bug's address keeps the list's filters, so a refresh or Back shows the same list beside it.
  const hrefOf = useCallback(
    (r: Pick<ReportRow, 'id'>) => openBugPath(r.id, searchParams, activeProjectId),
    [searchParams, activeProjectId],
  )
  const openCursor = useCallback(() => {
    const r = drawn[cursor]?.row
    if (r) navigate(hrefOf(r))
  }, [cursor, drawn, navigate, hrefOf])
  const { steps: run, onDecided } = useNeedsYouRun(openId, phone && bugAlone)
  const toList = useCallback(() => navigate(bugListPath(searchParams)), [navigate, searchParams])
  const closeBug = run?.onClose ?? toList

  // Publish page context so Ask Mushi, the hotkeys modal, and command
  // palette all see the user's current filters, the number of matches,
  // and the focused/previewed report. Recomputed on every render so
  // closures over `reports` / `cursor` stay fresh; the registry dedupes
  // via a JSON key in `usePublishPageContext`.
  const previewId = searchParams.get('preview') ?? ''
  const focusedReport = drawn[cursor]?.row ?? null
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
  const hasFilters = Boolean((status !== DEFAULT_REPORT_STATUS && status) || category || userCategory || severity || platform || sdkPackage || origin || source || component || reporter || endUser || session || area || breakdown || reporterKind || breakdownBy || riskKind || auditFiled || fixState || days || verdict || q)
  // An app with no real report lists its test rows instead (ADR 0075 §10): nothing is hidden then.
  const sampleNote = sampleListNote(data?.testFallback, reports.length)
  // The server's word (its flag, or a breakdown stored before). Until it has answered the title has the room.
  const showBroke = data ? data.breakdownsShown !== false : false
  const hiddenTest = sampleNote ? null : hiddenTestNote(data?.facets, source)
  // A project with no reports at all and nothing filtered: the page is the
  // "get your first report" state, so the filter rails and the second and
  // third "Send test report" buttons stay out of it (re-audit 2026-11-11).
  // On the default Open list an empty page can still mean every bug is
  // closed: that is "nothing open", not "no reports yet".
  const noOpenButSomeClosed =
    !loading && !error && total === 0 && !hasFilters && status === DEFAULT_REPORT_STATUS && reportsStats.totalAllTime > 0
  const emptyProject = !loading && !error && total === 0 && !hasFilters && !noOpenButSomeClosed && !(status === DEFAULT_REPORT_STATUS && reportsStatsLoading)

  // Signals names itself on its own page (SignalsPage, r4 P2-11b).
  const pageWord = 'Bugs'
  // An open bug speaks for the page (ReportDetailPage publishes its own).
  usePublishPageContext(openId ? null : {
    route: '/reports',
    title: allApps ? `${pageWord} · All apps` : projectName ? `${pageWord} · ${projectName}` : pageWord,
    summary: !data
      ? loading ? 'Loading reports…' : undefined
      : total === 0
        ? hasFilters
          ? 'No reports match the current filters'
          : 'No reports yet'
        : sampleNote
          ? `no real bugs yet, ${pluralizeWithCount(total, 'test or sample bug')} to look at`
        : `${pluralizeWithCount(total, 'report')}${criticalOnPage > 0 ? ` · ${criticalOnPage} critical` : ''}${selected.size > 0 ? ` · ${selected.size} selected` : ''}`,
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
          if (next) navigate(hrefOf(next))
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
        const next = Math.max(0, Math.min(drawn.length - 1, c + delta))
        // Scroll the focused row into view if it falls off-screen.
        requestAnimationFrame(() => {
          const id = drawn[next]?.row.id
          const link = id && listRef.current ? shownLink(listRef.current, id) : undefined
          link?.scrollIntoView({ block: 'nearest' })
          // Someone who is in the list with the keyboard takes the focus along; nobody else loses theirs.
          if (link && listRef.current?.contains(document.activeElement)) focusQuietly(link, { preventScroll: true })
        })
        return next
      })
    },
    [drawn],
  )

  // The bug in hand: the one somebody opened (`?preview=`, which reads the whole report), else the row
  // the keyboard is on, shown from the list's own data.
  const setPreview = useCallback(
    (id: string | null, opts?: { replace: boolean }) => {
      const next = new URLSearchParams(searchParams)
      if (id) next.set('preview', id)
      else next.delete('preview')
      setSearchParams(next, opts)
    },
    [searchParams, setSearchParams],
  )
  // The answer can come after the person went on: only the address of now is changed, and only if it still shows that bug.
  const now = useRef<{ previewId: string | null; setPreview: typeof setPreview } | null>(null)
  useEffect(() => {
    now.current = { previewId, setPreview }
    return () => {
      now.current = null
    }
  }, [previewId, setPreview])
  const handleAnswered = (id: string) => {
    if (!now.current) return
    // The answered bug leaves the list: a clicked one stayed in the panel with two dead buttons.
    if (now.current.previewId === id) now.current.setPreview(null, { replace: true })
    reload()
  }
  const shownId = openId ?? previewId
  useEffect(() => {
    const at = shownId ? drawn.findIndex((d) => d.row.id === shownId) : -1
    if (at >= 0) setCursor(at)
  }, [shownId, drawn])

  // ── The open bug beside the list ──
  const bugRef = useRef<HTMLElement | null>(null)
  const openAt = openId ? drawn.findIndex((d) => d.row.id === openId) : -1
  const neighbour = (delta: number) => (openAt < 0 ? undefined : drawn[openAt + delta]?.row)
  const stepTo = (row: ReportRow | undefined) => (row ? () => navigate(hrefOf(row)) : undefined)
  // The bug line's buttons and j / k go the same way: through the run that needs you, else through this list.
  const previousBug = run ? run.onPrevious : stepTo(neighbour(-1))
  const nextBug = run ? run.onNext : stepTo(neighbour(1))
  const inList = (target: EventTarget | null) => target instanceof Node && Boolean(listRef.current?.contains(target))
  // Opening puts the keyboard in the bug; closing puts it back on the bug's row.
  const lastOpen = useRef(openId)
  const returnTo = useRef<string | null>(null)
  useEffect(() => {
    const before = lastOpen.current
    lastOpen.current = openId
    if (openId === before) return
    returnTo.current = openId ? null : (before ?? null)
    if (openId) bugRef.current?.focus({ preventScroll: true })
  }, [openId])
  useEffect(() => {
    const id = returnTo.current
    const list = listRef.current
    if (!id || openId || !list || loading) return
    returnTo.current = null
    const link = shownLink(list, id)
    // Its row is gone (dismissed, or another page of the list): the list itself, never the top of the page.
    focusQuietly(link ?? list, { preventScroll: true })
    link?.scrollIntoView({ block: 'nearest' })
  }, [openId, loading, drawn])
  // A hidden pane forgets its scroll: put the list back where it was left.
  const listTop = useRef(0)
  useLayoutEffect(() => {
    if (!bugAlone && listScrollRef.current) listScrollRef.current.scrollTop = listTop.current
  }, [bugAlone])

  const walk = (delta: number) => {
    markQueueEngaged()
    // Beside the panel, moving on leaves the opened bug: the panel follows the keyboard.
    if (wide && previewId) setPreview(null, { replace: true })
    moveCursor(delta)
  }

  /** The keyboard is in the open bug (or nowhere): the list's own keys stay out of it. */
  const readingBug = (e: KeyboardEvent) => Boolean(openId) && !inList(e.target)
  const arrow = (e: KeyboardEvent, delta: number) => {
    // Tabs, menus and the pane line have arrows of their own; an open bug scrolls with them.
    const free = e.target === document.body || inList(e.target)
    if (!free || bugAlone || (openId && !inList(e.target)) || pressedOnControl(e)) return
    e.preventDefault()
    walk(delta)
  }

  useHotkeys(
    [
      {
        key: 'j',
        description: 'Next report',
        // Reading a bug, j is the next bug; in the list, the next row.
        handler: (e) => (readingBug(e) ? nextBug?.() : walk(1)),
      },
      {
        key: 'k',
        description: 'Previous report',
        handler: (e) => (readingBug(e) ? previousBug?.() : walk(-1)),
      },
      { key: 'ArrowDown', description: 'Next report (in the list)', handler: (e) => arrow(e, 1) },
      { key: 'ArrowUp', description: 'Previous report (in the list)', handler: (e) => arrow(e, -1) },
      {
        key: 'x',
        description: 'Toggle selection',
        handler: (e) => {
          if (readingBug(e)) return
          markQueueEngaged()
          const r = drawn[cursor]?.row
          if (r) toggleSelect(r.id)
        },
      },
      {
        key: 'Enter',
        description: 'Open report',
        handler: (e) => {
          // On a link or a button, Enter is that control's.
          if (readingBug(e) || pressedOnControl(e, { links: true })) return
          markQueueEngaged()
          openCursor()
        },
      },
      {
        key: ' ',
        description: 'Preview report (keeps list scroll)',
        handler: (e) => {
          // Space presses a button; before, the page took it from every one.
          // Beside an open bug it scrolls that bug, as it does on any page.
          if (openId || pressedOnControl(e)) return
          e.preventDefault()
          markQueueEngaged()
          const r = drawn[cursor]?.row
          if (r) setPreview(previewId === r.id ? null : r.id)
        },
      },
      {
        key: 'Escape',
        description: 'Close the bug / clear selection / close help',
        allowInInputs: true,
        handler: (e) => {
          // The innermost thing closes first: the key list, a dialog, a menu, focus mode. Those close
          // themselves; the bug and the ticks under them stay.
          if (showHelp) return setShowHelp(false)
          if (e.defaultPrevented || somethingIsOpenOver()) return
          if (openId) {
            // Esc in a field leaves the field.
            if (isInField(e.target)) return (e.target as HTMLElement).blur()
            if (selected.size > 0 && inList(e.target)) return clearSelection()
            return closeBug()
          }
          clearSelection()
          queueEngagedRef.current = false
          ;(document.activeElement as HTMLElement | null)?.blur?.()
        },
      },
      {
        key: '/',
        description: 'Focus search',
        handler: (e) => {
          if (bugAlone) return
          e.preventDefault()
          markQueueEngaged()
          searchInputRef.current?.focus()
        },
      },
      { key: '?', description: 'Show shortcuts', handler: () => setShowHelp((v) => !v) },
      {
        key: 'a',
        description: 'Select all on page',
        handler: (e) => {
          if (readingBug(e)) return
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
    // Esc must leave a bug even while the list beside it still loads.
    { enabled: !loading || Boolean(openId), capture: true },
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
  if (riskKind) contextChips.push({ key: 'risk_kind', label: 'Only', value: 'possible security problems' })
  if (auditFiled) contextChips.push({ key: 'audit_filed', label: 'Only', value: 'audit filings not sorted yet' })
  if (fixState) contextChips.push({ key: 'fix_state', label: 'Only', value: SECURITY_FIX_STATE_WORDS[fixState] })

  const statusBannerShown = !reportsStatsLoading && reportsStatsData != null && isReportsBannerVisible(reportsStats) && !(emptyProject && setup.activeProject)
  // No app to diagnose: the one way on, said once (the banner above says the same, and only the
  // first of the two shows). With an app, SdkConnectivityEmptyState below gives the actual answer.
  const noApp = !loading && !error && total === 0 && !hasFilters && !setup.activeProject && !(allApps && reportsStats.hasAnyProject)

  const handleOpen = useCallback(
    (r: ReportRow) => {
      navigate(hrefOf(r))
    },
    [navigate, hrefOf],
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
      setChanged((n) => n + 1)
      reload()
    },
    [toast, reload, navigate, allApps, activeProjectId],
  )

  if (oldSignalsLink) return <Navigate to="/signals" replace />

  // One element at one place in the tree, so a search that empties the list never remounts it (the
  // field would lose focus while you type).
  const quickFilters = (part: 'views' | 'counts') => (
    <ReportsQuickFilters part={part} status={status} severity={severity} source={source} days={days} scope={fetchScope} onSetFilter={setFilter} facets={data ? (data.facets ?? null) : undefined} onRetry={error && !data ? reload : null} paused={channelState === 'dropped' ? { at: lastFetchedAt } : null} />
  )
  const filterBar = (
    <ReportsFilterBar
      searchInput={searchInput}
      onSearchInputChange={setSearchInput}
      searchInputRef={searchInputRef}
      filters={{ status, severity, breakdown, source, category, platform, sdkPackage, origin, verdict, days }}
      facets={data?.facets}
      showBroke={showBroke}
      contextChips={contextChips}
      counts={phone ? quickFilters('counts') : undefined}
      onSetFilter={setFilter}
      onClearAll={() => {
        setSearchInput('')
        setSearchParams({})
      }}
      recent={
        <ReportsKpiStrip
          scope={fetchScope}
          activeSeverity={severity}
          onFilter={(sev, windowDays) => {
            // The count is non-dismissed reports of that severity from the window; open exactly that list.
            const next = new URLSearchParams(searchParams)
            for (const [k, v] of Object.entries(kpiTileFilter(sev || null, windowDays, { status, days }))) {
              if (v) next.set(k, v)
              else next.delete(k)
            }
            next.delete('page')
            setSearchParams(next)
          }}
        />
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
  // The track is there from the first frame, so the list never narrows when its rows land.
  const panelShown = wide === true && !emptyProject && (listLoading || listShowsTable)
  const inHand = drawn.find((d) => d.row.id === previewId) ?? (previewId ? null : (drawn[cursor] ?? null))
  const bugActions = (row: ReportRow | null) => ({
    ...(row ? preflightForReportRow(preflight, allApps ? (activeProjectId ?? '') : null, row) : {}),
    readOnly,
    // The bug's own app role; a bug of another app keeps the button and the server decides.
    fixGate: fixGateFor(row?.project_id, activeProjectId, entitlements),
    dispatchBusy: Boolean(row && dispatching.has(row.id)),
    onOpen: handleOpen,
    onChanged: handleAnswered,
    hrefOf,
    onDismiss: handleDismiss,
    onDispatchFix: handleDispatchFix,
  })
  // An empty list under a status chip: the same filters may match under another status.
  const otherTabs = otherTabsMatch(status, severity, data?.facets ?? null)
  const listBody = (
    listLoading ? (
      <ReportsTableSkeleton mixedStates={mixedStates} showBroke={showBroke} sort={sort} dir={dir} />
    ) : error ? (
      <PageLoadError error={error} resource="your bugs" onRetry={reload} />
    ) : noOpenButSomeClosed ? (
      <PageEmpty
        kind="clear"
        title="No open bugs"
        sentence="Every bug is fixed or dismissed."
        action={
          <Btn kind="open" size="sm" variant="primary" onClick={() => setFilter('status', '')}>
            Show all bugs
          </Btn>
        }
      />
    ) : reports.length === 0 && breakdown && !otherTabs ? (
      // A breakdown filter on older bugs finds nothing by design: say why, not just "no match".
      <PageEmpty
        kind="none"
        title={`No bugs here broke as "${breakdownFilterLabel(breakdown) ?? breakdown}"`}
        sentence={
          showBroke
            ? `How a bug broke is recorded from ${BREAKDOWNS_RECORDED_FROM}, as each new report is diagnosed. Bugs reported before then have none.`
            : `How a bug broke is not recorded for ${allApps ? 'these apps' : 'this app'}, so this filter finds nothing here.`
        }
        action={
          <Btn kind="open" size="sm" variant="primary" onClick={() => setFilter('breakdown', '')} data-testid="reports-empty-clear-breakdown">
            Clear this filter
          </Btn>
        }
      />
    ) : reports.length === 0 && hasFilters ? (
      <PageEmpty
        kind="none"
        title={q ? `No bug matches "${q}"` : 'No bug matches these filters'}
        sentence={otherTabs ? otherTabs.line : 'Clear a filter, or look further back.'}
        action={
          otherTabs ? (
            // The matches sit under another status (live walk 2026-12-05: a component's 2 reports were under Fixing).
            <Btn kind="open" size="sm" onClick={() => setFilter('status', '')} data-testid="reports-empty-show-all">
              Show all {otherTabs.total}
            </Btn>
          ) : hasFilters ? (
            <Btn kind="open" glyph="none"
              size="sm"
              variant="primary"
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
      // Without an app, `noApp` above has said so. With one, a connectivity diagnostic so users get
      // the *answer* — "your SDK is reaching the wrong backend" / "your
      // SDK has never authenticated" — instead of just being told to
      // install something they almost certainly already have.
      // Only renders when we have a project to diagnose; the legacy
      // fallback (no active project) says only that there are none.
      // With zero reports and no filters the first-diagnosis block leads:
      // one click sends a test report and renders the classification
      // inline, so the empty state IS the aha rather than a link to it.
      setup.activeProject ? (
        <div className="space-y-4">
          {!hasFilters && !readOnly && (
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
            // The card above has the page's one "Send test report" button; a viewer gets none.
            hideTestCta={!hasFilters || readOnly}
            onTestReportSent={() => {
              setup.reload()
              reload()
            }}
          />
        </div>
      ) : noApp ? null : (
        <PageEmpty title="No bugs yet" sentence="None of your apps has sent one." />
      )
    ) : (
      // `data-mushi-reports-queue` is the engagement sentinel. The
      // pointerdown listener installed alongside `queueEngagedRef`
      // promotes any click inside this container to "queue is engaged"
      // so subsequent `[` / `]` paginate; a click anywhere else
      // disengages so the global sidebar-collapse hotkey wins again.
      <div data-mushi-reports-queue data-picking={selected.size > 0 || undefined}>
        {sampleNote && (
          <p className="px-4 py-2 text-sm text-fg-muted" role="note" data-testid="reports-sample-note">{sampleNote}</p>
        )}
        <ReportsTable
          blocks={blocks}
          total={total}
          page={page}
          totalPages={totalPages}
          sort={sort}
          dir={dir}
          selected={selected}
          cursor={cursor}
          currentId={openId ?? (panelShown ? (inHand?.row.id ?? null) : null)}
          allSelected={allSelected}
          someSelected={someSelected}
          mixedStates={mixedStates}
          showBroke={showBroke}
          onToggleGroup={toggleGroup}
          onToggleSelectAll={readOnly ? undefined : toggleSelectAll}
          onToggleSelect={readOnly ? undefined : toggleSelect}
          onSetSort={setSort}
          onSetCursor={setCursor}
          onSetPage={setPage}
          onOpen={handleOpen}
          // Beside an open bug a click opens the next one, in the same place.
          onSelect={openId ? undefined : panelShown ? (r) => setPreview(r.id, { replace: true }) : undefined}
          onPreview={openId || panelShown ? undefined : (r) => setPreview(r.id)}
          hrefOf={hrefOf}
          onCopyLink={handleCopyLink}
          onDismiss={readOnly ? undefined : handleDismiss}
          footNote={
            <>
              {hiddenTest && (
                <span>
                  {hiddenTest}.{' '}
                  <Btn kind="open" glyph="none" variant="link" size="sm" onClick={() => setFilter('source', 'test')} className="text-2xs!">Show them</Btn>
                </span>
              )}
              {(reportsStats.openSignals ?? 0) > 0 && (
                <Link to="/signals" className="inline-flex min-h-8 items-center tabular-nums hover:text-fg hover:underline max-sm:min-h-10">
                  {(reportsStats.openSignals ?? 0).toLocaleString('en-US')} signals ›
                </Link>
              )}
            </>
          }
        />
      </div>
    )
  )

  const pane: BugPane = { onChanged: reloadAll, onSeen: markSeenLocally, onDecided: (d) => {
    const goesOn = onDecided(d)
    if (goesOn) reloadAll()
    return goesOn
  } }
  const list = (
    <section ref={listRef} tabIndex={-1} aria-label="Bug list" className={`flex min-h-0 min-w-0 flex-1 flex-col bg-surface-raised ${PANE_FOCUS}`} data-testid="bug-list-pane">
      {emptyProject ? null : (
        <div className="shrink-0" data-mushi-reports-queue>
        {phone ? null : quickFilters('counts')}
        <div className={`border-b border-rule-subtle px-4 ${phone ? 'py-1.5 [&:not(:has(>*))]:hidden' : '[&>:nth-child(2)]:mb-1.5'}`}>
          {/* Only the filters scroll: the selection bar opens a menu over the list, which a scroll box would cut off. */}
          {phone ? null : <div className="-mx-4 max-h-96 overflow-y-auto px-4 py-1 [&>*]:my-0">{filterBar}</div>}
          <BulkBar
            count={selected.size}
            busy={bulkBusy}
            disabledReason={
              allApps && selectionCrossesPinnedApp(reports, selected, activeProjectId) ? OTHER_APP_BULK_REASON : null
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
        </div>
        </div>
      )}
      <div
        ref={listScrollRef}
        onScroll={(e) => {
          if (!bugAlone) listTop.current = e.currentTarget.scrollTop
        }}
        className="print-flow relative min-h-0 flex-1 overflow-y-auto overscroll-y-contain [scrollbar-width:thin]"
      >
        {/* On a phone the counts and the filters go up with the list; the views above stay. */}
        {phone && !emptyProject ? <div className="@container border-b border-rule-subtle" data-mushi-reports-queue>{filterBar}</div> : null}
        {/* What the page has to say before the list: nothing, most days. */}
        <div className="layout-nested flex flex-col gap-3 px-4 pt-3 empty:hidden [&:not(:has(>*))]:hidden">
          {sharedPicture ? (
            <ReportsFileIssue key="shared" projectId={null} projectName={null} shared={sharedPicture} onClose={closeFileIssue} onFiled={reloadAll} />
          ) : fileIssueOpen && !readOnly && (allApps || activeProjectId) ? (
            <ReportsFileIssue key={allApps ? 'all' : activeProjectId} projectId={allApps ? null : activeProjectId} projectName={projectName ?? null} onClose={closeFileIssue} onFiled={reloadAll} />
          ) : null}
          {/* The bug beside the list says it for that bug. */}
          {allApps || panelShown || openId ? null : <ReadOnlyLine />}
          <WaitingReports />
          {sentryImportOpen && !readOnly && <ReportsSentryImport onClose={closeSentryImport} onImported={reloadAll} />}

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

          {noApp && <NoAppState purpose="collect its bug reports here" />}

          <StagedChangesBanner
            count={reportsStaged.stagedCount}
            onApply={reportsStaged.apply}
            onDiscard={reportsStaged.discard}
            noun="new report"
          />

        </div>
        <div data-testid="reports-list">
          {listShowsTable || listLoading ? listBody : <div className={`layout-nested ${PANE_PAD}`}>{listBody}</div>}
        </div>
      </div>
      {listSeen && !emptyProject ? <FixFirstQueue scope={fetchScope} hrefOf={hrefOf} narrative={<DogfoodNarrativeBanner inline />} /> : null}
    </section>
  )

  return (
    <div ref={bodyRef} className="flex h-full min-h-0 w-full min-w-0 flex-col" data-testid="mushi-page-reports">
      <div className={`${TOP_LINE_CLASS.panes} ground-line`} hidden={bugAlone}>
        <PageHeaderBar
          title={copy?.title ?? 'Bugs'}
          strip={
            emptyProject ? null : quickFilters('views')
          }
          projectScope={allApps ? 'All apps' : projectName}
          description={copy?.description ?? 'User-felt friction reports waiting for review. Sort by severity, start fixes, or dismiss noise.'}
          // The open bug has its own link and explains itself while it is open.
          away={bugAlone}
          showCopyLink={!openId}
          helpTitle={openId ? undefined : (copy?.help?.title ?? 'About bugs')}
          helpWhatIsIt={`${bugsPurpose(data?.facets?.bySourceKind)} ${copy?.help?.whatIsIt ?? "Every bug from your users, Sentry, Mushi Mushi's checks and your backlog, grouped and ranked by how bad it is and how many people it reaches. Confirm severity, then send it to a fix or dismiss it."}`}
          helpUseCases={[
            ...(copy?.help?.useCases ?? [
              'Review incoming reports — sort by severity, filter by status',
              'Bulk-dismiss noise or escalate a batch of regressions in one click',
              'Drill into a single report for the original payload, screenshots, and timeline',
            ]),
            // The severity guide used to be its own panel under the banner.
            ...TRIAGE_SEVERITY_DEFINITIONS.map((sev) => `${sev.label}: ${sev.plain} ${sev.triageHint}`),
            UNSURE_HELP,
          ]}
          helpHowToUse={copy?.help?.howToUse ?? 'Click a bug to see it beside the list, or its full report on a small screen. j/k move, Enter opens, Space previews, x selects, / searches, ? lists every key.'}
        >
          {/* On a narrow strip the dot stays and its words are the hover. Stopped updates are said over the list there. */}
          <FreshnessPill saidOnPage at={lastFetchedAt} isValidating={isValidating} channel={channelState} className={channelState === 'dropped' ? '@max-6xl:sr-only' : '@max-6xl:[&>span:last-child]:sr-only'} />
          {!readOnly && (allApps || activeProjectId) && (
            <Btn kind="open" glyph="down"
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => (sharedPicture ? closeFileIssue() : setFileIssueOpen((v) => !v))}
              aria-expanded={fileIssueOpen || sharedPicture !== null}
              data-testid="mushi-reports-file-issue-toggle"
            >
              Report<span className="@max-7xl:sr-only"> an issue</span>
            </Btn>
          )}
          {!readOnly && (allApps || activeProjectId) && (
          <Btn kind="open" glyph="down"
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => (sentryImportOpen ? closeSentryImport() : setSentryImportOpen(true))}
            aria-expanded={sentryImportOpen}
            data-testid="mushi-reports-sentry-import-toggle"
          >
            Import<span className="@max-7xl:sr-only"> from Sentry</span>
          </Btn>
          )}
          {/* No "903 total · page 1/19" here: the Open chip and the pager carry
              the count (round-3 sweep 2026-11-19: 903 was on the page 4×). */}
          {/* One help button: "How this page works" lists the shortcuts and the
              ? key still opens the cheat sheet; a second "?" button beside it
              read as two helps (R2 sweep 2026-11-18). */}
        </PageHeaderBar>
      </div>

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
            const done = await runBulk(action, value, closing ? bulkReason : undefined, action === 'close_fixed' || closing ? bulkNote.trim() : undefined, closing ? reporterNoticeFields(bulkNotice, bulkReason) : undefined)
            // Refused: the dialog stays with what was typed.
            if (done) setPendingBulk(null)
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
          onDismissed={() => {
            // The next bug takes its place, in the list and in the panel.
            if (previewId === dismissTarget.id) setPreview(null, { replace: true })
            reload()
          }}
        />
      )}

      <ListDetailSplit
        onPaper={openId ? 'detail' : 'list'}
        // An open bug is what the person reads; the list beside it is the way to the next one.
        usualWidth={openId ? 'clamp(35rem, 53%, 46rem)' : undefined}
        id="bugs"
        listName="bug list"
        only={bugAlone ? 'detail' : wide === true ? null : 'list'}
        list={list}
        detail={
          openId ? (
            <OpenBugPane id={openId} title={openAt >= 0 ? reportHeadline(drawn[openAt]!.row.title || drawn[openAt]!.row.summary || drawn[openAt]!.row.description?.slice(0, 120) || '') : undefined} paneRef={bugRef} alone={bugAlone} onClose={closeBug} onPrevious={previousBug} onNext={nextBug} way={run?.way} place={run?.place} band={run?.band}>
              <Outlet context={pane} />
            </OpenBugPane>
          ) : panelShown ? (
            <BugSidePanel
              loading={listLoading}
              previewId={previewId || null}
              inHand={inHand}
              activeProjectId={activeProjectId}
              showApp={allApps}
              changed={changed}
              {...bugActions(inHand?.row ?? null)}
            />
          ) : null
        }
      />

      <ReportPreviewDrawer
        previewId={openId || wide === null || panelShown ? null : previewId || null}
        row={inHand?.row ?? null}
        activeProjectId={activeProjectId}
        showApp={allApps}
        loading={listLoading}
        changed={changed}
        onClose={() => setPreview(null)}
        {...bugActions(inHand?.row ?? null)}
      />

      {showHelp && <HelpOverlay onClose={() => setShowHelp(false)} />}
    </div>
  )
}

/** A bug's title in the list. The table and the phone cards are both mounted: take the one on screen. */
function shownLink(list: HTMLElement, id: string): HTMLElement | undefined {
  const links = [...list.querySelectorAll<HTMLElement>(`[data-report-link="${CSS.escape(id)}"]`)]
  return links.find((l) => l.getClientRects().length > 0) ?? links[0]
}

const isInField = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))

/** A dialog, a drawer, a menu, the rest of Fix first or focus mode is on top: Esc closes that, not the bug under it. */
function somethingIsOpenOver(): boolean {
  if (document.documentElement.dataset.focusMode === 'true') return true
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-testid="nav-rail-family"], [data-testid="reports-fix-first-next"]')].some((el) => !el.closest('[hidden]') && el.getAttribute('aria-hidden') !== 'true')
}
