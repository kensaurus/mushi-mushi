/**
 * FILE: apps/admin/src/pages/ReportDetailPage.tsx
 * PURPOSE: One report in the admin console — diagnosis first, then triage,
 *          evidence, and the reply thread.
 *
 * The shareable skill link is skillTriagePermalink (project + skill). Each
 * recommended skill shows a truncated preview of that URL (full value in the
 * title and the copy button tooltip) beside a small copy button. Section
 * icons distinguish console logs from the two timelines.
 *
 * ADR 0069 (2026-11-24): a bug report has one primary action. Top to bottom:
 * the bug's one status as a sentence and what broke (header), then how it broke
 * (Felt · Broke · Saw, with Category and Severity small under it as labels
 * derived from the breakdown, and "Why Mushi Mushi thinks this" closed under
 * that: North Star R1–R4, the owner's spec 2026-12-14, amending 0069's order),
 * then the fix tools: the likely cause (diagnosis card) and "Copy fix
 * prompt" with the editor lanes beside it. The progress shows as one line
 * (stages and the story folded under it), triage is a secondary row, and
 * "Generate test" / "Send to my local worker" sit in a "More actions" fold.
 * "Why Mushi Mushi thinks this" (the argument, then the evidence graph) starts closed. Dispatch
 * (Autofix) shows once GitHub is connected; before that, the collapsed
 * "let Mushi Mushi dispatch the fix" card says how to turn it on.
 *
 * Console review 2026-12-18 (P1, ADR 0147 §3): the page answers is it all right, what next, what
 * changed, in that order. Every source of evidence (screenshot, the report, classification,
 * console, network, timelines, Sentry, replay, agent trace) is a row of one Evidence area whose
 * closed line says what it holds ("Console · 3 errors"); only the screenshot and a row that shows
 * an error start open. The identifiers sit in the aside's closed Developer details group.
 */
import { roundLongDecimals } from '../lib/format'
import { reportSectionTitle, reportSourceKind } from '../lib/reportSourceKind'
import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { buildDiagnosisGraph } from '../lib/reportDiagnosisGraph'
import { useNow } from '../lib/useNow'
import { useEntitlements } from '../lib/useEntitlements'
import { useFixGate } from '../lib/fixGate'
import { MayChangeReport, useMayChangeReport } from '../lib/reportWrite'
import { useParams, useNavigate, useSearchParams as useReactSearchParams } from 'react-router-dom'
import { markReportLost } from '../lib/unopenableApp'
import { apiFetch } from '../lib/supabase'
import { closeResultLine, type CloseAnswer } from '../lib/closeResult'
import { usePromoteSignal } from '../lib/promoteSignal'
import { isValidProjectId, setActiveProjectIdSnapshot } from '../lib/activeProject'
import { reportDetailPath, skillTriagePermalink } from '../lib/reportUrl'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { usePageData } from '../lib/usePageData'
import { OPEN_BUG_LINE_ID, useBugPane, type BugDecision } from '../lib/bugPane'
import { usePhone } from '../lib/phone'
import { useToast } from '../lib/toast'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import {
  Card,
  PageColumns,
  Section,
  Field,
  IdField,
  RecommendedAction,
  EmptyState,
  Btn,
  Badge,
  Callout,
  InfoHint,
  CopyButton,
} from '../components/ui'
import { DetailSkeleton } from '../components/skeletons/DetailSkeleton'
import { EditorialErrorState } from '../components/EditorialErrorState'
import { statusLabel, severityLabel, categoryLabel } from '../lib/tokens'
import { CATEGORY_NEUTRAL } from '../components/report-detail/categoryTone'
import { useDispatchFix } from '../lib/dispatchFix'
import { useDispatchTargetRepo } from '../lib/useDispatchTargetRepo'
import { usePublishPageContext } from '../lib/pageContext'
import { FixProgressStream } from '../components/FixProgressStream'
import { useReportComments } from '../lib/reportComments'
import { trackSelf } from '../lib/track'
import { isNewProjectSample, isSampleReport, recordDiagnosisViewed } from '../lib/diagnosisViewed'
import { hasDiagnosis } from '../lib/firstDiagnosis'
import { causeNotDiagnosed, isReportClassified } from '../lib/reportDiagnosis'
import {
  IconUser,
  IconIntelligence,
  IconGlobe,
  IconGauge,
  IconTerminal,
  IconNetwork,
  IconHealth,
  IconSkills,
  IconClock,
  IconStory,
  IconCamera,
  IconBolt,
  IconPlay,
} from '../components/icons'
import { ReportDetailHeader } from '../components/report-detail/ReportDetailHeader'
import { BugStateBar } from '../components/report-detail/BugStateBar'
import { bugStateForPage, fixInHeader, reportIsClosed } from '../lib/bugState'
import { TriedIt, fixedNotConfirmed, tryItLine } from '../components/fixes/TriedIt'
import { reportHeading } from '../lib/clipText'
import { bugTale } from '../lib/bugTale'
import { bugCause } from '../components/report-detail/bugCause'
import { useCopyFixPrompt } from '../components/report-detail/useCopyFixPrompt'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { FixCiFeedback } from '../components/fixes/FixCiFeedback'
import { ReportFixActions } from '../components/report-detail/ReportFixActions'
import { AskForChanges } from '../components/fixes/AskForChanges'
import { MergeAnyway } from '../components/fixes/MergeAnyway'
import { foldMergedOf, ReportShippedIn } from '../components/report-detail/ReportShippedIn'
import { ReportTriageBar } from '../components/report-detail/ReportTriageBar'
import { FeltBrokeSawStrip } from '../components/report-detail/FeltBrokeSawStrip'
import { DerivedLabels } from '../components/report-detail/DerivedLabels'
import { WhyCard } from '../components/report-detail/WhyCard'
import { evidenceRung } from '../lib/evidenceRung'
import { fixPrClause } from '../lib/statusSentence'
import type { GuardRow } from '../lib/bugGuards'
import { RepairTrail } from '../components/report-detail/RepairTrail'
import { WaitingOnOwnerControl } from '../components/report-detail/WaitingOnOwnerControl'
import { WorkflowStepOverride } from '../components/report-detail/WorkflowStepOverride'
import { ReportPdcaStory } from '../components/report-detail/ReportPdcaStory'
import { DiagnosisVerdict, ReportDiagnosisGraph } from '../components/report-detail/ReportDiagnosisGraph'
import { BeforeAfterCard } from '../components/report-detail/BeforeAfterCard'
import { ReportBranchGraph } from '../components/report-detail/ReportBranchGraph'
import { usePlatformIntegrations } from '../lib/usePlatformIntegrations'
import { recordVisit } from '../lib/recentEntities'
import { reportName } from '../lib/bugGroups'
import {
  ClassificationFields,
  ScreenshotHero,
} from '../components/report-detail/ReportClassification'
import {
  PerformanceMetrics,
  ConsoleLogs,
  NetworkLogs,
  EnvironmentFields,
} from '../components/report-detail/ReportEvidence'
import { ReportComments } from '../components/report-detail/ReportComments'
import { KnownIssuesSection } from '../components/report-detail/KnownIssuesSection'
import { ReporterViewPanel } from '../components/report-detail/ReporterViewPanel'
import { TimelineCard } from '../components/report-detail/TimelineCard'
import { CAPTURE_LABEL, missingCaptures, screenshotEmptyText } from '../components/report-detail/reportCaptureHints'
import { UnifiedTimelineCard } from '../components/report-detail/UnifiedTimelineCard'
import { ReportPipelineStrip } from '../components/report-detail/ReportPipelineStrip'
import { ReportRelatedFooter } from '../components/report-detail/ReportRelatedFooter'
import { RegressionChain } from '../components/report-detail/RegressionChain'
import { BugGuardLine } from '../components/report-detail/BugGuardLine'
import { DiagnosisFixHero, Stage2AbsentNote } from '../components/report-detail/DiagnosisFixHero'
import { GenerateTestButton } from '../components/report-detail/GenerateTestButton'
import { AcceptanceCheckLine } from '../components/report-detail/AcceptanceCheckLine'
import { SendToWorkerButton } from '../components/pipeline/SendToWorkerButton'
import { SentryContextPanel, sentryContextShows, sentryStillOpen } from '../components/report-detail/SentryContextPanel'
import { sentryLastEventAt } from '../components/report-detail/sentryLastEvent'
import { ReportReplayPlayer } from '../components/report-detail/ReportReplayPlayer'
import { AgentTracePanel, agentTraceRows } from '../components/report-detail/AgentTracePanel'
import { EvidenceFold } from '../components/report-detail/EvidenceFold'
import { PosthogReplayLink } from '../components/report-detail/PosthogReplayLink'
import { posthogReplayLink } from '../lib/posthogReplayLink'
import { countWords, evidenceCounts } from '../components/report-detail/evidenceCounts'
import { TraceWaterfall } from '../components/report-detail/TraceWaterfall'
import { CodeFramePanel } from '../components/report-detail/CodeFramePanel'
import { attemptEnded, deriveRecommendation, mergeHoldReason } from '../components/report-detail/deriveRecommendation'
import { MergeHoldNote, RecommendationDetails } from '../components/report-detail/RecommendationDetails'
import type { ReportDetail, ReportFixAttempt } from '../components/report-detail/types'
import { DispatchPreflightBanner } from '../components/reports/DispatchPreflightBanner'
import { AgentCreditsOutCard } from '../components/AgentCreditsOutCard'
import { useAgentCredits } from '../lib/agentCredits'
import { isAgentOutOfUsageError } from '../lib/agentOutOfUsage'
import { useDispatchPreflight, type PreflightState } from '../lib/useDispatchPreflight'
import { useScrollToHash } from '../lib/useScrollToHash'
import { canMergeFix, notInMergeReason, pickPrimaryFixAttempt } from '../lib/mergeFix'
import { MergeFixPreflight } from '../components/fixes/MergeFixPreflight'
import { TesterSubmissionCard } from '../components/report-detail/TesterSubmissionCard'
import { SdkUpgradeCTA } from '../components/SdkUpgradeCTA'
import { useProjectSnapshots } from '../lib/useProjectSnapshots'
import type { SdkStatus } from '../components/SdkVersionBadge'
import { CHIP_TONE } from '../lib/chipTone'
import { shortReporterKey } from '../lib/reporterKey'
import { PageLoadError } from '../components/PageLoadError'
import { describeApiError } from '../lib/humanizeApiError'
import { reportHasCodeLocation } from '../lib/reportCodeLocation'
import { offersFix, reportPageFixOffer } from '../lib/fixOffer'
import { useConfirmedDispatch } from '../components/report-detail/useConfirmedDispatch'
import { stopTargetOf } from '../components/report-detail/StopFixButton'
import { DispatchSetupLine } from '../components/report-detail/DispatchSetupLine'
import { isReporterKeyHash, reportHasReporter } from '../components/report-detail/reporterPresence'
import { showHiddenCharacters, UntrustedTextNotices } from '../components/report-detail/UntrustedTextNotices'
import { HelpNote } from '../components/ui/HelpNote'
import { DeveloperDetails } from '../components/ui/DeveloperDetails'
import { foldForAttempt } from '../lib/foldView'

