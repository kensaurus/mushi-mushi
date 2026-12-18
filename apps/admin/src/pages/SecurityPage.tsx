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
 * agents, Endpoint probes, History. A finding is one line and one action; its detail and its
 * decisions open in FindingDrawer. Setup (probe endpoint, live-test logins) is in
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
 *       GET  /v1/admin/projects/:id/pq-readiness          (Encryption view, ADR 0136; flag pq_readiness)
 */

import { NoAppState } from '../components/NoAppState'
import { Fragment, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { PageLoadError } from '../components/PageLoadError'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Badge, Btn, EmptyState, ListRow, ListRows, Loading, PageColumns, PageEmpty, Section } from '../components/ui'
import { IconShieldCheck } from '../components/icons'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { usePageData } from '../lib/usePageData'
import { apiFetchMutate } from '../lib/supabase'
import { fixTogetherHeadline, fixTogetherNext, fixTogetherRows, startFixTogether } from '../lib/fixTogether'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { LINK_ACCENT } from '../lib/chipTone'
import { useToast } from '../lib/toast'
import { AiScanSection } from '../components/security/AiScanSection'
import { AiProbesStatus } from '../components/security/AiProbesStatus'
import { BulkDecideBar } from '../components/security/BulkDecideDrawer'
import { FindingDrawer, lastFixReason, type SecurityDecision } from '../components/security/FindingDrawer'
import { TabbedSubNav } from '../components/TabbedSubNav'
import { SECURITY_SETTINGS_HREF, effectiveSecurityView, resolveSecurityView, securityViewHref, visibleSecurityViews } from '../lib/securityViews'
import { EncryptionSection } from '../components/security/EncryptionSection'
import type { PqReadinessResponse } from '../lib/pqReadinessView'
import { ReadyToShipCard } from '../components/security/ReadyToShipCard'
import { TenancySection } from '../components/security/TenancySection'
import { activeAiFindings, aiStatusLine, scanPlan, type AiScanResponse } from '../lib/aiScanView'
import type { AiProbesResponse } from '../lib/aiProbesView'
import { readyToShip, type QualityFixRow } from '../lib/readyToShip'
import type { SecurityProofData } from '../lib/releaseShipView'
import {
  activeFindings,
  canBulkPick,
  CHECK_LABEL,
  driftObjects,
  evidenceLine,
  findingAction,
  fixAllPlan,
  laterFindings,
  lastRunStopped,
  noOpenFindings,
  liveTestsLine,
  notCheckedGroups,
  RESULT_LABEL,
  resultSentence,
  SEVERITY_LABEL,
  STATE_LABEL,
  statusLine,
  type SecFindingView,
  type SecResultRow,
  type SecDecided,
  withDecisions,
  type SecurityCheckResponse,
} from '../lib/securityCheckView'
import { HelpNote } from '../components/ui/HelpNote'
import { LIVE_RUN_POLL_MS } from '../lib/useFocusRefresh'

/** While a check runs, the page refreshes itself until the result lands. */
const SCAN_POLL_MS = LIVE_RUN_POLL_MS
/** After a scan starts, keep refreshing this long even before the run says "running". */
const SCAN_WATCH_MS = 90_000

