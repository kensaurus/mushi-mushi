/**
 * SecurityPage — /security, "Security" (ADR 0095, 0101, 0107).
 *
 * One status: "Ready to ship?" (ADR 0107) over the Supabase check, the AI and
 * agents scan, the endpoint probes, the security proof in CI and the quality
 * gate on AI fixes; a row that did not run is "not checked", never a pass.
 *
 * The security check for Supabase apps: prove it's open, fix it, prove it's
 * closed. One status line and one main action (Scan now). Each finding says
 * what was found, what the live test showed (counts and column names only,
 * never row data), the proposed migration, and its state. A finding closes as
 * "Closed, proven" only when a re-test no longer reproduces it.
 *
 * A person can act on many findings at once: tick them, give one reason, and
 * accept them as meant to be this way or set them for later; or "Fix all".
 * Every action ends on a result panel that stays on the page: what started,
 * what was accepted, what failed and why, what was skipped and why, and what
 * the last scan did not check.
 *
 * Never says "secure": nothing found means nothing was found in the checks
 * that ran, and the page lists the checks that did not run.
 *
 * One job per view (console IA r13, owner 2026-12-07: "everything stacked on top of each other"):
 * "Ready to ship?" is the navigation, and each row links to its view (?view=): Findings, AI and
 * agents, Endpoint probes, History. The findings stand beside the one being read (FindingsView,
 * ?finding=); every other view is one panel with a line of "Ready to ship?" on top. Setup (probe endpoint, live-test logins) is in
 * Settings › Security. Guards: check:status-forms, check:long-code, check:page-layout.
 *
 * Data: GET  /v1/admin/projects/:id/security-check
 *       POST /v1/admin/projects/:id/security-check/scan       (202, 6/h)
 *       POST /v1/admin/projects/:id/security-check/verify     { reportId }
 *       POST /v1/admin/projects/:id/security-check/decide     { action, reportIds, reason?, until? } (console only, audited)
 *       PUT  /v1/admin/projects/:id/security-check/settings   (console session only, audited)
 *       POST /v1/admin/fixes/dispatch                         { reportId, projectId }
 *       GET  /v1/admin/projects/:id/ai-probes                 (endpoint probes, ADR 0107)
 *       GET  /v1/admin/projects/:id/security-proof            (CI proof lanes, ADR 0074)
 *       GET  /v1/admin/quality/fixes?projectId=, /v1/admin/projects/:id/quality-policy (ADR 0102)
 *       GET  /v1/admin/projects/:id/pq-readiness          (Encryption view, ADR 0136)
 */

import { NoAppState } from '../components/NoAppState'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PhoneLead } from '../components/phone/PhoneBar'
import { PageLoadError } from '../components/PageLoadError'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Badge, Btn, EmptyState, Loading, PageColumns, PageEmpty, PanelGroup, Section, SegmentedControl } from '../components/ui'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { usePageData } from '../lib/usePageData'
import { apiFetchMutate } from '../lib/supabase'
import { fixTogetherHeadline, fixTogetherNext, fixTogetherRows, startFixTogether } from '../lib/fixTogether'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { withParam } from '../lib/usePaneList'
import { LINK_ACCENT } from '../lib/chipTone'
import { useToast } from '../lib/toast'
import { useEntitlements } from '../lib/useEntitlements'
import { AiScanSection } from '../components/security/AiScanSection'
import { AiProbesStatus } from '../components/security/AiProbesStatus'
import type { SecurityDecision } from '../components/security/FindingPane'
import { FindingsView } from '../components/security/FindingsView'
import { SECURITY_SETTINGS_HREF, SECURITY_VIEWS, resolveSecurityView, securityViewHref, type SecurityView } from '../lib/securityViews'
import { EncryptionSection } from '../components/security/EncryptionSection'
import type { PqReadinessResponse } from '../lib/pqReadinessView'
import { ShipLine } from '../components/security/ReadyToShipCard'
import { TenancyMark, TenancySection } from '../components/security/TenancySection'
import { activeAiFindings, aiStatusLine, scanPlan, type AiScanResponse } from '../lib/aiScanView'
import type { AiProbesResponse } from '../lib/aiProbesView'
import { securityLinePath, securityListPath, type SecurityLineData } from '../lib/securityLine'
import { readyToShip, type QualityFixRow, type ShipRowId } from '../lib/readyToShip'
import type { SecurityProofData } from '../lib/releaseShipView'
import {
  DECIDE_AT_ONCE,
  activeFindings,
  CHECK_LABEL,
  driftObjects,
  fixAllPlan,
  laterFindings,
  lastRunStopped,
  noOpenFindings,
  liveTestsLine,
  notCheckedGroups,
  RESULT_LABEL,
  resultSentence,
  STATE_LABEL,
  statusLine,
  type SecFindingView,
  type SecResultRow,
  type SecDecided,
  withDecisions,
  type SecurityCheckResponse,
} from '../lib/securityCheckView'
import { RunLine } from '../components/signal/RunLine'
import { useFollowRun } from '../lib/useFollowRun'
import { LIVE_RUN_POLL_MS, useFocusRefresh } from '../lib/useFocusRefresh'