// Same shape the API accepts (api/ids.ts isUuid): RFC 4122, version 1-5.
const REPORT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** The short id a tab title shows ("2ce67a45"): resolved to the report (GET /v1/admin/report-id/:prefix). */
const SHORT_REPORT_ID_RE = /^[0-9a-f]{8,31}$/i

export function ReportDetailPage() {
  const { id } = useParams<{ id: string }>()
  const [searchParams, setSearchParams] = useReactSearchParams()
  const activeProjectId = useActiveProjectId()
  const toast = useToast()
  // A report id is always a UUID. Anything else (a typo, a truncated paste)
  // can never resolve, and the API answers it with a 400 that used to render
  // as "console / API version mismatch". Treat it as the not-found it is.
  const idIsValid = !!id && REPORT_ID_RE.test(id)
  const path = idIsValid ? `/v1/admin/reports/${id}` : null
  const { data: serverReport, loading, error, reload: readAgain } = usePageData<ReportDetail>(path)
  // Beside the bug list, what changes here changes a row there.
  const pane = useBugPane()
  const paneRef = useRef(pane)
  paneRef.current = pane
  const reload = useCallback(() => {
    readAgain()
    paneRef.current?.onChanged()
  }, [readAgain])
  useEffect(() => {
    if (serverReport?.id) paneRef.current?.onSeen(serverReport.id)
  }, [serverReport?.id])
  // A decision the server took, told to the pane round this bug: on a phone it brings the next one.
  const project = serverReport?.project_name ?? null
  const decided = useCallback(
    (d: Omit<BugDecision, 'reportId' | 'app'>) => (id ? paneRef.current?.onDecided?.({ ...d, reportId: id, app: project }) ?? false : false),
    [id, project],
  )
  const [report, setReport] = useState<ReportDetail | null>(null)
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState<number | null>(null)

  useEffect(() => {
    const fromUrl = searchParams.get('project')
    if (isValidProjectId(fromUrl)) setActiveProjectIdSnapshot(fromUrl)
  }, [searchParams])

  useEffect(() => {
    if (!serverReport?.project_id || !isValidProjectId(serverReport.project_id)) return
    if (serverReport.project_id !== activeProjectId) {
      // The report is the source of truth for which project we're in. Write it
      // to BOTH the URL and the store: useActiveProjectId() is URL-first, so a
      // storage-only write can never converge when `?project=` disagrees with
      // the report — ProjectSwitcher would keep writing the stale URL value
      // back and the page re-render-looped (the Slack "Triage" link bug).
      setActiveProjectIdSnapshot(serverReport.project_id)
      const next = new URLSearchParams(searchParams)
      next.set('project', serverReport.project_id)
      setSearchParams(next, { replace: true })
    }
  }, [serverReport?.project_id, activeProjectId, searchParams, setSearchParams])

  useEffect(() => {
    if (serverReport) setReport(serverReport)
  }, [serverReport])

  // Funnel: `report_opened` is one of the HABIT_EVENTS (diagnosis consumed).
  // Keyed on the report id so refetches / triage saves don't re-fire.
  // `project_id` + `via` match FirstDiagnosisScreen's emit so every
  // report_opened row can be joined to its project and told apart by entry
  // point.
  useEffect(() => {
    if (!serverReport?.id) return
    trackSelf('report_opened', {
      report_id: serverReport.id,
      project_id: serverReport.project_id,
      via: 'report_detail',
      ...(serverReport.severity ? { severity: serverReport.severity } : {}),
    })
  }, [serverReport?.id])

  // Funnel: `diagnosis_viewed` once the row has a diagnosis to read. Most
  // "Send test report" buttons only toast and point here, so this is where
  // the sample diagnosis is usually seen. Keyed on `diagnosed` too: a report
  // opened while still classifying counts when a refetch brings the diagnosis.
  const diagnosed = serverReport ? hasDiagnosis(serverReport) : false
  useEffect(() => {
    if (!serverReport?.id || !diagnosed) return
    recordDiagnosisViewed({
      projectId: serverReport.project_id,
      reportId: serverReport.id,
      surface: 'report_detail',
      sample: isSampleReport(serverReport.custom_metadata),
    })
  }, [serverReport?.id, diagnosed])

  useEffect(() => {
    if (!serverReport) return
    recordVisit({
      kind: 'report',
      id: serverReport.id,
      label: reportName(serverReport).name || `Report ${serverReport.id.slice(0, 8)}`,
      url: reportDetailPath(serverReport.id, serverReport.project_id),
    })
  }, [serverReport])

  // Make the browser tab read "MSHREP-abcd1234 · <category> — Mushi Mushi"
  // so stacked tabs for multiple reports are distinguishable without
  // hovering. Summary carries status + severity so Ask Mushi shows
  // triage state at a glance.
  const shortId = id ? id.slice(0, 8) : ''
  const reportTitle = report?.description
    ? `${shortId} · ${report.description.slice(0, 50)}${report.description.length > 50 ? '…' : ''}`
    : shortId
      ? `Report ${shortId}`
      : 'Report'
  usePublishPageContext({
    route: `/reports/${id ?? ''}`,
    title: reportTitle,
    summary: loading
      ? 'Loading report…'
      : report
        ? `${statusLabel(report.status)} · ${severityLabel(report.severity ?? null) || 'unscored'}`
        : undefined,
    selection: report ? { kind: 'report', id: report.id, label: report.description ?? report.id } : undefined,
    // A still-open critical report deserves the favicon nudge — the
    // operator walking away from this tab for a meeting should see the
    // red dot when they glance back.
    criticalCount: report && report.severity === 'critical' && report.status !== 'resolved' ? 1 : 0,
    questions: report
      ? [
          'Why did this report happen — root cause in 1 paragraph?',
          'Show me similar reports in this project.',
          'Draft a fix summary I can paste into a PR.',
        ]
      : undefined,
    mentionables: report
      ? [
          {
            kind: 'report' as const,
            id: report.id,
            label: report.description?.slice(0, 60) ?? report.id,
            sublabel: `severity: ${report.severity ?? 'unscored'}`,
          },
        ]
      : undefined,
  })

  const handleTriage = async (updates: Record<string, string>): Promise<boolean> => {
    if (!id || !report) return false
    setSaving(true)
    const previous = report
    // A new severity or category shows at once. A new status waits for the answer: it takes away the
    // form that asked, and with it what was typed, if the server then refuses.
    if (!updates.status) setReport({ ...report, ...updates })
    const res = await apiFetch<CloseAnswer>(`/v1/admin/reports/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    })
    if (res.ok) {
      if (updates.status) setReport({ ...previous, ...updates })
      setSavedAt(Date.now())
      // The server says what closing stopped (ADR 0104), e.g. a fix running on a worker.
      const summary = closeResultLine(describeTriageUpdate(updates) ?? '', res.data)
      if (res.data?.warning) toast.error('Part of it was not saved', res.data.warning)
      if (updates.status && reportIsClosed(updates.status) && decided({ kind: 'closed', line: summary })) return true
      if (summary) toast.success('Triage saved', summary)
      // A status change moves the server's bug_state (the header): the optimistic patch above cannot,
      // so read the report again, or the header kept its old state until a manual reload (F7).
      if (updates.status) reload()
      else paneRef.current?.onChanged()
    } else {
      setReport(previous)
      // Plain English, never `message (CODE)`.
      const e = describeApiError(res.error, 'Not saved')
      toast.error(e.title, e.hint)
    }
    setSaving(false)
    return res.ok
  }

  if (!id) {
    return (
      <EmptyState
        title="No report selected"
        description="Open a report from the Reports list."
        action={<Btn kind="open" glyph="none" variant="ghost" size="sm" onClick={() => history.back()}>Back</Btn>}
      />
    )
  }

  // A short id from a tab title opens its report (live walk 2026-12-01, N1).
  if (!idIsValid && SHORT_REPORT_ID_RE.test(id)) return <ShortIdRedirect shortId={id} />
  if (!idIsValid) return <ReportNotFound id={id} />

  if (loading) return <DetailSkeleton label="Loading report" />

  if (error) {
    // Distinguish "the resource genuinely does not exist" (404) from a
    // transient failure (network blip, 500, RLS denial). Only the latter
    // is recoverable by re-trying — re-trying a 404 just shows the same
    // 404 again and the visible "Retry" button reads as a dev placeholder.
    // The error message includes the HTTP status prefix from apiFetch
    // (`${status}: ${body}`), so the regex matches both `404:` from the
    // status line and any `not_found` / `not found` token in a JSON body.
    const isNotFound = /\b404\b|not[\s_-]?found/i.test(error)
    if (isNotFound) return <ReportNotFound id={id} />
    return <PageLoadError error={error} resource="this report" onRetry={reload} />
  }

  if (!report) return <DetailSkeleton label="Loading report" />

  return <ReportDetailView report={report} onTriage={handleTriage} saving={saving} savedAt={savedAt} onReload={reload} onDecided={decided} />
}

/**
 * Opens the one report a short id names in the person's apps, or says plainly that none does. Only
 * the server's own NOT_FOUND means that; any other failure is a failed read, with Retry.
 * @internal Exported for tests.
 */
export function ShortIdRedirect({ shortId }: { shortId: string }) {
  const navigate = useNavigate()
  const [failure, setFailure] = useState<{ code: string | null; message: string } | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    setFailure(null)
    void apiFetch<{ id: string; project_id: string }>(`/v1/admin/report-id/${encodeURIComponent(shortId)}`).then((res) => {
      if (!live) return
      if (res.ok && res.data?.id) navigate(reportDetailPath(res.data.id, res.data.project_id), { replace: true })
      else setFailure({ code: res.error?.code ?? null, message: res.error?.message ?? 'The report could not be read.' })
    })
    return () => {
      live = false
    }
  }, [shortId, navigate, attempt])
  if (!failure) return <DetailSkeleton label="Opening report" />
  if (failure.code === 'NOT_FOUND') return <ReportNotFound id={shortId} />
  return <PageLoadError error={failure.message} code={failure.code} resource="this report" onRetry={() => setAttempt((n) => n + 1)} />
}

/**
 * The plain not-found for a report id that does not resolve. Live walk
 * 2026-12-01 (N1): it read "404 · REPORT … retention-swept … add
 * ?project=<uuid>", internals a person cannot act on.
 */
function ReportNotFound({ id }: { id: string }) {
  useEffect(() => markReportLost(id), [id])
  return (
    <EditorialErrorState
      eyebrow="Not found"
      headline={
        <>
          We can't find <em>that report</em>.
        </>
      }
      lead="Deleted, or in an app you can't open. Open it from the Bugs list."
      detail={
        <code className="break-all rounded bg-surface-overlay px-1.5 py-0.5">
          {id}
        </code>
      }
      primary={{ href: '/reports', label: 'Back to reports' }}
      secondary={{
        // The Reports docs explain projects and report links; the old
        // target (judge-loop) had nothing to do with a missing report.
        href: 'https://kensaur.us/mushi-mushi/docs/admin/reports',
        label: 'Reports docs',
        external: true,
      }}
    />
  )
}

interface ReportDetailViewProps {
  report: ReportDetail
  onTriage: (updates: Record<string, string>) => Promise<unknown>
  saving: boolean
  savedAt: number | null
  onReload: () => void
  /** The server took a decision. True: the pane round this bug says so and goes on. */
  onDecided?: (decision: Omit<BugDecision, 'reportId' | 'app'>) => boolean
}

/**
 * On-screen form of a triage permalink. Drops the origin and keeps the report
 * path plus the query, so ?project= and the skill stay readable. The full
 * absolute URL stays on the element's title and in the copy button tooltip.
 */
function previewTriageUrl(url: string): string {
  try {
    const parsed = new URL(url)
    const pathAndQuery = `${parsed.pathname}${parsed.search}`
    if (!parsed.origin || pathAndQuery.length >= url.length) return url
    return `…${pathAndQuery}`
  } catch {
    return url
  }
}

// ── Recommended Skills section ────────────────────────────────────────────────
export function RecommendedSkillsSection({ report }: { report: ReportDetail }) {
  const { push } = useToast()
  // Memoize addToast so it has a stable identity — an inline arrow would be
  // re-created on every render and invalidate the startPipeline useCallback.
  const addToast = useCallback(
    (t: { type: string; message: string }) =>
      push({ tone: t.type as 'success' | 'error' | 'info' | 'warn', message: t.message }),
    [push],
  )
  const navigate = useNavigate()
  const [searchParams] = useReactSearchParams()
  // Support ?skill=<slug> triage link — pre-select the skill
  const preselectedSlug = searchParams.get('skill')
  const [startingSlug, setStartingSlug] = useState<string | null>(null)
  const mayChange = useMayChangeReport()
  const [mode, setMode] = useState<'handoff' | 'cloud'>('handoff')
  const projectId = report.project_id

  const skills = report.recommended_skills ?? []

  const startPipeline = useCallback(async (slug: string) => {
    setStartingSlug(slug)
    try {
      // apiFetch resolves with an { ok, data, error } envelope and does NOT
      // throw on HTTP errors, so we must inspect res.ok explicitly — a 404
      // (skill not synced), 409 (duplicate), or 429 (rate limit) all return
      // ok:false and must not show a success toast.
      const res = await apiFetch<{ id: string }>('/v1/admin/skills/pipelines', {
        method: 'POST',
        body: JSON.stringify({ project_id: projectId, root_skill_slug: slug, report_id: report.id, mode }),
      })
      if (!res.ok) {
        addToast({ type: 'error', message: res.error?.message ?? "Couldn't start the pipeline — try again" })
        return
      }
      addToast({ type: 'success', message: `Pipeline started — track it in Skill Pipelines` })
      navigate('/skills?tab=pipelines')
    } catch {
      addToast({ type: 'error', message: "Couldn't reach Mushi Mushi, so the pipeline did not start. Check your connection and try again." })
    } finally {
      setStartingSlug(null)
    }
  }, [projectId, report.id, mode, addToast, navigate])

  // If a ?skill= triage link was used and there are no recommendations yet,
  // show the pre-selected skill as a prompt to start its pipeline.
  const displaySkills = skills.length > 0 ? skills : preselectedSlug
    ? [{ slug: preselectedSlug, title: preselectedSlug, rationale: 'Requested via triage link.' }]
    : []

  if (displaySkills.length === 0) return null

  return (
    <Section title="Recommended skills" icon={<IconSkills />}>
      <div className="flex flex-col gap-2">
        <HelpNote>
          Skills matched to this report during classification. Start a skill run to guide a Cursor agent through the fix.
        </HelpNote>

        {mayChange ? (
        <div className="flex gap-2 items-center mb-1">
          <label htmlFor="skill-run-mode" className="text-xs text-fg-muted">
            Run mode
          </label>
          <select
            id="skill-run-mode"
            value={mode}
            onChange={(e) => setMode(e.target.value as 'handoff' | 'cloud')}
            className="input text-xs py-1 h-7"
          >
            <option value="handoff">Handoff (local Cursor agent)</option>
            <option value="cloud">Cloud (auto Cursor Cloud)</option>
          </select>
        </div>
        ) : null}

        <ul className="divide-y divide-rule-subtle">
        {displaySkills.map((skill) => {
          // This skill's URL, including ?project=, so a shared link opens the
          // report's app instead of the recipient's previous one (NN/g #5).
          const triageHref = skillTriagePermalink(report.id, projectId, skill.slug)
          return (
            // Rows on a hairline, not a box each (ADR 0147 §1); the skill a triage link named keeps a brand edge.
            <li
              key={skill.slug}
              className={['flex items-start gap-3 py-2.5', preselectedSlug === skill.slug ? 'border-l-2 border-brand pl-2' : ''].join(' ')}
              data-testid={`skill-row-${skill.slug}`}
            >
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold text-fg">{skill.title || skill.slug}</p>
                <p className="text-xs font-mono text-fg-muted">{skill.slug}</p>
                <p className="text-xs text-fg-muted mt-0.5">{skill.rationale}</p>
                <p className="mt-1 flex min-w-0 flex-wrap items-center gap-1 text-xs text-fg-muted">
                  <span className="shrink-0">Share triage link</span>
                  <code
                    className="min-w-0 break-all font-mono text-brand"
                    title={triageHref}
                    data-testid={`skill-triage-url-${skill.slug}`}
                  >
                    {previewTriageUrl(triageHref)}
                  </code>
                  <CopyButton
                    value={triageHref}
                    label={`Copy triage link for ${skill.title || skill.slug}: ${triageHref}`}
                    size="sm"
                  />
                </p>
              </div>
              {/* A row's action is tinted: the list is one area (ADR 0130 §7), so no row's button is filled. */}
              {mayChange ? (
              <Btn kind="run"
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => startPipeline(skill.slug)}
                loading={startingSlug === skill.slug}
                className="flex-shrink-0"
              >
                {startingSlug === skill.slug ? 'Starting…' : 'Run pipeline →'}
              </Btn>
              ) : null}
            </li>
          )
        })}
        </ul>
      </div>
    </Section>
  )
}

/**
 * The batch PR the newest fix's own PR was folded into (reports.custom_metadata.folded_into, F8),
 * only when the note is about that fix's PR (review r3 P1-1: a later fix read "folded into #1418").
 */
function readFoldedInto(report: ReportDetail, fix: ReportFixAttempt | null | undefined): { number: number; url: string | null } | null {
  const fold = foldForAttempt(report.custom_metadata, fix)
  return fold ? { number: fold.number, url: fold.url } : null
}

const NOBODY_GOES_ON = () => false

/** @internal Exported for the page-order test (ReportDetailPage.order.test.tsx). */
export function ReportDetailView({ report, onTriage, saving, savedAt, onReload, onDecided = NOBODY_GOES_ON }: ReportDetailViewProps) {
  const toast = useToast()
  const phone = usePhone()
  // A machine guess's one button (ADR 0075 §7): promote it to a bug, then reload.
  const promoteSignal = usePromoteSignal(onReload)
  // Start or retry a fix: a viewer of this report's app is told who can (lib/fixGate).
  const fixGate = useFixGate(report.project_id)
  // The same answer for every other button that sends a change; each part of the page reads it (lib/reportWrite).
  const mayChange = fixGate === 'can'
  const { state: dispatchState, dispatch: dispatchFix } = useDispatchFix(report.id, report.project_id)
  // Every dispatch from this page (the triage bar and the recommendation's
  // retry) goes to the repo chosen in the triage bar's Repo select.
  const repoChoice = useDispatchTargetRepo(report.project_id, report.sentry_release)
  const { dispatchTargetRepoId } = repoChoice
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => { here.current = false }
  }, [])
  const dispatch = useCallback(
    async (input?: { instructions?: string; cursorKeyId?: string }) => {
      const started = await dispatchFix({
        ...(dispatchTargetRepoId ? { targetRepoId: dispatchTargetRepoId } : {}),
        ...(input?.instructions ? { instructions: input.instructions } : {}),
        ...(input?.cursorKeyId ? { cursorKeyId: input.cursorKeyId } : {}),
      })
      if (started.ok) onDecided({ kind: 'fix', dispatchId: started.dispatchId })
      // The page shows a refusal itself, but not to a person who is on another bug by now, and on a phone
      // it stands far below the button that was pressed.
      else if (!here.current || phone) toast.error('Fix not started', started.error)
    },
    [dispatchFix, dispatchTargetRepoId, onDecided, phone, toast],
  )
  // One comment subscription for the page: the recommendation's count and the
  // triage thread below read the same fetch + realtime channel (REPORT C).
  const commentThread = useReportComments({ reportId: report.id, projectId: report.project_id })
  const commentCount = commentThread.comments.length
  const platform = usePlatformIntegrations()
  const agentCredits = useAgentCredits()
  const latestFix = pickPrimaryFixAttempt(report.fix_attempts)

  // Tick the clock every second only while the agent is actively running so
  // the elapsed chip in the recommendation banner live-updates without
  // triggering a global setInterval storm across every open tab.
  const isInFlight =
    dispatchState.status === 'queueing' ||
    dispatchState.status === 'queued' ||
    dispatchState.status === 'running' ||
    (report.status === 'fixing' && !attemptEnded(latestFix))
  const nowMs = useNow(1000, isInFlight)

  const preflight = useDispatchPreflight(report.project_id)
  const stopTarget = stopTargetOf(report, dispatchState)
  // Links such as "copy the fix prompt" (#fix-prompt) land on their card.
  useScrollToHash(true)
  const isDispatchBusy = dispatchState.status === 'queueing' || dispatchState.status === 'queued' || dispatchState.status === 'running'
  // Every dispatch control on this page (triage bar, recommendation CTA and
  // its retries) goes through this one gate + confirm.
  const mergeTarget = latestFix && canMergeFix(latestFix) ? latestFix : null
  const openFixPr = useMemo(() => (mergeTarget ? { number: mergeTarget.pr_number } : null), [mergeTarget])
  const confirmed = useConfirmedDispatch({
    report,
    preflight,
    repoChoice,
    busy: isDispatchBusy,
    openPr: openFixPr,
    dispatch,
  })
  const { request: requestDispatch, block: dispatchBlockState } = confirmed
  // One answer for every dispatch control: with no stack, file or failed
  // request, "Not a code bug" leads and Dispatch is "Dispatch anyway" (BL-061).
  const hasCodeLocation = useMemo(() => reportHasCodeLocation(report), [report])
  // The Bugs list's rule: a machine guess (no person, under 80% sure) does not lead with Fix (review B1).
  // The server decides (bug_state.fix_offered); the console copy covers an API older than the console.
  const offerFix = useMemo(() => report.bug_state?.fix_offered ?? offersFix(reportPageFixOffer(report)), [report])
  // One status per bug (ADR 0075 §4): the bar at the top owns the state and the one main button.
  // Its words follow the same fact as "Why Mushi Mushi thinks this" (F15: Sorted, not Diagnosed).
  const bugState = useMemo(() => (report.bug_state ? bugStateForPage(report.bug_state, causeNotDiagnosed(report)) : null), [report])
  const promptCopy = useCopyFixPrompt(report)
  // The status sentence's second half: what happened to the fix PR this page shows (North Star R3).
  const prClause = useMemo(() => fixPrClause(latestFix, report.custom_metadata), [latestFix, report.custom_metadata])
  // This bug's guards (ADR 0129), read once for the guard line and the evidence rung: an active
  // guard is a test that failed before the fix and passed after it (North Star G6).
  const guardsRead = usePageData<{ guards: GuardRow[] }>(report.project_id ? `/v1/admin/projects/${report.project_id}/reports/${report.id}/guards` : null)
  const guards = Array.isArray(guardsRead.data?.guards) ? guardsRead.data.guards : null
  const rung = useMemo(() => evidenceRung(report, guards), [report, guards])

  // When this page's own dispatch ends, read the report again: the bar, the
  // open-PR gate and the attempts all come from that read. Without it the bar
  // fell back to "Diagnosed" beside a new PR, and the gate let a second
  // dispatch through (ADR 0075 §6: one PR per bug).
  const lastDispatchStatus = useRef(dispatchState.status)
  useEffect(() => {
    const was = lastDispatchStatus.current
    lastDispatchStatus.current = dispatchState.status
    const busy = (s: string) => s === 'queueing' || s === 'queued' || s === 'running'
    if (busy(was) && !busy(dispatchState.status)) onReload()
  }, [dispatchState.status, onReload])

  // U3 (live walk 2026-12-01): a green "Merge PR in console" sat inside a red
  // "Stuck · Failing: gate" block. With the server's status, Merge shows only
  // when the PR is ready; otherwise it is disabled and says why.
  const mergeHold = bugState ? mergeHoldReason(bugState.state) : null
  // U9: one retry button. When the header's main button is "Retry", the
  // triage bar's Dispatch would be a second one for the same action.
  // A repo check that blocks every fix (ADR 0131 N3/N4) keeps Retry in the header as its second control.
  const headerRetries = bugState?.action.kind === 'retry' || Boolean(bugState?.repo_check)

  // Autofix opens a PR, so its Dispatch shows once GitHub is connected (ADR 0069). Hidden only
  // when the preflight says so: a slow or failed preflight never hides it for good.
  const githubConnected = preflight.checks.find((c) => c.key === 'github')?.ready !== false
  const headerFixes = bugState != null && fixInHeader({ bugState, hasCodeLocation, fixOffered: offerFix, githubConnected, blocked: dispatchBlockState.blocked })

  const recommendation = useMemo(() => {
    const rec = deriveRecommendation(report, dispatchState, commentCount, requestDispatch, nowMs, dispatchBlockState, hasCodeLocation, (patch) => void onTriage(patch), offerFix)
    if (githubConnected) return rec
    // Before GitHub: drop the dispatch CTA and actions; the preflight card says how to get Autofix.
    const ctaIsDispatch = rec.cta?.onClick === requestDispatch
    return {
      ...rec,
      cta: ctaIsDispatch ? undefined : rec.cta,
      setupSteps: ctaIsDispatch ? undefined : rec.setupSteps,
      actions: rec.actions?.filter((a) => a.onClick !== requestDispatch),
    }
  }, [report, dispatchState, commentCount, requestDispatch, nowMs, dispatchBlockState, hasCodeLocation, onTriage, githubConnected, offerFix])

  // A viewer keeps its links; its buttons send a change.
  const shownRecommendation = useMemo(
    () => (mayChange ? recommendation : { ...recommendation, cta: recommendation.cta?.href ? recommendation.cta : undefined, actions: recommendation.actions?.filter((a) => a.to || a.href) }),
    [recommendation, mayChange],
  )

  // "Why Mushi Mushi thinks this": the fold's summary carries the verdict; the graph mounts when opened.
  const diagnosisGraph = useMemo(() => buildDiagnosisGraph(report), [report])
  const [whyOpen, setWhyOpen] = useState(false)

  // Bumped when a reply reaches the reporter so the Reporter view refetches
  // ("What the reporter sees" went stale until a page reload).
  const [reporterViewVersion, setReporterViewVersion] = useState(0)

  // Show the preflight banner on reports that could be dispatched: not already
  // in a terminal state, and not currently being fixed.
  // A closed bug offers no fix, only Reopen (re-check 2026-12-01, R18).
  const closed = reportIsClosed(report.status)
  const isDispatchEligible =
    !closed &&
    report.status !== 'fixing' &&
    dispatchState.status !== 'queueing' &&
    dispatchState.status !== 'queued' &&
    dispatchState.status !== 'running' &&
    dispatchState.status !== 'completed'

  const reporterShort = report.reporter_token_hash ? shortReporterKey(report.reporter_token_hash) : 'unknown'
  const sourceKind = reportSourceKind({ source: report.source ?? null, custom_metadata: report.custom_metadata, environment: report.environment })
  // Evidence panels with nothing in them collapse into one "Not captured" line.
  const missing = missingCaptures(report)
  // What each Evidence row holds, so a folded row still says it; a row that shows an error starts open.
  const counts = evidenceCounts(report)
  // The title card says what is going on and why; the cards below do not repeat it.
  const above = useMemo(() => bugCause(report, reportHeading(report).text), [report])
  const classified = isReportClassified(report)
  const classificationFailed = !classified && Boolean(report.processing_error)
  const sentryProps = {
    mushiBreadcrumbs: report.breadcrumbs,
    sentryContext: report.custom_metadata?.sentry,
    sentryEventId: report.sentry_event_id,
    sentryReplayId: report.sentry_replay_id,
    sentryTraceId: report.sentry_trace_id,
    sentryRelease: report.sentry_release,
    sentryEnvironment: report.sentry_environment,
    sentryIssueUrl: report.sentry_issue_url,
    sentryLinks: report.sentry_links,
    tags: report.tags,
    reportId: report.id,
    reportStatus: report.status,
    onSentryClosed: onReload,
    hideNoBreadcrumbsNote: true,
    lastEventAt: sentryLastEventAt(report),
  }
  const sentryShows = sentryContextShows(sentryProps)
  // Closed here, still open in Sentry: the row's one action (Resolve or Archive in Sentry) needs you.
  const sentryOpen = sentryStillOpen(report.status, report.sentry_links)
  const replayEvents = (report.custom_metadata?.replayEvents as unknown[] | undefined) ?? null
  const replayPath = (report.custom_metadata?.replayPath as string | undefined) ?? null
  const hasReplay = Boolean(replayEvents?.length) || Boolean(replayPath)
  const posthogReplay = posthogReplayLink(report.custom_metadata)
  const traceRows = agentTraceRows(report)
  const traceFailed = traceRows.filter((r) => r.status !== 'success').length
  // Pipeline internals (model names, latency, stored field names, reporter
  // ids) are for the team running Mushi Mushi; a builder gets plain words.
  const entitlements = useEntitlements()
  const showInternals = entitlements.isOperator || entitlements.isSuperAdmin

  const handleMerged = useCallback(
    (reportStatus: string | null) => {
      if (onDecided({ kind: 'merged' })) return
      toast.success(
        'PR merged',
        reportStatus === 'fixed'
          ? 'Report closed as merged — the reporter will be told.'
          : 'Merge recorded.',
      )
      onReload()
    },
    [onReload, onDecided, toast],
  )

  // On a phone a pull request that can be merged now is merged at the foot of the screen (BugStateBar), not
  // further down the page: the same button with the same checks, in one place.
  const mergeAtFoot = phone && mayChange && Boolean(mergeTarget) && !mergeHold && bugState?.action.kind === 'review_pr'
  const mergeButton = mergeTarget ? (
    <MergeFixPreflight
      fixId={mergeTarget.id}
      prUrl={mergeTarget.pr_url!}
      prNumber={mergeTarget.pr_number}
      summary={null}
      ciConclusion={mergeTarget.check_run_conclusion}
      ciStatus={mergeTarget.check_run_status}
      ciUpdatedAt={mergeTarget.check_run_updated_at}
      ciInfra={mergeTarget.ci_infra}
      projectId={report.project_id}
      prState={mergeTarget.pr_state}
      mergeableState={mergeTarget.pr_mergeable_state ?? null}
      baseRef={mergeTarget.pr_base_ref ?? null}
      agent={mergeTarget.agent}
      onMerged={handleMerged}
      atFoot={mergeAtFoot}
    />
  ) : null
  const askForChanges = (atFoot: boolean, prefill?: string) => latestFix ? (
    <AskForChanges
      fix={{ id: latestFix.id, agent: latestFix.agent, project_id: report.project_id, pr_url: latestFix.pr_url ?? undefined, pr_number: latestFix.pr_number ?? undefined, pr_state: latestFix.pr_state ?? 'open', merged_at: latestFix.merged_at ?? null }}
      onDone={() => { if (!onDecided({ kind: 'sent' })) onReload() }}
      prefill={prefill}
      atFoot={atFoot}
    />
  ) : null

  return (
    <MayChangeReport value={mayChange}>
    <div className={PAGE_CONTENT_STACK}>
      <PageHeaderBar
        title="Bug report"
        contextChip={null}
        toolbarSlotId={OPEN_BUG_LINE_ID}
        helpTitle="About this report"
        helpWhatIsIt="A single bug report submitted from your app, auto-classified by the LLM pipeline and queued for human triage."
        helpUseCases={[
          'Decide if this report is real, a duplicate, or noise',
          'Set severity and category to drive routing and notifications',
          'Start a fix, or reply to the reporter directly',
        ]}
        helpHowToUse="Copy the fix prompt and paste it into your coding agent: that is the fastest path. The line at the top is the bug's one status; severity, category and the other controls sit in the triage row; Why Mushi Mushi thinks this and each step of the report open from their folds."
      />

      {isSampleReport(report.custom_metadata) && (
        <Callout tone="neutral" label={isNewProjectSample(report.custom_metadata) ? 'Sample' : 'Test report'}>
          <p className="text-xs text-fg-secondary">
            {isNewProjectSample(report.custom_metadata)
              ? "Every new project starts with this sample bug. It is not from a user of your app. It shows what a diagnosis looks like; dismiss it when you're done."
              : `This sample came from "Send a test report", not from a user of your app. It shows what a diagnosis looks like; dismiss it when you're done.`}
          </p>
        </Callout>
      )}

      <UntrustedTextNotices report={report} />

      {/* An API older than the console has no bug_state: the CI chip stays as before. */}
      {bugState ? null : (
        <PagePosture
          maxRows={1}
          slots={[
            {
              id: 'report-detail-ops',
              priority: POSTURE_PRIORITY.status,
              show: Boolean(latestFix?.pr_url),
              children: (
                <div className="flex flex-wrap items-center gap-2">
                  {latestFix?.pr_url ? (
                    <FixCiFeedback
                      fixId={latestFix.id}
                      prUrl={latestFix.pr_url}
                      prNumber={latestFix.pr_number}
                      ciConclusion={latestFix.check_run_conclusion}
                      ciStatus={latestFix.check_run_status}
                      ciUpdatedAt={latestFix.check_run_updated_at}
                      ciInfra={latestFix.ci_infra}
                      projectId={report.project_id}
                      mergeableState={latestFix.pr_mergeable_state ?? null}
                      baseRef={latestFix.pr_base_ref ?? null}
                      compact
                    />
                  ) : null}
                </div>
              ),
            },
          ]}
        />
      )}

      {/* What the bug is, first: its title, then its one status, one line and one main button from the server
          (ADR 0075 §4), the facts and the story. The page's own heading is only "Bug report" (repo-hygiene, 2026-12-06). */}
      <ReportDetailHeader
        report={report}
        reporterShort={reporterShort}
        showInternals={showInternals}
        stateInHeader={Boolean(bugState)}
        onChanged={onReload}
        onDecided={onDecided}
        picture={phone && report.screenshot_url ? (
          <div id="report-screenshot" className="scroll-mt-20">
            <ScreenshotHero url={report.screenshot_url} reportId={report.id} />
          </div>
        ) : null}
        state={
          bugState ? (
              <BugStateBar
                bugState={bugState}
                status={report.status}
                onDispatch={requestDispatch}
                fixGate={fixGate}
                onCopyPrompt={() => void promptCopy.copy('fix')}
                copied={promptCopy.copied === 'fix'}
                hasCodeLocation={hasCodeLocation}
                dispatchBusy={isDispatchBusy}
                dispatchBlockedReason={dispatchBlockState.blocked ? dispatchBlockState.reason : null}
                githubConnected={githubConnected}
                fixOffered={offerFix}
                unsure={above.cause != null && above.unsure}
                hasFixActions={Boolean(latestFix?.pr_url && !latestFix.merged_at && latestFix.pr_state !== 'merged' && latestFix.pr_state !== 'closed')}
                onPromote={() => void promoteSignal.promote(report.id)}
                promoteBusy={promoteSignal.busyId === report.id}
                decide={{ reportId: report.id, projectId: report.project_id ?? null, onDone: onReload, source: report.source ?? null, hasReporter: reportHasReporter(report) }}
                onDecided={onDecided}
                mergeAtFoot={mergeAtFoot ? <>{mergeButton}{askForChanges(true)}</> : null}
                tried={fixedNotConfirmed(report) ? { line: tryItLine(bugState.state), button: <TriedIt key={report.id} reportId={report.id} projectId={report.project_id} stands={bugState.state} onChanged={onReload} /> } : null}
                onReopen={closed ? (reason) => onTriage({ status: 'reopened', ...(reason ? { note: reason } : {}) }) : undefined}
                prClause={prClause}
                notInMerge={notInMergeReason(latestFix, report.status)}
                stop={stopTarget ? { target: stopTarget, onDone: onReload } : null}
              />
          ) : null
        }
        shownState={bugState && isDispatchBusy && bugState.state !== 'ready_to_review' ? { ...bugState, state: 'drafting' } : bugState}
      />
      {report.restricted_at && (
        <Callout tone="warn" label="Restricted while an erasure waits" data-testid="report-restricted">
          Erasure waits on a legal hold: no AI, fixes or notifications for this report. You can still read and export it.
        </Callout>
      )}

      {/* How the experience broke, joined with the evidence (ADR 0131, N7): the first thing under the
          bug's status and title card (what is going on, why, then who and where), above Severity, Category and every fix tool (North Star R1/T9). Hidden
          without a breakdown. Category and Severity follow, small, as labels derived from it (R2). */}
      <Card className="flex flex-col gap-2.5">
      <FeltBrokeSawStrip report={report} onChanged={mayChange ? onReload : undefined} guards={guards} />
      <DerivedLabels report={report} />
      {/* Why Mushi Mushi believes the diagnosis: the argument first (Claim, Grounds, How sure, What
          would prove this wrong: North Star R4/G7), then the map claim by claim with the weak ones
          marked (console audit 2026-10-20). Closed by default (ADR 0069); the graph measures its
          links, so it mounts only once opened. */}
      <details
        id="report-why-fold"
        className="group/why scroll-mt-20 border-t border-rule-subtle pt-2.5 first:border-t-0 first:pt-0"
        data-testid="report-why-fold"
        onToggle={(e) => setWhyOpen(e.currentTarget.open)}
      >
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 text-sm font-semibold text-fg">
          <span className="inline-block text-2xs text-fg-muted transition-transform group-open/why:rotate-90" aria-hidden="true">▸</span>
          Why Mushi Mushi thinks this
          <DiagnosisVerdict graph={diagnosisGraph} />
        </summary>
        <div className="mt-2 space-y-3">
          <WhyCard report={report} rung={rung} />
          {whyOpen ? <ReportDiagnosisGraph report={report} showInternals={showInternals} bare /> : null}
        </div>
      </details>
      </Card>

      {/* Left is what to act on, right is what it belongs to (ADR 0147): on a phone the facts follow. */}
      <PageColumns
        asideLabel="About this report"
        aside={
          <>
            {/* ADR 0129: the test that guards this bug, or that it looks too lax. */}
            <BugGuardLine projectId={report.project_id ?? null} reportId={report.id} read={guardsRead} />
            {/* How it was repaired (docs/experience/repair.md), derived on the server. Hidden while open. */}
            <RepairTrail repair={report.repair} />
            <Section title="Environment" icon={<IconGlobe />}>
              <EnvironmentFields
                environment={report.environment}
                sessionId={report.session_id}
              />
            </Section>

            {(report.sdk_package || report.sdk_version || report.app_version) && (
              <Section title="Device & build" icon={<IconHealth />}>
                <DeviceAndBuildPanel report={report} preflight={preflight} />
              </Section>
            )}
            {/* Identifiers close the facts column, folded: UUIDs are reference material for support
                threads, not triage information (UX-journeys audit F3). Short and copyable, not the dark
                13 px code blocks ADR 0147 §2 removed (console review 2026-12-18, P1). */}
            <DeveloperDetails storageKey="report-detail" projectId={report.project_id}>
              <IdField label="Report ID" value={report.id} />
              <IdField label="Project ID" value={report.project_id} />
              {report.session_id ? (
                <IdField label="Session ID" value={report.session_id} />
              ) : null}
              {report.reporter_token_hash ? (
                isReporterKeyHash(report.reporter_token_hash) ? (
                  <IdField
                    label="Reporter token hash"
                    value={report.reporter_token_hash}
                    tooltip="Opaque hash linking this report to a reporter identity — not PII."
                  />
                ) : (
                  // "sentry-webhook" is the intake that filed it, not a hash (sweep 2026-11-18).
                  // Whole name, with its copy button: "sentry-webho…" was cut at 12 characters (round-3 sweep 2026-11-19).
                  <IdField label="Filed by" value={report.reporter_token_hash} prefixLength={64} tooltip="The intake that filed this report. No person's key." />
                )
              ) : null}
            </DeveloperDetails>
          </>
        }
      >
      {/* Where the open fix PR is stuck, its failing checks, and only the actions the server would take.
          Merge sits in the same bar: "you decide" used to offer only Re-run review and Close PR, with
          Merge further down the page and "Review & merge" linking out to GitHub (owner, 2026-10-30). */}
      {latestFix?.pr_url && !latestFix.merged_at && latestFix.pr_state !== 'merged' && latestFix.pr_state !== 'closed' ? (
        <div className="scroll-mt-20" id="report-fix-actions">
          <ReportFixActions
            fixId={latestFix.id}
            onChanged={onReload}
            statusInHeader={Boolean(bugState)}
            // F5: when the review says not to merge, its findings and "Ask for changes" (the same PR continues).
            // One "Ask for changes" (report eac8064d): it starts from the review's findings, and the person edits them.
            askForChanges={!mayChange ? undefined : ({ prefill }) => mergeAtFoot && !prefill ? null : askForChanges(false, prefill)}
          >
            {!mayChange || mergeAtFoot ? null : mergeTarget && mergeHold ? (
              <>
                <MergeHoldNote reason={mergeHold} />
                {/* D22 (report eac8064d): the review held it; a person who read it can still merge it, with a reason. */}
                {bugState?.state === 'needs_you' && mergeTarget.pr_url ? <MergeAnyway fixId={mergeTarget.id} prUrl={mergeTarget.pr_url} label={mergeTarget.pr_number ? `Pull request #${mergeTarget.pr_number}: ${report.summary ?? 'this fix'}` : undefined} onMerged={handleMerged} /> : null}
              </>
            ) : mergeButton}
          </ReportFixActions>
        </div>
      ) : null}

      {/* A fix PR closed without merging because its change shipped in another PR (a batch):
          link that PR here, whatever the report's status, then "Shipped in PR #N" (F1). */}
      <ReportShippedIn attempts={report.fix_attempts} onLinked={onReload} reportId={report.id} foldMerged={foldMergedOf(report)} />

      <RegressionChain report={report} />

      {/* The answer to "what do I do": plain-English diagnosis + paste-ready fix prompt, the first fix
          tool under how it broke. The detailed classification + evidence sections stay below. */}
      <DiagnosisFixHero report={report} showInternals={showInternals} mainActionInHeader={Boolean(bugState)} hideFix={report.lane === 'signal' || closed || !mayChange} above={above} />

      {/* D20: the acceptance check made from the report's criteria, and whether it can prove the fix. */}
      <AcceptanceCheckLine projectId={report.project_id ?? null} reportId={report.id} byPerson={sourceKind === 'user' || sourceKind === 'test' || sourceKind === 'backlog'} />

      {/* The last automatic run stopped on an empty account: the remedy here, where the bug is. */}
      {mayChange && agentCredits.state?.out && latestFix?.status === 'failed' && isAgentOutOfUsageError(latestFix.error) ? (
        <AgentCreditsOutCard state={agentCredits.state} withFollowups={false} />
      ) : null}

      {/* With the server's status (bug_state) on top, the card's own title and buttons would be a
          second status and more buttons for the same action (live walk 2026-12-01: "Fix failed",
          "A fix is in progress" and three retry buttons on one page). Its details fold here. */}
      {bugState ? (
        <RecommendationDetails recommendation={shownRecommendation} dispatchAction={requestDispatch} />
      ) : recommendation.repeatsTriageBar ? null : (
      <div id="report-next-step" className="scroll-mt-20">
      <RecommendedAction
        title={recommendation.title}
        description={recommendation.description}
        // With the state bar on top, its button is the page's one main action:
        // this card keeps the details and only quiet recovery links.
        cta={bugState ? undefined : shownRecommendation.cta}
        tone={bugState ? 'neutral' : recommendation.tone}
        meta={recommendation.meta}
        actions={bugState ? shownRecommendation.actions?.map((a) => (a.tone === 'primary' ? { ...a, tone: 'ghost' as const } : a)) : shownRecommendation.actions}
        ctaNote={
          recommendation.setupSteps ? (
            <DispatchSetupLine setup={recommendation.setupSteps} data-testid="recommendation-dispatch-setup" />
          ) : undefined
        }
      />
      </div>
      )}

      {/* One status line ("Progress · Next: Fix") with the failed stage's Retry; the eight stages
          and the plain-words story fold under "Show each step" (ADR 0069). */}
      <ReportPipelineStrip
        reportId={report.id}
        onRetryDispatch={requestDispatch}
        dispatchBlock={dispatchBlockState}
        hasFixActions={Boolean(latestFix?.pr_url && !latestFix.merged_at && latestFix.pr_state !== 'merged' && latestFix.pr_state !== 'closed')}
        onReportChanged={onReload}
        stateInHeader={Boolean(bugState)}
      >
        <ReportPdcaStory report={report} dispatchState={dispatchState} showInternals={showInternals} dispatchBlock={dispatchBlockState} bare />
      </ReportPipelineStrip>

      {/* Every control in this card changes the bug. */}
      {mayChange ? (
      <Card className="flex flex-col gap-3">
      <ReportTriageBar
        report={report}
        onTriage={onTriage}
        saving={saving}
        savedAt={savedAt}
        dispatchState={dispatchState}
        onRequestDispatch={requestDispatch}
        dispatchBlock={dispatchBlockState}
        isDispatchBusy={isDispatchBusy}
        repoChoice={repoChoice}
        hasCodeLocation={hasCodeLocation}
        offerFix={offerFix}
        showDispatch={githubConnected && !headerRetries && !headerFixes && !closed}
        fixGate={fixGate}
        reasonInHeader={Boolean(bugState)}
      />
      {/* Lost-bugs gap 12: stop automatic retries of one bug while it waits on the owner. */}
      {/* Retries off is a flag on the bug, shown only when set; turning them off is under More actions (ADR 0131 finding 2). */}
      {!closed ? <WaitingOnOwnerControl reportId={report.id} customMetadata={report.custom_metadata} onChanged={onReload} show={bugState ? 'flag' : 'both'} /> : null}

      {/* Less common actions, one click away (ADR 0069). Native <details>: the buttons keep their
          confirm dialogs and popovers mounted. The worker button hides itself without a lane (ADR 0048). */}
      <details className="group/more border-t border-rule-subtle pt-2.5" data-testid="report-more-actions">
        <summary className="cursor-pointer list-none text-xs font-medium text-fg-secondary hover:text-fg">
          <span className="inline-block transition-transform group-open/more:rotate-90" aria-hidden="true">▸</span> More actions
          <span className="font-normal text-fg-muted">
            {' '}
            · generate a regression test, send to a local worker{bugState ? ', stop automatic retries, set the workflow step by hand' : ''}
          </span>
        </summary>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <GenerateTestButton report={report} />
          {closed ? null : <SendToWorkerButton projectId={report.project_id} reportIds={[report.id]} data-testid="report-send-to-worker" />}
          {bugState && !closed ? <WaitingOnOwnerControl reportId={report.id} customMetadata={report.custom_metadata} onChanged={onReload} show="action" /> : null}
        </div>
        {/* The workflow step is not a second status (ADR 0075 §4, ADR 0131 finding 2): a manual correction, here. */}
        {bugState ? (
          <div className="mt-2">
            <WorkflowStepOverride status={report.status} onTriage={onTriage} saving={saving} />
          </div>
        ) : null}
      </details>
      </Card>
      ) : null}
      {confirmed.dialog}

      {/* Optional and below the answer (audit 2026-11-11). Open only when GitHub is connected and
          Dispatch waits on the rest of the setup; before GitHub it is one closed line. */}
      {isDispatchEligible && mayChange ? (
        <DispatchPreflightBanner
          preflight={preflight}
          projectId={report.project_id}
          required={githubConnected && Boolean(dispatchBlockState.setup)}
        />
      ) : null}

      {report.tester_submission && (
        <Section title="Mushi Mushi Bounties">
          <TesterSubmissionCard
            submission={report.tester_submission}
            onReviewed={() => {
              onReload()
            }}
          />
        </Section>
      )}

      <FixProgressStream
        reportId={report.id}
        dispatchState={dispatchState}
        hasFixHistory={(report.fix_attempts?.length ?? 0) > 0}
        // The batch its fix PR was folded into (F8): the Fix progress card names it instead of the closed PR's CI.
        foldedInto={readFoldedInto(report, latestFix)?.number ?? null}
        // F4: its CI pill says "Conflicts with <base>" for a PR that conflicts, never "CI passed".
        prConflict={latestFix ? { fixId: latestFix.id, mergeableState: latestFix.pr_mergeable_state ?? null, baseRef: latestFix.pr_base_ref ?? null } : null}
        // The Details fold above already carries the raw error (U9: it showed three times).
        attemptErrorShownAbove={Boolean(bugState && !recommendation.repeatsTriageBar && latestFix?.error && recommendation.description?.includes(latestFix.error))}
      />

      <BeforeAfterCard report={report} />

      {latestFix && (
        <ReportBranchGraph
          fix={latestFix}
          traceUrl={platform.traceUrl(latestFix.langfuse_trace_id)}
          foldedInto={readFoldedInto(report, latestFix)}
        />
      )}

      </PageColumns>

      {/* What it rests on: every source in one Evidence area (console review 2026-12-18, P1; ADR 0147 §3).
          Each row is one line with what it holds ("Console · 3 errors"). Only the screenshot (what the
          reporter saw) and a row that shows an error start open; a link to a row's anchor opens it. */}
      <Section id="report-evidence" title="Evidence" icon={<IconStory />}>
        {report.screenshot_url && !phone ? (
          <EvidenceFold id="report-screenshot" testId="evidence-screenshot" title="Screenshot" icon={<IconCamera />} defaultOpen>
            <ScreenshotHero url={report.screenshot_url} reportId={report.id} />
          </EvidenceFold>
        ) : null}

        {/* The title follows where it came from: a code-audit finding read "User report" (live walk 2026-12-01). */}
        <EvidenceFold id="report-user-report" testId="evidence-user-report" title={reportSectionTitle(sourceKind)} icon={<IconUser />}>
          {report.user_category && (
            <div className="mb-2.5">
              <div className="flex items-center gap-1 text-xs text-fg-muted font-medium">
                User category
                <InfoHint content="What the reporter said the issue was about, before LLM classification." />
              </div>
              <div className="mt-1">
                <Badge className={CATEGORY_NEUTRAL}>
                  {categoryLabel(report.user_category)}
                </Badge>
              </div>
            </div>
          )}
          {/* Machine text (an alarm, a check) is rounded; a person's own words are shown as written,
              with hidden characters written out when they carry text for an AI. */}
          <Field
            label="Description"
            value={report.description && ['alarm', 'check'].includes(sourceKind) ? roundLongDecimals(report.description) : report.description && report.ai_addressed_text?.hidden ? showHiddenCharacters(report.description) : report.description}
            longForm
          />
          {report.user_intent && (
            <Field
              label="User intent"
              value={report.user_intent}
              longForm
              tooltip="What the reporter said they were trying to do when the issue happened."
            />
          )}
        </EvidenceFold>

        <EvidenceFold
          id="report-classification"
          testId="evidence-classification"
          title="LLM classification"
          icon={<IconIntelligence />}
          note={classified ? (report.category ? categoryLabel(report.category) : null) : classificationFailed ? 'Failed' : 'Pending'}
          failing={classificationFailed}
        >
          {/* Same "classified?" answer as the story and the recommendation
              (REPORT A2): a Stage-2 diagnosis without a Stage-1 object is
              classified, not "pending". */}
          {classified ? (
            <>
              <ClassificationFields report={report} showInternals={showInternals} summary={above.story ? (bugTale(report) ? 'here' : 'above') : undefined} />
              {/* Why there is no full diagnosis, and the setting that changes it (ADR 0069: moved
                  here from the diagnosis card, which keeps a one-line version). */}
              <Stage2AbsentNote report={report} />
            </>
          ) : classificationFailed ? (
            // The reason in plain words, the raw text and the Retry live in the Pipeline strip;
            // this card no longer repeats the raw error (console 2026-11-19).
            <Callout tone="danger" label="Classification failed">
              <p className="text-xs text-fg-secondary">
                Triage did not finish.{' '}
                <a href="#report-pipeline" className="font-medium text-accent-foreground hover:text-accent underline underline-offset-2" data-testid="report-classification-to-pipeline">
                  See why and retry ↑
                </a>
              </p>
            </Callout>
          ) : (
            <div className="text-fg-muted text-xs italic">Pending classification — refresh in a few seconds.</div>
          )}
        </EvidenceFold>

        {!missing.includes('vitals') && (
          <EvidenceFold
            id="report-performance"
            testId="evidence-performance"
            title="Performance metrics"
            icon={<IconGauge />}
            note={counts.vitalsAboveNormal > 0 ? `${counts.vitalsAboveNormal} above normal` : countWords(counts.vitals, 'metric')}
            needsYou={counts.vitalsAboveNormal > 0}
          >
            {/* Phase 4b: pass anomalies for σ-above-baseline provenance badges */}
            <PerformanceMetrics
              metrics={report.performance_metrics}
              anomalies={report.anomalies}
            />
          </EvidenceFold>
        )}

        {!missing.includes('console') && (
          <EvidenceFold
            id="report-console-logs"
            testId="evidence-console"
            title="Console logs"
            icon={<IconTerminal />}
            note={counts.consoleErrors > 0 ? countWords(counts.consoleErrors, 'error') : countWords(counts.consoleLines, 'line')}
            failing={counts.consoleErrors > 0}
          >
            <ConsoleLogs logs={report.console_logs} />
            {/* Phase 4d: stack-frame panel with GitHub deeplinks when a fix commit exists */}
            <CodeFramePanel
              consoleLogs={report.console_logs}
              repoUrl={report.project?.repo_url}
              commitSha={report.fix_attempts?.[0]?.commit_sha}
            />
          </EvidenceFold>
        )}

        {!missing.includes('network') && (
          <EvidenceFold
            id="report-network"
            testId="evidence-network"
            title="Network requests"
            icon={<IconNetwork />}
            note={
              counts.networkFailed > 0
                ? countWords(counts.networkFailed, 'failed request')
                : counts.networkRequests > 0
                  ? countWords(counts.networkRequests, 'request')
                  : countWords(counts.backendSpans, 'backend span')
            }
            failing={counts.networkFailed > 0}
          >
            <NetworkLogs logs={report.network_logs} projectId={report.project_id} />
            {/* Phase 4a: trace waterfall — client requests + backend spans in causal order */}
            {((report.network_logs?.some((r) => r.traceId)) || (report.backend_spans?.length ?? 0) > 0) && (
              <div className="mt-2">
                <p className="text-xs font-medium text-fg-faint mb-1">Trace waterfall (client → backend)</p>
                <TraceWaterfall
                  networkRequests={report.network_logs}
                  backendSpans={report.backend_spans}
                />
              </div>
            )}
          </EvidenceFold>
        )}

        {/* Clock and story, not the console glyph: these lists were indistinguishable (NN/g #6).
            The unified timeline reads its own data, so its row has no count; it loads when opened. */}
        <EvidenceFold testId="evidence-unified-timeline" title="Unified timeline" icon={<IconClock />}>
          <UnifiedTimelineCard reportId={report.id} />
        </EvidenceFold>

        {!missing.includes('repro') && (
          <EvidenceFold testId="evidence-repro" title="Repro timeline" icon={<IconStory />} note={countWords(counts.reproSteps, 'step')}>
            <TimelineCard report={report} />
          </EvidenceFold>
        )}

        {sentryShows ? (
          <EvidenceFold
            id="report-sentry"
            testId="evidence-sentry"
            title="Sentry context"
            icon={<IconBolt />}
            note={sentryOpen ? 'Still open in Sentry' : null}
            needsYou={sentryOpen}
          >
            <SentryContextPanel {...sentryProps} bare />
          </EvidenceFold>
        ) : null}

        {hasReplay ? (
          <EvidenceFold id="report-replay" testId="evidence-replay" title="Session replay" icon={<IconPlay />}>
            <ReportReplayPlayer events={replayEvents} reportId={report.id} replayPath={replayPath} bare />
          </EvidenceFold>
        ) : null}

        {posthogReplay ? (
          <EvidenceFold id="report-posthog-replay" testId="evidence-posthog-replay" title="PostHog replay" icon={<IconPlay />}>
            <PosthogReplayLink href={posthogReplay} />
          </EvidenceFold>
        ) : null}

        {traceRows.length > 0 ? (
          <EvidenceFold
            testId="evidence-agent-trace"
            title="Agent trace"
            icon={<IconIntelligence />}
            note={traceFailed > 0 ? countWords(traceFailed, 'failed call') : countWords(traceRows.length, 'model call')}
            failing={traceFailed > 0}
          >
            <AgentTracePanel report={report} bare />
          </EvidenceFold>
        ) : null}

        {missing.length > 0 && (
          <p
            className="mt-2 flex items-center gap-2 text-xs text-fg-muted"
            data-testid="report-not-captured"
            title={[
              'The SDK records these while the widget session is open. Imports from Sentry and alarms carry none.',
              missing.includes('screenshot') ? screenshotEmptyText(report) : null,
            ].filter(Boolean).join(' ')}
          >
            <span aria-hidden className="ci-nodata h-3 w-6 shrink-0 rounded-sm border border-edge-subtle" />
            <span>
              <span className="font-medium text-fg-secondary">Not captured:</span> {missing.map((k) => CAPTURE_LABEL[k]).join(' · ')}
            </span>
          </p>
        )}
      </Section>

      <KnownIssuesSection report={report} onReload={onReload} searchEnabled={report.known_issues_search_enabled} />

      {/* Skill recommendations — shown when Stage 2 has classified */}
      {(report.recommended_skills?.length || report.status === 'classified') && (
        <RecommendedSkillsSection report={report} />
      )}

      <div>
        <ReportComments
          thread={commentThread}
          canReachReporter={reportHasReporter(report)}
          onPosted={(visibleToReporter) => {
            if (visibleToReporter) setReporterViewVersion((v) => v + 1)
          }}
        />
      </div>

      {/* A Sentry import, an alarm or a check has no reporter: "You reported
          this" and "Ask reporter" on one was false (sweep 2026-11-18). */}
      {reportHasReporter(report) ? (
        <div>
          <ReporterViewPanel reportId={report.id} version={reporterViewVersion} />
        </div>
      ) : null}

      <ReportRelatedFooter report={report} dispatchState={dispatchState} />
    </div>
    </MayChangeReport>
  )
}