type Decision = SecurityDecision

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
  // ADR 0136: post-quantum readiness by layer (release flag pq_readiness). Not a "Ready to ship?" row.
  // Whether to show the tab comes with the security check's own answer; the view's data loads only
  // while the view is open (page budget: one job per view).
  const pqAvailable = Boolean(data?.encryptionAvailable)
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const [showClosed, setShowClosed] = useState(false)
  const [watchingSince, setWatchingSince] = useState<number | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [result, setResult] = useState<ActionResult | null>(null)
  // Decisions the server confirmed, shown until the reloaded page data arrives.
  const [decided, setDecided] = useState<SecDecided[]>([])
  useEffect(() => setDecided([]), [data])
  const [confirmFixAll, setConfirmFixAll] = useState(false)
  // One job per view (r13): ?view= picks Findings, AI and agents, Endpoint probes or History.
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const pageView = effectiveSecurityView(resolveSecurityView(searchParams.get('view'), location.hash), { available: pqAvailable, loading: loading && !data })
  const pq = usePageData<PqReadinessResponse>(projectId && pageView === 'encryption' ? `/v1/admin/projects/${projectId}/pq-readiness` : null)
  // A finding opens in a drawer from its row; its decisions live there.
  const [openId, setOpenId] = useState<string | null>(null)

  // A scan's result lands without a reload: refresh while either check runs,
  // and for a short window after one starts (the first read can come back
  // before the run is marked running). A hidden tab does no work.
  const reloadsRef = useRef({ sec: reload, ai: ai.reload, probes: probes.reload })
  reloadsRef.current = { sec: reload, ai: ai.reload, probes: probes.reload }
  const anyRunning = Boolean(data?.running || ai.data?.running || probes.data?.running)
  useEffect(() => {
    if (watchingSince == null) return
    const t = setTimeout(() => setWatchingSince(null), SCAN_WATCH_MS)
    return () => clearTimeout(t)
  }, [watchingSince])
  useEffect(() => {
    if (!anyRunning && watchingSince == null) return
    const t = setInterval(() => {
      if (document.visibilityState === 'hidden') return
      reloadsRef.current.sec()
      reloadsRef.current.ai()
      reloadsRef.current.probes()
    }, SCAN_POLL_MS)
    return () => clearInterval(t)
  }, [anyRunning, watchingSince])
  const watchScan = () => setWatchingSince(Date.now())

  // One Scan now runs every check that can run, and says what it skipped and why.
  const scanSteps = scanPlan(data ?? null, ai.data ?? null)
  // One status for the page: the Supabase check and, when it is set up, the AI and agents scan.
  const aiStatus = ai.data?.available ? aiStatusLine(ai.data) : null
  const scan = async () => {
    if (!path || !aiPath) return
    setBusy('scan')
    const started: string[] = []
    const failed: string[] = []
    if (scanSteps.supabase) {
      const res = await apiFetchMutate(`${path}/scan`, { method: 'POST', body: '{}' })
      if (res.ok) started.push('your Supabase data')
      else failed.push(`Supabase: ${res.error?.message ?? 'the check could not start'}`)
    }
    if (scanSteps.ai) {
      const res = await apiFetchMutate(`${aiPath}/scan`, { method: 'POST', body: '{}' })
      if (res.ok) started.push("your repo's agents, MCP servers and model calls")
      else failed.push(`AI and agents: ${res.error?.message ?? 'the scan could not start'}`)
    }
    setBusy(null)
    if (started.length) watchScan()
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
      watchScan()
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
    try {
      // The server takes 100 at a time.
      for (let i = 0; i < ids.length && !failed; i += 100) {
        const res = await apiFetchMutate<{ results: SecResultRow[] }>(`${path}/decide`, { method: 'POST', body: JSON.stringify({ action, reportIds: ids.slice(i, i + 100), ...(reason ? { reason } : {}), ...(until ? { until } : {}) }) })
        if (res.ok) rows.push(...((res.data?.results ?? []) as SecResultRow[]))
        else failed = res.error?.message ?? 'Nothing changed.'
      }
    } finally {
      setBusy(null)
    }
    if (failed && rows.length === 0) {
      setResult(null)
      toast.error(failed)
      reload()
      return
    }
    if (failed) toast.error(failed)
    const title = action === 'accept' ? 'Meant to be this way' : action === 'later' ? 'Fix later' : 'Reopen'
    const next = action === 'accept'
      ? 'Accepted findings are listed under Closed and never filed again. Reopen one there to undo it.'
      : action === 'later'
        ? `They stay on this page under Set for later, and come back open on ${until}.`
        : 'Reopened findings count as open again. The next scan re-tests them.'
    setResult({ title, rows, next: rows.some((r) => r.outcome !== 'skipped') ? next : null })
    setSelected(new Set())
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
  // A shared database's drift finding is never in a bulk action, even if it was ticked before a reload.
  const sharedDb = data?.sharedDatabase ?? null
  const selectable = active.filter((f) => canBulkPick(f, sharedDb))
  const picked = selectable.filter((f) => selected.has(f.reportId))
  const openFinding = openId ? findings.find((f) => f.reportId === openId) ?? null : null
  const toggle = (id: string, on: boolean) => setSelected((cur) => {
    const next = new Set(cur)
    if (on) next.add(id)
    else next.delete(id)
    return next
  })

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-security">
      <PageHeaderBar
        title="Security"
        icon={<IconShieldCheck />}
        purpose="Find what your data and AI setup leave open, fix it, prove it's closed."
        helpTitle="About Security"
        helpWhatIsIt="Mushi Mushi reads your connected Supabase project's settings (read-only), then tests them live with your public key: can anyone read a table, list a bucket, or, with two test logins, read another user's rows. Critical means a live test proved it. It also scans your repo's agent setup and model calls, and, if you agree, sends fixed prompt-injection probes to your own model endpoint. A finding closes only when a re-test proves it closed."
        helpHowToUse="Read Ready to ship? first: one row per check, and where to go for any that blocks or did not run. Scan now runs every check your connections allow. Fix the open findings from the top, or Fix all. Tick the ones that are meant to be this way and accept them with one reason, or set them for later. After a fix merges and the migration is applied, Mushi Mushi re-tests it."
      >
        {scanSteps.supabase || scanSteps.ai ? (
          <Btn kind="run" size="sm" variant={primary === 'scan' ? 'primary' : 'ghost'} onClick={scan} disabled={busy === 'scan' || scanSteps.running} aria-busy={busy === 'scan' || undefined}>
            Scan now
          </Btn>
        ) : null}
      </PageHeaderBar>

      {!projectId && <NoAppState purpose="run the security check on it" />}
      {projectId && loading && !data && <Loading text="Loading the security check" />}
      {projectId && error && !data && <PageLoadError resource="security check" error={error} onRetry={reload} />}

      <PagePosture
        slots={[
          {
            id: 'ready-to-ship',
            priority: POSTURE_PRIORITY.status,
            show: Boolean(data),
            children: (
              <ReadyToShipCard
                verdict={verdict}
                details={{
                  supabase: <span data-testid="security-status">{status.text}</span>,
                  ...(aiStatus ? { ai_scan: <span data-testid="security-status-ai">{aiStatus.text}</span> } : {}),
                }}
              />
            ),
          },
        ]}
      />

      {result && <ResultPanel result={result} notChecked={notChecked} onClose={() => setResult(null)} />}

      {/* One job per view (r13): "Ready to ship?" above links each check to its view. */}
      {data && <TabbedSubNav flush ariaLabel="Security views" tabs={visibleSecurityViews(pqAvailable).map((v) => ({ to: securityViewHref(v.id, location.search), label: v.label, match: () => pageView === v.id }))} />}

      {data?.available && !data.supabaseConnected && (
        <EmptyState
          title="Connect Supabase first"
          description="Mushi Mushi tests only a project you connect with your own access token. That proves the project is yours."
          action={
            <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <Link to="/connect" className={`font-medium ${LINK_ACCENT}`}>Connect Supabase</Link>
              {/* ADR 0115: a token another app in the workspace already saved can be reused there. */}
              <Link to="/settings?tab=byok#key-supabase" className={`text-sm ${LINK_ACCENT}`}>Use a token another app saved</Link>
            </span>
          }
        />
      )}

      <PageColumns
        asideLabel="Security: set for later and live tests"
        aside={
          pageView === 'findings' && later.length > 0 ? (
            <LaterSection later={later} busy={busy !== null} onReopen={(id) => void decide('reopen', [id], null, null)} />
          ) : pageView === 'history' && data?.available && data.supabaseConnected && data.settings ? (
            <LiveTestsSection settings={data.settings} summary={data.lastRun?.summary ?? null} />
          ) : null
        }
      >
      {pageView === 'findings' && active.length > 0 && (
        <Section
          title="Open findings"
          action={plan.fix.length > 1 ? (
            <Btn kind="fix" size="sm" variant={primary === 'supabase' ? 'primary' : 'ghost'} onClick={() => setConfirmFixAll(true)} disabled={busy !== null} aria-busy={busy === 'fix-all' || undefined} data-testid="security-fix-all">
              Fix all ({plan.fix.length})
            </Btn>
          ) : null}
        >
          {picked.length > 0 && (
            <BulkDecideBar count={picked.length} busy={busy !== null} onClear={() => setSelected(new Set())} onDecide={(action, reason, until) => decide(action, picked.map((f) => f.reportId), reason, until)} onFixTogether={picked.length > 1 ? () => void fixTogether(picked, 'Fix selected together') : null} />
          )}
          <ListRows aria-label="Open findings" data-testid="security-findings">
            {active.map((f) => (
              <FindingListRow
                key={f.reportId}
                f={f}
                primary={primary === 'supabase' && plan.fix.length === 1 && plan.fix[0]?.reportId === f.reportId}
                busy={busy !== null}
                picked={selected.has(f.reportId)}
                onPick={canBulkPick(f, sharedDb) ? (on) => toggle(f.reportId, on) : null}
                pickColumn={active.some((x) => canBulkPick(x, sharedDb))}
                onFix={() => fix(f)}
                onRetest={() => retest(f)}
                onOpen={() => setOpenId(f.reportId)}
                sharedDb={sharedDb}
              />
            ))}
          </ListRows>
        </Section>
      )}

      {pageView === 'findings' && empty && active.length === 0 && later.length === 0 && (
        <PageEmpty
          title={empty.title}
          sentence={empty.sentence}
          action={data?.lastRun ? <Link to={securityViewHref('history', location.search)} className={`text-sm font-medium ${LINK_ACCENT}`}>Open History</Link> : undefined}
          data-testid={empty.ran ? 'security-no-open' : 'security-not-checked-yet'}
        />
      )}

      {/* Tenancy (ADR 0095 amendment 2026-12-16): the model, one mark per rule, and the confirm step. */}
      {pageView === 'findings' && projectId && data?.supabaseConnected && data.lastRun?.summary?.tenancy && (
        <TenancySection
          projectId={projectId}
          run={data.lastRun.summary.tenancy}
          choice={data.settings?.tenancy ?? null}
          proposed={(data.lastRun.summary.findings ?? []).filter((f) => f.state === 'proposed').length}
          onSaved={reload}
        />
      )}

      {/* ADR 0101: agent skills, MCP servers and model calls. */}
      {pageView === 'ai' && <AiScanSection projectId={projectId} data={ai.data ?? null} reload={ai.reload} onScanStarted={watchScan} primary={primary === 'ai'} />}

      {/* ADR 0107: prompt-injection probes against the app's own model endpoint. Setup is in Settings › Security. */}
      {pageView === 'probes' && <AiProbesStatus projectId={projectId} data={probes.data ?? null} reload={probes.reload} onRunStarted={watchScan} />}

      {/* ADR 0136: post-quantum readiness, one row per layer. It checks and explains; it changes nothing. */}
      {pageView === 'encryption' && <EncryptionSection projectId={projectId} data={pq.data ?? null} reload={pq.reload} />}

      {pageView === 'history' && data?.lastRun && (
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

      {pageView === 'history' && closed.length > 0 && (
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
                  {f.state === 'accepted' && (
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

      {confirmFixAll && (
        <ConfirmDialog confirmKind="fix"
          title={`Fix ${plan.fix.length} findings together?`}
          body={`Mushi Mushi fixes every open finding that has a proposed migration in one pull request for you to review before it merges (more than 6 make a second one).${plan.skip.length ? ` ${plan.skip.length} other finding${plan.skip.length === 1 ? ' is' : 's are'} left as ${plan.skip.length === 1 ? 'it is' : 'they are'}; the result says why.` : ''}`}
          confirmLabel="Start the fix"
          onConfirm={fixAll}
          onCancel={() => setConfirmFixAll(false)}
        />
      )}

      <FindingDrawer
        f={openFinding}
        open={openFinding != null}
        onClose={() => setOpenId(null)}
        primary={openFinding != null && primary === 'supabase' && plan.fix.length === 1 && plan.fix[0]?.reportId === openFinding.reportId}
        busy={busy !== null}
        onFix={() => { if (openFinding) void fix(openFinding) }}
        onChooseFix={(remove, reason) => { if (openFinding) void chooseAndFix(openFinding, remove, reason) }}
        onRetest={() => { if (openFinding) void retest(openFinding) }}
        onDecide={(action, reason, until) => { if (openFinding) { setOpenId(null); void decide(action, [openFinding.reportId], reason, until) } }}
        sharedDb={sharedDb}
      />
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
          {result.rows.map((r) => (
            <li key={r.reportId} data-testid="security-result-row">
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


/**
 * One finding in the Findings view (r13: list, then drawer; 2026-12-10: one line). Its columns are
 * shared by every row (ListRows): severity, then the title with its evidence on one muted line, then
 * any warning as a chip, then the action at the right edge. A warning's full sentence and link sit in
 * the row's detail, open from the start, so it is never hidden; a row with no warning opens on click.
 */
function FindingListRow({ f, primary, busy, picked, onPick, pickColumn, onFix, onRetest, onOpen, sharedDb = null }: { f: SecFindingView; primary: boolean; busy: boolean; picked: boolean; onPick: ((on: boolean) => void) | null; /** Some row can be picked: every row keeps the box's place, so severities line up. */ pickColumn: boolean; onFix: () => void; onRetest: () => void; onOpen: () => void; sharedDb?: { apps: string[]; elsewhere: number } | null }) {
  const attributed = f.ruleId === 'live_only' && f.drift != null
  const driftReadOnly = f.ruleId === 'live_only' && sharedDb !== null && !attributed
  // Objects to keep or remove are decided in the drawer, so Fix it lives there.
  const decideFirst = f.ruleId === 'live_only' && f.state === 'open'
  const action = driftReadOnly || decideFirst || (attributed && !f.migration) ? null : findingAction(f)
  const sev = f.severity ? SEVERITY_LABEL[f.severity] : null
  const backOpen = f.newSinceAccepted != null && f.newSinceAccepted.length > 0
  const lastFix = f.state === 'open' ? f.lastFix : null
  const notLive = f.state === 'merged_not_live'
  const warned = backOpen || f.prChecks != null || notLive || lastFix != null
  return (
    <ListRow
      data-testid="security-finding"
      toggleLabel={`More on ${f.title}`}
      defaultOpen={warned}
      mark={
        <>
          {!onPick && pickColumn ? <span aria-hidden="true" className="w-5 shrink-0 max-sm:hidden" /> : null}
          {onPick && (
            // A 44px tap area around the box.
            <label className="-m-3 inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
              <input
                type="checkbox"
                aria-label={`Select: ${f.title}`}
                checked={picked}
                onChange={(e) => onPick(e.target.checked)}
                data-testid="security-pick"
                className="h-3.5 w-3.5 rounded-sm border-edge bg-surface-raised accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              />
            </label>
          )}
          {sev && <Badge tone={sev.tone} dot>{sev.label}</Badge>}
        </>
      }
      title={<Link to={`/reports/${f.reportId}`} title={f.title} className="text-fg hover:underline">{f.title}</Link>}
      sub={<span title={evidenceLine(f)}>{evidenceLine(f)}</span>}
      meta={
        <>
          {f.state !== 'open' && <Badge tone={STATE_LABEL[f.state].tone}>{STATE_LABEL[f.state].label}</Badge>}
          {backOpen && <Badge tone="warn">Back open</Badge>}
          {f.prChecks && <Badge tone="warn">Checks failing</Badge>}
          {lastFix && <Badge tone="warn">Fix stopped</Badge>}
        </>
      }
      actions={
        <>
          {action && (
            <Btn kind={action === 'fix' ? 'fix' : 'run'} size="sm" variant={action === 'fix' && primary ? 'primary' : 'ghost'} onClick={action === 'fix' ? onFix : onRetest} disabled={busy} aria-busy={busy || undefined} data-testid="security-fix">
              {action === 'fix' ? 'Fix it' : 'Re-test'}
            </Btn>
          )}
          <Btn kind="open" size="sm" variant={!action && primary ? 'primary' : 'ghost'} onClick={onOpen} data-testid="security-finding-review">
            {decideFirst ? 'Review and fix' : 'Details'}
          </Btn>
        </>
      }
      // The evidence line shows whole once the row opens, so the detail holds only what is not in the row yet.
      detail={!warned ? null : (
        <div className="flex flex-col gap-1 text-sm">
          {backOpen && (
            <HelpNote data-testid="security-new-since-accepted">
              {/* Mushi Mushi's sentence; the names are the app's own database objects, shown as names (walk r9 #38). */}
              Back open: you accepted it for the database objects it named then. It now also names {f.newSinceAccepted!.length === 1 ? '1 more' : `${f.newSinceAccepted!.length} more`}:{' '}
              {f.newSinceAccepted!.map((name, i) => (
                <Fragment key={name}>
                  {i > 0 ? ', ' : null}
                  <code className="rounded-sm bg-surface-overlay px-1 font-mono text-xs">{name}</code>
                </Fragment>
              ))}
              . Accept it again if {f.newSinceAccepted!.length === 1 ? 'this one is' : 'these are'} meant to be this way too.
            </HelpNote>
          )}
          {f.prChecks && (
            <p className="text-warn wrap-anywhere" data-testid="security-pr-checks">
              Checks failing on PR #{f.prChecks.prNumber}{f.prChecks.failing.length ? `: ${f.prChecks.failing.join(', ')}` : ''}. Mushi merges nothing until they pass.{' '}
              {f.fixPrUrl && (
                <a href={f.fixPrUrl} target="_blank" rel="noreferrer" className={LINK_ACCENT}>
                  See the checks
                </a>
              )}
            </p>
          )}
          {notLive && <p className="text-fg-secondary">The fix merged, but your live project still shows it. Apply the migration, then re-test.</p>}
          {lastFix && (
            <p className="text-warn wrap-anywhere" data-testid="security-fix-stopped">
              The last fix stopped.{lastFixReason(lastFix.why)}{' '}
              <Link to={`/fixes?view=attempts&fix=${encodeURIComponent(lastFix.attemptId)}`} className={LINK_ACCENT}>
                See the attempt
              </Link>
            </p>
          )}
        </div>
      )}
    />
  )
}

/** Findings set for later: beside the open ones (the aside), each with the day it comes back. */
function LaterSection({ later, busy, onReopen }: { later: readonly SecFindingView[]; busy: boolean; onReopen: (reportId: string) => void }) {
  return (
    <Section title="Set for later">
      <ul className="flex flex-col divide-y divide-rule-subtle" data-testid="security-later">
        {later.map((f) => (
          <li key={f.reportId} className="flex flex-col gap-1 py-1.5 text-sm">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Badge tone={STATE_LABEL.later.tone}>Back on {f.later?.until ?? 'a set day'}</Badge>
              <Link to={`/reports/${f.reportId}`} className={`min-w-0 wrap-break-word ${LINK_ACCENT}`}>{f.title}</Link>
            </span>
            {f.later?.reason ? <span className="text-xs text-fg-secondary">{f.later.reason}</span> : null}
            <span>
              <Btn kind="save" glyph="undo" size="sm" variant="ghost" disabled={busy} onClick={() => onReopen(f.reportId)}>
                Bring back now
              </Btn>
            </span>
          </li>
        ))}
      </ul>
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