/** With no result this long after a press, and nothing running, the page says so. */
const SCAN_LIMIT_MS = 5 * 60_000

/** The checks a press can start, each with the newest finished run it had before. */
type Watched = Partial<Record<'sec' | 'ai' | 'probes', string | null>>

type Decision = SecurityDecision

/** The "Ready to ship?" row a view of its own shows; the others are no part of the answer or the list's. */
const VIEW_ROW: Partial<Record<SecurityView, ShipRowId>> = { ai: 'ai_scan', probes: 'probes', history: 'supabase' }

interface ActionResult {
  title: string
  rows: SecResultRow[]
  /** What happens next, in one sentence. */
  next: string | null
  /** The status line when the counts would mislead (a combined fix: one pull request, several findings). */
  headline?: string
}

export function SecurityPage() {
  const projectId = useActiveProjectId()
  const path = projectId ? `/v1/admin/projects/${projectId}/security-check` : null
  const { data, loading, error, reload } = usePageData<SecurityCheckResponse>(path)
  // ADR 0101: the AI and agents scan shares the page's one Scan now.
  const aiPath = projectId ? `/v1/admin/projects/${projectId}/ai-scan` : null
  const ai = usePageData<AiScanResponse>(aiPath)
  // ADR 0107: the endpoint probes, and what "Ready to ship?" reads besides.
  const probes = usePageData<AiProbesResponse>(projectId ? `/v1/admin/projects/${projectId}/ai-probes` : null)
  const proof = usePageData<SecurityProofData>(projectId ? `/v1/admin/projects/${projectId}/security-proof` : null)
  const qFixes = usePageData<{ rows: QualityFixRow[] }>(projectId ? `/v1/admin/quality/fixes?projectId=${projectId}` : null)
  const qPolicy = usePageData<{ installed: boolean; freezes: Array<{ message?: string | null }> }>(projectId ? `/v1/admin/projects/${projectId}/quality-policy` : null)
  // Home counts every open security finding (audits, reports); this page's list is Supabase's. When that list is
  // empty the page says how many are open elsewhere (walk of 2026-12-27: Home said 3, this page said none).
  const elsewhere = usePageData<SecurityLineData>(projectId && data && activeFindings(data.findings ?? []).length === 0 ? securityLinePath(projectId) : null).data?.open ?? 0
  const toast = useToast()
  const { canEditProject } = useEntitlements()
  const [busy, setBusy] = useState<string | null>(null)
  const [showClosed, setShowClosed] = useState(false)
  const [watched, setWatched] = useState<Watched>({})
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [result, setResult] = useState<ActionResult | null>(null)
  // Decisions the server confirmed, shown until the reloaded page data arrives.
  const [decided, setDecided] = useState<SecDecided[]>([])
  useEffect(() => setDecided([]), [data])
  const [confirmFixAll, setConfirmFixAll] = useState(false)
  // One job per view (r13): ?view= picks Findings, AI and agents, Endpoint probes or History.
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const pageView = resolveSecurityView(searchParams.get('view'), location.hash)
  // ADR 0136: post-quantum readiness by layer, not a "Ready to ship?" row. Its data loads only while
  // the view is open (page budget: one job per view).
  const pq = usePageData<PqReadinessResponse>(projectId && pageView === 'encryption' ? `/v1/admin/projects/${projectId}/pq-readiness` : null)

  // A scan's result lands without a reload: refresh while any check runs, whoever started it.
  // One started here is followed until every check it started has a newer finished run.
  const reloadsRef = useRef({ sec: reload, ai: ai.reload, probes: probes.reload })
  reloadsRef.current = { sec: reload, ai: ai.reload, probes: probes.reload }
  const anyRunning = Boolean(data?.running || ai.data?.running || probes.data?.running)
  const finished: Required<Watched> = {
    sec: data?.lastRun?.finished_at ? data.lastRun.id : null,
    ai: ai.data?.lastRun?.finishedAt ? ai.data.lastRun.id : null,
    probes: probes.data?.lastRun?.finishedAt ? probes.data.lastRun.id : null,
  }
  const landed = (Object.keys(watched) as Array<keyof Watched>).every((k) => finished[k] !== null && finished[k] !== watched[k])
  const readChecks = () => {
    reloadsRef.current.sec()
    reloadsRef.current.ai()
    reloadsRef.current.probes()
  }
  const { state: watching, start: follow } = useFollowRun({ mark: landed ? 'landed' : 'waiting', read: readChecks, limitMs: SCAN_LIMIT_MS })
  useFocusRefresh(readChecks, { enabled: anyRunning && watching !== 'running', intervalMs: LIVE_RUN_POLL_MS, live: true })
  // A fix takes longer than a check: only the list that shows it is read, once a minute.
  const anyFixing = (ai.data?.findings ?? []).some((f) => f.state === 'fixing')
  useFocusRefresh(() => reloadsRef.current.ai(), { enabled: anyFixing && !anyRunning && watching !== 'running', intervalMs: 60_000 })
  const watchRuns = (checks: Array<keyof Watched>) => {
    setWatched(Object.fromEntries(checks.map((k) => [k, finished[k]])))
    follow('waiting')
  }

  // One Scan now runs every check that can run, and says what it skipped and why.
  const scanSteps = scanPlan(data ?? null, ai.data ?? null)
  // One status for the page: the Supabase check and, when it is set up, the AI and agents scan.
  const aiStatus = ai.data?.available ? aiStatusLine(ai.data, { withProbes: false }) : null
  const scan = async () => {
    if (!path || !aiPath) return
    setBusy('scan')
    const started: string[] = []
    const failed: string[] = []
    const runs: Array<keyof Watched> = []
    if (scanSteps.supabase) {
      const res = await apiFetchMutate(`${path}/scan`, { method: 'POST', body: '{}' })
      if (res.ok) {
        started.push('your Supabase data')
        runs.push('sec')
      }
      else failed.push(`Supabase: ${res.error?.message ?? 'the check could not start'}`)
    }
    if (scanSteps.ai) {
      const res = await apiFetchMutate(`${aiPath}/scan`, { method: 'POST', body: '{}' })
      if (res.ok) {
        started.push("your repo's agents, MCP servers and model calls")
        runs.push('ai')
      }
      else failed.push(`AI and agents: ${res.error?.message ?? 'the scan could not start'}`)
    }
    setBusy(null)
    if (runs.length) watchRuns(runs)
    const skipped = scanSteps.skipped.length ? ` Not checked: ${scanSteps.skipped.join(' ')}` : ''
    if (started.length) toast.success(`Checking ${started.join(' and ')}`, `The result appears here in a minute.${skipped}`)
    if (failed.length) toast.error(failed.join(' '))
    reload()
    ai.reload()
  }

  const retest = async (f: SecFindingView) => {
    if (!path) return
    setBusy(f.reportId)
    const res = await apiFetchMutate(`${path}/verify`, { method: 'POST', body: JSON.stringify({ reportId: f.reportId }) })
    setBusy(null)
    if (res.ok) {
      watchRuns(['sec'])
      toast.success('Re-testing now', 'It closes only if the re-test no longer finds it.')
    }
    else toast.error(res.error?.message ?? 'The re-test could not start.')
    reload()
  }

  const dispatchOne = async (f: SecFindingView): Promise<SecResultRow> => {
    const res = await apiFetchMutate('/v1/admin/fixes/dispatch', { method: 'POST', body: JSON.stringify({ reportId: f.reportId, projectId }) })
    return res.ok
      ? { reportId: f.reportId, title: f.title, outcome: 'started', detail: 'A pull request with the migration opens on Fixes.' }
      : { reportId: f.reportId, title: f.title, outcome: 'failed', detail: res.error?.message ?? 'The fix could not start.' }
  }

  const fixNext = 'Each fix opens a pull request on Fixes. After it merges and the migration is applied, Mushi Mushi re-tests it and closes it only if the re-test proves it.'

  const fix = async (f: SecFindingView) => {
    if (!projectId || busy !== null) return
    setBusy(f.reportId)
    let row: SecResultRow
    try {
      row = await dispatchOne(f)
    } finally {
      setBusy(null)
    }
    setResult({ title: 'Fix it', rows: [row], next: row.outcome === 'started' ? fixNext : null })
    reload()
  }

  // "Made outside your migrations": save which objects to remove (the rest are written down), then start the fix.
  const chooseAndFix = async (f: SecFindingView, remove: string[], reason: string | null) => {
    if (!path || !projectId || busy !== null) return
    setBusy(f.reportId)
    const rows: SecResultRow[] = []
    try {
      const saved = driftObjects(f.migration).filter((o) => o.remove).map((o) => o.target)
      const same = saved.length === remove.length && remove.every((t) => saved.includes(t))
      if (!same) {
        const res = await apiFetchMutate<{ results: SecResultRow[] }>(`${path}/decide`, { method: 'POST', body: JSON.stringify({ action: 'remove', reportIds: [f.reportId], objects: remove, reason }) })
        if (res.ok) rows.push(...((res.data?.results ?? []) as SecResultRow[]))
        else rows.push({ reportId: f.reportId, title: f.title, outcome: 'failed', detail: `${res.error?.message ?? 'The choice was not saved.'} No fix started.` })
      }
      // A choice that did not save never starts a fix with the old draft.
      if (rows.every((r) => r.outcome === 'chosen')) rows.push(await dispatchOne(f))
    } finally {
      setBusy(null)
    }
    setResult({ title: 'Fix it', rows, next: rows.some((r) => r.outcome === 'started') ? fixNext : null })
    reload()
  }

  // ADR 0111: several findings go into ONE pull request (the fewest, when they do not fit in one).
  // The server checks each one (already being fixed, closed, not fixable) and says why it stayed out.
  const fixTogether = async (fs: readonly SecFindingView[], title: string, alsoSkipped: SecResultRow[] = []) => {
    if (!projectId || busy !== null || fs.length === 0) return
    setBusy('fix-all')
    let rows: SecResultRow[] = []
    let next: string | null = null
    let headline: string | undefined
    try {
      if (fs.length === 1) rows = [await dispatchOne(fs[0]!)]
      else {
        const res = await startFixTogether(projectId, fs.map((f) => f.reportId))
        const titleOf = (id: string) => fs.find((f) => f.reportId === id)?.title ?? id.slice(0, 8)
        if (!res.ok) rows = fs.map((f) => ({ reportId: f.reportId, title: f.title, outcome: 'failed' as const, detail: res.message }))
        else {
          rows = fixTogetherRows(res.data, titleOf)
          next = fixTogetherNext(res.data)
          headline = fixTogetherHeadline({ ...res.data, skipped: [...res.data.skipped, ...alsoSkipped.map((r) => ({ reportId: r.reportId, code: 'not_fixable' as const, reason: r.detail }))] })
        }
      }
    } finally {
      setBusy(null)
    }
    setResult({ title, rows: [...rows, ...alsoSkipped], next: next ?? (rows.some((r) => r.outcome === 'started') ? fixNext : null), ...(headline ? { headline } : {}) })
    setSelected(new Set())
    reload()
  }

  const fixAll = async () => {
    if (!projectId || !data) return
    const plan = fixAllPlan(data.findings ?? [])
    setConfirmFixAll(false)
    await fixTogether(plan.fix, 'Fix all', plan.skip.map((s) => ({ reportId: s.f.reportId, title: s.f.title, outcome: 'skipped' as const, detail: s.why })))
  }

  // One request: the app's choice and each finding's report change together (POST …/decide).
  const decide = async (action: Decision, ids: string[], reason: string | null, until: string | null) => {
    if (!path || ids.length === 0 || busy !== null) return
    setBusy(ids.length === 1 ? ids[0]! : 'bulk')
    const rows: SecResultRow[] = []
    let failed: string | null = null
    let answered = 0
    try {
      for (let i = 0; i < ids.length && !failed; i += DECIDE_AT_ONCE) {
        const res = await apiFetchMutate<{ results: SecResultRow[] }>(`${path}/decide`, { method: 'POST', body: JSON.stringify({ action, reportIds: ids.slice(i, i + DECIDE_AT_ONCE), ...(reason ? { reason } : {}), ...(until ? { until } : {}) }) })
        if (res.ok) {
          rows.push(...((res.data?.results ?? []) as SecResultRow[]))
          answered = Math.min(i + DECIDE_AT_ONCE, ids.length)
        } else failed = res.error?.message ?? 'The request failed.'
      }
    } finally {
      setBusy(null)
    }
    if (failed && answered === 0) {
      setResult(null)
      toast.error(failed)
      reload()
      return
    }
    // An earlier hundred was answered: say how far it came, and keep the rest ticked for another try.
    const left = failed ? ids.slice(answered) : []
    if (failed) toast.warn(`Stopped after ${answered} of ${ids.length}`, `${failed} ${left.length} more ${left.length === 1 ? 'is' : 'are'} still ticked.`)
    const title = action === 'accept' ? 'Meant to be this way' : action === 'later' ? 'Fix later' : 'Reopen'
    const next = action === 'accept'
      ? 'Accepted findings are listed under Closed and never filed again. Reopen one there to undo it.'
      : action === 'later'
        ? `They stay on this page under Set for later, and come back open on ${until}.`
        : 'Reopened findings count as open again. The next scan re-tests them.'
    setResult({ title, rows, next: rows.some((r) => r.outcome !== 'skipped') ? next : null })
    setSelected(new Set(left))
    // Show what the server confirmed now; the reload replaces it with the fresh page data.
    setDecided(rows.filter((r) => r.outcome === 'accepted' || r.outcome === 'later' || r.outcome === 'reopened').map((r) => ({ reportId: r.reportId, outcome: r.outcome, reason, until })))
    reload()
  }

  const view = withDecisions(data ?? null, decided)
  const status = statusLine(view)
  const empty = noOpenFindings(view)
  const missing = (q: { data: unknown; error: string | null }) => Boolean(q.error && !q.data)
  const verdict = readyToShip({
    supabase: { data: view, missing: Boolean(error && !data) },
    ai: { data: ai.data ?? null, missing: missing(ai) },
    probes: { data: probes.data ?? null, missing: missing(probes) },
    proof: { data: proof.data ?? null, missing: missing(proof) },
    qualityFixes: { data: qFixes.data ?? null, missing: missing(qFixes) },
    qualityPolicy: { data: qPolicy.data ?? null, missing: missing(qPolicy) },
    now: new Date(),
  })
  const findings = view?.findings ?? []
  const active = activeFindings(findings)
  const later = laterFindings(findings)
  const closed = findings.filter((f) => !active.includes(f) && !later.includes(f))
  const notChecked = data?.lastRun?.summary?.notChecked ?? []
  const accepted = (data?.lastRun?.summary?.findings ?? []).filter((f) => f.accepted)
  const plan = fixAllPlan(findings)
  // One primary button on the page: the next step. Open Supabase findings first, then the
  // AI and agents ones; with nothing to fix, Scan now.
  const aiFixable = activeAiFindings(ai.data?.findings ?? []).filter((f) => f.state === 'open' || f.state === 'reopened').length
  const primary: 'supabase' | 'ai' | 'scan' = plan.fix.length ? 'supabase' : aiFixable ? 'ai' : 'scan'
  const sharedDb = data?.sharedDatabase ?? null
  const toggle = (id: string, on: boolean) => setSelected((cur) => {
    const next = new Set(cur)
    if (on) next.add(id)
    else next.delete(id)
    return next
  })

  // An address that names a view another way, or one this app does not have, goes to the one it means:
  // the page's frame is read from `view` alone (pageFrameForPath).
  if (pageView !== (searchParams.get('view') ?? 'findings')) return <Navigate to={{ search: withParam(searchParams, 'view', pageView).toString() }} replace />

  const panes = pageView === 'findings'
  const header = (
    <div className={TOP_LINE_CLASS[panes ? 'panes' : 'page']}>
      <PageHeaderBar
        title="Is it safe to ship?"
        // From the first paint, with an app chosen: a line that came with the data pushed the page down 40 px.
        strip={
          projectId ? (
            <SegmentedControl<SecurityView>
              appearance="tabs"
              size="sm"
              scrollable
              ariaLabel="Security views"
              value={pageView}
              options={SECURITY_VIEWS.map((v) => (v.id === 'findings' ? { ...v, count: active.length || undefined } : v))}
              onChange={(v) => setSearchParams((now) => withParam(withParam(now, 'finding', null), 'view', v), { preventScrollReset: true })}
            />
          ) : null
        }
        helpTitle="About Is it safe to ship?"
        helpWhatIsIt="Mushi Mushi reads your connected Supabase project's settings (read-only), then tests them live with your public key: can anyone read a table, list a bucket, or, with two test logins, read another user's rows. Critical means a live test proved it. It also scans your repo's agent setup and model calls, and, if you agree, sends fixed prompt-injection probes to your own model endpoint. A finding closes only when a re-test proves it closed."
        helpHowToUse="Read Ready to ship? first: one row per check, and where to go for any that blocks or did not run. Scan now runs every check your connections allow. Fix the open findings from the top, or Fix all. Tick the ones that are meant to be this way and accept them with one reason, or set them for later. After a fix merges and the migration is applied, Mushi Mushi re-tests it."
      >
        <PhoneLead>
        {/* Its place is kept while the page reads: coming later, it moved the views to a second line and the page down. */}
        {canEditProject && projectId && ((loading && !data) || scanSteps.supabase || scanSteps.ai) ? (
          <Btn kind="run" size="sm" variant={primary === 'scan' ? 'primary' : 'ghost'} onClick={scan} loading={busy === 'scan'} disabled={busy === 'scan' || scanSteps.running || !data}>
            Scan now
          </Btn>
        ) : null}
        </PhoneLead>
      </PageHeaderBar>
    </div>
  )

  const waiting = !projectId ? (
    <NoAppState purpose="run the security check on it" />
  ) : loading && !data ? (
    <Loading text="Loading the security check" />
  ) : error && !data ? (
    <PageLoadError resource="security check" error={error} onRetry={reload} />
  ) : null

  const details: Partial<Record<ShipRowId, ReactNode>> = {
    supabase: <span data-testid="security-status">{status.text}</span>,
    ...(aiStatus ? { ai_scan: <span data-testid="security-status-ai">{aiStatus.text}</span> } : {}),
  }
  const outcome = watching !== 'idle' || result ? (
    <div className="flex flex-col gap-3">
      <RunLine
        testId="security-run"
        // The server ends a stuck run by itself, so "running" stands as long as it says so.
        state={watching === 'late' && anyRunning ? 'running' : watching}
        running="Checking now. What it finds shows here by itself."
        ended={{ status: 'idle', text: 'The check has ended. This page shows its result.' }}
        late={<>No result after 5 minutes. Try again, or <Link to={securityViewHref('history', location.search)} className={LINK_ACCENT}>see the last run</Link>.</>}
      />
      {result ? <ResultPanel result={result} notChecked={notChecked} onClose={() => setResult(null)} /> : null}
    </div>
  ) : null
  const connect = data?.available && !data.supabaseConnected ? (
    <EmptyState
      title="Connect Supabase first"
      description="Mushi Mushi tests only a project you connect with your own access token. That proves the project is yours."
      action={
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Link to="/connect" className={`text-sm font-medium ${LINK_ACCENT}`}>Connect Supabase</Link>
          {/* ADR 0115: a token another app in the workspace already saved can be reused there. */}
          <Link to="/settings?tab=byok#key-supabase" className={`text-sm ${LINK_ACCENT}`}>Use a token another app saved</Link>
        </span>
      }
    />
  ) : null

  const dialog = confirmFixAll ? (
    <ConfirmDialog confirmKind="fix"
      title={`Fix ${plan.fix.length} findings together?`}
      body={`Mushi Mushi fixes every open finding that has a proposed migration in one pull request for you to review before it merges (more than 6 make a second one).${plan.skip.length ? ` ${plan.skip.length} other finding${plan.skip.length === 1 ? ' is' : 's are'} left as ${plan.skip.length === 1 ? 'it is' : 'they are'}; the result says why.` : ''}`}
      confirmLabel="Start the fix"
      onConfirm={fixAll}
      onCancel={() => setConfirmFixAll(false)}
    />
  ) : null

  if (panes) {
    const tenancyRun = data?.supabaseConnected ? data.lastRun?.summary?.tenancy : null
    const tenancyChoice = data?.settings?.tenancy ?? null
    return (
      <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-security">
        {header}
        <FindingsView
          scopeKey={projectId}
          instead={waiting}
          verdict={verdict}
          details={details}
          result={outcome}
          active={active}
          later={later}
          nothing={
            connect ?? (empty && active.length === 0 && later.length === 0 ? (
              <PageEmpty
                title={empty.title}
                sentence={empty.sentence}
                action={
                  projectId && elsewhere > 0 ? (
                    <Link to={securityListPath(projectId)} className={`text-sm font-medium ${LINK_ACCENT}`} data-testid="security-open-elsewhere">
                      {elsewhere === 1 ? '1 possible security problem is open in Bugs: read it there' : `${elsewhere.toLocaleString('en-US')} possible security problems are open in Bugs: read them there`}
                    </Link>
                  ) : undefined
                }
                secondary={data?.lastRun ? <Link to={securityViewHref('history', location.search)} className={`text-sm font-medium ${LINK_ACCENT}`}>Open History</Link> : undefined}
                data-testid={empty.ran ? 'security-no-open' : 'security-not-checked-yet'}
              />
            ) : null)
          }
          // Tenancy (ADR 0095 amendment 2026-12-16): the model, one mark per rule, and the confirm step.
          tenancy={
            projectId && tenancyRun ? {
              words: <TenancyMark run={tenancyRun} choice={tenancyChoice} withWord />,
              pane: (
                <TenancySection
                  projectId={projectId}
                  run={tenancyRun}
                  choice={tenancyChoice}
                  proposed={(data?.lastRun?.summary?.findings ?? []).filter((f) => f.state === 'proposed').length}
                  onSaved={reload}
                />
              ),
            } : null
          }
          sharedDb={sharedDb}
          busy={busy !== null}
          fixable={plan.fix.map((f) => f.reportId)}
          fixIsNext={primary === 'supabase'}
          fixingAll={busy === 'fix-all'}
          onFixAll={() => setConfirmFixAll(true)}
          selected={selected}
          onSelect={toggle}
          onClear={() => setSelected(new Set())}
          onFixTogether={(fs) => void fixTogether(fs, 'Fix selected together')}
          onFix={(f) => void fix(f)}
          onChooseFix={(f, remove, reason) => void chooseAndFix(f, remove, reason)}
          onRetest={(f) => void retest(f)}
          onDecide={(action, ids, reason, until) => void decide(action, ids, reason, until)}
        />
        {dialog}
      </div>
    )
  }

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-security">
      {header}
      {waiting ?? (
        <PanelGroup>
          <ReadOnlyLine />
          {outcome}
          <ShipLine verdict={verdict} details={details} row={VIEW_ROW[pageView] ?? null} />

          {/* ADR 0101: agent skills, MCP servers and model calls. */}
          {pageView === 'ai' && <AiScanSection projectId={projectId} data={ai.data ?? null} reload={ai.reload} onScanStarted={() => watchRuns(['ai'])} primary={primary === 'ai'} />}

          {/* ADR 0107: prompt-injection probes against the app's own model endpoint. Setup is in Settings › Security. */}
          {pageView === 'probes' && <AiProbesStatus projectId={projectId} data={probes.data ?? null} reload={probes.reload} onRunStarted={() => watchRuns(['probes'])} />}

          {/* ADR 0136: post-quantum readiness, one row per layer. It checks and explains; it changes nothing. */}
          {pageView === 'encryption' && <EncryptionSection projectId={projectId} data={pq.data ?? null} reload={pq.reload} />}

          {pageView === 'history' && connect}
          {pageView === 'history' && (
            <PageColumns
              asideLabel="Live tests"
              aside={data?.available && data.supabaseConnected && data.settings ? <LiveTestsSection settings={data.settings} summary={data.lastRun?.summary ?? null} /> : null}
            >
              {data?.lastRun && (
                <Section title="What this run checked">
                  {data.running || data.lastRun.status === 'error' ? (
                    <p className="text-sm text-fg-secondary">
                      {data.running ? 'A check is running. What it checked appears here when it finishes.' : lastRunStopped(data.lastRun)}
                    </p>
                  ) : (
                    // Text walls round 3: what ran is a row of chips, not a 40-word list sentence.
                    <p className="flex flex-wrap items-center gap-1 text-sm text-fg-secondary" data-testid="security-checked">
                      <span className="font-medium text-fg">Checked:</span>
                      {(data.lastRun.summary?.checked ?? []).length === 0 ? (
                        <span>nothing</span>
                      ) : (
                        (data.lastRun.summary?.checked ?? []).map((c) => (
                          <span key={c} className="rounded-sm border border-edge-subtle px-1 text-2xs text-fg-secondary">{CHECK_LABEL[c] ?? c}</span>
                        ))
                      )}
                    </p>
                  )}
                  {notChecked.length > 0 && (
                    <ul className="mt-2 list-disc pl-5 text-sm text-fg-secondary" data-testid="security-not-checked">
                      {/* Checks skipped for the same reason share one line: the live walk (2026-12-05) found one
                          "no public key" reason printed once per live test. */}
                      {notCheckedGroups(notChecked, Boolean(data.settings?.publicKeySet)).map((g) => (
                        <li key={g.checks.join('|')}>
                          <span className="font-medium text-fg">Not checked: {g.checks.map((c) => CHECK_LABEL[c] ?? c).join(', ')}.</span> {g.reason}
                        </li>
                      ))}
                    </ul>
                  )}
                  {accepted.length > 0 && (
                    <p className="mt-2 text-sm text-fg-secondary" data-testid="security-accepted">
                      Turned off or accepted for this app, so not filed: {accepted.map((a) => (a.accepted?.at ? `${a.title} (since ${a.accepted.at})` : a.title)).join('; ')}.
                    </p>
                  )}
                </Section>
              )}

              {closed.length > 0 && (
                <Section title="Closed">
                  <Btn kind="open" glyph="down" size="sm" variant="ghost" onClick={() => setShowClosed((v) => !v)}>
                    {showClosed ? 'Hide' : 'Show'} {closed.length} closed
                  </Btn>
                  {showClosed && (
                    <ul className="mt-2 flex flex-col gap-2" data-testid="security-closed">
                      {closed.map((f) => (
                        <li key={f.reportId} className="text-sm">
                          <Badge tone={STATE_LABEL[f.state].tone}>{STATE_LABEL[f.state].label}</Badge>{' '}
                          <Link to={`/reports/${f.reportId}`} className={LINK_ACCENT}>{f.title}</Link>
                          {f.proof ? <span className="text-fg-secondary"> — {f.proof}</span> : null}
                          {f.state === 'accepted' && f.accepted?.reason ? <span className="text-fg-secondary"> — {f.accepted.reason}</span> : null}
                          {canEditProject && f.state === 'accepted' && (
                            <>
                              {' '}
                              <Btn kind="save" glyph="undo" size="sm" variant="ghost" disabled={busy !== null} onClick={() => decide('reopen', [f.reportId], null, null)}>
                                Reopen
                              </Btn>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>
              )}
            </PageColumns>
          )}
        </PanelGroup>
      )}
      {dialog}
    </div>
  )
}

/** The outcome of the last action: stays on the page until closed. */
function ResultPanel({ result, notChecked, onClose }: { result: ActionResult; notChecked: ReadonlyArray<{ check: string; reason: string }>; onClose: () => void }) {
  return (
    <Section title={`Result: ${result.title}`} action={<Btn kind="quiet" size="sm" variant="ghost" onClick={onClose}>Close</Btn>}>
      <div data-testid="security-result" className="flex flex-col gap-2 text-sm">
        <p className="font-medium text-fg" data-testid="security-result-sentence">{result.headline ?? resultSentence(result.rows)}</p>
        <ul className="flex flex-col gap-1.5">
          {result.rows.map((r, i) => (
            <li key={`${r.reportId}:${i}`} data-testid="security-result-row">
              <Badge tone={RESULT_LABEL[r.outcome].tone}>{RESULT_LABEL[r.outcome].label}</Badge>{' '}
              <Link to={`/reports/${r.reportId}`} className={LINK_ACCENT}>{r.title}</Link>
              <span className="text-fg-secondary"> — {r.detail}</span>
              {r.outcome === 'started' && <> <Link to="/fixes" className={LINK_ACCENT}>Open Fixes</Link></>}
            </li>
          ))}
        </ul>
        {result.next && <p className="text-fg-secondary">{result.next}</p>}
        {/* Why each was skipped is said once, under What this run checked. */}
        {notChecked.length > 0 && (
          <p className="text-fg-secondary">
            The last scan did not run {notChecked.length === 1 ? '1 check' : `${notChecked.length} checks`}: see What this run checked.
          </p>
        )}
      </div>
    </Section>
  )
}

/** The live tests' setting, beside the run history (the aside). Changed in Settings › Security. */
function LiveTestsSection({ settings, summary }: { settings: NonNullable<SecurityCheckResponse['settings']>; summary: Parameters<typeof liveTestsLine>[1] }) {
  return (
    <Section title="Live tests">
      <p className="text-sm text-fg-secondary" data-testid="security-live-tests">
        {liveTestsLine(settings, summary)}{' '}
        <Link to={`${SECURITY_SETTINGS_HREF}#live-tests`} className={LINK_ACCENT}>Change in Settings › Security</Link>
      </p>
      {!settings.publicKeySet && summary?.liveTests?.problem && (
        <p className="mt-1 text-sm text-fg-secondary" data-testid="security-key-problem">{summary.liveTests.problem}</p>
      )}
    </Section>
  )
}