function describeTriageUpdate(updates: Record<string, string>): string | null {
  const parts: string[] = []
  if (updates.status) parts.push(`status \u2192 ${statusLabel(updates.status)}`)
  if (updates.severity !== undefined) {
    parts.push(updates.severity ? `severity \u2192 ${severityLabel(updates.severity)}` : 'severity cleared')
  }
  if (updates.category) parts.push(`category \u2192 ${categoryLabel(updates.category)}`)
  // The close picker's "Anything to add?" is kept as a team note, shown in the thread below.
  if (updates.closed_note) parts.push('your note is in the Triage thread')
  // "Same as which report?": the server grouped it under that one; its reporter follows it.
  if (updates.duplicate_of) parts.push(`grouped with report ${updates.duplicate_of.slice(0, 8)}`)
  return parts.length > 0 ? parts.join(' \u00b7 ') : null
}

/**
 * Device & Build panel — renders SDK package, version, app version, and
 * the resolved platform tag in a compact definition grid. Mirrors the
 * density of EnvironmentFields so the two panels feel like one surface.
 */
function DeviceAndBuildPanel({
  report,
  preflight,
}: {
  report: ReportDetail
  preflight: PreflightState
}) {
  const snapshots = useProjectSnapshots()
  const mayChange = useMayChangeReport()
  const snapshot = report.project_id ? snapshots.byId.get(report.project_id) : undefined
  const githubReady = preflight.checks.find((c) => c.key === 'github')?.ready ?? false
  const platform = (report.environment?.platform ?? '').toLowerCase()
  const rows: Array<{ label: string; value: string }> = [
    report.sdk_package  ? { label: 'SDK',         value: report.sdk_package }  : null,
    report.sdk_version  ? { label: 'SDK version',  value: report.sdk_version }  : null,
    report.app_version  ? { label: 'App version',  value: report.app_version }  : null,
    platform            ? { label: 'Platform',     value: platform }             : null,
  ].filter(Boolean) as Array<{ label: string; value: string }>

  if (rows.length === 0) return null

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center gap-3">
            <span className="text-2xs font-medium text-fg-muted w-24 shrink-0">{row.label}</span>
            {row.label === 'Platform' ? (
              <Badge>{row.value}</Badge>
            ) : (
              <code className={`text-2xs font-mono ${CHIP_TONE.neutral} px-1.5 py-0.5 rounded-sm`}>
                {row.value}
              </code>
            )}
          </div>
        ))}
      </div>
      {report.sdk_version && snapshot && (
        <SdkUpgradeCTA
          package_={report.sdk_package ?? snapshot.sdk_package ?? null}
          observedVersion={report.sdk_version}
          latestVersion={snapshot.sdk_latest_version ?? null}
          status={(snapshot.sdk_status ?? 'unknown') as SdkStatus}
          projectId={mayChange && githubReady && report.project_id ? report.project_id : null}
          compact
        />
      )}
    </div>
  )
}
